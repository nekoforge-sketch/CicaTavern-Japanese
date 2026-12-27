// Standalone Actors (NPC character cards & player PC cards) decoupled from stories.
// Stored under <data>/actors/<id>.json with assets in <data>/actors/<id>/.
// Each actor has a universal identity core + pluggable rule sheets (`sheets: { coc7, native, dnd5e }`)
// and a cross-story `chronicle` log so characters persist and grow across adventures.
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createLocks, httpError, readJsonFile, writeJson } from './store.mjs'
import { imageKind } from './appearance.mjs'
import { actorAt, fixedActor } from './actor-history.mjs'
import { msg } from './i18n.mjs'

const VALID_ID = /^[a-z0-9_-]{1,64}$/i
const VALID_FILE = /^[\w.\u4e00-\u9fa5-]{1,120}$/
const DEVICE_FILE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const ACTOR_PACKAGE = 'cicatavern-actor'
const ACTOR_PACKAGE_VERSION = 1
const MAX_ACTOR_ASSET = 15 * 1024 * 1024
// Base64 expands 100 MiB to about 134 MiB, below the HTTP upload limit of 150 MiB.
const MAX_ACTOR_ASSETS = 100 * 1024 * 1024
const MAX_ACTOR_PACKAGE = 145 * 1024 * 1024
const KINDS = new Set(['npc', 'pc'])
const MEMORY_MODES = new Set(['minimal', 'balanced', 'rich'])
export const MAX_CHRONICLE = 40
const MAX_RELATIONS = 32

const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
}

function cleanText(v, max = 4000) {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

function cleanStringList(v, maxItems = 20, maxLen = 40) {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，、\n]/) : []
  return [...new Set(arr.map(s => String(s ?? '').trim().slice(0, maxLen)).filter(Boolean))].slice(0, maxItems)
}

function cleanCoc7Sheet(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const num = (v, def, max = 99) => {
    const n = Number(v)
    return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n))) : def
  }
  const attrs = raw.attributes && typeof raw.attributes === 'object' ? raw.attributes : {}
  const skills = raw.skills && typeof raw.skills === 'object' ? raw.skills : {}
  const cleanSkills = {}
  for (const [k, v] of Object.entries(skills)) {
    const key = cleanText(k, 40)
    if (key) cleanSkills[key] = num(v, 0, 99)
  }
  return {
    profile: cleanText(raw.profile, 40) || 'investigator',
    attributes: {
      str: num(attrs.str, 50), con: num(attrs.con, 50), dex: num(attrs.dex, 50), app: num(attrs.app, 50),
      pow: num(attrs.pow, 50), int: num(attrs.int, 50), siz: num(attrs.siz, 50), edu: num(attrs.edu, 50),
    },
    hp: num(raw.hp, 10, 99),
    mp: num(raw.mp, 10, 99),
    san: num(raw.san, 50, 99),
    luck: num(raw.luck, 55, 99),
    skills: cleanSkills,
    items: cleanStringList(raw.items, 40, 60),
    notes: cleanText(raw.notes, 1000),
  }
}

function cleanEffectList(v, maxItems = 40) {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,，]+/) : []
  const out = []
  const seen = new Set()
  for (const raw of arr) {
    let text = ''
    if (raw && typeof raw === 'object') {
      const name = cleanText(raw.name, 40)
      const effect = cleanText(raw.effect, 140)
      if (!name) continue
      text = effect ? `${name}：${effect}` : name
    } else {
      text = cleanText(String(raw ?? ''), 180)
    }
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= maxItems) break
  }
  return out
}

function cleanNativeSheet(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  return {
    rank: cleanText(raw.rank, 60),
    attributes: cleanText(raw.attributes, 800),
    skills: cleanEffectList(raw.skills, 40),
    equipment: cleanEffectList(raw.equipment, 40),
    items: cleanEffectList(raw.items, 40),
    statuses: cleanEffectList(raw.statuses, 20),
  }
}

function cleanSheets(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const sheets = {}
  if (raw.coc7) sheets.coc7 = cleanCoc7Sheet(raw.coc7)
  if (raw.native) sheets.native = cleanNativeSheet(raw.native)
  return sheets
}

function relationValue(val) {
  if (!val || typeof val !== 'object') return null
  const impression = cleanText(val.impression, 180)
  const bond = cleanText(val.bond, 30)
  const attitude = cleanText(val.attitude, 30)
  if (!impression && !bond && !attitude) return null
  return {
    label: cleanText(val.label, 40), bond, attitude, impression,
    locked: Boolean(val.locked),
    updatedAt: cleanText(val.updatedAt, 40) || new Date().toISOString().slice(0, 10),
  }
}

function cleanRelations(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const out = {}
  for (const [rawKey, val] of Object.entries(raw).slice(0, MAX_RELATIONS)) {
    const key = cleanText(rawKey, 64)
    const rel = relationValue(val)
    if (!key || !rel) continue
    if (VALID_ID.test(val.originId ?? '')) {
      rel.originId = val.originId
      if (val.base) rel.base = relationValue(val.base)
    }
    out[key] = rel
  }
  return out
}

