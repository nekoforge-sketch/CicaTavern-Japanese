// CoC7 is stored on Cica's chat tree, separately from the native game sheet.
import { randomInt } from 'node:crypto'
import {
  COC7, COC7_VERSION, COC_ATTRIBUTES, COC_DIFFICULTIES, COC_PROFILES, COC_SKILLS,
  canPushCheck, classifyPercentile, cleanCustomSkills, cocMaxHp, cocMaxMp, cocMaxSan,
  investigatorOf, readCocReply, rollPercentile, targetForDifficulty,
} from '../web/shared/game/coc7.js'
import { httpError } from './store.mjs'
import { msg } from './i18n.mjs'
import { cleanCombatDelta, combatHealth, combatPrompt, EMPTY_COMBAT, meleeCheck, meleeLine, meleeOutcome, mergeCombatDelta, settleMelee, validateMelee } from './coc7-combat.mjs'

export function investigatorSetup(value) {
  const { profile, name, luck = 55, spendLuck } = value ?? {}
  if (!COC_PROFILES.includes(profile) || typeof name !== 'string' || !name.trim() || name.length > 40 ||
      !Number.isInteger(luck) || luck < 0 || luck > 99) {
    throw httpError(400, msg`请填写调查员姓名和 0–99 的幸运值`)
  }
  for (const [field, keys] of [['attributes', COC_ATTRIBUTES], ['skills', COC_SKILLS]]) {
    const edits = value[field] ?? {}
    if (typeof edits !== 'object' || Array.isArray(edits) ||
        Object.entries(edits).some(([key, score]) => !Object.hasOwn(keys, key) || !Number.isInteger(score) || score < 0 || score > 99)) {
      throw httpError(400, msg`调查员的属性与技能需要填写 0–99 的整数`)
    }
  }
  try { cleanCustomSkills(value?.customSkills, { strict: true }) } catch {
    throw httpError(400, msg`调查员的属性与技能需要填写 0–99 的整数`)
  }
  const sheet = investigatorOf(profile, value)
  if (!cocMaxHp(sheet) || !sheet.attributes.pow) throw httpError(400, msg`调查员的生命和意志必须大于零`)
  return { profile, name: name.trim(), ...sheet, luck, spendLuck: spendLuck === true }
}

export function newCoC(value) {
  const { profile, luck, spendLuck, ...investigator } = investigatorSetup(value)
  return {
    system: COC7, version: COC7_VERSION, profile, investigator, spendLuck,
    initial: { hp: cocMaxHp(investigator), mp: cocMaxMp(investigator), san: Math.min(investigator.attributes.pow, cocMaxSan(investigator)), luck },
  }
}

export const isCoC = chat => chat?.coc7?.system === COC7 && chat.coc7.version === COC7_VERSION
export const resourcesAt = (chat, node) => node.cocState ?? chat.coc7.initial

function lossOf(text) {
  if (/^\d{1,2}$/.test(text)) return { text, count: 0, sides: 0, add: Number(text) }
  const match = /^([1-9]|10)d([2-9]|[1-9]\d|100)([+-]\d{1,2})?$/i.exec(text ?? '')
  if (!match) return null
  const [, count, sides, add = '0'] = match
  return { text: text.toUpperCase(), count: Number(count), sides: Number(sides), add: Number(add) }
}

function sanLoss(expression, max, draw) {
  const { text, count, sides, add } = lossOf(expression)
  const dice = max ? [] : Array.from({ length: count }, () => draw(1, sides + 1))
  const total = Math.max(0, (max ? count * sides : dice.reduce((sum, die) => sum + die, 0)) + add)
  return { expression: text, dice, total, ...(max ? { maximized: true } : {}) }
}

