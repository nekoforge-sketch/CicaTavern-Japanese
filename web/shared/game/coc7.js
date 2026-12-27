import { REASONING, asideBlocks, otherChoices, replyBlocks } from '../basic.js'

// CoC7 uses its own sheet and percentile checks. Skill identifiers follow StoryDev.
export const COC7 = 'coc7'
export const COC7_VERSION = 'coc7-core-1'

export const COC_ATTRIBUTES = {
  str: '力量', con: '体质', siz: '体型', dex: '敏捷',
  app: '外貌', int: '智力', pow: '意志', edu: '教育',
}

export const COC_SKILLS = {
  spotHidden: ['侦查', 25], listen: ['聆听', 20], libraryUse: ['图书馆使用', 20],
  psychology: ['心理学', 10], persuade: ['说服', 10], charm: ['魅惑', 15],
  fastTalk: ['话术', 5], intimidate: ['恐吓', 15], stealth: ['潜行', 20],
  firstAid: ['急救', 30], medicine: ['医学', 1], occult: ['神秘学', 5],
  cthulhuMythos: ['克苏鲁神话', 0], history: ['历史', 5], archaeology: ['考古学', 1],
  anthropology: ['人类学', 1], naturalWorld: ['博物学', 10], law: ['法律', 5],
  creditRating: ['信用评级', 0], accounting: ['会计', 5], appraise: ['估价', 5],
  electricalRepair: ['电气维修', 10], mechanicalRepair: ['机械维修', 10],
  locksmith: ['锁匠', 1], driveAuto: ['汽车驾驶', 20], navigate: ['导航', 10],
  track: ['追踪', 10], survival: ['生存', 10], disguise: ['乔装', 5],
  sleightOfHand: ['妙手', 10], climb: ['攀爬', 20], jump: ['跳跃', 20],
  swim: ['游泳', 20], throw: ['投掷', 20], brawl: ['斗殴', 25],
  dodge: ['闪避', 'dex/2'], firearmsHandgun: ['手枪', 20], firearmsRifle: ['步枪／霰弹枪', 25],
  languageOwn: ['母语', 'edu'], languageOther: ['其他语言', 1],
}

export const COC_DIFFICULTIES = ['regular', 'hard', 'extreme']
const COMBAT_SKILLS = new Set(['brawl', 'dodge', 'firearmsHandgun', 'firearmsRifle'])

const PROFILES = {
  journalist: { attributes: [45, 55, 50, 60, 60, 70, 60, 65], skills: { spotHidden: 65, listen: 55, libraryUse: 60, psychology: 55, persuade: 60, charm: 55, history: 40, creditRating: 30, driveAuto: 40 } },
  detective: { attributes: [60, 60, 55, 65, 45, 70, 55, 60], skills: { spotHidden: 70, listen: 60, psychology: 55, persuade: 50, stealth: 55, locksmith: 40, law: 45, brawl: 55, firearmsHandgun: 45, creditRating: 30 } },
  doctor: { attributes: [40, 55, 50, 55, 55, 65, 65, 75], skills: { firstAid: 70, medicine: 70, psychology: 50, libraryUse: 55, persuade: 40, naturalWorld: 45, listen: 45, spotHidden: 50, creditRating: 40 } },
}

export const COC_PROFILES = Object.keys(PROFILES)
export const CUSTOM_SKILL_KEY = /^[a-zA-Z0-9_-]{1,32}$/
const percent = (value, base) => Number.isInteger(value) && value >= 0 && value <= 99 ? value : base

const PROFILE_ALIASES = { 记者: 'journalist', 私家侦探: 'detective', 侦探: 'detective', 医生: 'doctor' }
const SKILL_BY_ZH = Object.fromEntries(Object.entries(COC_SKILLS).map(([key, [label]]) => [label, key]))
SKILL_BY_ZH['图书馆利用'] = 'libraryUse'
SKILL_BY_ZH['母语（英语）'] = 'languageOwn'
SKILL_BY_ZH['驾驶'] = 'driveAuto'

