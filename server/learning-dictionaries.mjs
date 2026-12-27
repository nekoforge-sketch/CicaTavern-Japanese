import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { msg } from './i18n.mjs'
import { downloadDictionaryPack } from './learning-dictionary-download.mjs'
import { dictionaryDatabase, downloadEnglishSource, englishDictionary as english, lookupEnglish } from './learning-english.mjs'
import { buildJapaneseIndex, japaneseDictionaries } from './learning-japanese-dictionaries.mjs'
import { httpError } from './store.mjs'

const base = '/api/learning/dictionaries'
const specs = [...japaneseDictionaries, english]
const maxIndexBytes = 100 * 1024 * 1024
const assets = fileURLToPath(new URL('../web/learning/assets/', import.meta.url))
const fileStat = file => lstat(file).catch(error => {
  if (error.code !== 'ENOENT') throw error
  return null
})
const fingerprint = info => info && [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/')
const unsafePath = () => httpError(409, msg`词典目录或文件路径异常，请检查本地目录。`)
const missing = () => httpError(404, msg`请先下载该词典。`)
const changed = () => httpError(409, msg`词典文件已变化，请重新预览。`)
const tooLarge = info => info.size <= 0 || info.size > maxIndexBytes

function buildIndex(file, source, installId) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./learning-dictionary-worker.mjs', import.meta.url), { workerData: { file, source, installId } })
    worker.once('error', reject)
    worker.once('exit', code => {
      if (code) reject(new Error('Dictionary indexing worker exited with code ' + code))
      else resolve()
    })
  })
}