function chronicleSource(item) {
  if (!VALID_ID.test(item.sourceChatId ?? '') || !VALID_ID.test(item.sourceNodeId ?? '')) return {}
  const source = { sourceChatId: item.sourceChatId, sourceNodeId: item.sourceNodeId }
  if (VALID_ID.test(item.sourcePlayer ?? '') && VALID_ID.test(item.sourceProof ?? '')) {
    source.sourcePlayer = item.sourcePlayer
    source.sourceProof = item.sourceProof
    source.share = ['player', 'public'].includes(item.share) ? item.share : 'branch'
    if (item.relation) source.relation = relationValue(item.relation)
  }
  return source
}

export function cleanChronicle(list) {
  if (!Array.isArray(list)) return []
  const normalized = list
    .filter(item => item && typeof item === 'object' && typeof item.summary === 'string' && item.summary.trim())
    .map((item, idx) => ({
      idx,
      id: VALID_ID.test(String(item.id ?? '')) ? String(item.id) : randomBytes(6).toString('hex'),
      at: cleanText(item.at, 40) || new Date().toISOString().slice(0, 10),
      storyTitle: cleanText(item.storyTitle, 80),
      ...chronicleSource(item),
      summary: cleanText(item.summary, 1200),
      changes: cleanText(item.changes, 400),
      keywords: cleanStringList(item.keywords, 6, 24),
      importance: Math.max(1, Math.min(3, Math.round(Number(item.importance) || 2))),
      pinned: Boolean(item.pinned),
    }))
  if (normalized.length <= MAX_CHRONICLE) return normalized.map(({ idx, ...rest }) => rest)
  // Smart eviction: keep pinned and higher-importance/newer entries, then restore chronological order.
  const ranked = [...normalized].sort((a, b) => (
    Number(b.pinned) - Number(a.pinned)
    || b.importance - a.importance
    || b.idx - a.idx
  ))
  const kept = new Set(ranked.slice(0, MAX_CHRONICLE).map(item => item.idx))
  return normalized.filter(item => kept.has(item.idx)).map(({ idx, ...rest }) => rest)
}

export function cleanActor(input, previous = null) {
  const src = input && typeof input === 'object' ? input : {}
  const prev = previous && typeof previous === 'object' ? previous : {}
  const name = cleanText(src.name ?? prev.name, 60)
  if (!name) throw httpError(400, '人物名称不能为空')
  const kind = KINDS.has(src.kind) ? src.kind : KINDS.has(prev.kind) ? prev.kind : 'npc'
  const memoryMode = MEMORY_MODES.has(src.memoryMode) ? src.memoryMode : MEMORY_MODES.has(prev.memoryMode) ? prev.memoryMode : 'balanced'
  const rawAliases = src.aliases !== undefined ? cleanStringList(src.aliases, 12, 30) : cleanStringList(prev.aliases, 12, 30)
  const seenAliases = new Set([name.toLowerCase()])
  const aliases = []
  for (const al of rawAliases) {
    const key = al.toLowerCase()
    if (seenAliases.has(key)) continue
    seenAliases.add(key)
    aliases.push(al)
  }
  const now = new Date().toISOString()
  const rawPending = src.pendingChronicles !== undefined ? src.pendingChronicles : prev.pendingChronicles
  const pendingChronicles = Array.isArray(rawPending)
    ? rawPending
        .filter(p => p && typeof p === 'object' && VALID_ID.test(String(p.opId ?? '')) && p.entry && typeof p.entry === 'object')
        .map(p => ({ opId: String(p.opId), entry: cleanChronicle([p.entry])[0] }))
        .filter(p => Boolean(p.entry))
    : []
  return {
    id: prev.id || (VALID_ID.test(String(src.id ?? '')) ? String(src.id) : `actor_${randomBytes(6).toString('hex')}`),
    kind,
    memoryMode,
    group: src.group !== undefined ? cleanText(src.group, 40) : (prev.group ?? ''),
    name,
    aliases,
    summary: src.summary !== undefined ? cleanText(src.summary, 240) : (prev.summary ?? ''),
    personality: src.personality !== undefined ? cleanText(src.personality, 3000) : (prev.personality ?? ''),
    appearance: src.appearance !== undefined ? cleanText(src.appearance, 2000) : (prev.appearance ?? ''),
    background: src.background !== undefined ? cleanText(src.background, 4000) : (prev.background ?? ''),
    speechStyle: src.speechStyle !== undefined ? cleanText(src.speechStyle, 1000) : (prev.speechStyle ?? ''),
    voice: src.voice !== undefined ? cleanText(src.voice, 200) : (prev.voice ?? ''),
    avatar: src.avatar !== undefined ? cleanText(src.avatar, 120) : (prev.avatar ?? ''),
    sprites: Array.isArray(src.sprites) ? src.sprites.map(s => cleanText(s, 120)).filter(s => VALID_FILE.test(s)) : (prev.sprites ?? []),
    sheets: src.sheets !== undefined ? cleanSheets(src.sheets) : (prev.sheets ?? {}),
    relations: src.relations !== undefined ? cleanRelations(src.relations) : (prev.relations ?? {}),
    chronicle: src.chronicle !== undefined ? cleanChronicle(src.chronicle) : (prev.chronicle ?? []),
    ...(pendingChronicles.length ? { pendingChronicles } : {}),
    createdAt: prev.createdAt || now,
    updatedAt: now,
  }
}