/**
 * Normalize an actor/PC CoC7 sheet (which may use `'investigator'` or Chinese skill keys)
 * into the canonical `{ profile, attributes, skills, customSkills, luck }` shape required by CoC7 setups.
 */
export function normalizeCocInput(value) {
  if (!value || typeof value !== 'object') return value
  const rawProfile = typeof value.profile === 'string' ? value.profile.trim() : ''
  const mappedProfile = PROFILE_ALIASES[rawProfile] ?? rawProfile
  const profile = Object.hasOwn(PROFILES, mappedProfile) ? mappedProfile : 'journalist'
  const attributes = {}
  if (value.attributes && typeof value.attributes === 'object' && !Array.isArray(value.attributes)) {
    for (const [key, score] of Object.entries(value.attributes)) {
      const n = Number(score)
      if (Object.hasOwn(COC_ATTRIBUTES, key) && Number.isFinite(n)) {
        attributes[key] = Math.max(0, Math.min(99, Math.trunc(n)))
      }
    }
  }
  const skills = {}
  const customSkills = cleanCustomSkills(value.customSkills)
  let diyIdx = 1
  if (value.skills && typeof value.skills === 'object' && !Array.isArray(value.skills)) {
    for (const [rawKey, score] of Object.entries(value.skills)) {
      const n = Number(score)
      if (!Number.isFinite(n)) continue
      const val = Math.max(0, Math.min(99, Math.trunc(n)))
      const key = String(rawKey).trim()
      if (Object.hasOwn(COC_SKILLS, key)) skills[key] = val
      else if (Object.hasOwn(SKILL_BY_ZH, key)) skills[SKILL_BY_ZH[key]] = val
      else if (key.length > 0 && key.length <= 40) {
        while (`diy_${diyIdx}` in customSkills) diyIdx++
        customSkills[`diy_${diyIdx}`] = { name: key, value: val }
      }
    }
  }
  const rawLuck = Number(value.luck)
  return {
    ...value,
    profile,
    luck: Number.isFinite(rawLuck) ? Math.max(0, Math.min(99, Math.trunc(rawLuck))) : 55,
    attributes,
    skills,
    ...(Object.keys(customSkills).length ? { customSkills } : {}),
  }
}

export function cleanCustomSkills(raw, { strict = false } = {}) {
  if (raw == null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    if (strict) throw new TypeError('invalid customSkills')
    return {}
  }
  const out = {}
  for (const [key, item] of Object.entries(raw)) {
    const validKey = CUSTOM_SKILL_KEY.test(key) && !Object.hasOwn(COC_SKILLS, key)
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    const value = item?.value
    const valid = validKey && name.length > 0 && name.length <= 40 && Number.isInteger(value) && value >= 0 && value <= 99
    if (!valid) {
      if (strict) throw new TypeError('invalid customSkills')
      continue
    }
    out[key] = { name, value }
  }
  return out
}

export function investigatorOf(profile, edits = {}) {
  const preset = PROFILES[Object.hasOwn(PROFILES, profile) ? profile : 'journalist']
  const attributes = Object.fromEntries(Object.keys(COC_ATTRIBUTES).map((key, index) => [
    key, percent(edits.attributes?.[key], preset.attributes[index]),
  ]))
  const skills = Object.fromEntries(Object.entries(COC_SKILLS).map(([key, [, base]]) => {
    const chance = base === 'dex/2' ? Math.floor(attributes.dex / 2) : base === 'edu' ? attributes.edu : base
    return [key, percent(edits.skills?.[key], preset.skills[key] ?? chance)]
  }))
  const customSkills = cleanCustomSkills(edits.customSkills)
  return { attributes, skills, ...(Object.keys(customSkills).length ? { customSkills } : {}) }
}

