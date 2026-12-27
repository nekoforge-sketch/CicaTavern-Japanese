import { randomInt } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { COC_ATTRIBUTES, COC_SKILLS, cleanCustomSkills, cocMaxHp, rollPercentile } from '../web/shared/game/coc7.js'
import { httpError, newId } from './store.mjs'
import { msg } from './i18n.mjs'

export const PLAYER = 'player'
export const MAX_COMBATANTS = 24
export const EMPTY_COMBAT = { roster: [], playerWeapon: null }
const MAX_ATTRIBUTE = 999
const MAX_SKILL = 999
const MAX_HP = 999
const idPattern = /^[a-zA-Z0-9_-]{1,40}$/
const validId = id => typeof id === 'string' && idPattern.test(id) && !Object.hasOwn(Object.prototype, id)
const bound = (value, max) => Number.isInteger(value) && value >= 0 && value <= max
const record = value => value && typeof value === 'object' && !Array.isArray(value)
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
const badRoster = () => httpError(400, msg`请检查参战角色的名称、数值和武器伤害`)

export function damageDice(value) {
  const expression = String(value ?? '').replace(/\s+/g, '').toUpperCase()
  if (/^-?\d{1,3}$/.test(expression)) return { expression, count: 0, sides: 0, modifier: Number(expression) }
  const parts = /^([12]\d|[1-9])?D([2-9]|[1-9]\d|100)([+-]\d{1,3})?$/.exec(expression)
  if (!parts) return null
  const [, count = '1', sides, modifier = '0'] = parts
  return { expression: count + 'D' + sides + (Number(modifier) ? modifier : ''), count: Number(count), sides: Number(sides), modifier: Number(modifier) }
}

function cleanWeapon(value) {
  const name = text(value?.name, 40)
  const damage = damageDice(value?.damage)
  if (!name || !damage || damage.modifier < 0 && !damage.count) return null
  return { name, damage: damage.expression, impale: value.impale === true, addBonus: value.addBonus !== false }
}

export function cleanCombat(value, { strict = false, known = [] } = {}) {
  if (!record(value)) {
    if (strict) throw badRoster()
    return null
  }
  const playerWeapon = cleanWeapon(value.playerWeapon)
  if (strict && value.playerWeapon != null && !playerWeapon) throw badRoster()
  const input = Array.isArray(value.roster) ? value.roster : []
  if (strict && (!Array.isArray(value.roster) || input.length > MAX_COMBATANTS)) throw badRoster()
  const roster = []
  const ids = new Set([PLAYER])
  const names = new Set()
  for (const raw of input.slice(0, MAX_COMBATANTS)) {
    const name = text(raw?.name, 40)
    if (!name || names.has(name) || !['ally', 'enemy'].includes(raw.side)) {
      if (strict) throw badRoster()
      continue
    }
    const preferred = known.find(actor => actor.id === raw.id)?.id ?? known.find(actor => actor.name === name)?.id ?? raw.id
    const id = validId(preferred) && !ids.has(preferred) ? preferred : newId()
    const attributes = Object.fromEntries(Object.keys(COC_ATTRIBUTES).map(key => [
      key, bound(raw.attributes?.[key], MAX_ATTRIBUTE) ? raw.attributes[key] : 50,
    ]))
    const skills = Object.fromEntries(Object.entries(raw.skills ?? {}).filter(([key, score]) => Object.hasOwn(COC_SKILLS, key) && bound(score, MAX_SKILL)))
    skills.brawl ??= COC_SKILLS.brawl[1]
    skills.dodge ??= Math.floor(attributes.dex / 2)
    const hp = bound(raw.hp, MAX_HP) && raw.hp > 0 ? raw.hp : null
    const armor = bound(raw.armor, MAX_HP) ? raw.armor : 0
    const weapon = cleanWeapon(raw.weapon)
    const bonus = raw.damageBonus == null ? null : damageDice(raw.damageBonus)
    let customSkills = {}
    try { customSkills = cleanCustomSkills(raw.customSkills, { strict }) } catch { throw badRoster() }
    if (strict && (
      (raw.attributes != null && !record(raw.attributes)) || (raw.skills != null && !record(raw.skills)) ||
      (raw.hp != null && hp === null) || (raw.armor != null && armor !== raw.armor) ||
      (raw.weapon != null && !weapon) || (raw.damageBonus != null && !bonus) ||
      Object.entries(raw.attributes ?? {}).some(([key, score]) => !Object.hasOwn(COC_ATTRIBUTES, key) || !bound(score, MAX_ATTRIBUTE)) ||
      Object.entries(raw.skills ?? {}).some(([key, score]) => !Object.hasOwn(COC_SKILLS, key) || !bound(score, MAX_SKILL))
    )) throw badRoster()
    ids.add(id)
    names.add(name)
    roster.push({
      id, name, side: raw.side, attributes, skills,
      ...(Object.keys(customSkills).length ? { customSkills } : {}),
      hp, armor, weapon, damageBonus: bonus?.expression ?? null,
    })
  }
  return { roster, playerWeapon }
}

