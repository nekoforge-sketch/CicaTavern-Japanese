import { proofSeparators } from './text-separators.mjs'
import { visibleStoryText } from './state.mjs'
import { storyTurns, withoutHidden } from './recap.mjs'
import { sceneRule } from './scene-response.mjs'
import { splitNames } from './roster.mjs'

const tag = '<turn_memory>'
const kinds = new Set(['约定', '偏好', '关系', '事实', '线索'])
const states = new Set(['持续', '待办', '当场', '完成', '取消'])
const bases = new Set(['亲历', '转述', '猜测'])
const short = (v, n) => typeof v === 'string' ? v.trim().slice(0, n) : ''
const norm = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(proofSeparators, '')
export { norm as normalizeActor }
const uniq = a => [...new Set(a.filter(Boolean))]

// Pairs of characters too common to say what a text is about.
const COMMON = new Set(
  '的是 一个 我们 你们 他们 她们 自己 什么 没有 这个 那个 这样 那样 已经 还是 就是 不是 可以 知道 时候 现在 然后 因为 所以 但是 如果 一下 一样 一起 起来 出来 过来 回来 下来 这里 那里 怎么 为什么 不会 不要 一点 有点 觉得 看着 说道 轻轻 微微 似乎 仿佛 只是 还有 一边 声音 目光 眼睛 东西 事情'.split(/\s+/),
)
const HAN = /[㐀-鿿]/
const EN_STOP = new Set(
  'the and for with that this from are was were not you your she her his him they them their have has had will would could should can about into just then than when what where which while there here been being some more very also only'.split(' '),
)

/** The distinct pairs of Chinese characters in `text`, the common ones left out. */
export function bigrams(text) {
  const pairs = new Set()
  const chars = [...String(text ?? '')]
  for (let i = 0; i < chars.length - 1; i++) {
    if (!HAN.test(chars[i]) || !HAN.test(chars[i + 1])) continue
    const pair = chars[i] + chars[i + 1]
    if (!COMMON.has(pair)) pairs.add(pair)
  }
  return pairs
}

export function contentTokens(text) {
  const raw = String(text ?? '').normalize('NFKC')
  const tokens = new Set(bigrams(raw))
  for (const match of raw.matchAll(/[ァ-ヶー]{2,}/g)) tokens.add(match[0])
  for (const match of raw.toLowerCase().matchAll(/[a-z0-9]{2,}/g)) {
    const word = match[0]
    if (word.length >= 3) {
      if (!EN_STOP.has(word)) tokens.add(word)
    } else if (/[a-z]/.test(word) && /\d/.test(word)) {
      tokens.add(word)
    }
  }
  return tokens
}

export function hasContentMatch(tokens, text) {
  if (!tokens.size || !text) return false
  const turnTokens = contentTokens(text)
  let overlap = 0
  let nonHanSpecific = false
  for (const token of tokens) {
    if (!turnTokens.has(token)) continue
    overlap++
    if (!HAN.test(token[0]) && token.length >= 4) nonHanSpecific = true
  }
  return overlap >= 2 || (overlap === 1 && (tokens.size <= 2 || nonHanSpecific))
}

export const SOLE_ORIGIN_IGNORE = new Set(
  '今天 明天 昨天 后天 早上 上午 中午 下午 晚上 傍晚 夜晚 凌晨 今晚 明晚 周末 周一 周二 周三 周四 周五 周六 周日 周天 星期 时间 时候 地方 地点 约定 约好 约在 见面 相见 会合 碰面 碰头 约会 安排 计划 一起 喜欢 讨厌 决定 打算 准备 开始 结束 继续 刚才 以后 之前 之后 最近 每天 总是 一直 可能 应该 必须 需要 希望 想要 记得 忘记 告诉 答应 同意 拒绝 取消 完成 玩家 角色 人物 大家 彼此 双方 互相'.split(/\s+/),
)
export const CANCELLED_PROMISE = /(?:已取消|取消了|不再前往|作废|キャンセル)/
const EXP_KIND_COMPAT = {
  约定: new Set(['promise', 'event']),
  偏好: new Set(['person', 'promise', 'event']),
  关系: new Set(['person', 'promise', 'event']),
  事实: new Set(['event', 'thing', 'promise', 'person']),
  线索: new Set(['promise', 'event', 'thing', 'person']),
}
const GENERIC_EXP_KEYS = new Set(['约定', '伏笔', '承诺', '见面', '会合', '碰面', '碰头', '相见', '约会', '安排', '计划', '事项', '事件', '事实', '关系', '偏好', '线索'])
const GENERIC_TOPIC_GLUE = /(?:约好了?|约定|见面|会合|碰面|碰头|相见|一起|玩家|和玩家|约你在?|约在|改为|改成|取消了?|作罢|不再前往|周末|周[一二三四五六日天]|明天|后天|今晚|今天)/g

