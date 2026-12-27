import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { cleanLocalEmbedding, createLocks, DEFAULT_LOCAL_EMBEDDING, httpError, localEmbeddingUrl } from './store.mjs'
import { msg } from './i18n.mjs'
import { locateQuotedScenes } from './original-scenes.mjs'
import { recallQuotedSections } from './original-scene-recall.mjs'

const CACHE = 'semantic-qwen3-embedding-0.6b-v1.sqlite'
const CHUNK_SIZE = 780
const OVERLAP = 110
const BATCH_SIZE = 32
const MAX_QUERY = 300
const QUERY_INSTRUCTION = 'Given a plot description or question, retrieve the passage from a novel that depicts the described event or answers the question.'
const CHINESE_QUERY_INSTRUCTION = '给出一段剧情描述，请找出中文小说中最符合该描述的原文片段，优先匹配具体动作、人物和情节。'

const digest = value => createHash('sha256').update(value).digest('hex')
const notFound = () => httpError(404, msg`找不到这份原作`)
const noIndex = () => httpError(409, msg`这本原作还没有建立语义索引。`)

const errors = {
  unsupported: () => httpError(501, msg`当前 Node.js 版本无法使用原作语义索引。`),
  offline: () => httpError(503, msg`无法连接本机 Ollama，请确认 Ollama 正在运行。`),
  missingModel: () => httpError(503, msg`本机 Ollama 没有安装所选的向量模型。`),
  inference: () => httpError(502, msg`本机 Ollama 生成语义索引失败，请重试。`),
  storage: () => httpError(500, msg`原作语义索引暂时无法读取，请重试。`),
  staleModel: () => httpError(409, msg`本机 Ollama 的语义模型已更新，请重新建立索引。`),
}

const semanticError = kind => Object.assign(errors[kind](), { semanticKind: kind })

async function ollama(url, endpoint, options, signal, timeout) {
  let response
  try {
    const deadline = AbortSignal.timeout(timeout)
    response = await fetch(url + endpoint, {
      ...options,
      signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      redirect: 'error',
    })
  } catch (error) {
    signal?.throwIfAborted()
    throw error.name === 'TimeoutError' ? semanticError('inference') : semanticError('offline')
  }
  if (endpoint === '/api/embed' && response.status === 404) throw semanticError('missingModel')
  if (!response.ok) throw semanticError('inference')
  try {
    return await response.json()
  } catch {
    signal?.throwIfAborted()
    throw semanticError('inference')
  }
}

async function ollamaModels(url, signal) {
  const body = await ollama(url, '/api/tags', {}, signal, 8000)
  if (!Array.isArray(body?.models)) throw semanticError('inference')
  return body.models.flatMap(item => {
    const name = item?.name || item?.model
    return typeof name === 'string' && name && !item.remote_host && !item.remote_model && !/[-:]cloud$/i.test(name)
      ? [{ name, digest: item.digest }] : []
  })
}

async function ollamaModelIdentity(signal, { url, model: selected }) {
  const name = selected.split('/').at(-1).includes(':') ? selected : selected + ':latest'
  const model = (await ollamaModels(url, signal)).find(item => item.name === selected || item.name === name)
  if (!model) throw semanticError('missingModel')
  if (typeof model.digest !== 'string' || !model.digest) throw semanticError('inference')
  return model.digest
}

async function ollamaEmbed(input, signal, { url, model }) {
  const body = await ollama(url, '/api/embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input, truncate: false, keep_alive: '5m' }),
  }, signal, 180_000)
  return body?.embeddings
}

export async function listLocalEmbeddingModels(value) {
  const models = await ollamaModels(localEmbeddingUrl(value?.url))
  return { models: [...new Set(models.map(model => model.name))].sort() }
}

export async function testLocalEmbedding(value) {
  const config = cleanLocalEmbedding(value)
  await ollamaModelIdentity(undefined, config)
  const [sample] = asBatch(await ollamaEmbed(['本地向量模型测试'], undefined, config), 1)
  return { model: config.model, dimensions: sample.length }
}

