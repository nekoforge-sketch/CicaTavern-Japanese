import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { open, mkdir, readFile, unlink } from 'node:fs/promises'
import { createLocks, httpError, readJsonFile, writeJson } from './store.mjs'
import { msg } from './i18n.mjs'
import { GRAPH_CONTRACT_VERSION } from './original-graph.mjs'

// All managers in a process share ownership, including concurrent HTTP requests.
const locked = createLocks()
const active = new Map()
const validBook = /^[0-9a-f]{32}$/
const done = row => row.status === 'verified' || row.status === 'empty'
const stamp = () => new Date().toISOString()
const reviewCount = record => Object.values(record?.rejected ?? {}).reduce((sum, count) => sum + (Number.isSafeInteger(count) && count > 0 ? count : 0), 0)
const realCalls = calls => calls.filter(call => call.status !== 'cancelled_before_dispatch')
const clone = value => structuredClone(value)
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const codeError = (status, message, code) => httpError(status, message, { code })
const cancelled = () => codeError(409, msg`构建已暂停；未提交的结果会在继续时重新分析。`, 'BUILD_PAUSED')

function positive(value, fallback, max) {
  if (value === undefined || value === null || value === '') return fallback
  const result = Number(value)
  if (!Number.isSafeInteger(result) || result < 1 || result > max) throw codeError(400, msg`构建范围或批次上限无效。`, 'INVALID_BUILD_LIMIT')
  return result
}
function usageOf(reply) {
  const usage = reply?.usage
  const input = usage?.prompt ?? usage?.input_tokens ?? usage?.prompt_tokens ?? usage?.inputTokens ??
    (Number.isFinite(usage?.input) ? usage.input + (usage.cacheRead || 0) + (usage.cacheWrite || 0) : undefined)
  const output = usage?.output ?? usage?.output_tokens ?? usage?.completion_tokens ?? usage?.outputTokens
  const total = usage?.total ?? usage?.total_tokens ?? usage?.totalTokens
  const good = n => Number.isFinite(n) && n >= 0
  return {
    inputTokens: good(input) ? input : 0, outputTokens: good(output) ? output : 0,
    totalTokens: good(total) ? total : good(input) && good(output) ? input + output : 0,
    usageKnown: good(total) || good(input) && good(output),
  }
}
function classify(error) {
  const status = error?.providerStatus ?? error?.status
  const raw = String(error?.message ?? msg`构建失败`).slice(0, 600)
  let code = error?.code
  if (error?.quotaExhausted || status === 402 || /insufficient_quota|quota.exhaust|欠费|余额不足/i.test(raw)) code = 'QUOTA_EXHAUSTED'
  else if (status === 401 || status === 403) code = 'AUTHENTICATION_FAILED'
  else if (status === 429) code = 'RATE_LIMITED'
  else if (!code) code = status === 422 ? /引文|核对|事件/.test(raw) ? 'INVALID_EVIDENCE' : 'INVALID_STRUCTURE' : 'MODEL_ERROR'
  return { code, message: raw, ...(status ? { status } : {}) }
}
function isFatal(error) {
  return ['QUOTA_EXHAUSTED', 'AUTHENTICATION_FAILED', 'BATCH_CALL_LIMIT', 'BATCH_TOKEN_LIMIT', 'RATE_LIMITED'].includes(error.code)
}
function delay(ms, signal) {
  if (signal.aborted) return Promise.reject(cancelled())
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(cancelled()) }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}
function summarize(job, running = false) {
  const rows = job.sections
  const verified = rows.filter(row => row.status === 'verified').length
  const empty = rows.filter(row => row.status === 'empty').length
  const failed = rows.filter(row => row.status === 'failed').length
  const attempts = job.batches.flatMap(batch => batch.calls)
  const metrics = rows => { const calls = realCalls(rows); return ({
    attempts: calls.length,
    inputTokens: calls.reduce((sum, call) => sum + (call.inputTokens || 0), 0),
    outputTokens: calls.reduce((sum, call) => sum + (call.outputTokens || 0), 0),
    totalTokens: calls.reduce((sum, call) => sum + (call.totalTokens || 0), 0),
    unknownUsageCalls: calls.filter(call => !call.usageKnown).length,
    elapsedMs: calls.reduce((sum, call) => sum + (call.elapsedMs || 0), 0),
    retries: calls.filter(call => call.retry).length,
  }) }
  const reused = rows.filter(row => done(row) && row.origin === 'reused').length
  const generated = rows.filter(row => done(row) && row.origin === 'generated').length
  return {
    ...clone(job), inFlight: running,
    coverage: { total: rows.length, analyzed: verified + empty, verified, empty, failed,
      pending: rows.length - verified - empty - failed, reused, generated, reviewItems: rows.reduce((sum, row) => sum + (row.reviewCount || 0), 0),
      complete: verified + empty === rows.length },
    stats: { ...metrics(attempts), wallElapsedMs: job.batches.reduce((sum, batch) => sum + Math.max(0, Date.parse(batch.endedAt ?? stamp()) - Date.parse(batch.startedAt)), 0), reused, generated, cacheHits: job.batches.reduce((sum, batch) => sum + batch.reused, 0) },
    batches: job.batches.map(batch => ({ ...clone(batch), stats: { ...metrics(batch.calls), reused: batch.reused, generated: batch.generated } })),
  }
}