async function digestFile(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

export function createLearningDictionaries({
  root, sendJson, readBody, legacyAssets = assets, prepareJapanese = buildJapaneseIndex, fetchPack = downloadDictionaryPack,
}) {
  root = path.resolve(root)
  const learning = path.join(root, 'learning')
  const directory = path.join(learning, 'dictionaries')
  const resources = new Map(specs.map(spec => [spec.id, {
    spec, file: path.join(directory, spec.legacy ?? spec.id + '.sqlite'),
  }]))
  let migration
  const confirmations = new Map()
  const mutating = new Set()

  async function inspectDirectory(create = false) {
    for (const folder of [root, learning, directory]) {
      let info = await fileStat(folder)
      if (!info && create && folder !== root) {
        await mkdir(folder).catch(error => { if (error.code !== 'EEXIST') throw error })
        info = await fileStat(folder)
      }
      if (!info) {
        if (create) throw unsafePath()
        return false
      }
      if (!info.isDirectory() || info.isSymbolicLink() || path.relative(folder, await realpath(folder))) throw unsafePath()
    }
    return true
  }

  async function inspectFile(file) {
    const info = await fileStat(file)
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || path.relative(file, await realpath(file)))) {
      throw unsafePath()
    }
    return info
  }

  async function inspect({ spec, file }, create = false) {
    if (!await inspectDirectory(create)) return null
    if (spec === english) {
      const sidecars = await Promise.all(['-journal', '-wal', '-shm'].map(suffix => fileStat(file + suffix)))
      if (sidecars.some(Boolean)) throw unsafePath()
    }
    return inspectFile(file)
  }

  async function migrateLegacy() {
    for (const spec of japaneseDictionaries) {
      const source = path.join(legacyAssets, spec.legacy)
      const old = await inspectFile(source)
      if (!old) continue
      const resource = resources.get(spec.id)
      const installed = await inspect(resource, true)
      if (await digestFile(source) !== spec.legacyHash || fingerprint(old) !== fingerprint(await inspectFile(source))) {
        throw unsafePath()
      }
      if (!installed) {
        if (await inspect(resource)) throw changed()
        await rename(source, resource.file)
      } else {
        if (await digestFile(resource.file) !== spec.legacyHash || fingerprint(installed) !== fingerprint(await inspect(resource))
            || fingerprint(old) !== fingerprint(await inspectFile(source))) throw changed()
        await unlink(source)
      }
    }
  }

  function migrate() {
    migration ??= migrateLegacy().catch(error => { migration = null; throw error })
    return migration
  }

  function describe({ spec, file }, info, isLegacy = false) {
    const { id, from, to, version, license, sourceUrl, legacyVersion, legacySourceUrl, archive, downloadBytes } = spec
    return {
      id, from, to, version: isLegacy ? legacyVersion : version, license,
      sourceUrl: isLegacy ? legacySourceUrl ?? sourceUrl : sourceUrl,
      downloadBytes: archive?.bytes ?? downloadBytes,
      installed: Boolean(info), path: info ? file : null, bytes: info?.size ?? 0,
      ...(info && { revision: fingerprint(info) }),
    }
  }

  async function describeInstalled(resource) {
    const info = await inspect(resource)
    const { spec } = resource
    if (!info || !spec.legacy || spec.legacyVersion === spec.version) return describe(resource, info)
    const signature = fingerprint(info)
    if (resource.edition?.signature !== signature) {
      const digest = await digestFile(resource.file).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (signature !== fingerprint(await inspect(resource))) return describe(resource, await inspect(resource))
      resource.edition = { signature, isLegacy: digest === spec.legacyHash }
    }
    return describe(resource, info, resource.edition.isLegacy)
  }

  async function withEnglishIndex(resource, action, info) {
    info ??= await inspect(resource)
    if (!info) throw missing()
    if (tooLarge(info)) throw unsafePath()
    const Database = await dictionaryDatabase()
    let db
    try {
      db = new Database(resource.file, { readOnly: true, defensive: true })
      const data = db.prepare('SELECT id, version, installation FROM resource LIMIT 1').get()
      if (data?.id !== english.id || data.version !== english.version || !/^[a-f0-9-]{36}$/.test(data.installation)) throw unsafePath()
      return action(db, { signature: fingerprint(info), installId: data.installation, info })
    } catch (error) {
      if (error.status) throw error
      throw unsafePath()
    } finally {
      db?.close()
    }
  }

  async function readIdentity(resource) {
    const info = await inspect(resource)
    if (!info) throw missing()
    if (tooLarge(info)) throw unsafePath()
    const signature = fingerprint(info)
    const installId = resource.spec === english
      ? await withEnglishIndex(resource, (_, identity) => identity.installId, info) : null
    const digest = await digestFile(resource.file)
    if (signature !== fingerprint(await inspect(resource))) throw changed()
    return { signature, digest, installId, info }
  }

  async function catalog() {
    return { dictionaries: await Promise.all([...resources.values()].map(describeInstalled)) }
  }

  async function exclusive(id, action) {
    if (mutating.has(id)) throw httpError(409, msg`词典正在处理，请稍后重试。`)
    mutating.add(id)
    try { return await action() }
    finally { mutating.delete(id) }
  }

  async function install(resource) {
    const { spec, file } = resource
    return exclusive(spec.id, async () => {
      const existing = await inspect(resource)
      if (existing) return spec === english
        ? withEnglishIndex(resource, (_, { info }) => describe(resource, info), existing) : describeInstalled(resource)
      const temporary = path.join(directory, spec.id + '.' + randomUUID() + '.tmp')
      let building = false
      try {
        const signal = AbortSignal.timeout(60000)
        if (spec === english) await dictionaryDatabase()
        const source = spec === english ? await downloadEnglishSource(signal)
          : await prepareJapanese(spec, await fetchPack(spec.archive, signal))
        if (await inspect(resource, true)) throw changed()
        building = true
        if (spec === english) await buildIndex(temporary, source, randomUUID())
        else await writeFile(temporary, source, { flag: 'wx' })
        const info = await inspectFile(temporary)
        if (!info || tooLarge(info)) throw unsafePath()
        if (await inspect(resource)) throw changed()
        // Publish the finished index in one rename while holding the mutation guard.
        await rename(temporary, file)
        building = false
      } catch (error) {
        if (error.status) throw error
        console.warn('[dictionary download]', error.message)
        throw httpError(502, msg`词典下载、校验或安装失败，可以重试。`)
      } finally {
        if (building) await unlink(temporary).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
      }
      confirmations.delete(spec.id)
      return describe(resource, await inspect(resource))
    })
  }

  async function preview(resource) {
    const id = resource.spec.id
    if (mutating.has(id)) throw httpError(409, msg`词典正在处理，请稍后重试。`)
    const current = await readIdentity(resource)
    const token = randomUUID()
    confirmations.set(id, { token, until: Date.now() + 5 * 60_000, ...current })
    return { token, path: resource.file, bytes: current.info.size }
  }

  async function uninstall(resource, token) {
    const { spec, file } = resource
    return exclusive(spec.id, async () => {
      const expected = confirmations.get(spec.id)
      if (!expected || expected.token !== token || Date.now() > expected.until) throw changed()
      confirmations.delete(spec.id)
      const current = await readIdentity(resource)
      if (expected.signature !== current.signature || expected.digest !== current.digest || expected.installId !== current.installId
          || current.signature !== fingerprint(await inspect(resource))) throw changed()
      await unlink(file)
      return describe(resource, null)
    })
  }

  async function readJapaneseIndex(resource, revision) {
    const info = await inspect(resource)
    if (!info) throw missing()
    if (tooLarge(info)) throw unsafePath()
    if (revision && fingerprint(info) !== revision) throw changed()
    const data = await readFile(resource.file).catch(error => {
      if (error.code === 'ENOENT') throw missing()
      throw error
    })
    if (fingerprint(await inspect(resource)) !== fingerprint(info)) throw changed()
    return data
  }

  async function installedJapanese(enabled) {
    await migrate()
    const sources = []
    for (const { id } of japaneseDictionaries) {
      if (!enabled.includes(id)) continue
      const resource = resources.get(id)
      const revision = fingerprint(await inspect(resource))
      if (revision) sources.push({ id, revision, read: () => readJapaneseIndex(resource, revision) })
    }
    return sources
  }

  async function serveJapaneseIndex(resource, res) {
    const data = await readJapaneseIndex(resource)
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...(resource.file.endsWith('.gz') && { 'content-encoding': 'gzip' }),
    })
    res.end(data)
    return true
  }

  async function serveJapaneseVersions(res) {
    const revisions = await Promise.all(japaneseDictionaries.map(async ({ id }) => [
      id, fingerprint(await inspect(resources.get(id))),
    ]))
    sendJson(res, 200, { revisions: Object.fromEntries(revisions) })
    return true
  }

  async function dictionariesRoute(req, res, url) {
    const { method } = req
    const pathname = url.pathname
    if (method === 'GET' && pathname.startsWith('/learning/assets/')) {
      const resource = [...resources.values()].find(({ spec }) => spec.legacy && pathname === '/learning/assets/' + spec.legacy)
      if (!resource) return false
      await migrate()
      return serveJapaneseIndex(resource, res)
    }
    if (pathname !== base && !pathname.startsWith(base + '/')) return false
    await migrate()
    if (method === 'GET' && pathname === base) {
      sendJson(res, 200, await catalog())
      return true
    }
    if (method === 'GET' && pathname === base + '/japanese-versions') return serveJapaneseVersions(res)
    const [id, ...action] = pathname.slice(base.length + 1).split('/')
    const resource = resources.get(id)
    if (!resource) return false
    const operation = action.join('/')
    let result
    if (method === 'GET' && operation === 'index' && resource.spec !== english) return serveJapaneseIndex(resource, res)
    if (method === 'GET' && operation === 'lookup' && resource.spec === english) {
      const query = url.searchParams.get('q')?.trim()
      if (!query || query.length > 100) throw httpError(400, msg`请输入 100 字符以内的查询词。`)
      result = { entries: await withEnglishIndex(resource, db => lookupEnglish(db, query)) }
    } else if (method === 'POST' && operation === 'install') result = await install(resource)
    else if (method === 'POST' && operation === 'uninstall/preview') result = await preview(resource)
    else if (method === 'DELETE' && pathname === base + '/' + id) result = await uninstall(resource, (await readBody(req, 1024))?.token)
    else return false
    if (!res.destroyed) sendJson(res, 200, result)
    return true
  }
  return Object.assign(dictionariesRoute, { installedJapanese })
}