export const cocMaxHp = sheet => Math.floor((sheet.attributes.con + sheet.attributes.siz) / 10)
export const cocMaxMp = sheet => Math.floor(sheet.attributes.pow / 5)
export const cocMaxSan = sheet => 99 - sheet.skills.cthulhuMythos
export const canPushCheck = (kind, key) => kind === 'attribute' || (kind === 'skill' && !COMBAT_SKILLS.has(key))
export const targetForDifficulty = (value, difficulty) => difficulty === 'hard' ? Math.floor(value / 2) : difficulty === 'extreme' ? Math.floor(value / 5) : value

// StoryDev's core success levels, including the difficulty-adjusted fumble boundary.
export function classifyPercentile(value, target, difficulty) {
  const threshold = targetForDifficulty(target, difficulty)
  const fumble = value === 100 || (threshold < 50 && value >= 96)
  let level = 'failure'
  if (fumble) level = 'fumble'
  else if (value === 1) level = 'critical'
  else if (value <= Math.floor(target / 5)) level = 'extreme'
  else if (value <= Math.floor(target / 2)) level = 'hard'
  else if (value <= target) level = 'regular'
  return { value, level, success: !fumble && (value === 1 || value <= threshold) }
}

export function rollPercentile({ target, difficulty, bonus, penalty }, draw) {
  const net = bonus - penalty
  const units = draw(0, 10)
  const tens = Array.from({ length: 1 + Math.abs(net) }, () => draw(0, 10))
  const candidates = tens.map(ten => (10 * ten + units) || 100)
  const value = net < 0 ? Math.max(...candidates) : Math.min(...candidates)
  return { ...classifyPercentile(value, target, difficulty), units, tens, candidates }
}

// Ignore proposals in code, thought, choices and bookkeeping.
const HIDDEN = /\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|<(think|thinking|reasoning|self_check|choices|选项|updatevariable|state|script|time_box)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi
const NPC_CONTROL = /<coc_npc\b[^>]*>[\s\S]*?(?:<\/coc_npc\s*>|$)/gi
const PROPOSAL = /^[ \t]*(?:\*\*)?【CoC(?:7)?[|｜]([^】\n]{1,280})】(?:\*\*)?[ \t]*$/im
const CONTROL = /^[ \t]*(?:\*\*)?【CoC(?:7)?[|｜][^\n]*|^[ \t]*(?:\*\*)?【(?:C|Co|CoC|CoC7)?[ \t]*$/im
const blank = text => text.replace(/[^\n]/g, ' ')

export function readCocReply(text) {
  const source = String(text ?? '')
  let open = source.replace(REASONING, blank).replace(HIDDEN, blank)
  const blocks = replyBlocks(open)
  for (const block of asideBlocks(open, blocks)) {
    // This explicit game update can go just outside the story wrapper.
    if (block.name.toLowerCase() !== 'coc_npc') {
      open = open.slice(0, block.start) + blank(open.slice(block.start, block.end)) + open.slice(block.end)
    }
  }
  const { choices } = otherChoices(open.replace(NPC_CONTROL, blank))
  if (choices.length) {
    open = open.split('\n').map(line => (choices.some(choice => line.includes(choice)) ? blank(line) : line)).join('\n')
  }
  const story = open.replace(NPC_CONTROL, blank)
  const control = CONTROL.exec(story)
  if (!control) return { text: source, fields: null, npcText: open }

  const found = PROPOSAL.exec(story)
  const end = control.index
  const closing = blocks.filter(block => block.inner <= end && end < block.close && block.end > block.close)
    .map(block => source.slice(block.close, block.end))
  return {
    text: [source.slice(0, end).trimEnd(), ...closing].join('\n'),
    fields: found?.index === end ? found[1].split(/[|｜]/).map(field => field.trim()) : [],
    npcText: open.slice(0, end),
  }
}

export function hideCocProposal(text) {
  return readCocReply(text).text
}