/** Persistent, sequential section builder. ask(request, {signal,model,channel}) must make one provider attempt. */
export function createOriginalBuild(root, books, graph, options = {}) {
  function keyOf(bookId) {
    if (typeof bookId !== 'string' || !validBook.test(bookId)) throw codeError(404, msg`找不到这份原作`, 'BOOK_NOT_FOUND')
    return path.join(path.resolve(root), 'original-books', bookId)
  }
  const fileOf = key => path.join(key, 'build-task.json')
  const leaseOf = key => path.join(key, 'build-task.lock')
  const save = job => writeJson(fileOf(keyOf(job.bookId)), job)
  const hook = async (name, context) => options.hooks?.[name]?.(context)

  async function liveLease(key) {
    try {
      const lease = JSON.parse(await readFile(leaseOf(key), 'utf8'))
      if (!Number.isSafeInteger(lease.pid)) return true // Never steal a malformed lock.
      try { process.kill(lease.pid, 0); return true }
      catch (error) { return error.code !== 'ESRCH' }
    } catch (error) {
      if (error.code === 'ENOENT') return false
      return true
    }
  }
  async function acquire(key) {
    await mkdir(key, { recursive: true })
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const handle = await open(leaseOf(key), 'wx')
        const token = randomUUID()
        await handle.writeFile(JSON.stringify({ pid: process.pid, token, startedAt: stamp() }))
        await handle.close()
        return async () => {
          const lease = await readJsonFile(leaseOf(key), null)
          if (lease?.token === token) await unlink(leaseOf(key)).catch(error => { if (error.code !== 'ENOENT') throw error })
        }
      } catch (error) {
        if (error.code !== 'EEXIST') throw error
        if (await liveLease(key)) throw codeError(409, msg`这份原作已有构建任务正在运行。`, 'BUILD_BUSY')
        await unlink(leaseOf(key)).catch(error => { if (error.code !== 'ENOENT') throw error })
      }
    }
    throw codeError(409, msg`无法取得原作构建写入锁。`, 'BUILD_BUSY')
  }
  async function load(bookId, reconcile = true) {
    const key = keyOf(bookId)
    if (active.has(key)) return active.get(key).job
    const { book, sections } = await books.indexSections(bookId)
    const sourceVersion = digest({ bookId, chars: book.chars, sections: sections.map(({ id, start, end }) => ({ id, start, end })) })
    let job = await readJsonFile(fileOf(key), null)
    let previousTaskId = null
    if (job && (job.sourceVersion !== sourceVersion || job.contractVersion !== GRAPH_CONTRACT_VERSION)) {
      if (await liveLease(key)) throw codeError(409, msg`原文或提取契约已变化，请为新版本创建独立构建任务。`, 'BUILD_VERSION_CHANGED')
      previousTaskId = job.id
      job = null
    }
    if (!job) job = {
      id: null, previousTaskId, bookId, bookName: book.name, sourceVersion, contractVersion: GRAPH_CONTRACT_VERSION,
      status: 'idle', model: '', channel: '', createdAt: null, updatedAt: stamp(),
      range: { from: 1, to: sections.length }, currentSection: null, stopReason: null,
      sections: sections.map(({ id, start, end, title }) => ({ id, start, end, title, status: 'pending', attempts: 0 })), batches: [],
    }
    const ownsElsewhere = await liveLease(key)
    if (reconcile && !ownsElsewhere) {
      for (const row of job.sections) {
        const cached = await graph.read(bookId, row.id, { coverage: false })
        if (cached.ready) {
          row.status = cached.graph.events.length ? 'verified' : 'empty'
          row.eventCount = cached.graph.events.length
          row.reviewCount = reviewCount(cached.record)
          row.origin = cached.record?.metadata?.jobId === job.id && !cached.record?.metadata?.reused ? 'generated' : 'reused'
          row.batchId = cached.record?.metadata?.batchId ?? null
          row.migrationSource = cached.record?.migrationSource ?? null
          delete row.error
          delete row.lastStopReason
        } else if (row.status === 'failed' && ['BATCH_CALL_LIMIT', 'BATCH_TOKEN_LIMIT'].includes(row.error?.code)) {
          row.status = 'pending'
          delete row.error
        } else if (done(row)) {
          row.status = 'pending'
          delete row.origin
          delete row.batchId
          delete row.migrationSource
          delete row.eventCount
          delete row.reviewCount
        }
      }
      if (job.status === 'running' || job.status === 'queued') {
        job.status = 'paused'
        job.stopReason = { code: 'PROCESS_INTERRUPTED', message: msg`服务已重启；已提交的分段已对账，可以继续构建。` }
        const interrupted = job.sections.find(row => row.id === job.currentSection && !done(row))
        const lastBatch = job.batches.at(-1)
        if (lastBatch) {
          lastBatch.stopReason = { ...job.stopReason, batchId: lastBatch.id, at: stamp() }
          lastBatch.endedAt = stamp()
          if (interrupted) interrupted.lastStopReason = clone(lastBatch.stopReason)
        }
        job.currentSection = null
        for (const batch of job.batches) for (const call of batch.calls) {
          if (call.status === 'started') call.status = 'interrupted'
        }
        await save(job)
      }
      // A terminal label is valid only while its selected range still reconciles.
      let terminalChanged = false
      if (['completed', 'completed_with_errors'].includes(job.status)) {
        const selected = job.sections.slice(job.range.from - 1, job.range.to)
        const pending = selected.some(row => !done(row) && row.status !== 'failed')
        const nextStatus = pending ? 'paused' : selected.some(row => row.status === 'failed') ? 'completed_with_errors' : 'completed'
        terminalChanged = nextStatus !== job.status
        job.status = nextStatus
        if (pending) job.stopReason = { code: 'CACHE_INVALIDATED', message: msg`已完成范围中的图谱缓存已失效，请继续构建缺失分段。` }
        else job.stopReason = null
      }
      // Reconstruct generated counters after a crash between graph commit and task save.
      for (const batch of job.batches) {
        batch.generated = job.sections.filter(row => row.origin === 'generated' && row.batchId === batch.id).length
      }
      if (terminalChanged) {
        job.updatedAt = stamp()
        await save(job)
      }
    }
    return job
  }
  async function persist(owner) {
    owner.job.updatedAt = stamp()
    await save(owner.job)
  }
  function check(owner) {
    if (owner.abort.signal.aborted) throw cancelled()
  }
  async function request(owner, row, request) {
    const { job, batch } = owner
    let retries = 0
    for (;;) {
      check(owner)
      if (realCalls(batch.calls).length >= batch.maxCalls) throw codeError(409, msg`已达到本批次调用次数上限，断点已保存。`, 'BATCH_CALL_LIMIT')
      const spent = batch.calls.reduce((sum, call) => sum + (call.usageKnown ? call.totalTokens : call.reservedTokens || 0), 0)
      // UTF-8 bytes conservatively bound input tokens; reserve the full output cap.
      const inputBound = Buffer.byteLength(JSON.stringify({ system: request.system, messages: request.messages }), 'utf8') + 128
      const outputCap = Math.min(request.maxTokens ?? 4096, batch.maxTokens - spent - inputBound)
      if (outputCap < 256) throw codeError(409, msg`已达到本批次用量上限，断点已保存。`, 'BATCH_TOKEN_LIMIT')
      const requestHash = digest({ system: request.system, messages: request.messages })
      const repeated = job.batches.some(previous => realCalls(previous.calls).some(call => call.sectionId === row.id && call.requestHash === requestHash))
      const call = { id: randomUUID(), requestHash, sectionId: row.id, startedAt: stamp(), status: 'started',
        retry: repeated, usageKnown: false, reservedTokens: inputBound + outputCap, inputTokens: 0, outputTokens: 0, totalTokens: 0 }
      row.attempts++
      batch.calls.push(call)
      await persist(owner) // The attempt exists before any source leaves the process.
      const before = Date.now()
      let dispatched = false
      try {
        check(owner)
        dispatched = true
        const reply = await owner.ask({ ...request, maxTokens: outputCap, singleAttempt: true, signal: owner.abort.signal },
          { signal: owner.abort.signal, model: job.model, channel: job.channel })
        await hook('afterModelResponse', { job, row, call, reply })
        Object.assign(call, usageOf(reply), { status: 'succeeded', elapsedMs: Date.now() - before, endedAt: stamp() })
        await persist(owner)
        await hook('afterResponsePersisted', { job, row, call, reply })
        check(owner)
        if (reply?.truncated || ['length', 'max_tokens', 'pause_turn'].includes(reply?.stopReason ?? reply?.stop_reason)) {
          throw codeError(422, msg`模型返回内容被截断，分段未提交，请重试。`, 'TRUNCATED_RESPONSE')
        }
        return reply
      } catch (error) {
        if (error?.simulateCrash) throw error
        if (!dispatched) {
          call.status = 'cancelled_before_dispatch'; call.usageKnown = true; call.reservedTokens = 0; row.attempts--
        }
        if (call.status === 'started') Object.assign(call, { status: owner.abort.signal.aborted ? 'cancelled' : 'failed',
          elapsedMs: Date.now() - before, endedAt: stamp(), error: classify(error) })
        await persist(owner)
        check(owner)
        const failure = classify(error)
        if (failure.code !== 'RATE_LIMITED' || retries >= (options.maxRateLimitRetries ?? 2)) throw Object.assign(error, { code: failure.code })
        retries++
        const retryMs = Math.max(0, Number.isFinite(error.retryAfterMs) ? error.retryAfterMs : Math.min(30_000, 1000 * 2 ** (retries - 1)))
        job.backoffUntil = new Date(Date.now() + retryMs).toISOString()
        await persist(owner)
        await delay(retryMs, owner.abort.signal)
        delete job.backoffUntil
      }
    }
  }
  async function run(owner) {
    const { job, batch } = owner
    try {
      for (let index = job.range.from - 1; index < job.range.to; index++) {
        const row = job.sections[index]
        if (owner.onlyFailed && !owner.onlyFailed.has(row.id)) continue
        check(owner)
        const cached = await graph.read(job.bookId, row.id, { coverage: false })
        check(owner)
        if (cached.ready) {
          // A valid older cache is migrated only after evidence validation in graph.read.
          if (cached.record?.migrationSource && !cached.record?.metadata?.jobId) {
            await graph.commit(job.bookId, row.id, cached.record, { jobId: job.id, batchId: batch.id,
              model: job.model, channel: job.channel, sourceVersion: job.sourceVersion, reused: true })
          }
          row.status = cached.graph.events.length ? 'verified' : 'empty'
          row.eventCount = cached.graph.events.length
          row.reviewCount = reviewCount(cached.record)
          row.origin = cached.record?.metadata?.jobId === job.id && !cached.record?.metadata?.reused ? 'generated' : 'reused'
          row.migrationSource = cached.record?.migrationSource ?? (cached.record?.contractVersion ? null : `graph-3-${row.id}.json`)
          delete row.error
          delete row.lastStopReason
          batch.reused++
          await persist(owner)
          continue
        }
        job.currentSection = row.id
        const previousFailure = row.status === 'failed' ? row.error : null
        row.status = 'pending'
        delete row.error
        delete row.lastStopReason
        let requestStep = 'extraction'
        let sectionRequests = 0
        await persist(owner)
        try {
          row.runs = (row.runs || 0) + 1
          const firstAttempt = batch.calls.length
          const prepared = await graph.prepare(job.bookId, row.id, value => {
            requestStep = sectionRequests++ ? 'supplemental' : 'extraction'
            return request(owner, row, value)
          })
          check(owner)
          await hook('beforeCommit', { job, row, prepared })
          check(owner)
          requestStep = 'commit'
          // Pause waits only for an already-started commit and its accounting, never for a model call.
          owner.committing = (async () => {
            const committed = await graph.commit(job.bookId, row.id, prepared, { jobId: job.id, batchId: batch.id, model: job.model,
              channel: job.channel, sourceVersion: job.sourceVersion, attemptIds: batch.calls.slice(firstAttempt).map(call => call.id), reused: false }, { signal: owner.abort.signal })
            await hook('afterCommit', { job, row, prepared })
            // The commit is the authority, even if pause arrived during its atomic rename.
            row.status = committed.graph.events.length ? 'verified' : 'empty'
            delete row.lastStopReason
            row.eventCount = committed.graph.events.length
            row.reviewCount = reviewCount(committed.record)
            row.origin = committed.record?.metadata?.jobId === job.id && !committed.record?.metadata?.reused ? 'generated' : 'reused'
            row.batchId = committed.record?.metadata?.batchId ?? null
            if (row.batchId === batch.id) batch.generated++
            else batch.reused++
            await persist(owner)
          })()
          try { await owner.committing } finally { owner.committing = null }
        } catch (error) {
          if (error?.simulateCrash) throw error
          if (error?.code === 'BUILD_PAUSED' || owner.abort.signal.aborted) throw cancelled()
          const failure = classify(error)
          row.lastStopReason = { ...failure, step: requestStep, batchId: batch.id, at: stamp() }
          batch.stopReason = clone(row.lastStopReason)
          const budgetStop = ['BATCH_CALL_LIMIT', 'BATCH_TOKEN_LIMIT'].includes(failure.code)
          row.status = budgetStop && !previousFailure ? 'pending' : 'failed'
          if (budgetStop && previousFailure) row.error = previousFailure
          else if (budgetStop) delete row.error
          else row.error = failure
          if (isFatal(failure)) {
            job.status = 'blocked'
            job.stopReason = clone(row.lastStopReason)
            await persist(owner)
            return
          }
          await persist(owner)
        }
      }
      check(owner)
      job.status = job.sections.slice(job.range.from - 1, job.range.to).some(row => row.status === 'failed') ? 'completed_with_errors' : 'completed'
      job.stopReason = null
    } catch (error) {
      job.status = 'paused'
      job.stopReason = error?.simulateCrash ? { code: 'PROCESS_INTERRUPTED', message: msg`构建中断，继续前将核对已提交分段。` }
        : error?.code === 'BUILD_PAUSED' ? { code: 'USER_PAUSED', message: msg`构建已暂停。` } : classify(error)
      batch.stopReason = { ...job.stopReason, batchId: batch.id, at: stamp() }
      const interrupted = job.sections.find(row => row.id === job.currentSection && !done(row))
      if (interrupted) interrupted.lastStopReason = clone(batch.stopReason)
      // Fault hooks emulate an exit before task-statistics persistence.
      if (error?.simulateCrash) return
    } finally {
      job.currentSection = null
      delete job.backoffUntil
      batch.endedAt = stamp()
      if (!job.stopReason || job.stopReason.code !== 'PROCESS_INTERRUPTED') await persist(owner)
      await owner.release()
      active.delete(keyOf(job.bookId))
    }
  }
  async function begin(bookId, input, ask, mode) {
    const key = keyOf(bookId)
    return locked(key, async () => {
      const existing = active.get(key)
      if (existing) {
        if (existing.abort.signal.aborted && mode !== 'start') throw codeError(409, msg`正在等待当前请求结束，请稍后继续。`, 'BUILD_STOPPING')
        return summarize(existing.job, true)
      }
      const job = await load(bookId)
      if (typeof ask !== 'function') throw codeError(400, msg`请选择构建使用的模型连接。`, 'BUILD_MODEL_REQUIRED')
      if (mode !== 'start' && !job.id) throw codeError(409, msg`请先创建全本构建任务。`, 'BUILD_NOT_STARTED')
      const from = mode === 'start' ? positive(input.from ?? input.range?.from, 1, job.sections.length) : job.range.from
      const to = mode === 'start' ? positive(input.to ?? input.range?.to, job.sections.length, job.sections.length) : job.range.to
      if (from > to) throw codeError(400, msg`起始分段不能大于结束分段。`, 'INVALID_BUILD_RANGE')
      const model = mode === 'start' ? input.model : job.model
      const channel = mode === 'start' ? input.channel : job.channel
      if (typeof model !== 'string' || !model.trim() || typeof channel !== 'string' || !channel.trim()) throw codeError(400, msg`构建模型和渠道不能为空。`, 'BUILD_MODEL_REQUIRED')
      const previous = job.batches.at(-1)
      const batch = { id: randomUUID(), model, channel, startedAt: stamp(),
        ...(input.purpose === 'follow' ? { purpose: 'follow', from, to } : {}),
        maxCalls: positive(input.maxCalls, previous?.maxCalls ?? 20, 100_000), maxTokens: positive(input.maxTokens, previous?.maxTokens ?? 200_000, 1_000_000_000),
        calls: [], reused: 0, generated: 0, stopReason: null }
      const release = await acquire(key)
      if (job.previousTaskId && !job.id) {
        try {
          const previous = await readJsonFile(fileOf(key), null)
          if (previous) await writeJson(path.join(key, 'build-task-history', digest(previous) + '.json'), previous)
        } catch (error) { await release(); throw error }
      }
      const onlyFailed = mode === 'retry' ? new Set(job.sections.filter(row => row.status === 'failed').map(row => row.id)) : null
      Object.assign(job, { id: job.id ?? randomUUID(), model, channel, range: { from, to }, status: 'running',
        createdAt: job.createdAt ?? stamp(), updatedAt: stamp(), stopReason: null })
      job.batches.push(batch)
      const owner = { job, batch, ask, abort: new AbortController(), release, onlyFailed }
      active.set(key, owner)
      try { await persist(owner) }
      catch (error) { active.delete(key); await release(); throw error }
      // Defer dispatch until the initiating response can return a stable task id.
      owner.promise = new Promise(resolve => setImmediate(resolve)).then(() => run(owner)).catch(async error => {
        job.status = 'blocked'; job.stopReason = classify(error)
        batch.stopReason = { ...job.stopReason, batchId: batch.id, at: stamp() }
        batch.endedAt = stamp()
        await save(job).catch(() => {})
        active.delete(key); await release().catch(() => {})
      })
      return summarize(job, true)
    })
  }
  return {
    async read(bookId) {
      const key = keyOf(bookId)
      return locked(key, async () => summarize(await load(bookId), active.has(key) || await liveLease(key)))
    },
    start: (bookId, input, ask) => begin(bookId, input ?? {}, ask, 'start'),
    resume: (bookId, ask, input = {}) => begin(bookId, input, ask, 'resume'),
    retry: (bookId, ask, input = {}) => begin(bookId, input, ask, 'retry'),
    async pause(bookId) {
      const key = keyOf(bookId)
      const owner = active.get(key)
      if (owner) {
        owner.abort.abort()
        await owner.committing?.catch(() => {})
      }
      return locked(key, async () => {
        if (!owner && await liveLease(key)) throw codeError(409, msg`构建由另一服务进程执行，请在启动它的入口暂停。`, 'BUILD_BUSY')
        const job = owner?.job ?? await load(bookId)
        if (job.id) {
          job.status = 'paused'
          job.stopReason = { code: 'USER_PAUSED', message: msg`构建已暂停。` }
          if (owner) {
            owner.batch.stopReason = { ...job.stopReason, batchId: owner.batch.id, at: stamp() }
            const pausedRow = job.sections.find(row => row.id === job.currentSection && !done(row))
            if (pausedRow) pausedRow.lastStopReason = clone(owner.batch.stopReason)
          }
          job.updatedAt = stamp()
          await save(job)
        }
        return summarize(job, Boolean(owner))
      })
    },
    async wait(bookId) { await active.get(keyOf(bookId))?.promise; return this.read(bookId) },
  }
}
