import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createLocks, httpError, readJsonFile, writeJson } from './store.mjs'
import { originalCanonSnapshot } from './original-play.mjs'
import { msg } from './i18n.mjs'

const locks = createLocks()
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fold = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s，。！？、；：,.!?;:'"“”‘’（）()「」『』\-]/g, '')
const clone = value => structuredClone(value)
const idPattern = /^[a-f0-9]{32}$/
const namesOf = person => [...new Set([person.name, ...(person.aliases ?? []).map(row => row.name)])].filter(Boolean)
function parseQuery(query, people) {
  const capture = /(?:我(?:想|要|希望)?(?:要)?(?:扮演|饰演|成为|当)|我是|扮演|饰演)\s*([^，,。；;\n]{1,60})/i.exec(query)
  let role = capture?.[1]?.split(/(?:在|从|于|进入|来到|开始|参加)/)[0].trim() ?? ''
  const custom = /^(?:原创|自创|自定义)(?:的)?(?:角色|人物)?\s*/.test(role)
  role = role.replace(/^(?:原创|自创|自定义)(?:的)?(?:角色|人物)?\s*/, '').trim().slice(0, 40)
  const matches = role && !custom ? people.filter(person => namesOf(person).includes(role)) : []
  const before = /之前|以前|前夕|发生前|送达前|开场前|前(?=[，,。；;\s]|开局|开始|进入|$)|\bbefore\b/i.test(query)
  const after = /之后|以后|发生后|送达后|结束后|后(?=[，,。；;\s]|开局|开始|进入|$)|\bafter\b/i.test(query)
  const side = before === after ? null : before ? 'before' : 'after'
  let action = query
  if (capture && role) action = action.replace(capture[0].slice(0, capture[0].indexOf(role) + role.length), '')
  action = action.replace(/之前|之后|以前|以后|前夕|发生前|发生后|我想|我要|请让我|开局|开始|扮演|角色|自创|原创|\bbefore\b|\bafter\b/gi, '')
  return { side, roleAmbiguous: matches.length > 1, action,
    player: matches.length ? { kind: 'canon', personId: matches.length === 1 ? matches[0].id : '', name: role }
      : { kind: 'custom', name: role || '旅人' }, roleMatches: matches.map(person => ({ id: person.id, name: person.name })) }
}
function termsOf(text) {
  const result = new Set()
  for (const word of String(text).toLowerCase().match(/[a-z0-9_]{2,}|[\u3400-\u9fff]+/g) ?? []) {
    if (/^[a-z0-9_]+$/.test(word)) result.add(word)
    else for (let i = 0; i < word.length - 1; i++) if (!/^(之前|之后|以前|以后|事件|一个|故事|时候)$/.test(word.slice(i, i + 2))) result.add(word.slice(i, i + 2))
  }
  return [...result]
}
const hits = (text, terms) => terms.reduce((count, term) => count + (fold(text).includes(term) ? 1 : 0), 0)