function topicTextWithoutActors(text, people = []) {
  let out = String(text ?? '').normalize('NFKC')
  for (const name of people ?? []) {
    const clean = String(name ?? '').trim()
    if (clean) out = out.split(clean).join(' ')
  }
  return out.replace(GENERIC_TOPIC_GLUE, ' ')
}

const entryKeys = entry => [entry?.title, ...(entry?.keys ?? [])].map(key => String(key ?? '').normalize('NFKC').toLowerCase()).filter(key => key.length >= 2)
const expKindCompatible = (expKind, entryKind) => !EXP_KIND_COMPAT[expKind] || EXP_KIND_COMPAT[expKind].has(entryKind)

function sameSource(entry, exp) {
  if (entry.sources?.length) return entry.sources.includes(exp.sourceId)
  return entry.from !== undefined && exp.turn >= entry.from && exp.turn <= (entry.to ?? entry.from)
}

const entryTopic = entry => [entry.title, ...(entry.keys ?? []), entry.text].join(' ')
const experienceTopic = exp => [...(exp.keys ?? []), exp.note, exp.quote].join(' ')

/** A shared club name or destination cannot distinguish simultaneous plans. */
export function entryMatchesExperience(entry, exp, competing = '') {
  if (!entry || !exp || !sameSource(entry, exp) || !expKindCompatible(exp.kind, entry.kind)) return false
  const people = new Set((exp.people ?? []).map(norm))
  const specific = key => key.length >= 2 && !GENERIC_EXP_KEYS.has(key) && !people.has(norm(key)) && !competing.includes(key)
  const topic = text => topicTextWithoutActors(text, exp.people).toLowerCase()
  const book = topic(entryTopic(entry))
  const record = topic(experienceTopic(exp))
  if (entryKeys(entry).some(key => specific(key) && record.includes(key))) return true
  for (const raw of exp.keys ?? []) {
    const key = String(raw).normalize('NFKC').toLowerCase()
    if (specific(key) && book.includes(key)) return true
  }
  const tokens = contentTokens(topic(entry.text))
  for (const token of tokens) if (competing.includes(token)) tokens.delete(token)
  return hasContentMatch(tokens, record)
}

/** Match before applying edits or hiding replaced rows. Both sides must agree on one fact per source. */
export function linkExperiences(entries, rows, { editedOnly = false } = {}) {
  const links = new Map()
  if (!entries.length || !rows.length) return links
  const groups = new Map()
  for (const row of rows) {
    if (!groups.has(row.sourceId)) groups.set(row.sourceId, { group: [], sameTurn: [] })
    groups.get(row.sourceId).group.push(row)
  }
  for (const entry of entries) {
    if (entry.sources?.length) {
      for (const id of entry.sources) groups.get(id)?.sameTurn.push(entry)
    } else if (entry.from !== undefined) {
      for (const { group, sameTurn } of groups.values()) {
        if (sameSource(entry, group[0])) sameTurn.push(entry)
      }
    }
  }
  for (const { group, sameTurn } of groups.values()) {
    if (!sameTurn.length || (editedOnly && !sameTurn.some(entry => entry.edited))) continue
    const pairs = []
    for (const entry of sameTurn) {
      const candidates = group.filter(row => expKindCompatible(row.kind, entry.kind))
      if (!candidates.length) continue
      if (entry.edited && entry.sources?.length === 1 && sameTurn.length === 1 && candidates.length === 1) {
        pairs.push([entry, candidates[0]])
        continue
      }
      const others = sameTurn.filter(sibling => sibling !== entry).map(entryTopic)
      const matches = candidates.filter(row => {
        const peers = candidates.filter(peer => peer !== row).map(experienceTopic)
        const competing = [...others, ...peers].join('\n').normalize('NFKC').toLowerCase()
        return entryMatchesExperience(entry, row, competing)
      })
      if (matches.length === 1) pairs.push([entry, matches[0]])
    }
    for (const [entry, row] of pairs) {
      if (pairs.some(([other, match]) => match === row && other !== entry)) continue
      if (!links.has(entry)) links.set(entry, [])
      links.get(entry).push(row)
    }
  }
  return links
}