function frozenChronicleIds(actor) {
  const mode = MEMORY_MODES.has(actor?.memoryMode) ? actor.memoryMode : 'balanced'
  const entries = actor?.chronicle ?? []
  if (!entries.length || mode === 'minimal') return new Set()
  const recentLimit = mode === 'rich' ? 5 : 2
  const pinned = entries.filter(e => e.pinned).slice(-3)
  const recent = entries.filter(e => !e.pinned).slice(-recentLimit)
  return new Set([...pinned, ...recent].map(e => e.id))
}

/** Format an actor into a concise frozen system prompt block for `prompt.mjs`. */
export function actorPromptBlock(actor, { roleLabel = '', isPlayer = false, playerKey = 'player', playerName = '', ruleSystem = 'all', castActors = [] } = {}) {
  if (!actor) return ''
  actor = fixedActor(actor)
  const treatAsPc = isPlayer || actor.kind === 'pc'
  const lines = [`【${roleLabel || (treatAsPc ? '玩家角色' : '参演人物')}：${actor.name}】`]
  if (actor.aliases?.length) lines.push(`别称：${actor.aliases.join('、')}`)
  if (actor.summary) lines.push(`定位：${actor.summary}`)
  if (actor.appearance) lines.push(`外貌：${actor.appearance}`)
  if (actor.personality) lines.push(`性格：${actor.personality}`)
  if (!treatAsPc && actor.speechStyle) lines.push(`说话风格：${actor.speechStyle}`)
  if (actor.background) lines.push(`背景：${actor.background}`)
  if ((ruleSystem === 'all' || ruleSystem === 'coc7') && actor.sheets?.coc7) {
    const c = actor.sheets.coc7
    const a = c.attributes
    lines.push(`CoC7 属性：STR ${a.str} CON ${a.con} DEX ${a.dex} APP ${a.app} POW ${a.pow} INT ${a.int} SIZ ${a.siz} EDU ${a.edu} | HP ${c.hp} MP ${c.mp} SAN ${c.san} 幸运 ${c.luck}`)
    const topSkills = Object.entries(c.skills ?? {}).filter(([, v]) => v > 0).slice(0, 12).map(([k, v]) => `${k} ${v}%`)
    if (topSkills.length) lines.push(`擅长技能：${topSkills.join('、')}`)
    if (c.items?.length) lines.push(`随身物品：${c.items.join('、')}`)
  }
  if ((ruleSystem === 'all' || ruleSystem === 'native') && actor.sheets?.native) {
    const n = actor.sheets.native
    const parts = [
      n.rank ? `境界/等级：${n.rank}` : '',
      n.attributes ? `属性：${n.attributes}` : '',
      n.skills?.length ? `技能：${n.skills.join('、')}` : '',
      n.equipment?.length ? `装备：${n.equipment.join('、')}` : '',
      n.items?.length ? `物品：${n.items.join('、')}` : '',
      n.statuses?.length ? `当前状态/Buff：${n.statuses.join('、')}` : '',
    ].filter(Boolean)
    if (parts.length) lines.push(`RPG 面板：${parts.join(' | ')}`)
  }
  return [...lines, ...actorHistoryLines(actor, { treatAsPc, playerKey, playerName, castActors })].join('\n')
}