/** Local discovery and durable confirmation receipts. No external generation is used. */
export function createOriginalOpening(root, books, canon, semantic, { clock = () => Date.now() } = {}) {
  const fileOf = (bookId, previewId) => {
    if (!idPattern.test(String(bookId)) || !idPattern.test(String(previewId))) throw httpError(404, msg`找不到这次开局预览。`)
    return path.join(root, 'original-books', bookId, 'openings', previewId + '.json')
  }
  async function get(bookId, previewId) {
    const value = await readJsonFile(fileOf(bookId, previewId), null)
    if (!value || value.bookId !== bookId) throw httpError(404, msg`找不到这次开局预览。`)
    return value
  }
  async function current(bookId, versionId) {
    if (versionId) return canon.version(bookId, versionId)
    const draft = await canon.read(bookId)
    if (!draft.publishedVersionId) return null
    return canon.version(bookId, draft.publishedVersionId)
  }
  function selected(canonical, eventId) {
    const event = canonical.events.find(row => row.id === eventId || row.aliasEventIds?.includes(eventId))
    if (!event || event.reviewRequired) throw httpError(409, msg`这个事件尚未通过核对，请先处理图谱。`)
    return event
  }
  return {
    async locate(bookId, { query = '', limit = 5 } = {}) {
      const phrase = String(query).trim()
      if (!phrase || phrase.length > 500) throw httpError(400, msg`请用 1 至 500 字描述想扮演谁、从哪件事开始。`)
      const draft = await canon.read(bookId)
      const published = draft.publishedVersionId ? await canon.version(bookId, draft.publishedVersionId) : null
      const source = published ?? draft
      const index = await books.indexSections(bookId)
      const parsed = parseQuery(phrase, [])
      const terms = termsOf(parsed.action)
      const retrieval = { mode: 'event-and-text', localEmbeddingCalls: 0, externalCalls: 0 }
      let recalled = []
      if (semantic && (await semantic.status(bookId).catch(() => null))?.state === 'ready') {
        try {
          retrieval.localEmbeddingCalls++
          recalled = (await semantic.search(bookId, { query: parsed.action || phrase, limit: 20 })).sections
          retrieval.mode = 'local-vector-and-event'
        } catch (error) { retrieval.warning = String(error.message).slice(0, 200) }
      }
      const recallRank = new Map(recalled.map((row, rank) => [row.id, { rank, score: row.score }]))
      const eventRows = source.events.map((event, index) => {
        const exact = fold(event.title).length >= 2 && fold(phrase).includes(fold(event.title))
        const titleHits = hits(event.title, terms)
        const proofHits = hits(event.provenance?.map(row => row.quote).join(' ') ?? '', terms)
        const vector = recallRank.get(event.sectionId)
        const score = (exact ? 100 : 0) + titleHits * 8 + Math.min(proofHits, 8) + (vector && (titleHits || proofHits || vector.score > .68) ? 4 / (vector.rank + 1) : 0)
        return { event, index, score, exact }
      }).filter(row => row.score >= 3)
      eventRows.sort((a, b) => b.score - a.score || a.index - b.index)
      const covered = new Set(source.coverage.sectionIds)
      const uncovered = []
      // Vector recall is only a shortlist: a missed unbuilt section must still
      // produce a lexical source-gap handoff. Read source/index once for the scan.
      const sectionsToRead = await books.sectionTexts(bookId, index.sections.filter(section => !covered.has(section.id)).map(section => section.id))
      for (const section of sectionsToRead) {
        const text = section.text
        const score = hits(section.title, terms) * 8 + Math.min(hits(text, terms), 8)
        if (score >= 3) uncovered.push({ section, score })
      }
      uncovered.sort((a, b) => b.score - a.score)
      const max = Math.max(1, Math.min(8, Number(limit) || 5))
      const candidateRoles = event => {
        if (!published || event.reviewRequired) return {}
        const rolesBySide = {}, playerBySide = {}
        for (const side of ['before', 'after']) {
          const snapshot = originalCanonSnapshot(published, { eventId: event.id, side })
          const people = snapshot.characters.map(person => ({ ...person, aliases: (published.people.find(row => row.id === person.id)?.aliases ?? [])
            .filter(alias => (alias.from ?? alias.provenance?.[0]?.start ?? Infinity) <= snapshot.end) }))
          rolesBySide[side] = people.map(({ id, name }) => {
            const person = published.people.find(row => row.id === id)
            const first = person?.provenance?.filter(row => row.start <= snapshot.end).sort((a, b) => a.start - b.start)[0]
            const label = first ? msg`${name} · 首次提及：第 ${Number(first.sectionId.slice(1)) + 1} 段` : name
            return { id, name, label }
          })
          const { player, roleAmbiguous, roleMatches } = parseQuery(phrase, people)
          playerBySide[side] = { player, roleAmbiguous, roleMatches }
        }
        return { rolesBySide, playerBySide }
      }
      const candidates = eventRows.slice(0, max).map(({ event, index, score, exact }) => ({
        id: hash([source.versionId, event.id]).slice(0, 24), eventId: event.id, sectionId: event.sectionId,
        label: msg`第 ${Number(event.sectionId.slice(1)) + 1} 段 · 第 ${index + 1} 个事件`,
        side: parsed.side, available: Boolean(published && !event.reviewRequired), score, match: exact ? 'exact-event' : 'candidate',
        ...candidateRoles(event),
        ...(event.reviewRequired ? { reason: 'needs-review' } : {}),
      }))
      for (const { section, score } of uncovered.slice(0, 3)) candidates.push({
        id: 'unbuilt-' + section.id, sectionId: section.id, label: msg`第 ${Number(section.id.slice(1)) + 1} 段 · 尚未构建`,
        side: parsed.side, available: false, score, reason: 'needs-build', buildRange: { from: Number(section.id.slice(1)) + 1, to: Number(section.id.slice(1)) + 1 },
      })
      const roles = candidates[0]?.rolesBySide?.[parsed.side ?? 'before'] ?? []
      const role = candidates[0]?.playerBySide?.[parsed.side ?? 'before'] ?? parsed
      const confident = eventRows[0]?.exact && !eventRows[1]?.exact && eventRows[0].score - (eventRows[1]?.score ?? 0) >= 20
      const status = !candidates.length ? 'not-found' : !eventRows.length && uncovered.length ? 'needs-build' : !published ? 'needs-publish'
          : confident && !role.roleAmbiguous ? 'matched' : 'ambiguous'
      return { status, query: phrase, versionId: published?.versionId ?? null, side: parsed.side, player: role.player,
        roleAmbiguous: role.roleAmbiguous, roleMatches: role.roleMatches, roles, candidates, coverage: source.coverage,
        retrieval, modelCalls: 0 }
    },
    async preview(bookId, input = {}) {
      const canonical = await current(bookId, input.versionId)
      if (!canonical) throw httpError(409, msg`请先核对并发布一个关系世界书版本。`)
      const event = selected(canonical, input.eventId)
      if (!['before', 'after'].includes(input.side)) throw httpError(400, msg`请明确选择事件前或事件后。`)
      const snapshot = originalCanonSnapshot(canonical, { eventId: event.id, side: input.side })
      let player
      if (input.player?.kind === 'canon') {
        const person = snapshot.characters.find(row => row.id === input.player.personId)
        if (!person) throw httpError(409, msg`这个人物在所选时点尚不可用，请调整人物或事件。`)
        player = { kind: 'canon', personId: person.id, name: person.name }
      } else {
        const name = String(input.player?.name ?? '').trim().replace(/\s+/g, ' ')
        if (!name || name.length > 40) throw httpError(400, msg`请输入 1 至 40 字的自创角色姓名。`)
        player = { kind: 'custom', name }
      }
      const own = snapshot.characters.find(row => row.id === player.personId)
      const previewId = randomUUID().replaceAll('-', '')
      const record = { id: previewId, bookId, versionId: canonical.versionId, eventId: event.id, sectionId: event.sectionId,
        side: input.side, player, status: 'prepared', createdAt: clock(), expiresAt: clock() + 60 * 60 * 1000,
        chatId: hash(['opening', bookId, previewId]).slice(0, 16), characterIds: snapshot.characters.filter(row => row.id !== player.personId).map(row => row.id) }
      await writeJson(fileOf(bookId, previewId), record)
      return { previewId, versionId: record.versionId, player, side: input.side,
        label: msg`第 ${Number(event.sectionId.slice(1)) + 1} 段 · ${input.side === 'before' ? msg`事件前` : msg`事件后`}`,
        overview: snapshot.overview, facts: snapshot.facts, playerKnowledge: own?.knowledge ?? [],
        characters: snapshot.characters.filter(row => row.id !== player.personId).map(({ id, name, summary }) => ({ id, name, summary })),
        expiresAt: record.expiresAt, modelCalls: 0 }
    },
    async cancel(bookId, previewId) {
      const file = fileOf(bookId, previewId)
      return locks(file, async () => {
        const record = await get(bookId, previewId)
        if (record.status === 'committed') return { status: 'committed', ...record.result }
        if (record.status === 'committing') throw httpError(409, msg`开局正在保存，请等待结果或重试确认。`)
        record.status = 'cancelled'
        await writeJson(file, record)
        return { status: 'cancelled' }
      })
    },
    async forForge(bookId, { previewId, characterId = '' } = {}) {
      const record = await get(bookId, previewId)
      if (record.status !== 'prepared' || clock() > record.expiresAt) {
        throw httpError(409, msg`原作起点已失效，请重新预览后采用。`)
      }
      if (characterId && !record.characterIds.includes(characterId)) throw httpError(400, msg`请选择预览中可用的对话人物。`)
      const version = await current(bookId, record.versionId)
      selected(version, record.eventId)
      return { bookId, versionId: record.versionId, eventId: record.eventId, side: record.side,
        character: characterId, playerName: record.player.name, playerPersonId: record.player.personId ?? '',
        name: version.bookName, label: msg`第 ${Number(record.sectionId.slice(1)) + 1} 段 · ${record.side === 'before' ? msg`事件前` : msg`事件后`}` }
    },
    async confirm(bookId, { previewId, characterId = '' } = {}, perform) {
      const file = fileOf(bookId, previewId)
      return locks(file, async () => {
        const record = await get(bookId, previewId)
        if (record.status === 'committed') return { ...record.result, reused: true }
        if (record.status === 'cancelled') throw httpError(409, msg`这次开局预览已取消，请重新预览。`)
        if (record.status === 'prepared' && clock() > record.expiresAt) throw httpError(409, msg`开局预览已过期，请重新预览。`)
        if (characterId && !record.characterIds.includes(characterId)) throw httpError(400, msg`请选择预览中可用的对话人物。`)
        if (record.status === 'committing' && record.characterId !== characterId) throw httpError(409, msg`开局已按原选择保存中，不能修改确认内容。`)
        await current(bookId, record.versionId)
        record.characterId = characterId
        record.status = 'committing'
        await writeJson(file, record)
        const result = await perform({ sectionId: record.sectionId, eventId: record.eventId, side: record.side,
          relationship: true, versionId: record.versionId, playerName: record.player.name, playerPersonId: record.player.personId ?? '', character: characterId },
        { previewId, chatId: record.chatId })
        record.result = { cardId: result.cardId, chatId: result.chatId, cached: true }
        record.status = 'committed'
        await writeJson(file, record)
        return clone(record.result)
      })
    },
  }
}
