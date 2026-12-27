// Outfit names in a reply describe completed changes on that branch. The same
// key is used for a character's reusable artwork and for looking it up on stage.
const DEFAULT = /^(?:平时|默认(?:服装|衣着)?|平时(?:的|穿的)?(?:那套|那件)?(?:服装|衣着|衣服|穿着|便服|常服)|原(?:来|先|本)(?:的)?(?:那套|那件)?(?:衣服|服装|衣着|装束|打扮|便服|常服)|default|usual(?: outfit)?|original(?: outfit)?)$/i
const GARMENTS = /(?:雨衣|雨披|风衣|披风|大衣|外套|大褂|制服|礼服|晚礼服|连衣裙|长裙|短裙|旗袍|和服|浴衣|汉服|长袍|道袍|校服|便服|常服|睡衣|病号服|工作服|运动服|西装|衬衫|夹克|卫衣|毛衣|针织衫|开衫|围裙|皮衣|马甲|斗篷|盔甲|铠甲|泳衣|泳装|衣服|服装|衣裳|衣裙|工装|裤装|战袍|便装|女仆装|套装|军装|军服|战斗服|袍子|袍|裙|背心|工装裤|牛仔裤|长裤|短裤|裤子|短袖|T恤|raincoat|uniform|gown|dress|suit|jacket|coat|robe|cardigan|sweater|pants|trousers|jeans|kimono|pajamas|outfit|armor)$/i
const GENERIC = /^(?:衣服|服装|衣裳|一身|一套|一件|outfit|clothes)$/i
const QUOTES = /「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*"/g
const NON_CURRENT = /(?:如果|假如|假设|要是|打算|想要|准备|决定|建议|考虑|试想|想象|计划|差点|没有|并未|尚未|没能|还没|不曾|就要|快要|要不要|会不会|梦见|回忆起|(?:要|会|将|得)(?=换|穿|披)|\b(?:would|will|could|should|plans? to|did not|didn't|imagines?|if)\b)/i
const CHANGE = /(?:换回(?:了)?|换上(?:了)?|换成(?:了)?|换好(?:了)?|换下[^，,。.!?]{1,20}换上(?:了)?|(?:换了|换)\s*(?:一[件套身]|那[件套身]|这[件套身])|重新穿上(?:了)?|穿上(?:了)?|披上(?:了)?|changed (?:back )?into |switched (?:back )?into |put on )\s*([^。！？!?；;\n]{1,80})/i
// A finished change may be described by what she is wearing on arrival, with the old garment explicitly absent.
const REPLACED = /(?:没(?:有)?穿|未穿|不再穿|脱(?:下|掉|去)(?:了)?)\s*([^，,。！？!?；;\n]{1,28})[，,]\s*(?:(?:身上|现在|如今)\s*)?(?:(?:只|仅)(?:剩(?:下)?|有|[穿套披][着了]?|(?=[一两那这][件套身条]))|而是(?:穿[着了]?|换上了?|(?=[一两那这][件套身条]))|改穿(?:了)?)\s*([^。！？!?；;\n]{1,80})/i
const LEAD = /^(?:(?:一|两|那|这|另一?)[件套身条]|自己(?:的)?|(?:a|an|the|her|his|their)\s+)\s*/i
const ACTION_LEAD = /^(?:[\s,，、：:]|随后|接着|就|也|则|才|终于|立刻|赶紧|很快|已经|刚刚|转身|回屋|回房|脱下[^，,]{1,16}[，,]|从屋里出来后|在[^，,]{1,8}){0,8}$/
const ARRIVAL = /^(?:(?:仍|还|已经|正)?(?:站|坐|倚|靠|走|出现在|从)[^，,]{0,20}[，,]\s*)/
const PRONOUNS = { girl: ['她', 'She', 'she'], boy: ['他', 'He', 'he'] } // i18n-ignore: story pronouns
const isGarment = text => outfitKey(text) === 'default' || GARMENTS.test(text)

export function cleanOutfitName(value) {
  if (typeof value !== 'string') return ''
  const name = value.normalize('NFKC').trim().replace(/\s+/g, ' ')
  return name && name.length <= 48 && !/[<>{}\[\]【】|/\\\u0000-\u001f]/.test(name) && !GENERIC.test(name) ? name : ''
}

export function outfitKey(value) {
  const name = cleanOutfitName(value)
  if (!name) return ''
  if (DEFAULT.test(name)) return 'default'
  const key = name.replace(LEAD, '').replace(/[\s-]+/g, '').toLowerCase()
  return /^(?:__proto__|constructor|prototype)$/.test(key) ? '' : key
}

export function matchingOutfit(outfits, name) {
  const key = outfitKey(name)
  if (!outfits || !key || key === 'default') return null
  return (Object.hasOwn(outfits, key) ? outfits[key] : null) ?? Object.values(outfits).find(item => item.alias === key) ?? null
}

/** R2 names outfits. 3.1 stores the image at the wardrobe ID, alongside the named sets. */
export function outfitForStage(outfits, wardrobe, name) {
  const key = outfitKey(name)
  if (!key || key === 'default') return null
  const named = matchingOutfit(outfits, name)
  if (named?.sprite) return named
  const matches = (wardrobe ?? []).filter(item => outfitKey(item.name) === key)
  if (matches.length !== 1) return named
  const item = matches[0]
  const picture = outfits?.[item.id]
  return picture?.file ? { name: item.name, sprite: picture, wardrobeId: item.id } : named
}

/** A short name reserved by its first matching set, so adding another set never changes past scenes. */
export function outfitAlias(outfits, name) {
  const key = outfitKey(name)
  // A whole outfit cannot stand for an arbitrary pair of trousers or other single piece.
  if (name.split(/[和与、]|搭配|配着|\s+and\s+/i).filter(part => GARMENTS.test(part.trim())).length > 1) return undefined
  const alias = key.match(GARMENTS)?.[0]
  return alias && alias !== key && !matchingOutfit(outfits, alias) ? alias : undefined
}

const describesOutfit = text => CHANGE.test(text) || REPLACED.test(text)
export const mightChangeOutfit = text => /【\s*换装\s*[|｜]/.test(text) || describesOutfit(text)

function garmentOf(text) {
  const phrase = text.trim().replace(LEAD, '').split(/[,，、]|(?:然后|并且|之后|以后|就向|转身|推门|说道|走了|走进|走出|站了|坐了|坐下| and then | before | then )/i)[0]
  const garment = cleanOutfitName(phrase.trim().replace(/[.。]$/, ''))
  return isGarment(garment) ? garment : ''
}

/** Only a completed change attributed to this character in the narration. */
function narratedOutfit(step, entry, usePronouns) {
  const text = String(step.plain ?? '').replace(QUOTES, ' ').replace(/\b[a-z]+n['’]t\b/gi, ' did not ')
  const pronouns = PRONOUNS[entry.kind] ?? [...PRONOUNS.girl, ...PRONOUNS.boy]
  const names = new Set([entry.name, ...(entry.keys ?? []), ...(entry.marks ?? []), ...(usePronouns ? pronouns : [])])
  for (const line of text.match(/[^\n。！？!?；;]+[。！？!?；;]?/g) ?? []) {
    if (/[？?]\s*$/.test(line)) continue
    for (const name of names) {
      const start = line.indexOf(name)
      if (start < 0) continue
      const before = line.slice(0, start).trimEnd()
      if (before && !/[,，:：]$/.test(before)) continue
      const after = line.slice(start + name.length).trimStart()
      const replacement = REPLACED.exec(after)
      if (replacement && isGarment(replacement[1].trim()) && !NON_CURRENT.test(before + after.slice(0, replacement.index))
        && ACTION_LEAD.test(after.slice(0, replacement.index).replace(ARRIVAL, ''))) {
        const garment = garmentOf(replacement[2])
        if (garment && !NON_CURRENT.test(garment) && outfitKey(garment) !== outfitKey(replacement[1])) return garment
      }
      if (NON_CURRENT.test(line)) continue
      const change = CHANGE.exec(after)
      if (change && ACTION_LEAD.test(after.slice(0, change.index))) {
        const garment = garmentOf(change[1])
        if (garment) return garment
      }
    }
  }
  return ''
}

/** Marks must name a single roster member. They take precedence over local inference for that member. */
export function outfitChanges(step, names, nearbySpeaker = null) {
  const changes = new Map()
  if (step?.type !== 'line' || step.memory) return changes
  const hasNarratedChange = describesOutfit(step.plain ?? '')
  if (!step.outfits?.length && !hasNarratedChange) return changes
  const actors = names.filter(entry => entry.id && !entry.player)
  for (const mark of step.outfits ?? []) {
    const matches = actors.filter(entry => [entry.name, ...(entry.keys ?? []), ...(entry.marks ?? [])].includes(mark.character))
    if (matches.length === 1 && outfitKey(mark.name)) changes.set(matches[0].id, mark.name)
  }
  if (!hasNarratedChange) return changes
  for (const actor of actors) {
    if (!changes.has(actor.id)) {
      const name = narratedOutfit(step, actor, (step.speaker ?? nearbySpeaker) === actor.name)
      if (name) changes.set(actor.id, name)
    }
  }
  return changes
}

function speakerByNarration(steps, index) {
  const step = steps[index]
  if (step?.kind !== 'narration' || !describesOutfit(step.plain ?? '')) return null
  const neighbors = [steps[index - 1], steps[index + 1]]
  const speakers = new Set(neighbors.filter(line => line?.type === 'line' && !line.memory && line.speaker
    && (!line.where?.place || !step.where?.place || line.where.place === step.where.place)).map(line => line.speaker))
  return speakers.size === 1 ? [...speakers][0] : null
}

export function outfitsAt(steps, index, names, before = new Map()) {
  const outfits = new Map(before)
  for (let i = 0; i <= Math.min(index, steps.length - 1); i++) {
    for (const [entryId, name] of outfitChanges(steps[i], names, speakerByNarration(steps, i))) outfits.set(entryId, name)
  }
  return outfits
}

/** A missing expression falls back to this outfit's neutral picture. */
export function outfitPictures(outfit, expression) {
  return [expression === 'neutral' ? null : outfit?.expressions?.[expression], outfit?.sprite].filter(Boolean)
}