function memorySnapshotOn(path) {
  for (let i = path.length - 1; i >= 0; i--) {
    const node = path[i]
    const own = node.memory
    const compacted = node.compaction?.memory
    const snapshot = own && compacted ? (String(own.at) > String(compacted.at) ? own : compacted) : own ?? compacted
    if (snapshot) return snapshot
  }
  return null
}

/**
 * Reconcile branch `<turn_memory>` rows with manually edited (`edited === true`) memory book entries
 * on the active branch (non-mutating), so edited book facts override stale same-origin experience notes
 * while leaving sibling promises and newer in-story revisions untouched.
 */
function reconcileExperiencesWithMemory(rows, path) {
  if (!rows.length || !Array.isArray(path) || !path.length) return rows
  const snapshot = memorySnapshotOn(path)
  const entries = snapshot?.entries ?? []
  if (!entries.some(entry => entry.edited)) return rows
  const updates = new Map()
  for (const [entry, linked] of linkExperiences(entries, rows, { editedOnly: true })) {
    if (entry.edited) for (const row of linked) updates.set(row, entry)
  }
  const superseded = new Set(rows.map(row => row.replaces).filter(Boolean))
  return rows.map(exp => {
    if (superseded.has(exp.id)) return exp
    const match = updates.get(exp)
    if (!match) return exp
    return CANCELLED_PROMISE.test(match.text)
      ? { ...exp, state: '取消', note: match.text }
      : { ...exp, note: match.text }
  })
}
const protocol = '若本轮形成或改变了值得记住的约定、偏好、关系或事实，末尾另写 <turn_memory>[{"people":["实际知情人的姓名"],"basis":"亲历","kind":"约定","state":"持续","note":"谁和谁约好了什么、何时适用","quote":"本轮玩家或可见正文里连续的原话","keys":["中文和对白语言的主题词"],"replaces":""}]</turn_memory>。多人仅在确实共享同一信息时并列，私下所知、转述和推测分开写。basis 选亲历/转述/猜测；kind 选约定/偏好/关系/事实/线索；state 选持续/待办/当场/完成/取消。一次性的约定用待办；履行或改变旧事填给出的记录 ID。要求和已接受的约定分清。旁观者只知道自己实际听见或看见的部分；缺席者和仅被提到的人不列入。没有值得记的事就省略。'
export const stripTurnInstruction = text => String(text ?? '').replace(/\n*<本轮互动>[\s\S]*?<\/本轮互动>/g, '')
export function storyOutput(text, streaming = false) {
  const s = String(text ?? '')
  const open = s.toLowerCase().indexOf(tag)
  if (open >= 0) {
    const end = s.toLowerCase().indexOf('</turn_memory>', open + tag.length)
    return s.slice(0, open) + (end < 0 ? '' : storyOutput(s.slice(end + 14), streaming))
  }
  if (streaming) {
    const i = s.lastIndexOf('<')
    if (i >= 0 && tag.startsWith(s.slice(i).toLowerCase())) return s.slice(0, i)
  }
  return s
}
function castIndex(roster) {
  const aliases = new Map()
  for (const p of roster) {
    const name = short(typeof p === 'string' ? p : p?.name, 48)
    if (!name) continue
    const otherNames = Array.isArray(p?.aliases) ? p.aliases : splitNames(p?.aliases)
    const suffix = /^[㐀-鿿]{4,5}$/.test(name) ? [name.slice(-2)] : []
    for (const token of uniq([name, ...otherNames, ...suffix].map(norm))) {
      if (!aliases.has(token) || aliases.get(token) === name) aliases.set(token, name)
      else aliases.set(token, null)
    }
  }
  return aliases
}
function mentioned(index, text) {
  const s = norm(text)
  return uniq([...index].filter(([key, name]) => name && s.includes(key)).map(([,name]) => name))
}
export function readTurnMemory(raw, { input, prose, roster = [], previous = [], priorScene = '', viewpoint = '', dialogue = false }) {
  const data = []
  const index = castIndex(roster)
  const direct = norm(input + '\n' + prose)
  const grounded = mentioned(index, input + '\n' + prose)
  const prior = mentioned(index, priorScene)
  // In a one-to-one chat the interlocutor need not repeat their name every turn.
  const soleSpeaker = dialogue && roster.length === 1 ? index.get(norm(roster[0]?.name)) : ''
  const quotes = [norm(input), norm(prose)]
  for (const match of String(raw).matchAll(/<turn_memory>([\s\S]*?)<\/turn_memory>/gi)) {
    let rows
    try { rows = JSON.parse(match[1]) } catch { continue }
    if (!Array.isArray(rows)) continue
    for (const row of rows.slice(0, 8)) {
      if (!row || !kinds.has(row.kind) || !states.has(row.state) || !bases.has(row.basis)) continue
      const note = short(row.note, 300)
      const quote = short(row.quote, 240)
      const q = norm(quote)
      if (!note || q.length < 3 || !quotes.some(s => s.includes(q))) continue
      const suggested = Array.isArray(row.people) ? row.people : []
      const people = uniq(suggested.slice(0, 8).map(v => {
        const name = short(v, 48), key = norm(name)
        if (!key || (index.has(key) && !index.get(key))) return ''
        const canonical = index.get(key) ?? name
        if (canonical === soleSpeaker || grounded.includes(canonical) || direct.includes(key)) return canonical
        // A reply to the one established speaker can use pronouns throughout.
        return !grounded.length && prior.length === 1 && prior[0] === canonical ? canonical : ''
      }))
      if (suggested.length && !people.length) continue
      const keys = uniq((Array.isArray(row.keys) ? row.keys : []).map(k => short(k, 48))).slice(0, 8)
      const old = previous.find(r => r.id === row.replaces && r.people.length === people.length && r.people.every(p => people.includes(p)) && r.kind === row.kind)
      data.push({ people, kind: row.kind, state: row.state, basis: row.basis, note, quote, keys, ...(viewpoint ? { viewpoint } : {}), ...(old ? { replaces: old.id } : {}) })
    }
  }
  return data
}