function actorHistoryLines(actor, { treatAsPc, playerKey, playerName, castActors = [] }) {
  const mode = MEMORY_MODES.has(actor.memoryMode) ? actor.memoryMode : 'balanced'
  const lines = []
  const seenRelTargets = new Set()
  if (!treatAsPc) {
    const relKey = actor.relations?.[playerKey] ? playerKey : (actor.relations?.player ? 'player' : '')
    const rel = relKey ? actor.relations[relKey] : null
    if (rel && (rel.impression || rel.bond || rel.attitude)) {
      seenRelTargets.add(relKey)
      if (playerKey) seenRelTargets.add(playerKey)
      const target = rel.label || playerName || '玩家'
      const meta = [rel.bond, rel.attitude].filter(Boolean).join(' / ')
      lines.push(`对${target}的关系印象：${meta ? `[${meta}] ` : ''}${rel.impression}`.trim())
    }
    for (const other of castActors) {
      if (!other?.id || other.id === actor.id || seenRelTargets.has(other.id)) continue
      const coRel = actor.relations?.[other.id]
      if (!coRel || (!coRel.impression && !coRel.bond && !coRel.attitude)) continue
      seenRelTargets.add(other.id)
      const coMeta = [coRel.bond, coRel.attitude].filter(Boolean).join(' / ')
      lines.push(`对「${other.name || coRel.label || other.id}」的关系印象：${coMeta ? `[${coMeta}] ` : ''}${coRel.impression}`.trim())
    }
  }
  if (actor.chronicle?.length && mode !== 'minimal') {
    const keepIds = frozenChronicleIds(actor)
    const charBudget = mode === 'rich' ? 600 : 350
    const picked = actor.chronicle.filter(e => keepIds.has(e.id))
    const formatted = []
    let used = 0
    for (const e of picked) {
      const line = `- [${e.at}${e.storyTitle ? ` · ${e.storyTitle}` : ''}] ${e.summary}${e.changes ? `（变化：${e.changes}）` : ''}`
      if (formatted.length && used + line.length > charBudget) break
      formatted.push(line)
      used += line.length
    }
    if (formatted.length) lines.push(`过往关键经历：\n${formatted.join('\n')}`)
  }
  return lines
}

// Resolve the branch at send time, even after a fork, a rollback or a prefix rebuild.
// This text must never become part of a saved prompt from which another branch can replay it.
export function actorHistoryText(actors, scope, input, focus) {
  const lines = []
  const eligible = []
  for (const actor of actors) {
    if (actor.kind !== 'pc' && focus && !focus.has(actor.name)) continue
    const view = actorAt(actor, scope)
    const rel = view.relations[scope.player]
    const scoped = {
      ...view,
      relations: rel?.originId ? { [scope.player]: rel } : {},
      // In a group the player's private journal cannot stand in for an NPC's own evidence.
      chronicle: view.chronicle.filter(row => row.sourceChatId && (!focus || actor.kind !== 'pc' || row.share === 'public')),
    }
    const details = actorHistoryLines(scoped, { treatAsPc: actor.kind === 'pc', playerKey: scope.player })
    if (details.length) lines.push('【' + actor.name + '】', ...details)
    eligible.push(scoped)
  }
  const older = recallActorMemories(eligible, input)
  if (older) lines.push(older)
  return lines.length ? '\n<人物经历>\n只供各自知情人自然承接，当前印象优先于早先的设定。\n' + lines.join('\n') + '\n</人物经历>' : ''
}

/**
 * Zero-cost local keyword recall for older actor chronicle entries not in the frozen system block.
 * Injected into the per-turn tail (`<人物往事>`) so prompt caching stays intact.
 */
export function recallActorMemories(actors, queryText, { maxTotalChars = 360, chatId = '', branchIds = null } = {}) {
  const query = String(queryText ?? '').toLowerCase()
  if (!query || !Array.isArray(actors) || !actors.length) return ''
  const hits = []
  for (const actor of actors) {
    const mode = MEMORY_MODES.has(actor?.memoryMode) ? actor.memoryMode : 'balanced'
    if (mode === 'minimal' || !actor?.chronicle?.length) continue
    const frozen = frozenChronicleIds(actor)
    const perActorCap = mode === 'rich' ? 3 : 2
    const scored = []
    for (const entry of actor.chronicle) {
      if (frozen.has(entry.id) || (entry.sourceChatId === chatId && branchIds && !branchIds.has(entry.sourceNodeId))) continue
      let score = 0
      for (const kw of entry.keywords ?? []) {
        const k = String(kw ?? '').trim().toLowerCase()
        if (k.length >= 2 && query.includes(k)) score += 3
      }
      const title = String(entry.storyTitle ?? '').trim().toLowerCase()
      if (title.length >= 2 && query.includes(title)) score += 2
      if (score <= 0) continue
      score += (entry.importance ?? 2) * 0.5
      scored.push({ entry, score })
    }
    scored.sort((a, b) => b.score - a.score)
    for (const item of scored.slice(0, perActorCap)) {
      hits.push({ actorName: actor.name, ...item })
    }
  }
  if (!hits.length) return ''
  hits.sort((a, b) => b.score - a.score)
  const lines = []
  let used = 0
  for (const h of hits) {
    const e = h.entry
    const line = `- [${h.actorName} · ${e.at}${e.storyTitle ? ` · ${e.storyTitle}` : ''}] ${e.summary}`
    if (lines.length && used + line.length > maxTotalChars) break
    lines.push(line)
    used += line.length
  }
  return lines.join('\n')
}

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const portableName = value => typeof value === 'string' && VALID_FILE.test(value) && !value.includes('..') && !DEVICE_FILE.test(value)
const assetKind = file => path.extname(file).toLowerCase().slice(1).replace(/^jpeg$/, 'jpg')