export function actorMaxHp(actor) {
  return actor.hp ?? Math.max(1, cocMaxHp(actor))
}

function bonusFor(actor) {
  if (actor.damageBonus != null) return actor.damageBonus
  const size = actor.attributes.str + actor.attributes.siz
  if (size <= 64) return '-2'
  if (size <= 84) return '-1'
  if (size <= 124) return '0'
  if (size <= 164) return '1D4'
  return 1 + Math.max(0, Math.ceil((size - 204) / 80)) + 'D6'
}

const fists = { name: '', damage: '1D3', impale: false, addBonus: true }
const equipped = (actor, use) => use === 'weapon' ? actor.weapon : fists
const remainingHp = (actor, state) => actor.id === PLAYER ? state.hp : Math.min(actorMaxHp(actor), state.combatHp?.[actor.id]?.hp ?? actorMaxHp(actor))

function participant(actor, resources) {
  return {
    id: actor.id, name: actor.name,
    hp: remainingHp(actor, resources), maxHp: actorMaxHp(actor),
    brawl: actor.skills.brawl, dodge: actor.skills.dodge,
    weapon: actor.weapon, damageBonus: bonusFor(actor), armor: actor.armor ?? 0,
  }
}

export function effectiveCombat(combat = EMPTY_COMBAT, resources = null) {
  const base = combat ?? EMPTY_COMBAT
  const delta = Array.isArray(resources?.combatDelta) ? resources.combatDelta : []
  if (!delta.length) return base
  const roster = base.roster.map(actor => ({ ...actor, attributes: { ...actor.attributes }, skills: { ...actor.skills }, ...(actor.customSkills ? { customSkills: { ...actor.customSkills } } : {}) }))
  for (const patch of delta) {
    const idx = roster.findIndex(a => a.id === patch.id || a.name === patch.name)
    if (idx >= 0) {
      const prev = roster[idx]
      const attributes = { ...prev.attributes, ...patch.attributes }
      const skills = { ...prev.skills, ...patch.skills }
      const customSkills = { ...prev.customSkills, ...patch.customSkills }
      roster[idx] = {
        ...prev,
        ...(patch.side ? { side: patch.side } : {}),
        attributes,
        skills,
        ...(Object.keys(customSkills).length ? { customSkills } : {}),
        ...(patch.hp != null ? { hp: patch.hp } : {}),
        ...(patch.armor != null ? { armor: patch.armor } : {}),
        ...(patch.weapon !== undefined ? { weapon: patch.weapon } : {}),
        ...(patch.damageBonus !== undefined ? { damageBonus: patch.damageBonus } : {}),
      }
    } else if (roster.length < MAX_COMBATANTS) {
      roster.push(patch)
    }
  }
  return { ...base, roster }
}

export function cleanCombatDelta(value) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > MAX_COMBATANTS) throw httpError(400, msg`CoC7 存档里的临时角色记录无效`)
  const cleaned = cleanCombat({ roster: value, playerWeapon: null }, { strict: true })
  return cleaned.roster
}

