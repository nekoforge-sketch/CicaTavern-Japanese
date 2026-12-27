import { COC_ATTRIBUTES, COC_SKILLS } from '../../web/shared/game/coc7.js'
import { cleanCombat, damageDice, EMPTY_COMBAT } from '../coc7-combat.mjs'

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const heading = value => value.trim().replace(/^#{1,6}\s+/, '').replace(/\*\*/g, '').replace(/[:：]$/, '').trim()
const attributeNames = Object.fromEntries(Object.entries(COC_ATTRIBUTES).map(([key, label]) => [key, [key, label]]))
const skillNames = {
  ...Object.fromEntries(Object.entries(COC_SKILLS).map(([key, [label]]) => [key, [key, label]])),
  brawl: ['斗殴', '格斗[（(]斗殴[）)]', 'Fighting\\s*\\(Brawl\\)', 'Fighting', 'Brawl'],
  dodge: ['闪避', 'Dodge'],
  spotHidden: ['侦查', 'Spot Hidden'],
  listen: ['聆听', 'Listen'],
  stealth: ['潜行', 'Stealth'],
}
const diceText = '(?:[+−-]?\\d{1,3}(?![\\dD])|\\d{0,2}D\\d{1,3}(?:[+−-]\\d{1,3})?)'

function score(block, aliases) {
  const matches = [...block.matchAll(new RegExp('(?:^|[\\s,，、;；])(?:' + aliases.join('|') + ')\\s*[:：]?\\s*(\\d{1,3})(?=[\\s%％/／,，、;；。)）]|$)', 'gim'))]
  const values = new Set(matches.map(match => Number(match[1])))
  return values.size === 1 ? [...values][0] : undefined
}

function namedBlock(lines, name, allNames) {
  const match = new RegExp('^' + escape(name) + '(?:\\s*[（(][^）)]{1,20}[）)])?$', 'i')
  const start = lines.findIndex(line => match.test(heading(line)))
  if (start < 0) return ''
  const body = []
  for (const line of lines.slice(start + 1, start + 31)) {
    if (/^\s*#{1,6}\s+/.test(line) || allNames.has(heading(line))) break
    body.push(line)
  }
  return body.join('\n')
}

function explicitScores(block) {
  const collect = fields => Object.fromEntries(Object.entries(fields).flatMap(([key, names]) => {
    const value = score(block, names)
    return value === undefined ? [] : [[key, value]]
  }))
  const hp = score(block, ['HP', '生命值', '生命上限'])
  const armor = score(block, ['Armor', '护甲'])
  const bonus = block.match(/^\s*(?:Damage bonus|伤害加值|DB)\s*[:：]\s*([+−-]?(?:\d+D\d+|\d+))/im)?.[1]?.replace(/^\+/, '').replace('−', '-')
  const line = block.match(/^\s*(?:Weapon|武器|攻击)\s*[:：]\s*([^\d\n（(，,：:]+?)(?:\s*[（(，,：:]\s*|\s+(?=[+−-]?\d|D\d|伤害|damage))([^\n)）]+)/im)
  const name = line?.[1]?.trim()
  const hit = line?.[2]?.replace(/(?:伤害|damage)\s*[:：]?\s*/i, '').replace(/\s+/g, '')
  const weapon = hit && new RegExp('^(' + diceText + ')(\\+DB|\\+伤害加值)?(?=$|[^0-9A-Za-z+−-])', 'i').exec(hit)
  const damage = weapon && damageDice(weapon[1].replace('−', '-'))
  return {
    attributes: collect(attributeNames), skills: collect(skillNames),
    ...(hp > 0 ? { hp } : {}), ...(armor !== undefined ? { armor } : {}),
    ...(bonus != null && damageDice(bonus) ? { damageBonus: bonus } : {}),
    ...(damage && name ? { weapon: { name, damage: damage.expression, impale: /刀|匕首|knife|dagger/i.test(name), addBonus: Boolean(weapon[2]) } } : {}),
  }
}

/** Explicit scenario figures take precedence over the model's suggestions. */
export function withScenarioCombat(suggested, references = [], characters = []) {
  const base = suggested ?? EMPTY_COMBAT
  const scenario = new Set()
  const roster = new Map(base.roster.map(actor => [actor.name, actor]))
  const allNames = new Set([...roster.keys(), ...characters.map(actor => actor.name)])
  let playerWeapon = base.playerWeapon
  let structured = false
  for (const ref of references) {
    if (ref.mode === 'structure' || typeof ref.text !== 'string') continue
    let data
    if (ref.text.startsWith('{')) {
      try { data = JSON.parse(ref.text) } catch { /* Text references need not be JSON. */ }
    }
    const prepared = data?.coc7Combat ?? data
    if (Array.isArray(prepared?.roster)) {
      structured = true
      for (const supplied of prepared.roster) {
        if (typeof supplied?.name !== 'string' || !supplied.name.trim()) continue
        const name = supplied.name.trim().slice(0, 40)
        const before = roster.get(name)
        scenario.add(name)
        roster.set(name, {
          ...before, ...supplied, name,
          attributes: { ...before?.attributes, ...supplied.attributes },
          skills: { ...before?.skills, ...supplied.skills },
        })
      }
      if (Object.hasOwn(prepared, 'playerWeapon')) playerWeapon = prepared.playerWeapon
    } else if (roster.size) {
      const lines = ref.text.split(/\r?\n/)
      for (const [name, actor] of roster) {
        const block = namedBlock(lines, name, allNames)
        if (!block) continue
        const supplied = explicitScores(block)
        roster.set(name, { ...actor, ...supplied,
          attributes: { ...actor.attributes, ...supplied.attributes },
          skills: { ...actor.skills, ...supplied.skills },
        })
      }
    }
  }
  if (!suggested && !structured) return null
  const ordered = [...scenario].map(name => roster.get(name))
  ordered.push(...[...roster.values()].filter(actor => !scenario.has(actor.name)))
  return cleanCombat({ roster: ordered, playerWeapon })
}