let sqlite
async function databaseClass() {
  sqlite ??= import('node:sqlite').catch(() => null)
  const module = await sqlite
  if (typeof module?.DatabaseSync !== 'function') throw semanticError('unsupported')
  return module.DatabaseSync
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') throw notFound()
    throw semanticError('storage')
  }
}

function wholeCharacterStart(text, offset) {
  const code = text.charCodeAt(offset)
  return code >= 0xdc00 && code <= 0xdfff ? offset - 1 : offset
}

function chunkEnd(text, start, end) {
  const limit = Math.min(start + CHUNK_SIZE, end)
  if (limit === end) return end
  const floor = start + Math.floor(CHUNK_SIZE * 0.74)
  const lineBreak = text.lastIndexOf('\n', limit - 1)
  if (lineBreak >= floor) return lineBreak + 1
  for (let at = limit - 1; at >= floor; at--) {
    if ('。！？.!?'.includes(text[at])) return at + 1
  }
  return wholeCharacterStart(text, limit)
}

function chunksOf(book, text) {
  const chunks = []
  for (const section of book.sections) {
    const { id, index, start, end } = section
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > text.length || start >= end) {
      throw semanticError('storage')
    }
    for (let at = start; at < end;) {
      const stop = chunkEnd(text, at, end)
      if (text.slice(at, stop).trim()) chunks.push({ id, index, start: at, end: stop })
      if (stop === end) break
      at = wholeCharacterStart(text, stop - OVERLAP)
    }
  }
  return chunks
}

function asVector(values, dimensions) {
  if (!Array.isArray(values) || !values.length || values.length > 16_384
      || values.length !== dimensions || !values.every(Number.isFinite)) {
    throw semanticError('inference')
  }
  let norm = 0
  for (const value of values) norm += value * value
  if (!Number.isFinite(norm) || norm <= 0) throw semanticError('inference')
  const length = Math.sqrt(norm)
  return Float32Array.from(values, value => value / length)
}

function asBatch(result, count, dimensions = result?.[0]?.length) {
  if (!Array.isArray(result) || result.length !== count) throw semanticError('inference')
  return result.map(values => asVector(values, dimensions))
}

function similarity(query, bytes) {
  if (bytes.byteLength !== query.length * 4) throw semanticError('storage')
  const vector = bytes.byteOffset % 4 === 0
    ? new Float32Array(bytes.buffer, bytes.byteOffset, query.length)
    : new Float32Array(Uint8Array.from(bytes).buffer)
  let score = 0
  for (let j = 0; j < query.length; j++) score += query[j] * vector[j]
  return score
}

function queryBigrams(query) {
  const terms = new Set()
  for (const [run] of query.toLowerCase().matchAll(/[a-z0-9\u3400-\u9fff]+/g)) {
    for (let i = 1; i < run.length; i++) terms.add(run.slice(i - 1, i + 1))
  }
  return [...terms]
}

function countBigrams(text) {
  let total = 0
  for (const [run] of text.matchAll(/[a-z0-9\u3400-\u9fff]+/g)) total += run.length - 1
  return total
}

function countTerm(text, term) {
  let frequency = 0
  for (let at = text.indexOf(term); at !== -1; at = text.indexOf(term, at + 1)) frequency++
  return frequency
}

function lexicalRanks(docs, terms, lengths, average) {
  const termDocumentCounts = new Uint32Array(terms.length)
  const frequencies = docs.map(doc => Uint32Array.from(terms, (term, index) => {
    const count = countTerm(doc, term)
    if (count) termDocumentCounts[index]++
    return count
  }))
  const weights = Array.from(termDocumentCounts, count =>
    Math.log(1 + (docs.length - count + .5) / (count + .5)))
  const positives = []
  for (let index = 0; index < docs.length; index++) {
    // BM25 k1=1.2 and b=.75, over title and body of each section.
    const lengthPenalty = 1.2 * (.25 + .75 * lengths[index] / average)
    let score = 0
    frequencies[index].forEach((count, termIndex) => {
      if (count) score += weights[termIndex] * count * 2.2 / (count + lengthPenalty)
    })
    if (score) positives.push({ index, score })
  }
  positives.sort((a, b) => b.score - a.score || a.index - b.index)
  return {
    ranks: new Map(positives.map(({ index }, rank) => [index, rank + 1])),
    termWeights: terms.map((term, index) => [term, weights[index]]),
  }
}