export function mergeCombatDelta(combat = EMPTY_COMBAT, resources = {}, rawUpdates = []) {
  const list = Array.isArray(rawUpdates) ? rawUpdates : [rawUpdates]
  if (!list.length) return resources
  const active = effectiveCombat(combat, resources)
  const existingDelta = Array.isArray(resources.combatDelta) ? resources.combatDelta : []
  const byName = new Map(existingDelta.map(a => [a.name, a]))
  const combatHp = resources.combatHp ? { ...resources.combatHp } : undefined
  for (const raw of list) {
    if (!record(raw)) continue
    const name = text(raw.name, 40)
    if (!name) continue
    const baseActor = active.roster.find(a => a.id === raw.id || a.name === name)
    const side = ['ally', 'enemy'].includes(raw.side) ? raw.side : baseActor?.side ?? 'enemy'
    const mergedRaw = {
      id: baseActor?.id ?? raw.id,
      name,
      side,
      attributes: { ...(baseActor?.attributes ?? {}), ...(record(raw.attributes) ? raw.attributes : {}) },
      skills: { ...(baseActor?.skills ?? {}), ...(record(raw.skills) ? raw.skills : {}) },
      customSkills: { ...(baseActor?.customSkills ?? {}), ...(record(raw.customSkills) ? raw.customSkills : {}) },
      hp: bound(raw.hp, MAX_HP) && raw.hp > 0 ? raw.hp : baseActor?.hp ?? null,
      armor: bound(raw.armor, MAX_HP) ? raw.armor : baseActor?.armor ?? 0,
      weapon: raw.weapon === undefined ? baseActor?.weapon ?? null : raw.weapon,
      damageBonus: raw.damageBonus === undefined ? baseActor?.damageBonus ?? null : raw.damageBonus,
    }
    const [cleaned] = cleanCombat({ roster: [mergedRaw], playerWeapon: null }, { known: active.roster }).roster
    if (!cleaned) continue
    byName.set(cleaned.name, cleaned)
    if (bound(raw.hp, MAX_HP) && raw.hp > 0 && combatHp?.[cleaned.id]) {
      combatHp[cleaned.id] = { hp: Math.min(raw.hp, combatHp[cleaned.id].hp), maxHp: raw.hp }
    }
  }
  const combatDelta = [...byName.values()].slice(0, MAX_COMBATANTS)
  return { ...resources, ...(combatHp ? { combatHp } : {}), ...(combatDelta.length ? { combatDelta } : {}) }
}

export function meleeCheck(game, combat, fields, resources) {
  const active = effectiveCombat(combat, resources)
  const [attackerId, defenderId, response, weapon = 'unarmed', attackDice = '0', defenseDice = '0', ...extra] = fields
  const modifier = /^(?:[+-][12]|0)$/
  if (extra.length || !['unarmed', 'weapon'].includes(weapon) || !modifier.test(attackDice) || !modifier.test(defenseDice)) return null
  const player = { ...game.investigator, id: PLAYER, side: 'ally', hp: game.initial.hp, weapon: active.playerWeapon }
  const actorOf = id => id === PLAYER ? player : active.roster.find(actor => actor.id === id)
  const attacker = actorOf(attackerId)
  const defender = actorOf(defenderId)
  if (!attacker || !defender || attacker.side === defender.side || !equipped(attacker, weapon)) return null
  if (!(defenderId === PLAYER ? response === 'choose' : ['dodge', 'fight'].includes(response))) return null
  if (!remainingHp(attacker, resources) || !remainingHp(defender, resources)) return null
  return {
    kind: 'melee', attacker: participant(attacker, resources), defender: participant(defender, resources),
    response, weapon, attackDice: Number(attackDice), defenseDice: Number(defenseDice),
  }
}

const successRank = { failure: 0, fumble: 0, regular: 1, hard: 2, extreme: 3, critical: 4 }
const rollParams = (target, dice) => ({ target, difficulty: 'regular', bonus: Math.max(0, dice), penalty: Math.max(0, -dice) })

function damageOf(weapon, bonus, extreme, draw) {
  const base = damageDice(weapon.damage)
  const added = damageDice(weapon.addBonus ? bonus : '0')
  const trace = []
  const amount = (spec, maximize) => {
    if (maximize) return spec.count * spec.sides + spec.modifier
    let total = spec.modifier
    for (let i = 0; i < spec.count; i++) {
      const face = draw(1, spec.sides + 1)
      total += face
      trace.push(face)
    }
    return total
  }
  const total = amount(base, extreme) + amount(added, extreme) + (extreme && weapon.impale ? amount(base, false) : 0)
  return { expression: base.expression, bonus: added.expression, dice: trace, total: Math.max(0, total), extreme }
}