/** A portable story must carry the same sheet and bounded values as a saved local game. */
export function readCoCArchive({ coc7, cocState, cocCheck }) {
  if (!coc7) return null
  if (!isCoC({ coc7 })) throw httpError(400, msg`这个 CoC7 存档的规则版本无法读取`)
  const game = newCoC({ ...coc7.investigator, profile: coc7.profile, luck: coc7.initial?.luck, spendLuck: coc7.spendLuck })
  const valid = (value, max) => Number.isInteger(value) && value >= 0 && value <= max
  if (!['hp', 'mp', 'san', 'luck'].every(key => valid(cocState?.[key], game.initial[key]))) {
    throw httpError(400, msg`CoC7 存档里的调查员状态无效`)
  }
  const combatHp = combatHealth(cocState.combatHp)
  const combatDelta = cleanCombatDelta(cocState.combatDelta)
  const state = { hp: cocState.hp, mp: cocState.mp, san: cocState.san, luck: cocState.luck, ...(combatHp ? { combatHp } : {}), ...(combatDelta ? { combatDelta } : {}) }
  if (cocCheck?.kind === 'melee') validateMelee(cocCheck, state)
  else if (cocCheck) {
    const { kind, key, target, difficulty, bonus, penalty, result, loss, accepted } = cocCheck
    const expected = { skill: game.investigator.skills[key] ?? game.investigator.customSkills?.[key]?.value, attribute: game.investigator.attributes[key], san: state.san, luck: state.luck }[kind]
    const ready = target === expected && valid(target, 99) && COC_DIFFICULTIES.includes(difficulty) && valid(bonus, 2) && valid(penalty, 2)
    const sane = kind !== 'san' || (Array.isArray(loss) && loss.length === 2 && loss.every(expression => lossOf(expression)))
    const rolled = result && valid(result.value, 100) && result.value > 0 && valid(result.units, 9) &&
      Array.isArray(result.tens) && result.tens.length === 1 + Math.abs(bonus - penalty) && result.tens.every(face => valid(face, 9)) &&
      Array.isArray(result.candidates) && result.candidates.length === result.tens.length &&
      (kind === 'san' ? valid(result.loss?.total, 1100) : !result.loss) &&
      (result.luckSpent == null || valid(result.luckSpent, state.luck))
    if (!ready || !sane || (result && !rolled) || (accepted && !rolled)) {
      throw httpError(400, msg`CoC7 存档里的待处理检定无效`)
    }
  }
  return { game, state, check: cocCheck }
}

const NPC_BLOCK = /<coc_npc\b[^>]*>([\s\S]*?)<\/coc_npc\s*>/gi

function extractNpcUpdates(written) {
  const updates = []
  for (const match of String(written ?? '').matchAll(NPC_BLOCK)) {
    try {
      const parsed = JSON.parse(match[1].trim())
      if (Array.isArray(parsed)) updates.push(...parsed)
      else if (parsed && typeof parsed === 'object') updates.push(parsed)
    } catch {}
  }
  return updates
}

// The model names the skill and circumstances. The target comes from the saved sheet.
export function cutAtCoC(chat, written, resources, combat = EMPTY_COMBAT) {
  const { text, fields, npcText } = readCocReply(written)
  const updates = extractNpcUpdates(npcText)
  const nextResources = updates.length ? mergeCombatDelta(combat, resources, updates) : resources
  const cleanText = text.replace(NPC_BLOCK, '').replace(/\n{3,}/g, '\n\n').trimEnd()
  if (!fields) return { text: cleanText, check: null, resources: nextResources }
  const [kind, key, difficulty, modifier, push, ...extra] = fields
  const { investigator } = chat.coc7
  let check
  if (kind === 'melee') {
    check = meleeCheck(chat.coc7, combat, fields.slice(1), nextResources)
  } else if (kind === 'san' && fields.length === 3 && lossOf(key) && lossOf(difficulty)) {
    check = { kind, target: nextResources.san, difficulty: 'regular', bonus: 0, penalty: 0, loss: [key, difficulty] }
  } else if (kind === 'luck' && fields.length === 1) {
    check = { kind, target: nextResources.luck, difficulty: 'regular', bonus: 0, penalty: 0 }
  } else {
    const scores = kind === 'skill' ? investigator.skills : kind === 'attribute' ? investigator.attributes : null
    const custom = kind === 'skill' ? investigator.customSkills?.[key] : null
    if ((scores && Object.hasOwn(scores, key) || custom) && COC_DIFFICULTIES.includes(difficulty) &&
        /^(?:[+-][12]|0)$/.test(modifier ?? '0') && !extra.length &&
        (!push || (push.length <= 100 && canPushCheck(kind, key)))) {
      const dice = Number(modifier ?? 0)
      check = {
        kind, key, ...(custom ? { label: custom.name } : {}),
        difficulty, target: custom ? custom.value : scores[key],
        bonus: Math.max(0, dice), penalty: Math.max(0, -dice), ...(push ? { push } : {}),
      }
    }
  }
  if (!check) throw httpError(502, msg`守秘人的 CoC7 检定指令无效，请重试这一轮`)
  return { text: cleanText, check, resources: nextResources }
}

export function coCOutcome(check, action, value, resources, spendLuck, draw = randomInt) {
  if (check.kind === 'melee') return meleeOutcome(check, action, value, draw)
  const old = check.result
  if (action === 'roll') {
    if (old) return check
    const result = rollPercentile(check, draw)
    if (check.kind === 'san') result.loss = sanLoss(check.loss[result.success ? 0 : 1], result.level === 'fumble', draw)
    return { ...check, result }
  }
  if (action === 'accept' && check.accepted) return check
  if (action === 'push' && old?.pushed && old.approach === (typeof value === 'string' ? value.trim() : '')) return check
  if (action === 'luck' && old?.luckSpent && old.luckSpent === value) return check
  if (!old || check.accepted) throw httpError(409, msg`这项检定现在不能更改`)
  if (action === 'accept') return { ...check, accepted: true }
  if (action === 'push' && check.push && !old.success && old.level !== 'fumble' && !old.luckSpent && !old.pushed &&
      typeof value === 'string' && value.trim() && value.length <= 120) {
    return { ...check, first: old, result: { ...rollPercentile(check, draw), pushed: true, approach: value.trim() } }
  }
  const cost = old.value - targetForDifficulty(check.target, check.difficulty)
  if (action === 'luck' && spendLuck && canPushCheck(check.kind, check.key) && !old.success &&
      old.level !== 'fumble' && !old.pushed && !old.luckSpent && cost === value && cost > 0 &&
      cost <= resources.luck && old.value - cost >= 2) {
    return { ...check, first: old, result: { ...old, ...classifyPercentile(old.value - cost, check.target, check.difficulty), luckSpent: cost } }
  }
  throw httpError(409, msg`这项检定现在不能更改`)
}