function openDatabase(Database, file, readOnly) {
  let db
  try {
    db = new Database(file, { readOnly })
    db.exec('PRAGMA busy_timeout = 3000')
    return db
  } catch {
    db?.close()
    throw semanticError('storage')
  }
}

function withDatabase(Database, file, readOnly, run) {
  const db = openDatabase(Database, file, readOnly)
  try {
    return run(db)
  } catch (error) {
    if (error.semanticKind) throw error
    throw semanticError('storage')
  } finally {
    db.close()
  }
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function metaOf(db) {
  return db.prepare('SELECT layout, model, total FROM metadata WHERE id = 1').get()
}

function completedOf(db) {
  return db.prepare('SELECT count(*) AS count FROM vectors').get().count
}

function configure(db, layout, model, total) {
  return transaction(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS metadata (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        layout TEXT NOT NULL,
        model TEXT NOT NULL,
        total INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS vectors (
        seq INTEGER PRIMARY KEY,
        section_index INTEGER NOT NULL,
        start INTEGER NOT NULL,
        end INTEGER NOT NULL,
        vector BLOB NOT NULL
      );
    `)
    const meta = metaOf(db)
    if (meta?.layout === layout && meta.model === model && meta.total === total) return completedOf(db)
    db.exec('DELETE FROM vectors')
    db.prepare('INSERT OR REPLACE INTO metadata (id, layout, model, total) VALUES (1, ?, ?, ?)').run(layout, model, total)
    return 0
  })
}

function saveBatch(db, batch, vectors, offset) {
  const insert = db.prepare('INSERT INTO vectors (seq, section_index, start, end, vector) VALUES (?, ?, ?, ?, ?)')
  transaction(db, () => {
    for (let i = 0; i < batch.length; i++) {
      const row = batch[i]
      insert.run(offset + i, row.index, row.start, row.end, Buffer.from(vectors[i].buffer))
    }
  })
}

/**
 * Book discovery embeds only existing original-book text on the loopback Ollama
 * service. The event/snapshot path remains independent of the whole-book index.
 */
export function createOriginalSemantic(root, {
  getConfig = () => DEFAULT_LOCAL_EMBEDDING, embed = ollamaEmbed, modelIdentity = ollamaModelIdentity,
} = {}) {
  const booksDir = path.join(root, 'original-books')
  const jobs = new Map()
  const failures = new Map()
  const locked = createLocks()
  let recent
  let lexicalLengths

  async function readBook(id) {
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) throw notFound()
    const dir = path.join(booksDir, id)
    const book = await readJson(path.join(dir, 'index.json'))
    if (book?.id !== id || !Array.isArray(book.sections)) throw notFound()
    const layout = digest(JSON.stringify([id, book.sections.map(({ id, index, start, end }) => [id, index, start, end])]))
    const config = cleanLocalEmbedding(await getConfig())
    const key = digest(JSON.stringify([config.url, config.model])).slice(0, 24)
    const cache = config.url === DEFAULT_LOCAL_EMBEDDING.url && config.model === DEFAULT_LOCAL_EMBEDDING.model
      ? CACHE : `semantic-${key}-v1.sqlite`
    return { book, layout, config, sourceFile: path.join(dir, 'source.json'), databaseFile: path.join(dir, cache) }
  }

  async function sourceOf(info) {
    const { sourceFile, book } = info
    const { size, mtimeMs } = await stat(sourceFile)
    if (recent?.file === sourceFile && recent.size === size && recent.mtimeMs === mtimeMs) return recent.text
    const source = await readJson(sourceFile)
    if (typeof source?.text !== 'string' || digest(source.text).slice(0, 32) !== book.id) throw semanticError('storage')
    recent = { file: sourceFile, size, mtimeMs, text: source.text }
    return source.text
  }

  async function indexStats(info) {
    try {
      await stat(info.databaseFile)
    } catch (error) {
      if (error.code === 'ENOENT') return { state: 'idle', completed: 0, total: 0 }
      throw semanticError('storage')
    }
    const Database = await databaseClass()
    return withDatabase(Database, info.databaseFile, true, db => {
      // SQLite can leave an empty file if the process stops before the schema transaction.
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'metadata'").get()) {
        return { state: 'idle', completed: 0, total: 0 }
      }
      const meta = metaOf(db)
      if (meta?.layout !== info.layout) return { state: 'idle', completed: 0, total: 0 }
      const completed = completedOf(db)
      if (completed > meta.total) throw semanticError('storage')
      return { state: completed === meta.total ? 'ready' : 'paused', completed, total: meta.total }
    })
  }

  function rankSections(info, source, query, best) {
    const ranked = info.book.sections
      .map((section, position) => ({ section, position }))
      .filter(({ section }) => best.has(section.index))
      .sort((a, b) => best.get(b.section.index).score - best.get(a.section.index).score || a.position - b.position)
    const terms = queryBigrams(query)
    if (!terms.length || !ranked.length) {
      return { sections: ranked.map(({ section }) => section), termWeights: [], lexicalRanks: new Map() }
    }
    const docs = info.book.sections.map(({ title, start, end }) => (title + '\n' + source.slice(start, end)).toLowerCase())
    if (lexicalLengths?.layout !== info.layout) {
      const lengths = docs.map(countBigrams)
      const average = lengths.reduce((sum, size) => sum + size, 0) / lengths.length || 1
      lexicalLengths = { layout: info.layout, lengths, average }
    }
    const { ranks, termWeights } = lexicalRanks(docs, terms, lexicalLengths.lengths, lexicalLengths.average)
    const scores = ranked.map(({ section, position }, rank) => {
      const lexicalRank = ranks.get(position)
      // Weighted reciprocal-rank fusion compares the orders of two dissimilar scales.
      const score = .55 / (13 + rank) + (lexicalRank ? .45 / (12 + lexicalRank) : 0)
      return { section, position, score }
    })
    scores.sort((a, b) => b.score - a.score || a.position - b.position)
    return { sections: scores.map(({ section }) => section), termWeights, lexicalRanks: ranks }
  }

  function view(value) {
    const { state, completed, total, errorKind, model } = value
    return { state, completed, total, model, ...(errorKind ? { error: semanticError(errorKind).message } : {}) }
  }

  async function status(id) {
    const running = jobs.get(id)
    if (running) return view(running)
    const info = await readBook(id)
    return view({ model: info.config.model, ...(failures.get(info.databaseFile) ?? await indexStats(info)) })
  }

  async function build(info, job) {
    const { signal } = job.controller
    const { config } = info
    let db
    try {
      const Database = await databaseClass()
      const source = await sourceOf(info)
      const chunks = chunksOf(info.book, source)
      job.total = chunks.length
      const identity = await modelIdentity(signal, config)
      signal.throwIfAborted()
      db = openDatabase(Database, info.databaseFile, false)
      job.completed = configure(db, info.layout, identity, chunks.length)
      const first = db.prepare('SELECT length(vector) AS bytes FROM vectors ORDER BY seq LIMIT 1').get()
      let dimensions = first ? first.bytes / 4 : undefined
      while (job.completed < chunks.length) {
        const batch = chunks.slice(job.completed, job.completed + BATCH_SIZE)
        const result = await embed(batch.map(row => source.slice(row.start, row.end).trim()), signal, config)
        signal.throwIfAborted()
        const vectors = asBatch(result, batch.length, dimensions)
        dimensions = vectors[0].length
        saveBatch(db, batch, vectors, job.completed)
        job.completed += batch.length
      }
      if (await modelIdentity(signal, config) !== identity) throw semanticError('staleModel')
      job.state = 'ready'
    } catch (error) {
      job.state = signal.aborted ? 'paused' : 'error'
      if (job.state === 'error') {
        job.errorKind = error.semanticKind ?? 'storage'
        failures.set(info.databaseFile, job)
      }
    } finally {
      db?.close()
      jobs.delete(info.book.id)
    }
  }

  const service = {
    status,
    start(id) {
      return locked(id, async () => {
        const running = jobs.get(id)
        if (running) return view(running)
        const info = await readBook(id)
        const job = { state: 'running', completed: 0, total: 0, model: info.config.model,
          databaseFile: info.databaseFile, controller: new AbortController() }
        jobs.set(id, job)
        failures.delete(info.databaseFile)
        job.done = build(info, job)
        return view(job)
      })
    },
    stop(id) {
      return locked(id, async () => {
        const job = jobs.get(id)
        if (!job) return status(id)
        job.controller.abort()
        await job.done
        return view(job)
      })
    },
    locate(id, options, ask) {
      return service.search(id, options, ask)
    },
    async search(id, { query = '', limit = 12 } = {}, ask) {
      const phrase = typeof query === 'string' ? query.trim().slice(0, MAX_QUERY) : ''
      if (!phrase) throw httpError(400, msg`请输入想找的剧情。`)
      const max = Math.max(1, Math.min(40, Number.parseInt(limit, 10) || 12))
      const quoted = typeof ask === 'function'
      const info = await readBook(id)
      const running = jobs.get(id)
      const latest = running?.databaseFile === info.databaseFile
        ? running : failures.get(info.databaseFile) ?? await indexStats(info)
      if (latest.state !== 'ready') throw noIndex()
      const Database = await databaseClass()
      const identity = await modelIdentity(undefined, info.config)
      const isCurrent = withDatabase(Database, info.databaseFile, true, db => metaOf(db)?.model === identity)
      if (!isCurrent) {
        failures.set(info.databaseFile, { ...latest, state: 'error', errorKind: 'staleModel' })
        throw semanticError('staleModel')
      }
      const instruction = /[\u3400-\u9fff]/.test(phrase) ? CHINESE_QUERY_INSTRUCTION : QUERY_INSTRUCTION
      const queryInput = /(?:^|\/)qwen3-embedding(?=:|$)/i.test(info.config.model)
        ? 'Instruct: ' + instruction + '\nQuery: ' + phrase : phrase
      const [queryVector] = asBatch(await embed([queryInput], undefined, info.config), 1)
      const source = await sourceOf(info)
      const best = withDatabase(Database, info.databaseFile, true, db => {
        const meta = metaOf(db)
        if (meta?.model !== identity || meta.layout !== info.layout || completedOf(db) !== meta.total) return null
        const matches = new Map()
        for (const row of db.prepare('SELECT section_index, start, end, vector FROM vectors ORDER BY seq').iterate()) {
          const score = similarity(queryVector, row.vector)
          const hit = { start: row.start, end: row.end, score }
          const previous = matches.get(row.section_index)
          const chunks = previous?.chunks ?? []
          if (quoted) chunks.push(hit)
          if (!previous || score > previous.score) matches.set(row.section_index, { ...hit, chunks })
        }
        return matches
      })
      if (!best) throw noIndex()
      const { sections: ranked, termWeights, lexicalRanks } = rankSections(info, source, phrase, best)
      const shortlist = ranked.slice(0, max)
      let quotedSections
      let quotedMatches
      let sceneState
      if (quoted) {
        try {
          quotedSections = recallQuotedSections({ sections: info.book.sections, ranked, best, source, termWeights, lexicalRanks })
          const located = await locateQuotedScenes(source, quotedSections, best, termWeights, phrase, ask)
          quotedMatches = located.scenes
          sceneState = located.sceneState
        } catch {
          sceneState = 'unavailable'
        }
      }
      const order = quotedMatches?.size
        ? [...quotedMatches.keys()].map(id => quotedSections.find(section => section.id === id))
          .concat(shortlist.filter(section => !quotedMatches.has(section.id)))
        : shortlist
      const sections = order.slice(0, max)
        .map(section => {
          const { start, end, score } = best.get(section.index)
          const scene = quotedMatches?.get(section.id)
          return {
            ...section,
            hitStart: start, hitEnd: end,
            score: Number(score.toFixed(5)),
            excerpt: source.slice(start, end).trim(),
            ...(scene ? { scene } : {}),
          }
        })
      return {
        book: { id: info.book.id, name: info.book.name, chars: info.book.chars, sectionCount: info.book.sections.length },
        sections, total: best.size, offset: 0, ...(sceneState ? { sceneState } : {}),
      }
    },
  }
  return service
}