function rollExchange(check, response, draw) {
  const { attacker, defender } = check
  const attack = rollPercentile(rollParams(attacker.brawl, check.attackDice), draw)
  const defense = rollPercentile(rollParams(response === 'dodge' ? defender.dodge : defender.brawl, check.defenseDice), draw)
  const attackRank = successRank[attack.level]
  const defenseRank = successRank[defense.level]
  const hit = attackRank > 0 && (response === 'dodge' ? attackRank > defenseRank : attackRank >= defenseRank)
  const counter = response === 'fight' && defenseRank > attackRank
  const outcome = hit ? 'hit' : counter ? 'counter' : response === 'dodge' && attackRank > 0 ? 'dodged' : 'miss'
  if (!hit && !counter) return { response, attack, defense, outcome }
  const winner = hit ? attacker : defender
  const target = hit ? defender : attacker
  const weapon = hit ? equipped(attacker, check.weapon) : defender.weapon ?? fists
  const damage = damageOf(weapon, winner.damageBonus, hit && attackRank >= successRank.extreme, draw)
  const taken = Math.max(0, damage.total - target.armor)
  return { response, attack, defense, outcome, damage: {
    ...damage, weapon: weapon.name, target: target.id, armor: target.armor, taken,
    hp: Math.max(0, target.hp - taken), maxHp: target.maxHp,
  } }
}

export function meleeOutcome(check, action, value, draw = randomInt) {
  if (action === 'accept' && check.result) return check.accepted ? check : { ...check, accepted: true }
  const response = action === 'defend' && check.response === 'choose' ? value : action === 'roll' ? check.response : null
  if (['dodge', 'fight'].includes(response)) {
    if (!check.result) return { ...check, result: rollExchange(check, response, draw) }
    if (check.result.response === response) return check
  }
  throw httpError(409, msg`这次近战已经掷骰，或防守方式无效`)
}

// Set the recorded HP so accepting again or retrying the narration cannot subtract damage twice.
export function settleMelee(check, resources) {
  const damage = check.accepted && check.result.damage
  if (!damage) return resources
  const { target, hp, maxHp } = damage
  if (target === PLAYER) return { ...resources, hp }
  return { ...resources, combatHp: { ...resources.combatHp, [target]: { hp, maxHp } } }
}

export function combatHealth(value) {
  if (value === undefined) return undefined
  if (!record(value) || Object.keys(value).length > 4096 || Object.entries(value).some(([id, hp]) =>
    !validId(id) || id === PLAYER || !bound(hp?.maxHp, MAX_HP) || hp.maxHp < 1 || !bound(hp.hp, hp.maxHp))) {
    throw httpError(400, msg`CoC7 存档里的战斗生命值无效`)
  }
  return Object.fromEntries(Object.entries(value).map(([id, { hp, maxHp }]) => [id, { hp, maxHp }]))
}

function validateParticipant(actor) {
  return record(actor) && validId(actor.id) && typeof actor.name === 'string' && actor.name.trim() && actor.name.length <= 40 &&
    bound(actor.maxHp, MAX_HP) && actor.maxHp > 0 && bound(actor.hp, actor.maxHp) && actor.hp > 0 &&
    bound(actor.brawl, MAX_SKILL) && bound(actor.dodge, MAX_SKILL) && bound(actor.armor, MAX_HP) &&
    (actor.weapon === null || Boolean(cleanWeapon(actor.weapon))) && Boolean(damageDice(actor.damageBonus))
}

/** The saved exchange can be replayed from its faces, with no random draws. */
export function validateMelee(check, resources) {
  const { attacker, defender, response, result, accepted, weapon, attackDice, defenseDice } = check
  const invalid = () => httpError(400, msg`CoC7 存档里的待处理检定无效`)
  if (!validateParticipant(attacker) || !validateParticipant(defender) || attacker.id === defender.id ||
      !(defender.id === PLAYER ? response === 'choose' : ['dodge', 'fight'].includes(response)) ||
      !['unarmed', 'weapon'].includes(weapon) || !equipped(attacker, weapon) ||
      ![-2, -1, 0, 1, 2].includes(attackDice) || ![-2, -1, 0, 1, 2].includes(defenseDice) ||
      (accepted && !result)) throw invalid()
  if (!result) {
    for (const actor of [attacker, defender]) {
      const hp = actor.id === PLAYER ? resources.hp : Math.min(actor.maxHp, resources.combatHp?.[actor.id]?.hp ?? actor.maxHp)
      if (hp !== actor.hp) throw invalid()
    }
    return
  }
  if (!(response === 'choose' ? ['dodge', 'fight'].includes(result.response) : result.response === response)) throw invalid()
  if (!Array.isArray(result.attack?.tens) || !Array.isArray(result.defense?.tens) ||
      result.attack.tens.length !== 1 + Math.abs(attackDice) || result.defense.tens.length !== 1 + Math.abs(defenseDice) ||
      (result.damage && !Array.isArray(result.damage.dice))) throw invalid()
  const faces = [result.attack.units, ...result.attack.tens, result.defense.units, ...result.defense.tens, ...(result.damage?.dice ?? [])]
  const expected = rollExchange(check, result.response, (min, max) => {
    const face = faces.shift()
    if (!Number.isInteger(face) || face < min || face >= max) throw invalid()
    return face
  })
  const target = expected.damage?.target
  if (faces.length || !isDeepStrictEqual(result, expected)) throw invalid()
  for (const actor of [attacker, defender]) {
    const expectedHp = accepted && target === actor.id ? expected.damage.hp : actor.hp
    const saved = resources.combatHp?.[actor.id]
    const hp = actor.id === PLAYER ? resources.hp : Math.min(actor.maxHp, saved?.hp ?? actor.maxHp)
    if (hp !== expectedHp) throw invalid()
  }
}

