// 长期记忆（Beta）: a 记忆簿 of entries (people, events, things and places, promises and
// foreshadowing) written down when the story is compacted and, optionally, every few turns
// (边玩边整理), so that details a compaction summarised away come back when they are talked
// about again. Each snapshot is the whole book, kept on the node it was written at (a compaction
// point's `compaction.memory`, a reply's `memory`): the one in force is the latest on the path,
// so branches, rollbacks and regenerations take it along. Recall rides in the turn's own message
// (<往事>, prompt.mjs), never in the frozen prefix, and only brings back what the model no longer
// has: entries from turns before the latest compaction.
import { replaceMacros } from './prompt.mjs'
import { newId } from './store.mjs'
import { withoutHidden } from './recap.mjs'
import { MEMORY_DEFAULTS } from './context.mjs'
import { bigrams, branchExperiences, CANCELLED_PROMISE, castActorsIndex, contentTokens, entryMatchesExperience, hasContentMatch, linkExperiences, mentionedActors, normalizeActor, SOLE_ORIGIN_IGNORE } from './turn-memory.mjs'

export { bigrams, entryMatchesExperience }

// settings.memory is cleaned where the settings are (context.mjs cleanMemory, which the launcher's store loads).
export { cleanMemory, MEMORY_DEFAULTS } from './context.mjs'

export const KINDS = ['person', 'event', 'thing', 'promise']
/** The four kinds as the model writes and the page shows them. */
export const KIND_LABELS = Object.freeze({ person: '人物', event: '事件', thing: '物品与地点', promise: '约定与伏笔' })
const KIND_WORDS = [
  [/^(人物|角色|人)$/, 'person'],
  [/^(事件|经历|经过|事)$/, 'event'],
  [/^(物品与地点|物品和地点|物品|地点|场所|道具|物|地)$/, 'thing'],
  [/^(约定与伏笔|约定和伏笔|约定|伏笔|承诺|悬念|线索)$/, 'promise'],
]
const REMOVE_WORD = /^(删除|删去|移除|作废)$/

// A book of this many entries at most (a few hundred is tens of KB on each snapshot).
export const MAX_ENTRIES = 300
const MAX_SOURCES = 512
const TITLE_MAX = 40
const TEXT_MAX = 600
const KEYS_MAX = 12
// Entries one turn recalls at most, besides the characters of settings.memory.budget.
export const RECALL_MAX = 8
// One tidy reads this many turns at most: the first on a long story its latest ones; one behind (tidies that failed,
// 边玩边整理 off for a while) the oldest it has not read, and the next ones go on from there until it is caught up.
export const TIDY_FIRST_MAX = 30

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

const titleKey = title => String(title ?? '').replace(/\s+/g, '').toLowerCase()
const splitKeys = text =>
  String(text ?? '')
    .split(/[,，、;；/]/)
    .map(key => key.replace(/[「」『』"“”]/g, '').trim())
    .filter(key => key && key.length <= 30)

/** An entry as the book keeps it, or null when it has no title or text. */
export function cleanEntry(raw, { keepId = true } = {}) {
  if (!isObject(raw)) return null
  const title = String(raw.title ?? '').trim().slice(0, TITLE_MAX)
  const text = String(raw.text ?? '').trim().slice(0, TEXT_MAX)
  if (!title || !text) return null
  const keys = [...new Set((Array.isArray(raw.keys) ? raw.keys.map(String) : splitKeys(raw.keys)).map(key => key.trim()).filter(key => key && titleKey(key) !== titleKey(title)))].slice(0, KEYS_MAX)
  const entry = { id: keepId && typeof raw.id === 'string' && /^[\w-]{1,64}$/.test(raw.id) ? raw.id : newId(), kind: KINDS.includes(raw.kind) ? raw.kind : 'event', title, keys, text }
  const turn = value => (Number.isInteger(value) && value >= 0 ? value : undefined)
  if (turn(raw.from) !== undefined) entry.from = raw.from
  if (turn(raw.to) !== undefined) entry.to = Math.max(raw.to, entry.from ?? 0)
  if (raw.pinned === true) entry.pinned = true
  // Written or changed by the player: the model's later notes leave it as it is.
  if (raw.edited === true) entry.edited = true
  if (Array.isArray(raw.sources)) {
    const sources = [...new Set(raw.sources.filter(id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)))].slice(0, MAX_SOURCES)
    if (sources.length) entry.sources = sources
  }
  return entry
}

// One entry's first line: [类别] 标题 | 关键词, tolerant of the brackets, list marks and bold a model adds.
const HEADER = /^(?:[-*>•]\s*)?\**\s*[[【［]\s*([^\]】］]{1,8}?)\s*[\]】］]\s*\**\s*(.*)$/

/**
 * The entries a reply wrote in its <记忆条目> block (the last one), one per [类别] line with its
 * text on the lines below: { entries: [{ kind, title, keys, text }], removed: [title] }, or null
 * when the reply has no such block. Lines it cannot read are skipped.
 */
export function parseEntries(reply) {
  let text = String(reply ?? '')
  const open = text.lastIndexOf('<记忆条目>')
  if (open < 0) return null
  text = text.slice(open + '<记忆条目>'.length)
  const close = text.indexOf('</记忆条目>')
  if (close >= 0) text = text.slice(0, close)
  const entries = []
  const removed = []
  let current = null
  const finish = () => {
    if (current?.title && current.lines.length) entries.push({ kind: current.kind, title: current.title, keys: current.keys, text: current.lines.join('\n') })
    current = null
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^[.…。、\s]+$/.test(line)) continue
    const header = HEADER.exec(line)
    // A bracket that is not one of the kinds ([第12轮], 【注】) is part of the text.
    const word = header?.[1].replace(/\s+/g, '')
    const kind = header && KIND_WORDS.find(([pattern]) => pattern.test(word))?.[1]
    if (kind || (header && REMOVE_WORD.test(word))) {
      finish()
      const [title = '', keys = ''] = header[2].replace(/\*+$/, '').split(/\s*[|｜]\s*/)
      const cleanTitle = title.replace(/^\**|\**$/g, '').trim()
      if (kind) current = { kind, title: cleanTitle.slice(0, TITLE_MAX), keys: splitKeys(keys), lines: [] }
      else if (cleanTitle) removed.push(cleanTitle)
      continue
    }
    if (current) current.lines.push(line.replace(/^[-*•]\s+/, ''))
  }
  finish()
  return { entries, removed }
}

