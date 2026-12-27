import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { createLocks, writeJson } from '../store.mjs'

const sources = new Set(['vertex', 'elevenlabs', 'deepgram', 'qianwenPayg', 'qianwenPlan'])
const maxFileBytes = 64 * 1024 * 1024
const maxMemoryBytes = 24 * 1024 * 1024
const memory = new Map()
let memoryBytes = 0
const locked = createLocks()

function fileFor(directory, source, identity) {
  if (!sources.has(source) || typeof identity !== 'string' || !identity.trim()) throw new Error('音色目录的渠道或账号标识无效。')
  const hash = createHash('sha256').update(source).update('\0').update(identity).digest('hex')
  return path.join(directory, hash + '.json')
}

function isCatalog(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (value.voices !== undefined || value.models !== undefined) &&
    (value.voices === undefined || (Array.isArray(value.voices) && value.voices.length <= 100000)) &&
    (value.models === undefined || (Array.isArray(value.models) && value.models.length <= 10000))
}

function forget(file) {
  memoryBytes -= memory.get(file)?.bytes || 0
  memory.delete(file)
}

function remember(file, entry) {
  forget(file)
  if (entry.bytes > maxMemoryBytes) return
  memory.set(file, entry)
  memoryBytes += entry.bytes
  while (memory.size > 12 || memoryBytes > maxMemoryBytes) forget(memory.keys().next().value)
}

async function readFileCatalog(file) {
  let info, text
  try {
    info = await stat(file, { bigint: true })
    if (!info.isFile() || info.size > BigInt(maxFileBytes)) return null
    const version = `${info.ino}:${info.mtimeNs}:${info.ctimeNs}:${info.size}`
    const hit = memory.get(file)
    if (hit?.version === version) {
      remember(file, hit)
      return JSON.parse(hit.text)
    }
    text = await readFile(file, 'utf8')
    let data
    try { data = JSON.parse(text) } catch { return null }
    if (!isCatalog(data)) return null
    remember(file, { version, text, bytes: Buffer.byteLength(text) })
    return data
  } catch (error) {
    if (error.code === 'ENOENT') { forget(file); return null }
    throw new Error('无法读取音色目录缓存。')
  }
}

/** Official, completed account catalogues only. Missing sections have not yet been synced. */
export function createAccountCatalogCache(root) {
  const directory = path.resolve(root, 'voice-catalog-cache')
  return {
    async read(source, identity) {
      const file = fileFor(directory, source, identity)
      return locked(file, () => readFileCatalog(file))
    },
    async write(source, identity, update) {
      const file = fileFor(directory, source, identity)
      if (!isCatalog(update)) throw new Error('音色目录数据不完整或超出上限。')
      return locked(file, async () => {
        const saved = await readFileCatalog(file) || {}
        const voices = update.voices ?? saved.voices
        const models = update.models ?? saved.models
        const next = { ...(voices !== undefined ? { voices } : {}), ...(models !== undefined ? { models } : {}) }
        let encoded
        try { encoded = JSON.stringify(next, null, 1) } catch { throw new Error('音色目录数据无法保存。') }
        if (Buffer.byteLength(encoded) > maxFileBytes) throw new Error('音色目录超出缓存上限。')
        // Neither the raw account identity nor caller-only fields (region/key/provider config) belong on disk.
        if (encoded.includes(JSON.stringify(identity).slice(1, -1))) throw new Error('音色目录包含账号标识，未写入。')
        const snapshot = JSON.parse(encoded)
        try { await writeJson(file, snapshot) } catch { throw new Error('无法写入音色目录缓存。') }
        forget(file)
        return snapshot
      })
    },
  }
}