// Keep the full node tree on disk. Only the view of dialogue used by the narrator
// and memory recall changes when a group story moves to a different protagonist.
export function viewpointPath(path, viewpoint, originalPlayer = '') {
  if (!viewpoint || !path.length) return path
  const owns = node => norm(node.memoryViewpoint || originalPlayer) === norm(viewpoint)
  const selected = []
  let mixed = false
  for (let index = 0; index < path.length; index++) {
    const node = path[index]
    if (index === 0 && node.compaction?.imported && !owns(node)) {
      selected.push({ id: node.id, parent: null, role: node.role, text: '', display: '' })
      mixed = true
      continue
    }
    if (index !== 0 && !owns(node)) {
      mixed = true
      continue
    }
    const visibleSnapshot = item => !item || (item.memoryViewpoint ? norm(item.memoryViewpoint) === norm(viewpoint) : owns(node) && !mixed)
    if (visibleSnapshot(node.compaction) && visibleSnapshot(node.memory)) {
      selected.push(node)
    } else {
      const copy = { ...node }
      if (!visibleSnapshot(copy.compaction)) delete copy.compaction
      if (!visibleSnapshot(copy.memory)) delete copy.memory
      selected.push(copy)
    }
  }
  return selected
}

export function branchExperiences(path) {
  const rows = []
  let turn = Number(path[0]?.compaction?.imported && path[0].compaction.turns) || 0
  let player
  // Book ranges count hidden turns too. Skip their evidence without renumbering later rounds.
  for (const node of path) {
    if (node.role === 'user') {
      turn++
      player = node.hidden || node.deleted ? null : node
      continue
    }
    if (!player || node.hidden || node.deleted || !Array.isArray(node.experiences) || player.id !== node.parent) continue
    const source = [norm(player.text), norm(visibleStoryText(node.display ?? node.text))]
    node.experiences.forEach((row, i) => {
      if (!row?.quote || !Array.isArray(row.people) || !source.some(t => t.includes(norm(row.quote)))) return
      rows.push({ ...row, id: node.id + '.' + i, sourceId: node.id, turn })
    })
  }
  return rows
}