/**
 * The book after a model's notes: an entry under a title already there takes its place (same id,
 * pinned kept), a new title is added, a removed one goes. Entries the player wrote or changed
 * (`edited`) stay as they are. `locate` gives each changed entry its source turns.
 */
export function mergeEntries(entries, notes, { locate = () => ({}), isActive = () => true } = {}) {
  if (!notes) return entries
  const gone = new Set((notes.removed ?? []).map(titleKey))
  // Suspended entries were not shown to the model, so model removals leave them dormant for unhiding.
  const book = entries.filter(entry => entry.edited || !isActive(entry) || !gone.has(titleKey(entry.title)))
  for (const note of notes.entries ?? []) {
    const fresh = cleanEntry({ ...note, from: undefined, to: undefined, sources: undefined }, { keepId: false })
    if (!fresh) continue
    const at = book.findIndex(entry => titleKey(entry.title) === titleKey(fresh.title))
    if (at >= 0 && book[at].edited) continue
    const active = at >= 0 && isActive(book[at])
    // A write replacing a suspended entry never saw its hidden source; start its provenance fresh.
    const merged = at >= 0
      ? {
          id: book[at].id,
          title: book[at].title,
          ...(book[at].pinned ? { pinned: true } : {}),
          ...(active && book[at].from !== undefined ? { from: book[at].from } : {}),
          ...(active && book[at].to !== undefined ? { to: book[at].to } : {}),
          ...(active && book[at].sources?.length ? { sources: book[at].sources } : {}),
          kind: fresh.kind,
          keys: fresh.keys,
          text: fresh.text,
        }
      : fresh
    const found = locate(merged)
    if (found.from !== undefined) Object.assign(merged, { from: found.from, to: found.to })
    if (found.sources?.length) merged.sources = found.sources.slice(0, MAX_SOURCES)
    if (at >= 0) book[at] = merged
    else book.push(merged)
  }
  // Too many: the oldest notes the player has not pinned or written go first.
  while (book.length > MAX_ENTRIES) {
    const drop = book.findIndex(entry => !entry.pinned && !entry.edited)
    book.splice(drop < 0 ? 0 : drop, 1)
  }
  return book
}

/**
 * The turns on `path` as numbers and texts: [{ turn, id, text }], `id` the player's message.
 * Numbered as storyTurns counts them (an imported story's turns before its root first); hidden
 * rounds keep their number but are left out.
 */
export function turnTexts(path) {
  let turn = path[0]?.compaction?.imported ? Number(path[0].compaction.turns) || 0 : 0
  const turns = []
  path.forEach((node, index) => {
    if (node.role !== 'user') return
    turn++
    const reply = path[index + 1]
    if (node.hidden || reply?.hidden) return
    // 删除: one side of a turn can go; the turn keeps its number.
    const user = node.deleted ? '' : node.text ?? ''
    const answer = reply?.deleted ? '' : reply?.text ?? ''
    const replyId = reply?.role === 'assistant' ? reply.id ?? null : null
    if (user || answer) turns.push({ turn, id: node.id, replyId, user, reply: answer })
  })
  return turns
}