function actorAssetPaths(actor) {
  const avatar = actor.avatar ?? ''
  const sprites = actor.sprites ?? []
  if (typeof avatar !== 'string' || !Array.isArray(sprites)) throw httpError(400, msg`人物卡图片清单无效`)
  const names = avatar ? [avatar, ...sprites] : sprites
  if (!names.every(name => portableName(name) && ['png', 'jpg', 'webp', 'gif'].includes(assetKind(name)))) {
    throw httpError(400, msg`人物卡图片文件名无效`)
  }
  const files = [...(avatar ? [avatar] : []), ...sprites.map(name => 'sprites/' + name)]
  if (new Set(files.map(file => file.toLowerCase())).size !== files.length) throw httpError(400, msg`人物卡图片文件名重复`)
  return files
}

function checkActorImage(file, buffer) {
  const gif = ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString('ascii'))
  if ((gif ? 'gif' : imageKind(buffer)) !== assetKind(file)) throw httpError(400, msg`人物卡图片格式无效：${file}`)
}

function checkActorAssetSize(size, total) {
  if (size > MAX_ACTOR_ASSET || total > MAX_ACTOR_ASSETS) throw httpError(413, msg`人物卡图片太大（单张最多 15 MiB，合计最多 100 MiB）`)
}

function unpackActorPackage(bundle) {
  if (!isRecord(bundle) || bundle.format !== ACTOR_PACKAGE || bundle.version !== ACTOR_PACKAGE_VERSION) {
    throw httpError(400, msg`无法读取此人物卡格式或版本`)
  }
  const { actor, assets } = bundle
  if (!isRecord(actor) || typeof actor.id !== 'string' || !VALID_ID.test(actor.id) || DEVICE_FILE.test(actor.id)
      || typeof actor.name !== 'string' || !actor.name.trim() || !KINDS.has(actor.kind)) {
    throw httpError(400, msg`人物卡缺少有效的身份信息`)
  }
  const files = actorAssetPaths(actor)
  if (!isRecord(assets) || Object.keys(assets).length !== files.length) throw httpError(400, msg`人物卡图片与清单不一致`)
  let total = 0
  const pictures = new Map()
  for (const file of files) {
    const encoded = Object.hasOwn(assets, file) ? assets[file] : null
    if (typeof encoded !== 'string' || !encoded) throw httpError(400, msg`人物卡图片与清单不一致`)
    const size = Buffer.byteLength(encoded, 'base64')
    checkActorAssetSize(size, total + size)
    const buffer = Buffer.from(encoded, 'base64')
    if (buffer.toString('base64') !== encoded) throw httpError(400, msg`人物卡图片格式无效：${file}`)
    checkActorImage(file, buffer)
    total += buffer.length
    pictures.set(file, buffer)
  }
  return { actor: cleanActor({ ...actor, pendingChronicles: undefined }), pictures }
}

function actorImportConflict() {
  return httpError(409, msg`人物库已有同名或同 ID 的人物卡，请选择跳过或另存`, { code: 'ACTOR_IMPORT_CONFLICT' })
}