export function castActorsIndex(roster = [], rows = []) {
  const npcRoster = (Array.isArray(roster) ? roster : []).filter(p => !p?.player)
  const rosterNames = uniq(npcRoster.map(p => short(typeof p === 'string' ? p : p?.name, 48)).filter(Boolean))
  const people = uniq(rows.flatMap(r => r?.people ?? []))
  const allActors = uniq([...rosterNames, ...people])
  const index = castIndex([...npcRoster, ...people])
  return { index, allActors, singleActor: allActors.length <= 1 }
}
export function mentionedActors(index, text) {
  return mentioned(index, text)
}
function selectExperiences(rows, input, roster, last, currentTurn, { allowSingleCastFallback = false, fallbackInput = '', ongoingOnly = false, excludeSourceIds = null, limit = 12, dialogue = false } = {}) {
  // Former members remain valid witnesses to the past, never the current speaker.
  const { index, allActors } = castActorsIndex(roster, dialogue ? [] : rows)
  const singleActor = allActors.length <= 1 && (!dialogue || rows.every(r => r.people.every(p => allActors.includes(p))))
  const explicit = mentioned(index, input)
  const ambiguous = !explicit.length && [...index].some(([key, name]) => !name && norm(input).includes(key))
  const speaker = [...last.matchAll(/【([^【】|｜]{1,48})[|｜][^】]*】/gu)].at(-1)?.[1]
  const inferred = mentioned(index, speaker || last)
  const fallback = !explicit.length && !inferred.length && fallbackInput ? mentioned(index, fallbackInput) : []
  const focus = explicit.length || ambiguous
    ? explicit
    : inferred.length
      ? inferred
      : fallback.length
        ? fallback
        : allowSingleCastFallback && allActors.length === 1
          ? allActors
          : []
  if (!focus.length || limit === 0) return { focus, items: [], singleActor, allActors, index, records: rows }
  const text = norm(input)
  const superseded = new Set(rows.map(r => r.replaces).filter(Boolean))
  const ranked = rows
    .filter(r => !superseded.has(r.id) && focus.every(n => r.people.includes(n)))
    .filter(r => !excludeSourceIds || !excludeSourceIds.has(r.sourceId))
    .filter(r => !ongoingOnly || ['持续', '待办'].includes(r.state))
    .map(r => {
      const matches = (r.keys ?? []).filter(k => text.includes(norm(k))).length
      const ongoing = ['持续', '待办'].includes(r.state)
      const score = matches * 12 + (ongoing ? 4 : 0) + (r.kind === '约定' ? 2 : 0) + (ongoingOnly && ['关系', '偏好'].includes(r.kind) ? 1 : 0)
      return { r, score, keep: ongoingOnly ? true : r.state !== '当场' || matches || currentTurn - r.turn < 2 }
    })
    .filter(p => p.keep)
    .sort((a, b) => b.score - a.score || b.r.turn - a.r.turn)
  const seen = new Set()
  const items = ranked
    .filter(({ r }) => {
      const key = r.kind + norm(r.note)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, limit)
    .map(v => v.r)
  return { focus, items, singleActor, allActors, index, records: rows }
}

/** Shared experience selection used by both text turns and realtime voice reconnects. */
export function selectBranchExperiences(path, { input = '', fallbackInput = '', roster = [], viewpoint = '', originalPlayer = '', allowSingleCastFallback = false, ongoingOnly = false, excludeSourceIds = null, limit = 12, dialogue = false } = {}) {
  const visible = viewpointPath(path, viewpoint, originalPlayer)
  const last = visibleStoryText(withoutHidden(visible).at(-1)?.display ?? '').slice(-600)
  const visibleIds = viewpoint ? new Set(visible.map(n => n.id)) : null
  const rawRecords = branchExperiences(path).filter(r => !visibleIds || visibleIds.has(r.sourceId) || r.people.some(name => norm(name) === norm(viewpoint)))
  const records = limit === 0 ? rawRecords : reconcileExperiencesWithMemory(rawRecords, visible)
  const selection = selectExperiences(records, input, roster, last, storyTurns(visible), { allowSingleCastFallback, fallbackInput, ongoingOnly, excludeSourceIds, limit, dialogue })
  // Resolve other book entries against original evidence, never the text of an applied correction.
  return { ...selection, records: rawRecords }
}

/** Resolve active cast focus and branch experiences with the exact same rules as turnInstruction. */
export function resolveActorFocus(path, { input = '', fallbackInput = '', roster = [], viewpoint = '', originalPlayer = '', allowSingleCastFallback = true, dialogue = false } = {}) {
  return selectBranchExperiences(path, { input, fallbackInput, roster, viewpoint, originalPlayer, allowSingleCastFallback, dialogue, limit: 0 })
}

// A direct dialogue replays the actual chat, including the latest archive. Do not
// reintroduce an aside excluded by the knower filter via those two other channels.
export function dialogueHistory(path, { input, roster }) {
  if (!path.some(node => node.experiences?.length)) return path
  const { focus, records } = resolveActorFocus(path, { input, roster, dialogue: true })
  const present = roster.map(actor => actor.name).filter(Boolean)
  const audience = focus.length ? focus : present
  const excluded = new Set()
  const corrected = reconcileExperiencesWithMemory(records, path)
  for (const [i, row] of records.entries()) {
    // The book replaces a fact, but the original words can also occur in the
    // archived summary and recent exchanges. Leave the saved conversation intact.
    if (corrected[i].note !== row.note ||
        (row.people.length && (!audience.length || audience.some(name => !row.people.includes(name))))) {
      excluded.add(row.sourceId)
    }
  }
  if (!excluded.size) return path
  let mixed = false
  return path.map(node => {
    const omit = excluded.has(node.id)
    mixed ||= omit
    // A single unstructured summary cannot be reliably divided by speaker.
    // Keep the checkpoint and its scoped memory book, but use visible recent lines instead.
    const obscure = mixed && node.compaction
    if (!omit && !obscure) return node
    return {
      ...node,
      ...(omit ? { hidden: true } : {}),
      ...(obscure ? { compaction: { ...node.compaction, summary: '' } } : {}),
    }
  })
}

export function turnInstruction({ path, input, roster = [], memory, pace = '', viewpoint = '', originalPlayer = '', dialogue = false }) {
  const found = memory
    ? selectBranchExperiences(path, { input, roster, viewpoint, originalPlayer, dialogue, allowSingleCastFallback: true }).items
    : []
  const parts = dialogue
    ? ['保持当前人物的口吻和聊天形式。只按各自亲历或被告知的内容回应，不替其他人回忆。']
    : [sceneRule, '人物可有自己的态度、主动性和界限。没人目睹、听说或被告知的事，只供作者把握连续性。', pace]
  if (viewpoint) parts.push('本轮玩家扮演「' + viewpoint + '」，请从这位主角亲历或被告知的内容承接。不同主角的私下交谈只归其实际知情人。')
  if (found.length) parts.push('相关人物在这条分支的经历。结合本轮语义自然使用，与当前闲聊无关的旧约定不要硬翻出来或强行转题，只让列出的知情人使用所知内容。', JSON.stringify(found.map(({id, people, kind, state, basis, note}) => ({id, people, kind, state, basis, note}))))
  if (memory) parts.push((dialogue ? '在回复正文之后，' : '在所有正文、选项和状态块之后，') + protocol)
  return '\n<本轮互动>\n' + parts.filter(Boolean).join('\n') + '\n</本轮互动>'
}

// Select evidence across the whole accepted branch. Recent turns alone can omit the
// first meeting. Keep each excerpt intact so a quotation retains its speaker.
export function settlementEvidence(path, actors) {
  const active = withoutHidden(path)
  const rows = branchExperiences(active)
  const beats = active.filter(n => n.role === 'assistant').map((n, i) => ({ turn: i, viewpoint: n.memoryViewpoint, text: n.api?.truncated ? '' : visibleStoryText(n.display ?? n.text).trim() })).filter(b => b.text)
  const spaced = (xs, n) => xs.length <= n ? xs : Array.from({length:n}, (_,i) => xs[Math.round(i*(xs.length-1)/(n-1))])
  const byActor = new Map()
  for (const a of actors) {
    const keys = [a.name, ...(a.aliases ?? [])].map(norm).filter(Boolean)
    const personal = rows.filter(r => keys.includes(norm(r.viewpoint)) || r.people.some(n => keys.includes(norm(n))))
    const older = beats.filter(b => keys.includes(norm(b.viewpoint)) || keys.some(k => norm(b.text).includes(k)))
    const extracts = spaced(older, 4).map(b => {
      const lines = keys.includes(norm(b.viewpoint)) ? [b.text] : b.text.split(/\r?\n/).filter(l => keys.some(k => norm(l).includes(k)))
      return '第'+b.turn+'轮 '+lines.join(' ').slice(0, 180)
    })
    byActor.set(a.id, { facts: spaced(personal, 12), extracts })
  }
  const transcript = spaced(beats, 14).map(b => '第'+b.turn+'轮 '+b.text.slice(0, 320)).join('\n')
  return {byActor,transcript}
}