// Drop time words before tokenizing: a pair that straddles a common word is not a distinct fact.
const backgroundWords = new RegExp([...SOLE_ORIGIN_IGNORE].join('|'), 'g')
const factTokens = text => contentTokens(String(text ?? '').normalize('NFKC').replace(backgroundWords, ' '))

function turnMatchesEntry(entry, text, keys = keysOf(entry), tokens = factTokens(entry.text)) {
  if (!text) return false
  const lower = String(text).normalize('NFKC').toLowerCase()
  return keys.some(key => lower.includes(key)) || hasContentMatch(tokens, text)
}

/**
 * The round node ids in `turns` that support `entry`: every turn naming its title/keys or sharing
 * distinctive content tokens with its text within `range` (or `fallbackRange`), plus any single
 * turn that is the sole origin of an uncovered fact token in `entry.text`, else all turns in `range`.
 */
export function locateSources(entry, turns, range = null, fallbackRange = null) {
  const keys = keysOf(entry)
  const tokens = factTokens(entry.text)
  const scan = list => list.filter(item => turnMatchesEntry(entry, `${item.user ?? ''}\n${item.reply ?? ''}`, keys, tokens))
  const inRange = range ? turns.filter(item => item.turn >= range.from && item.turn <= range.to) : turns
  let scopeTurns = inRange
  let hits = scan(inRange)
  if (!hits.length && fallbackRange) {
    const wider = turns.filter(item => item.turn >= fallbackRange.from && item.turn <= fallbackRange.to)
    const widerHits = scan(wider)
    if (widerHits.length) {
      scopeTurns = wider
      hits = widerHits
    }
  }
  if (hits.length && tokens.size) {
    const hitSet = new Set(hits)
    const covered = new Set()
    const turnTokenCache = new Map()
    const tokensFor = item => {
      let cached = turnTokenCache.get(item)
      if (!cached) {
        cached = contentTokens(`${item.user ?? ''}\n${item.reply ?? ''}`)
        turnTokenCache.set(item, cached)
      }
      return cached
    }
    for (const item of hits) {
      for (const tok of tokensFor(item)) covered.add(tok)
    }
    for (const tok of tokens) {
      if (covered.has(tok) || SOLE_ORIGIN_IGNORE.has(tok)) continue
      const origins = scopeTurns.filter(item => tokensFor(item).has(tok))
      if (origins.length === 1 && !hitSet.has(origins[0])) {
        hitSet.add(origins[0])
        hits.push(origins[0])
      }
    }
  }
  const chosen = hits.length ? hits : inRange
  return [...new Set(chosen.map(item => item.replyId || item.id).filter(Boolean))].slice(0, MAX_SOURCES)
}

/** The keys an entry is found by: its title and its keys, two characters or more. */
const keysOf = entry => [entry.title, ...(entry.keys ?? [])].map(key => String(key ?? '').normalize('NFKC').toLowerCase()).filter(key => key.length >= 2)

/**
 * Where an entry comes from: the first and last of `turns` (turnTexts) that name it, within
 * `range` ({ from, to }) when given; none named, the range itself.
 */
export function locateEntry(entry, turns, range = null) {
  const keys = keysOf(entry)
  const inRange = range ? turns.filter(item => item.turn >= range.from && item.turn <= range.to) : turns
  const hits = inRange.filter(item => {
    const text = `${item.user}\n${item.reply}`.toLowerCase()
    return keys.some(key => text.includes(key))
  })
  if (hits.length) return { from: hits[0].turn, to: hits.at(-1).turn }
  return range ? { from: range.from, to: range.to } : {}
}

/**
 * `locate` for mergeEntries: a new entry is placed where it is named among the turns this write
 * read (`range`), else on all of them; one already in the book keeps its first turn and now
 * reaches to the last.
 */
export function placeEntries(turns, range, fallbackRange = null, allTurns = turns) {
  return entry => {
    const found = locateEntry(entry, turns, range)
    const sources = locateSources(entry, allTurns, range, fallbackRange)
    // Upgrading an active legacy entry (no `sources` yet): backfill its prior range so hiding it later is caught.
    const prior = entry.sources?.length
      ? entry.sources
      : entry.from !== undefined
        ? locateSources(entry, allTurns, { from: entry.from, to: entry.to ?? entry.from })
        : []
    const mergedSources = [...new Set([...prior, ...sources])].slice(0, MAX_SOURCES)
    const span = entry.from === undefined
      ? found
      : { from: Math.min(entry.from, found.from ?? entry.from), to: Math.max(entry.to ?? entry.from, found.to ?? entry.from) }
    return mergedSources.length ? { ...span, sources: mergedSources } : span
  }
}