export function meleeLine(check) {
  const { attacker, defender, result } = check
  const scores = 'D100 ' + result.attack.value + '/' + attacker.brawl + ' 对 ' +
    result.defense.value + '/' + (result.response === 'dodge' ? defender.dodge : defender.brawl)
  const move = result.response === 'dodge' ? '闪避' : '反击'
  const verdict = { hit: '攻击命中', counter: '反击命中', dodged: '闪避成功', miss: '双方未命中' }[result.outcome]
  const target = result.damage?.target === attacker.id ? attacker : defender
  const damage = result.damage ? '。' + target.name + ' 受到 ' + result.damage.taken + ' 点伤害，HP ' +
    result.damage.hp + '/' + result.damage.maxHp + (result.damage.hp === 0 ? '，倒下' : '') : ''
  return attacker.name + ' 攻击 ' + defender.name + '，' + move + '，' + scores + '，' + verdict + damage
}

export function combatPrompt(game, combat, state) {
  const active = effectiveCombat(combat, state)
  const npcRule = '若剧情中临时出现新参战/关键 NPC 或已有 NPC 技能、属性、武器发生变化，可在正文末尾（检定标记之前）附隐藏块 <coc_npc>{"name":"角色名","side":"ally或enemy","skills":{"spotHidden":50},"customSkills":{"diy_1":{"name":"特殊技能","value":60}}}</coc_npc> 持久记录。'
  if (!active.roster.length) return ['这张卡还没有登记参战角色。只提议常规检定，涉及近战时先叙述局势，等玩家补录参战角色。', npcRule]
  const skillSummary = actor => {
    const extra = [
      ...Object.entries(actor.skills ?? {}).filter(([k]) => k !== 'brawl' && k !== 'dodge').map(([k, v]) => `${COC_SKILLS[k]?.[0] ?? k}${v}`),
      ...Object.values(actor.customSkills ?? {}).map(item => `${item.name}${item.value}`),
    ]
    return extra.length ? '，技能 ' + extra.join('/') : ''
  }
  const status = active.roster.map(actor => actor.id + '＝' + actor.name + '（' +
    (actor.side === 'ally' ? '队友' : '敌人') + '，HP ' + remainingHp(actor, state) + '/' + actorMaxHp(actor) +
    '，敏捷 ' + actor.attributes.dex + (actor.weapon ? '，武器 ' + actor.weapon.name : '') + skillSummary(actor) + '）')
  return [
    '程序结算近战。每次只提议一次攻击，独占最后一行后停笔。' +
      '格式：【CoC|melee|攻击者ID|防守者ID|dodge或fight|unarmed或weapon】。' +
      '玩家 ID 是 player。玩家防守时写 choose，让玩家决定闪避还是反击。' +
      'NPC 防守用 dodge（闪避）或 fight（反击）。' +
      '只有攻击者有配置武器且明确使用时才写 weapon。也可在武器后加两栏净奖惩骰（攻击、防守），只允许 0、+1、+2、-1、-2。',
    '只用下列已登记并且 HP 大于零的对立角色。数值、命中和伤害由程序裁定，先写动作意图，等结算后再写后果。',
    '玩家明确攻击登记过的敌人时也用近战标记。只有玩家选择攻击才以 player 为攻击者。',
    npcRule,
    '参战者：' + ['player＝' + game.investigator.name + '（HP ' + state.hp + '，敏捷 ' +
      game.investigator.attributes.dex + (active.playerWeapon ? '，武器 ' + active.playerWeapon.name : '') + '）', ...status].join('、'),
  ]
}