export function createActors(root) {
  const dir = path.join(root, 'actors')
  const locks = createLocks()
  let writeGuard = null
  const jsonPath = id => {
    if (!VALID_ID.test(id)) throw httpError(400, '无效的人物 ID')
    return path.join(dir, `${id}.json`)
  }
  const assetDir = id => {
    if (!VALID_ID.test(id)) throw httpError(400, '无效的人物 ID')
    return path.join(dir, id)
  }
  const withActor = (id, fn) => {
    if (!id) return fn()
    if (!VALID_ID.test(String(id))) throw httpError(400, '无效的人物 ID')
    return locks(`actor:${id}`, fn)
  }
  const withActors = (ids, fn) => {
    const sorted = [...new Set((Array.isArray(ids) ? ids : [])
      .map(id => String(id ?? ''))
      .filter(id => VALID_ID.test(id)))].sort()
    const acquire = idx => (idx >= sorted.length ? fn() : withActor(sorted[idx], () => acquire(idx + 1)))
    return acquire(0)
  }
  const checkWriteAllowed = async id => {
    if (writeGuard && id && VALID_ID.test(String(id))) await writeGuard(String(id))
  }

  async function saveUnlocked(id, input) {
    await checkWriteAllowed(id || input?.id)
    await mkdir(dir, { recursive: true })
    const prev = id ? await readJsonFile(jsonPath(id)) : null
    if (id && !prev) throw httpError(404, `找不到人物卡：${id}`)
    const next = cleanActor(input, prev)
    await writeJson(jsonPath(next.id), next)
    return next
  }

  async function list() {
    await mkdir(dir, { recursive: true })
    const entries = await readdir(dir, { withFileTypes: true })
    const items = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const data = await readJsonFile(path.join(dir, entry.name))
      if (data?.id) items.push(data)
    }
    return items.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
  }

  async function get(id) {
    const data = await readJsonFile(jsonPath(id))
    if (!data) throw httpError(404, `找不到人物卡：${id}`)
    return data
  }

  async function getMany(ids) {
    const listIds = [...new Set((Array.isArray(ids) ? ids : []).filter(id => VALID_ID.test(String(id ?? ''))))]
    const out = []
    for (const id of listIds) {
      const data = await readJsonFile(jsonPath(id))
      if (data) out.push(data)
    }
    return out
  }

  async function save(id, input) {
    const lockId = id || (VALID_ID.test(String(input?.id ?? '')) ? String(input.id) : '')
    return withActor(lockId, () => saveUnlocked(id, input))
  }

  async function update(id, mutator, { allowMissing = false } = {}) {
    if (!VALID_ID.test(String(id ?? ''))) throw httpError(400, '无效的人物 ID')
    return withActor(id, async () => {
      await checkWriteAllowed(id)
      const current = await readJsonFile(jsonPath(id))
      if (!current) {
        if (allowMissing) return null
        throw httpError(404, `找不到人物卡：${id}`)
      }
      const patch = await mutator(structuredClone(current))
      if (!patch || typeof patch !== 'object') return current
      return saveUnlocked(id, patch)
    })
  }

  /** Restore exact actor snapshot (or remove pre-allocated actor) during transactional batch recovery. */
  async function restore(id, snapshot) {
    if (!VALID_ID.test(String(id ?? ''))) throw httpError(400, '无效的人物 ID')
    return withActor(id, async () => {
      const file = jsonPath(id)
      if (!snapshot) {
        await rm(file, { force: true })
        await rm(assetDir(id), { recursive: true, force: true })
        return null
      }
      await mkdir(dir, { recursive: true })
      await writeJson(file, snapshot)
      return snapshot
    })
  }

  async function exportPackage(id, { includeHistory = false } = {}) {
    return withActor(id, async () => {
      const current = await get(id)
      const files = actorAssetPaths(current)
      const { chronicle, relations, ...profile } = cleanActor({ ...current, pendingChronicles: [] }, current)
      const actor = { ...profile, updatedAt: current.updatedAt, ...(includeHistory ? { chronicle, relations } : {}) }
      const assets = {}
      const bundle = { format: ACTOR_PACKAGE, version: ACTOR_PACKAGE_VERSION, actor, assets }
      let packageBytes = Buffer.byteLength(JSON.stringify(bundle))
      let total = 0
      for (const file of files) {
        const source = path.join(assetDir(id), file)
        let info
        try {
          info = await lstat(source)
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
        }
        if (!info?.isFile()) throw httpError(409, msg`找不到要导出的人物图片：${file}`)
        checkActorAssetSize(info.size, total + info.size)
        const buffer = await readFile(source)
        total += buffer.length
        checkActorAssetSize(buffer.length, total)
        checkActorImage(file, buffer)
        packageBytes += Buffer.byteLength(JSON.stringify(file)) + 4 * Math.ceil(buffer.length / 3) + 4
        if (packageBytes > MAX_ACTOR_PACKAGE) throw httpError(413, msg`文件太大`)
        assets[file] = buffer.toString('base64')
      }
      return bundle
    })
  }

  async function importPackage(bundle, { onConflict } = {}) {
    if (onConflict !== undefined && !['skip', 'copy'].includes(onConflict)) throw httpError(400, msg`无效的人物卡冲突处理方式`)
    if (onConflict === 'skip') return { skipped: true }
    const { actor, pictures } = unpackActorPackage(bundle)
    const id = onConflict === 'copy' ? 'actor_' + randomBytes(6).toString('hex') : actor.id
    const nameKey = name => String(name ?? '').trim().normalize('NFC').toLowerCase()
    const present = file => lstat(file).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    return locks('actor-import', () => withActor(id, async () => {
      await checkWriteAllowed(id)
      const existing = await list()
      const taken = existing.some(item => String(item.id).toLowerCase() === id.toLowerCase()
        || (onConflict !== 'copy' && nameKey(item.name ?? '') === nameKey(actor.name)))
      if (taken || await present(jsonPath(id)) || await present(assetDir(id))) throw actorImportConflict()

      const folder = assetDir(id)
      if (pictures.size) await mkdir(folder)
      try {
        for (const [file, buffer] of pictures) {
          const target = path.join(folder, file)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, buffer, { flag: 'wx' })
        }
        return { actor: await saveUnlocked(null, { ...actor, id }) }
      } catch (error) {
        if (pictures.size) await rm(folder, { recursive: true, force: true })
        throw error
      }
    }))
  }

  async function remove(id) {
    return withActor(id, async () => {
      await checkWriteAllowed(id)
      const file = jsonPath(id)
      const exists = await readJsonFile(file)
      if (!exists) throw httpError(404, `找不到人物卡：${id}`)
      await rm(file, { force: true })
      await rm(assetDir(id), { recursive: true, force: true })
      return { ok: true, id }
    })
  }

  async function saveAvatar(id, buffer, mime = 'image/png') {
    return withActor(id, async () => {
      await checkWriteAllowed(id)
      const actor = await get(id)
      const ext = MIME_EXT[String(mime).toLowerCase()] ?? '.png'
      const filename = `avatar${ext}`
      const folder = assetDir(id)
      await mkdir(folder, { recursive: true })
      if (actor.avatar && actor.avatar !== filename && VALID_FILE.test(actor.avatar)) {
        await rm(path.join(folder, actor.avatar), { force: true })
      }
      await writeFile(path.join(folder, filename), buffer)
      return saveUnlocked(id, { avatar: filename })
    })
  }

  async function saveSprite(id, rawName, buffer, mime = 'image/png') {
    return withActor(id, async () => {
      await checkWriteAllowed(id)
      const actor = await get(id)
      const ext = MIME_EXT[String(mime).toLowerCase()] ?? '.png'
      const base = String(rawName ?? 'sprite').replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5-]/g, '_').slice(0, 40) || 'sprite'
      const filename = `${base}_${randomBytes(3).toString('hex')}${ext}`
      const folder = path.join(assetDir(id), 'sprites')
      await mkdir(folder, { recursive: true })
      await writeFile(path.join(folder, filename), buffer)
      const sprites = [...(actor.sprites ?? []), filename]
      return saveUnlocked(id, { sprites })
    })
  }

  async function removeSprite(id, filename) {
    if (!VALID_FILE.test(filename)) throw httpError(400, '无效的文件名')
    return withActor(id, async () => {
      await checkWriteAllowed(id)
      const actor = await get(id)
      await rm(path.join(assetDir(id), 'sprites', filename), { force: true })
      return saveUnlocked(id, { sprites: (actor.sprites ?? []).filter(s => s !== filename) })
    })
  }

  async function readAsset(id, relPath) {
    const clean = String(relPath ?? '').replace(/^\/+/, '')
    if (!clean || clean.includes('..')) throw httpError(400, '无效的路径')
    const target = path.resolve(assetDir(id), clean)
    const base = path.resolve(assetDir(id))
    if (!target.startsWith(base + path.sep)) throw httpError(403, '禁止访问')
    try {
      const buffer = await readFile(target)
      const ext = path.extname(target).toLowerCase()
      const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/png'
      return { buffer, mime }
    } catch {
      throw httpError(404, '找不到人物图片')
    }
  }

  const mergeUniqueList = (existing, additions, limit = 40) => {
    const clean = Array.isArray(additions) ? additions.map(s => String(s ?? '').trim()).filter(Boolean) : []
    return clean.length ? [...new Set([...(existing ?? []), ...clean])].slice(0, limit) : existing
  }

  async function appendChronicle(id, entry, sheetDelta = null, relationUpdate = null, receipt = null) {
    return withActor(id, async () => {
      await checkWriteAllowed(id)
      const actor = await get(id)
      if (entry?.sourceChatId && entry.sourceNodeId && actor.chronicle?.some(row => row.sourceChatId === entry.sourceChatId && row.sourceNodeId === entry.sourceNodeId)) {
        if (receipt) receipt.duplicate = true
        return actor
      }
      const nextSheets = structuredClone(actor.sheets ?? {})
      if (sheetDelta?.coc7 && nextSheets.coc7) {
        const d = sheetDelta.coc7
        if (Number.isFinite(Number(d.hpDelta))) nextSheets.coc7.hp = Math.max(0, Math.min(99, nextSheets.coc7.hp + Math.round(Number(d.hpDelta))))
        if (Number.isFinite(Number(d.sanDelta))) nextSheets.coc7.san = Math.max(0, Math.min(99, nextSheets.coc7.san + Math.round(Number(d.sanDelta))))
        if (Number.isFinite(Number(d.luckDelta))) nextSheets.coc7.luck = Math.max(0, Math.min(99, nextSheets.coc7.luck + Math.round(Number(d.luckDelta))))
        nextSheets.coc7.items = mergeUniqueList(nextSheets.coc7.items, d.addItems, 40)
      }
      if (sheetDelta?.native && nextSheets.native) {
        const d = sheetDelta.native
        if (d.rank) nextSheets.native.rank = cleanText(d.rank, 60)
        nextSheets.native.items = mergeUniqueList(nextSheets.native.items, d.addItems, 40)
        nextSheets.native.skills = mergeUniqueList(nextSheets.native.skills, d.addSkills, 40)
        nextSheets.native.equipment = mergeUniqueList(nextSheets.native.equipment, d.addEquipment, 40)
        nextSheets.native.statuses = mergeUniqueList(nextSheets.native.statuses, d.addStatuses, 20)
      }
      const nextRelations = structuredClone(actor.relations ?? {})
      const candidateId = entry && typeof entry === 'object'
        ? (VALID_ID.test(String(entry.id ?? '')) ? String(entry.id) : randomBytes(6).toString('hex'))
        : ''
      const entryWithId = candidateId ? { ...entry, id: candidateId } : entry
      if (relationUpdate && typeof relationUpdate === 'object') {
        const key = cleanText(relationUpdate.targetKey || 'player', 64) || 'player'
        const current = nextRelations[key]
        const scoped = receipt?.scope && entryWithId?.sourcePlayer
        const visible = scoped ? actorAt(actor, receipt.scope).relations : nextRelations
        const prevRel = visible[key] ?? visible.player
        if (!current?.locked && !prevRel?.locked) {
          const impression = cleanText(relationUpdate.impression, 180)
          const bond = cleanText(relationUpdate.bond, 30)
          const attitude = cleanText(relationUpdate.attitude, 30)
          if (impression || bond || attitude) {
            nextRelations[key] = {
              label: cleanText(relationUpdate.label, 40) || prevRel?.label || '',
              bond: bond || prevRel?.bond || '',
              attitude: attitude || prevRel?.attitude || '',
              impression: impression || prevRel?.impression || '',
              locked: false,
              updatedAt: new Date().toISOString().slice(0, 10),
            }
            if (scoped) {
              entryWithId.relation = { ...nextRelations[key] }
              nextRelations[key].originId = candidateId
              const base = current?.originId ? current.base : current
              if (base) nextRelations[key].base = base
            }
          }
        }
      }
      const beforeChronicle = structuredClone(actor.chronicle ?? [])
      const stageOp = receipt && typeof receipt === 'object' && VALID_ID.test(String(receipt.stageOp ?? ''))
        ? String(receipt.stageOp)
        : ''
      if (stageOp && entryWithId) {
        const cleanedEntry = cleanChronicle([entryWithId])[0]
        const prevPending = Array.isArray(actor.pendingChronicles) ? actor.pendingChronicles : []
        const pendingChronicles = [
          ...prevPending.filter(p => p?.opId !== stageOp),
          ...(cleanedEntry ? [{ opId: stageOp, entry: cleanedEntry }] : []),
        ]
        const saved = await saveUnlocked(id, { pendingChronicles, sheets: nextSheets, relations: nextRelations })
        receipt.stagedOp = stageOp
        receipt.addedId = cleanedEntry?.id || ''
        receipt.evicted = []
        return saved
      }
      const nextChronicle = cleanChronicle([...beforeChronicle, entryWithId])
      const saved = await saveUnlocked(id, { chronicle: nextChronicle, sheets: nextSheets, relations: nextRelations })
      if (receipt && typeof receipt === 'object') {
        const keptIds = new Set((saved.chronicle ?? []).map(e => e.id))
        receipt.addedId = candidateId && keptIds.has(candidateId) ? candidateId : ''
        receipt.evicted = beforeChronicle
          .map((oldEntry, idx) => ({ entry: oldEntry, idx }))
          .filter(({ entry: oldEntry }) => !keptIds.has(oldEntry.id))
      }
      return saved
    })
  }

  function toPersonaCompat(actor, { ruleSystem = 'all', castActors = [] } = {}) {
    if (!actor) return null
    return {
      id: actor.id,
      name: actor.name,
      description: actorPromptBlock(actor, { roleLabel: '玩家角色', isPlayer: true, ruleSystem, castActors }),
    }
  }

  /** Batch assign actors into `group`, or rename/dissolve `fromGroup` into `toGroup`. */
  async function batchGroup({ ids = [], group = '', fromGroup, toGroup = '' } = {}) {
    const all = await list()
    let targets = []
    let nextGroup = ''
    if (typeof fromGroup === 'string') {
      const srcGroup = cleanText(fromGroup, 40)
      nextGroup = cleanText(toGroup, 40)
      if (!srcGroup || srcGroup === nextGroup) return { updated: 0, actors: [] }
      targets = all.filter(a => (a.group ?? '') === srcGroup)
    } else {
      const idSet = new Set(Array.isArray(ids) ? ids.map(String) : [])
      if (!idSet.size) return { updated: 0, actors: [] }
      nextGroup = cleanText(group, 40)
      targets = all.filter(a => idSet.has(a.id) && (a.group ?? '') !== nextGroup)
    }
    const updated = []
    for (const actor of targets) {
      updated.push(await save(actor.id, { group: nextGroup }))
    }
    return { updated: updated.length, actors: updated }
  }

  return {
    list,
    get,
    getMany,
    save,
    update,
    restore,
    withActors,
    setWriteGuard: fn => { writeGuard = fn },
    batchGroup,
    remove,
    saveAvatar,
    saveSprite,
    removeSprite,
    readAsset,
    exportPackage,
    importPackage,
    appendChronicle,
    cleanActor,
    cleanChronicle,
    toPersonaCompat,
  }
}