/** Visibility index for every round on a viewpoint-scoped path (before `withoutHidden`). */
export function pathVisibility(path) {
  const importedTurns = path[0]?.compaction?.imported ? Number(path[0].compaction.turns) || 0 : 0
  let turn = importedTurns
  const rounds = []
  const visibleNodeIds = new Set()
  const hiddenRounds = []
  for (let index = 0; index < path.length; index++) {
    const node = path[index]
    if (node.role !== 'user') continue
    turn++
    const reply = path[index + 1]?.role === 'assistant' ? path[index + 1] : null
    const hidden = Boolean(node.hidden || reply?.hidden)
    const user = node.deleted ? '' : node.text ?? ''
    const answer = reply?.deleted ? '' : reply?.text ?? ''
    const deleted = !user && !answer
    const visible = !hidden && !deleted
    const round = {
      turn,
      id: node.id,
      replyId: reply?.id ?? null,
      hidden,
      deleted,
      visible,
      user,
      reply: answer,
      rawUser: node.text ?? '',
      rawReply: reply?.text ?? '',
    }
    rounds.push(round)
    if (visible) {
      if (node.id) visibleNodeIds.add(node.id)
      if (reply?.id) visibleNodeIds.add(reply.id)
    } else if (hidden) {
      hiddenRounds.push(round)
    }
  }
  // Older books can point only at the question, even when the answer came in a later round.
  const support = new Map()
  const hiddenNodeIds = new Set()
  for (const round of hiddenRounds) {
    hiddenNodeIds.add(round.id)
    hiddenNodeIds.add(round.replyId)
    for (const token of factTokens(round.rawUser + '\n' + round.rawReply)) support.set(token, [])
  }
  if (support.size) {
    for (const round of rounds) {
      if (!round.visible) continue
      for (const token of factTokens(round.user + '\n' + round.reply)) support.get(token)?.push(round)
    }
  }
  return { importedTurns, rounds, visibleNodeIds, hiddenRounds, hiddenNodeIds, support }
}

function restated(entry, vis) {
  const fact = normalizeActor(entry.text)
  if (!fact) return false
  const keys = keysOf(entry)
  return vis.rounds.some(round => {
    if (!round.visible) return false
    const text = (round.user + '\n' + round.reply).normalize('NFKC').toLowerCase()
    return keys.some(key => text.includes(key)) && normalizeActor(text).includes(fact)
  })
}

export function isEntryVisible(entry, vis) {
  if (!entry) return false
  if (entry.edited === true) return true
  const sources = entry.sources ?? []
  if (!sources.length && entry.from !== undefined && (entry.to ?? entry.from) <= vis.importedTurns) return true
  if (!sources.every(id => vis.visibleNodeIds.has(id))) {
    if (!sources.every(id => vis.visibleNodeIds.has(id) || vis.hiddenNodeIds.has(id))) return false
    return restated(entry, vis)
  }
  if (!vis.hiddenRounds.length) return true
  const keys = keysOf(entry)
  const tokens = factTokens(entry.text)
  const inRange = round => round.turn >= entry.from && round.turn <= (entry.to ?? entry.from)
  const supports = round => {
    if (sources.length ? sources.includes(round.replyId) || sources.includes(round.id) : inRange(round)) return true
    const text = (round.user + '\n' + round.reply).normalize('NFKC').toLowerCase()
    return keys.some(key => text.includes(key))
  }
  for (const token of tokens) {
    const other = vis.support.get(token)
    if (other && !other.some(supports)) return false
  }
  if (sources.length) return true
  const matches = round => turnMatchesEntry(entry, round.rawUser + '\n' + round.rawReply, keys, tokens)
  if (entry.from === undefined) return !vis.hiddenRounds.some(matches) || restated(entry, vis)
  const hidden = vis.hiddenRounds.filter(inRange)
  if (!hidden.length) return true
  if (hidden.some(matches)) return restated(entry, vis)
  return vis.rounds.some(round => round.visible && inRange(round) && turnMatchesEntry(entry, round.user + '\n' + round.reply, keys, tokens)) || restated(entry, vis)
}

/** Entries from `entries` that remain supported by currently visible rounds on `path`. */
export function visibleMemoryEntries(entries, path) {
  if (!Array.isArray(entries) || !entries.length) return []
  if (!Array.isArray(path)) return entries
  const vis = pathVisibility(path)
  return entries.filter(entry => isEntryVisible(entry, vis))
}

/**
 * The snapshot in force on `path`: the latest written on it (a compaction point's or a reply's),
 * with `nodeId` where it is kept, or null.
 */
export function memoryOf(path) {
  for (let i = path.length - 1; i >= 0; i--) {
    const node = path[i]
    const own = node.memory
    const compacted = node.compaction?.memory
    const snapshot = own && compacted ? (String(own.at) > String(compacted.at) ? own : compacted) : own ?? compacted
    if (snapshot) return { ...snapshot, nodeId: node.id, onCompaction: snapshot === compacted }
  }
  return null
}