export function settleCoC(check, resources) {
  if (!check?.accepted) return resources
  if (check.kind === 'melee') return settleMelee(check, resources)
  return {
    ...resources,
    san: Math.max(0, resources.san - (check.result.loss?.total ?? 0)),
    luck: resources.luck - (check.result.luckSpent ?? 0),
  }
}

const LABELS = { san: '理智', luck: '幸运' }
const LEVELS = { critical: '大成功', extreme: '极难成功', hard: '困难成功', regular: '普通成功', failure: '失败', fumble: '大失败' }
const labelOf = check => check.label ?? LABELS[check.kind] ?? COC_ATTRIBUTES[check.key] ?? COC_SKILLS[check.key]?.[0] ?? check.key

export function coCLine(check) {
  if (check.kind === 'melee') return meleeLine(check)
  const result = check.result
  const threshold = targetForDifficulty(check.target, check.difficulty)
  const consequences = [
    result.loss ? 'SAN −' + result.loss.total : '',
    result.luckSpent ? '消耗幸运 ' + result.luckSpent : '',
    result.pushed ? '孤注一掷，做法：' + result.approach : '',
  ].filter(Boolean)
  return [labelOf(check) + ' D100 ' + result.value + ' / ' + threshold, LEVELS[result.level], result.success ? '检定通过' : '检定未通过', ...consequences].join(' · ')
}

export function coCPrompt(chat, resources, check = null, combat = EMPTY_COMBAT) {
  const { investigator } = chat.coc7
  const scores = (map, values) => Object.entries(map).map(([key, label]) => key + '(' + (Array.isArray(label) ? label[0] : label) + ')=' + values[key]).join('，')
  const instructions = [
    '本局按 CoC7 调查规则。你是守秘人，扮演环境和 NPC。玩家控制调查员。',
    '常规检定只在玩家尝试的行动有风险且结果不确定时提议。检定标记独占最后一行，写完立刻停止，等程序掷骰。可先写环境和失败风险，不写行动成败。',
    '技能：【CoC|skill|spotHidden|hard|0】。属性：【CoC|attribute|dex|regular|+1】。难度 regular/hard/extreme，最后一栏是净奖惩骰 -2 到 +2。允许孤注一掷时可追加一栏，写明更严重的失败代价。战斗类技能、幸运和理智不允许孤注一掷。',
    '遇到恐怖时用【CoC|san|0|1d6】，依次是成功和失败的理智损失。幸运检定用【CoC|luck】。',
    '用人物表列出的技能或属性键。程序掷骰并记录 SAN、幸运和近战 HP。不要用其他骰子标记、另算骰点或用正文改人物表数值。枪战、追逐、疯狂和规则未覆盖的伤势由叙述裁量。',
    ...combatPrompt(chat.coc7, combat, resources),
  ]
  if (check) {
    instructions.push('本轮已确认的程序结果：' + coCLine(check) + '。按成败和代价直接续写。不要重掷同一检定。')
    if (check.kind === 'melee') instructions.push('这次近战已结算，命中、伤害和 HP 以程序结果为准。若战斗继续，只能提议新的动作；HP 为 0 的人物已经倒下。')
    if (check.result.pushed && !check.result.success) instructions.push('执行孤注一掷之前声明的失败后果：' + check.push)
    if (check.kind === 'san') instructions.push('本次恐怖的理智损失已结算。不要对同一遭遇再提议理智检定。')
  }
  instructions.push('调查员：' + investigator.name + '。HP ' + resources.hp + '，MP ' + resources.mp + '，SAN ' + resources.san + '，幸运 ' + resources.luck + '。')
  const customSkills = Object.entries(investigator.customSkills ?? {}).map(([key, item]) => key + '(' + item.name + ')=' + item.value).join('，')
  instructions.push('属性：' + scores(COC_ATTRIBUTES, investigator.attributes) + '。', '技能：' + scores(COC_SKILLS, investigator.skills) + (customSkills ? '，' + customSkills : '') + '。')
  return { text: instructions.join('\n'), reminder: '' }
}