/** A snapshot as nodes keep it. */
export function snapshotOf(entries, { turns, model = null, by }) {
  return { entries, turns, at: new Date().toISOString(), model, by }
}

// Elliptical CN/JA appointment/promise cues (e.g. 「明日、どこで会うんだっけ？」) when no topic noun is repeated.
const PROMISE_CUE = /(?:待ち合わせ|どこで会|どこだっけ|いつ会|約束|约好|约在|在哪[里儿]?见|集合|会合|约定|见面)/

function replacementMap(experiences) {
  const replacedBy = new Map()
  for (const exp of experiences) {
    if (exp?.replaces) replacedBy.set(exp.replaces, exp)
  }
  return replacedBy
}

function terminalReplacement(expId, replacedBy) {
  let cur = replacedBy.get(expId)
  const seen = new Set([expId])
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    const next = replacedBy.get(cur.id)
    if (!next) return cur
    cur = next
  }
  return cur ?? null
}

// An edit corrects the fact at its original source. A later plot change supersedes it on this branch.
function supersededByExperience(entry, linked, replacedBy) {
  for (const old of linked) {
    if (!replacedBy.has(old.id)) continue
    const latest = terminalReplacement(old.id, replacedBy)
    if (!latest) continue
    if (entry.sources?.length ? entry.sources.includes(latest.sourceId) : latest.turn <= entry.to) continue
    return true
  }
  return false
}

function canonicalActors(names, index) {
  return [...new Set(
    (names ?? [])
      .map(name => {
        const clean = String(name ?? '').trim()
        if (!clean) return ''
        const key = normalizeActor(clean)
        return index?.get(key) || clean
      })
      .filter(Boolean),
  )]
}

function entryKnowers(entry, { vis, index }, matchedExps) {
  const expKnowers = canonicalActors(matchedExps.flatMap(exp => exp.people ?? []), index)
  if (expKnowers.length) return { expKnowers, knowers: expKnowers }
  if (!index?.size) return { expKnowers: [], knowers: [] }
  const textKnowers = mentionedActors(index, `${entry.title} ${(entry.keys ?? []).join(' ')} ${entry.text}`)
  if (textKnowers.length) return { expKnowers: [], knowers: textKnowers }
  if (!vis) return { expKnowers: [], knowers: [] }
  const sourceSet = Array.isArray(entry.sources) && entry.sources.length ? new Set(entry.sources) : null
  const rounds = vis.rounds.filter(round => {
    if (!round.visible) return false
    if (sourceSet) return sourceSet.has(round.replyId) || sourceSet.has(round.id)
    if (entry.from !== undefined) return round.turn >= entry.from && round.turn <= (entry.to ?? entry.from)
    return false
  })
  const sourceKnowers = mentionedActors(index, rounds.map(round => `${round.user}\n${round.reply}`).join('\n'))
  // A name in the source may be a third party. Joint knowledge needs evidence about this fact.
  return { expKnowers: [], knowers: sourceKnowers.length === 1 ? sourceKnowers : [] }
}

/** The same eligibility rules apply to new recalls, replayed prompts, and voice reconnects. */
function eligibleEntries(entries, { path, roster, focusActors, singleActor, experiences }) {
  const vis = Array.isArray(path) ? pathVisibility(path) : null
  const rows = experiences ?? (vis ? branchExperiences(path) : [])
  const replacedBy = replacementMap(rows)
  const cast = castActorsIndex(roster ?? [], rows)
  const scoped = roster?.length || Array.isArray(focusActors)
  const single = singleActor ?? (!scoped || cast.singleActor)
  const focus = canonicalActors(focusActors ?? [], cast.index)
  const links = single && !replacedBy.size ? null : linkExperiences(entries, rows)
  return entries.filter(entry => {
    if (vis && !isEntryVisible(entry, vis)) return false
    const linked = links?.get(entry) ?? []
    if (supersededByExperience(entry, linked, replacedBy)) return false
    if (single) return true
    const { expKnowers, knowers } = entryKnowers(entry, { vis, index: cast.index }, linked)
    if (entry.kind !== 'promise' && !expKnowers.length) return true
    return focus.length > 0 && focus.every(name => knowers.includes(name))
  })
}

export function recallEntries(snapshot, { path = null, compactedTurns, recalled = new Set(), scanText = '', focusText = '', budget = MEMORY_DEFAULTS.budget, roster = null, focusActors = null, singleActor = null, experiences = null }) {
  if (!snapshot?.entries?.length || !(compactedTurns > 0)) return []
  const pool = eligibleEntries(snapshot.entries, { path, roster, focusActors, singleActor, experiences })
    .filter(entry => (entry.from ?? 0) <= compactedTurns && !recalled.has(entry.id))
  if (!pool.length) return []
  const scan = String(scanText).normalize('NFKC').toLowerCase()
  const focusNormalized = String(focusText).normalize('NFKC')
  // How many entries hold a pair: a pair most of the book shares says nothing about one of them.
  const pairsOf = new Map(pool.map(entry => [entry, bigrams(`${entry.title} ${(entry.keys ?? []).join(' ')} ${entry.text}`)]))
  const spread = new Map()
  for (const pairs of pairsOf.values()) for (const pair of pairs) spread.set(pair, (spread.get(pair) ?? 0) + 1)
  const rare = Math.max(1, Math.floor(pool.length * 0.2))
  const focus = bigrams(focusNormalized)
  const scored = pool.map(entry => {
    const hits = keysOf(entry).filter(key => scan.includes(key)).length
    const shared = hits ? 0 : [...pairsOf.get(entry)].filter(pair => focus.has(pair) && spread.get(pair) <= rare).length
    return { entry, hits, shared }
  })
  const baseOrdered = [
    ...scored.filter(item => item.entry.pinned),
    ...scored.filter(item => !item.entry.pinned && item.hits > 0).sort((a, b) => b.hits - a.hits || (b.entry.to ?? 0) - (a.entry.to ?? 0)),
    ...scored.filter(item => !item.entry.pinned && !item.hits && item.shared >= 3).sort((a, b) => b.shared - a.shared),
  ]
  const seenIds = new Set(baseOrdered.map(item => item.entry.id))
  const ellipticalPromises = PROMISE_CUE.test(focusNormalized)
    ? scored
        .filter(item => !seenIds.has(item.entry.id) && item.entry.kind === 'promise')
        .sort((a, b) => Number(CANCELLED_PROMISE.test(a.entry.text)) - Number(CANCELLED_PROMISE.test(b.entry.text)) || (b.entry.to ?? 0) - (a.entry.to ?? 0))
        .slice(0, 2)
    : []
  const ordered = [...baseOrdered, ...ellipticalPromises]
  const kinds = new Set(ordered.map(item => item.entry.kind))
  const half = Math.floor(budget / 2)
  const picked = []
  const perKind = {}
  let used = 0
  for (const { entry } of ordered) {
    const size = entry.title.length + entry.text.length + 8
    if (picked.length >= RECALL_MAX || used + size > budget) continue
    if (!entry.pinned && kinds.size > 1 && (perKind[entry.kind] ?? 0) + size > half) continue
    picked.push(entry)
    used += size
    perKind[entry.kind] = (perKind[entry.kind] ?? 0) + size
  }
  return picked
}

/**
 * Pending promise entries from turns outside a voice session's verbatim window (`cutoffTurns`),
 * scoped to `focusActors` when multiple actors exist so private plans never cross characters.
 */
export function selectReconnectPromises(snapshot, { path = null, cutoffTurns = 0, roster = null, focusActors = [], singleActor = false, experiences = null, excludeIds = new Set(), budget = 600, limit = 2 } = {}) {
  if (!snapshot?.entries?.length || !(cutoffTurns > 0) || (!singleActor && !focusActors.length)) return []
  const pool = eligibleEntries(snapshot.entries, { path, roster, focusActors, singleActor, experiences })
    .filter(entry => entry.kind === 'promise' && (entry.from ?? 0) <= cutoffTurns && !excludeIds.has(entry.id))
    .filter(entry => !CANCELLED_PROMISE.test(entry.text))
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.to ?? 0) - (a.to ?? 0))
  const picked = []
  let used = 0
  for (const entry of pool) {
    const size = entry.title.length + entry.text.length + 8
    if (picked.length >= limit || used + size > budget) continue
    picked.push(entry)
    used += size
  }
  return picked
}

/** The <往事> block body: the recalled entries as the turn's message carries them. */
export function memoryText(entries) {
  if (!entries.length) return ''
  return [
    '以下是更早剧情里和这一轮有关的记忆（那部分对话已经收起，模型看不到原文）。用来保持前后一致，不要复述，也不要提到这份记录。',
    ...entries.map(entry => `【${KIND_LABELS[entry.kind]}｜${entry.title}】${entry.text}`),
  ].join('\n')
}

/** One entry formatted as <往事> carries it (with {{user}}/{{char}} resolved when `names` is given). */
export function memoryEntryLine(entry, names = null) {
  const line = `【${KIND_LABELS[entry.kind]}｜${entry.title}】${entry.text}`
  return names ? replaceMacros(line, names) : line
}

const MEMORY_BLOCK_RE = /(\n*)<往事>\n([\s\S]*?)\n<\/往事>(\n*)/
const ENTRY_HEADER_RE = new RegExp(`(?=^【(?:${Object.values(KIND_LABELS).join('|')})｜)`, 'm')

function splitMemoryBlock(body) {
  const lines = String(body ?? '').split('\n')
  const start = lines.findIndex(line => /^【(?:人物|事件|物品与地点|约定与伏笔)｜/.test(line))
  if (start < 0) return { header: String(body ?? ''), items: [] }
  return {
    header: lines.slice(0, start).join('\n'),
    items: lines.slice(start).join('\n').split(ENTRY_HEADER_RE).map(item => item.trimEnd()).filter(Boolean),
  }
}

/**
 * Revision state of <往事> blocks carried by visible user turns since the latest compaction on `path`.
 * Only the latest turn recalling an entry whose rendered text still matches the active book stays current;
 * edited, deleted, suspended, or superseded recalls are dropped from history replay and allowed to re-recall.
 */
export function recalledMemoryState(path, snapshot, names = null, listener = null) {
  const entries = snapshot?.entries ?? []
  const visible = listener ? eligibleEntries(entries, { path, ...listener }) : visibleMemoryEntries(entries, path)
  const lineById = new Map(visible.map(entry => [entry.id, memoryEntryLine(entry, names)]))
  const start = path.findLastIndex(node => node.compaction) + 1
  const postTurns = withoutHidden(path.slice(start)).filter(node => node.role === 'user')
  const lastNodeById = new Map()
  for (const node of postTurns) {
    for (const id of node.recalled ?? []) lastNodeById.set(id, node.id)
  }
  const currentRecalled = new Set()
  for (const node of postTurns) {
    if (!node.recalled?.length) continue
    const match = typeof node.prompt === 'string' ? MEMORY_BLOCK_RE.exec(node.prompt) : null
    const items = match ? splitMemoryBlock(match[2]).items : null
    node.recalled.forEach((id, index) => {
      if (lastNodeById.get(id) !== node.id) return
      const expected = lineById.get(id)
      if (!expected) return
      if (!items) {
        if (typeof node.prompt !== 'string') currentRecalled.add(id)
        return
      }
      if (items.length === node.recalled.length ? items[index] === expected : items.includes(expected)) {
        currentRecalled.add(id)
      }
    })
  }
  return { lineById, lastNodeById, currentRecalled }
}

/**
 * Return `prompt` with any stale, deleted, suspended, or superseded entries stripped from its <往事> block.
 * Unchanged prompts are returned verbatim so prompt prefix caches stay intact.
 */
export function cleanStaleMemoryBlock(prompt, node, state) {
  if (!state || typeof prompt !== 'string' || !prompt.includes('<往事>')) return prompt
  const match = MEMORY_BLOCK_RE.exec(prompt)
  if (!match) return prompt
  const { header, items } = splitMemoryBlock(match[2])
  if (!items.length) return prompt
  const recalled = Array.isArray(node?.recalled) ? node.recalled : []
  const nodeId = node?.id
  const validLines = new Set(
    [...state.lineById.entries()]
      .filter(([id]) => !nodeId || state.lastNodeById.get(id) === nodeId)
      .map(([, line]) => line),
  )
  const kept = items.filter((item, index) => {
    if (recalled.length === items.length) {
      const id = recalled[index]
      if (nodeId && state.lastNodeById.get(id) !== nodeId) return false
      return state.lineById.get(id) === item
    }
    return validLines.has(item)
  })
  if (kept.length === items.length) return prompt
  const before = prompt.slice(0, match.index)
  const after = prompt.slice(match.index + match[0].length)
  if (!kept.length) {
    if (!before) return after.replace(/^\n+/, '')
    if (!after) return before.replace(/\n+$/, '')
    return `${before.replace(/\n+$/, '')}\n\n${after.replace(/^\n+/, '')}`
  }
  return `${before}${match[1]}<往事>\n${header}\n${kept.join('\n')}\n</往事>${match[3]}${after}`
}

/** Entries the player messages since the last compaction on `path` recalled (their ids). */
export function recalledSince(path, snapshot = null, names = null) {
  if (snapshot) return recalledMemoryState(path, snapshot, names).currentRecalled
  const ids = new Set()
  const start = path.findLastIndex(node => node.compaction) + 1
  for (const node of withoutHidden(path.slice(start))) for (const id of node.recalled ?? []) ids.add(id)
  return ids
}

const FORMAT = `格式：每条第一行是「[类别] 标题 | 关键词」，下面一行起是正文。例如：
[人物] 林雪 | 林雪, 雪儿, 班长
学生会长，表面冷淡；在天台承认讨厌被叫"会长"。答应过文化祭后陪{{user}}去看海。
[约定] 看海之约 | 看海, 海边, 文化祭
文化祭结束后的周末，{{user}}和林雪约好一起去看海，还没有去。

- 类别只用这四种：人物、事件、物品与地点、约定与伏笔。
- 标题简短，一件事一个标题。关键词写这件事以后在对话里会怎么被提到：人名、别名、称呼、地名、物品名，用逗号隔开（跨语言对话可附常见外语别名）。
- 正文写具体的事实：发生了什么、说过的原话、约定、物品的来历和去向、地点的样子，一两句到一小段，不超过 150 字。
- 不要记变量和数值（好感度、金钱、物品数量这些另有记录），不要记文风，不要评论。`

/** The existing book for the model: titles, with the people's entries in full (they are rewritten as they change). */
function existingNote(entries) {
  if (!entries.length) return '记忆簿现在是空的。'
  const people = entries.filter(entry => entry.kind === 'person')
  const others = entries.filter(entry => entry.kind !== 'person')
  return [
    '记忆簿里已经有这些条目（同一件事沿用原标题，写出来就整条替换；没有变化的不用再写；已经不成立的写一行「[删除] 标题」）：',
    ...people.map(entry => `[人物] ${entry.title} | ${(entry.keys ?? []).join(', ')}\n${entry.text}`),
    others.length ? `其他条目的标题：${others.map(entry => `[${KIND_LABELS[entry.kind]}] ${entry.title}`).join('；')}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/** What the compaction's request adds after asking for the archive (recap.mjs summaryInstruction). */
export function memoryRequest(names, entries) {
  return replaceMacros(
    `另外，在 </剧情存档> 之后，再写一段 <记忆条目>，放在 <记忆条目> 和 </记忆条目> 之间：把这段剧情里以后可能用得上的具体事实记成一条条。压缩之后这些细节会从上下文里消失，以后提到时靠它们找回来。人物条目按最新情况重写。

${FORMAT}

${existingNote(entries)}`,
    names,
  )
}

/**
 * The request for an archive's entries alone, when the archive came without them: the same
 * history, then this.
 */
export function memoryOnlyInstruction(names, entries) {
  return replaceMacros(
    `【暂停扮演：整理记忆】
这一条不是剧情，是系统请求，请不要续写故事。
请把上面这段剧情里以后可能用得上的具体事实记成一条条记忆，放在 <记忆条目> 和 </记忆条目> 之间，只输出这一段。

${FORMAT}

${existingNote(entries)}`,
    names,
  )
}

/** 边玩边整理 by the chat's model: its history, then this, about the last `turns` turns. */
/** @param lastInput - the last of them, when they stop before the latest turn (catching up). */
export function tidyInContext(names, entries, turns, firstInput, lastInput = null) {
  const which = lastInput === null
    ? `最近 ${turns} 轮（从{{user}}说「${String(firstInput).slice(0, 40)}」那一轮开始）`
    : `从{{user}}说「${String(firstInput).slice(0, 40)}」那一轮开始、到{{user}}说「${String(lastInput).slice(0, 40)}」那一轮为止的 ${turns} 轮（之后的剧情这次不用管）`
  return replaceMacros(
    `【暂停扮演：整理记忆】
这一条不是剧情，是系统请求，请不要续写故事。
请只整理${which}里以后可能用得上的具体事实，记成一条条记忆，放在 <记忆条目> 和 </记忆条目> 之间，只输出这一段。人物条目按${lastInput === null ? '最新' : '这几轮里的'}情况重写。

${FORMAT}

${existingNote(entries)}`,
    names,
  )
}

/** 边玩边整理 by the helper model, which reads only these turns: { system, user }. */
/** @param latest - they are the latest turns (else the oldest not yet read, catching up). */
export function tidyRequest(names, entries, turns, latest = true) {
  const story = turns.map(item => `〔第 ${item.turn} 轮〕\n【{{user}}】${item.user.trim()}\n【{{char}}】${item.reply.trim()}`).join('\n\n')
  return {
    system: replaceMacros('你在帮一部长篇互动小说整理「记忆簿」：从剧情原文里把以后可能用得上的具体事实记成一条条，供以后的章节查阅。只整理，不续写，不评论。', names),
    user: replaceMacros(
      `${existingNote(entries)}

下面是${latest ? `最近 ${turns.length} 轮` : `第 ${turns[0]?.turn}–${turns.at(-1)?.turn} 轮`}的原文（{{user}}是玩家，{{char}}一方是角色和叙述）：

<原文>
${story}
</原文>

把这几轮里以后可能用得上的具体事实记成一条条记忆，放在 <记忆条目> 和 </记忆条目> 之间，只输出这一段。人物条目按最新情况重写。

${FORMAT}`,
      names,
    ),
  }
}

/** The book as a SillyTavern world file: each entry by its title and keys, the pinned ones always on. */
export function memoryWorldFile(entries, name) {
  return {
    name,
    entries: Object.fromEntries(
      entries.map((entry, index) => [
        index,
        {
          uid: index,
          key: [entry.title, ...(entry.keys ?? [])],
          keysecondary: [],
          comment: `${KIND_LABELS[entry.kind]}｜${entry.title}`,
          content: entry.text,
          constant: entry.pinned === true,
          selective: true,
          disable: false,
          order: 100,
          position: 0,
        },
      ]),
    ),
  }
}
