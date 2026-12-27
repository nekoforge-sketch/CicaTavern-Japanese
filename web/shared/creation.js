// Native opening questionnaire (原生开局问卷): spec normalization, per-greeting opt-out,
// strict answer validation, and initial MVU state application shared by server and browser.
import { LIST_GROWS, cleanPath } from './status.js'
import { splitPath } from './vars.js'

export const CREATION_TAG = '<CreationPage/>'
export const PAGE_SCRIPT = 'cicatavern-creation-page'
export const CREATION_KINDS = ['pick', 'text', 'points']
export const MAX_CREATION_FIELDS = 6
export const MAX_CREATION_OPTIONS = 12
export const MAX_CREATION_TOTAL = 40
export const MAX_CREATION_TEXT = 500
const MAX_SKIP_GREETINGS = 60
export const DEFAULT_ROOT = '主角' // i18n-ignore: MVU default protagonist root key

const clip = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
// Labels and points option names become path segments (and single-line slash commands for ST export).
export const creationName = (value, max) => clip(value, max).replace(/[./\\:：；;|{}$\s]+/g, '')
export const creationOptionOf = kind => item => (kind === 'points' ? creationName(String(item ?? ''), 12) : clip(String(item ?? ''), 24).replace(/[|{}$]/g, ' ').trim())
export const creationOptionsOf = (list, kind) => [...new Set((Array.isArray(list) ? list : []).map(creationOptionOf(kind)).filter(Boolean))].slice(0, MAX_CREATION_OPTIONS)
export const creationTotalOf = value => Math.min(MAX_CREATION_TOTAL, Math.max(1, Math.round(Number(value)) || 10))

/** Sorted unique 0-based greeting indices explicitly opted out of native creation. */
export function cleanSkipGreetings(list, maxGreetings = MAX_SKIP_GREETINGS) {
  const limit = Number.isInteger(maxGreetings) && maxGreetings > 0 ? maxGreetings : MAX_SKIP_GREETINGS
  const out = new Set()
  for (const raw of Array.isArray(list) ? list : []) {
    const n = Number(raw)
    if (Number.isInteger(n) && n >= 0 && n < limit) out.add(n)
  }
  return [...out].sort((a, b) => a - b)
}

/** Normalize raw `creation` fields (matching Forge plan schema), or null. */
export function cleanCreationSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const seen = new Set()
  const fields = (Array.isArray(raw.fields) ? raw.fields : [])
    .filter(field => field && typeof field === 'object')
    .map(field => {
      const kind = CREATION_KINDS.includes(field.kind) ? field.kind : 'pick'
      const options = creationOptionsOf(field.options, kind)
      const path = cleanPath(clip(field.path, 60).replace(/[{}\s]+/g, ''))
      return {
        label: creationName(field.label, 10),
        kind,
        options: kind === 'text' ? [] : options,
        note: clip(field.note, 60),
        ...(kind === 'points' ? { total: creationTotalOf(field.total) } : {}),
        ...(field.target === 'inventory' && kind !== 'points' ? { target: 'inventory' } : {}),
        ...(path && kind !== 'points' ? { path } : {}),
        ...(field.type === 'list' && kind !== 'points' ? { type: 'list' } : {}),
      }
    })
    .filter(field => field.label && !seen.has(field.label) && seen.add(field.label) && (field.kind === 'text' || field.options.length >= 2))
    .slice(0, MAX_CREATION_FIELDS)
  return { intro: clip(raw.intro, 120), fields }
}

/** Normalize persisted native creation config on a card, or null when no valid fields exist. */
export function cleanNativeCreation(raw, { maxGreetings } = {}) {
  const base = cleanCreationSpec(raw)
  if (!base || !base.fields.length) return null
  const root = creationName(raw.root, 30) || DEFAULT_ROOT
  const skipGreetings = cleanSkipGreetings(raw.skipGreetings, maxGreetings)
  return {
    intro: base.intro,
    root,
    ...(skipGreetings.length ? { skipGreetings } : {}),
    fields: base.fields,
  }
}

/** Whether opening at `greetingIndex` uses the native creation questionnaire by default. */
export function creationRequiredForGreeting(creation, greetingIndex = 0) {
  if (!creation?.fields?.length) return false
  const idx = Number.isInteger(Number(greetingIndex)) && Number(greetingIndex) >= 0 ? Number(greetingIndex) : 0
  return !(creation.skipGreetings ?? []).includes(idx)
}

/** Resolve default backpack/inventory variable path for structured item answers. */
export function defaultInventoryPath(creation, variables = []) {
  const list = Array.isArray(variables) ? variables : []
  const hit = list.find(v => v?.type === 'book')
    || list.find(v => /(背包|行囊|包裹|物品|道具|随身|inventory|bag|items?)$/i.test(String(v?.path ?? '')))
  if (hit?.path) return cleanPath(hit.path)
  const root = creation?.root || DEFAULT_ROOT
  return `${root}.${root === 'Protagonist' ? 'bag' : '背包'}` // i18n-ignore: MVU variable path
}

/** Resolve target state path for a single questionnaire field. */
export function creationFieldPath(field, root = DEFAULT_ROOT, variables = []) {
  if (!field || field.kind === 'points') return field?.path || ''
  if (field.path) return cleanPath(field.path)
  if (field.target === 'inventory') return defaultInventoryPath({ root }, variables)
  return `${root || DEFAULT_ROOT}.${field.label}`
}

/** Target MVU state entries for a native creation spec. */
export function creationTargets(creation, variables = []) {
  const root = creation?.root || DEFAULT_ROOT
  return (creation?.fields ?? []).flatMap(field => (field.kind === 'points'
    ? field.options.map(option => ({ label: option, path: field.path ? `${field.path}.${option}` : `${root}.${option}`, field }))
    : [{ label: field.label, path: creationFieldPath(field, root, variables), field }]))
}

/**
 * Strictly validate submitted creation answers against `creation.fields`.
 * Returns `{ ok: true, cleaned }` or `{ ok: false, reason, field, total? }`.
 */
export function validateCreationAnswers(creation, answers, { allowBlankText = true } = {}) {
  if (!creation?.fields?.length) return { ok: true, cleaned: {} }
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return { ok: false, reason: 'shape', field: creation.fields[0].label }
  }
  const cleaned = {}
  for (const field of creation.fields) {
    const raw = answers[field.label]
    if (field.kind === 'pick') {
      const value = typeof raw === 'string' ? raw.trim() : ''
      if (!field.options.includes(value)) return { ok: false, reason: 'pick', field: field.label }
      cleaned[field.label] = value
    } else if (field.kind === 'points') {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ok: false, reason: 'points', field: field.label, total: field.total }
      }
      const dist = {}
      let sum = 0
      for (const option of field.options) {
        const val = Number(raw[option])
        if (!Number.isInteger(val) || val < 0) return { ok: false, reason: 'points', field: field.label, total: field.total }
        dist[option] = val
        sum += val
      }
      // Reject unknown keys sneaking into the points object.
      for (const key of Object.keys(raw)) {
        if (!field.options.includes(key)) return { ok: false, reason: 'points', field: field.label, total: field.total }
      }
      if (sum !== field.total) return { ok: false, reason: 'points', field: field.label, total: field.total }
      cleaned[field.label] = dist
    } else {
      if (raw !== undefined && raw !== null && typeof raw !== 'string') {
        return { ok: false, reason: 'text', field: field.label }
      }
      const value = typeof raw === 'string' ? raw.trim().slice(0, MAX_CREATION_TEXT) : ''
      if (!allowBlankText && !value) return { ok: false, reason: 'text', field: field.label }
      cleaned[field.label] = value
    }
  }
  return { ok: true, cleaned }
}

const isPlain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function clonePlain(value) {
  if (Array.isArray(value)) return value.map(clonePlain)
  if (!isPlain(value)) return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clonePlain(v)]))
}

function writePathValue(target, path, value, { isList = false } = {}) {
  const parts = splitPath(cleanPath(path))
  if (!parts.length) return
  let node = target
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]
    if (!isPlain(node[key])) node[key] = {}
    node = node[key]
  }
  const leaf = parts[parts.length - 1]
  const current = node[leaf]
  const listTarget = isList || (Array.isArray(current) && current.includes(LIST_GROWS))
  if (listTarget) {
    const hasMarker = Array.isArray(current) && current.includes(LIST_GROWS)
    const items = (Array.isArray(current) ? current : []).filter(item => item !== LIST_GROWS)
    const val = typeof value === 'string' ? value.trim() : value
    if (val && !items.includes(val)) items.push(val)
    if (hasMarker || isList) items.push(LIST_GROWS)
    node[leaf] = items
  } else {
    node[leaf] = value
  }
}

function writeInventoryValue(target, path, rawItem, field, root) {
  const item = String(rawItem ?? '').replace(/[|；;、\n{}]+/g, ' ').replace(/\s*[×x]\s*1$/i, '').trim()
  if (!item) return
  const parts = splitPath(cleanPath(path))
  if (!parts.length) return
  let node = target
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]
    if (!isPlain(node[key])) node[key] = {}
    node = node[key]
  }
  const leaf = parts[parts.length - 1]
  const current = node[leaf]
  if (field.type === 'list' || Array.isArray(current)) {
    const hasMarker = Array.isArray(current) && current.includes(LIST_GROWS)
    const items = (Array.isArray(current) ? current : []).filter(v => v !== LIST_GROWS)
    const labeled = `${item} × 1`
    if (!items.includes(labeled)) items.push(labeled)
    if (hasMarker || field.type === 'list') items.push(LIST_GROWS)
    node[leaf] = items
    return
  }
  const book = isPlain(current) ? clonePlain(current) : { $meta: { extensible: true } }
  if (!isPlain(book.$meta)) book.$meta = { extensible: true }
  else if (book.$meta.extensible === undefined) book.$meta.extensible = true
  const sampleRow = Object.entries(book).find(([k, v]) => !k.startsWith('$') && isPlain(v))?.[1]
  const useEnglish = sampleRow ? ('count' in sampleRow && !('数量' in sampleRow)) : root === 'Protagonist' // i18n-ignore: MVU variable column
  const qtyKey = useEnglish ? 'count' : '数量' // i18n-ignore: MVU variable column
  const noteKey = useEnglish ? 'note' : '说明' // i18n-ignore: MVU variable column
  const existingRow = isPlain(book[item]) ? book[item] : {}
  const prevQty = Number(existingRow[qtyKey])
  book[item] = {
    ...existingRow,
    [qtyKey]: Number.isFinite(prevQty) && prevQty >= 1 ? prevQty : 1,
    ...(field.note ? { [noteKey]: existingRow[noteKey] || field.note } : {}),
  }
  node[leaf] = book
}

/**
 * Purely apply validated creation answers onto a deep-cloned initial `state` object.
 * Never mutates `state`, actor cards, or non-session state.
 */
export function applyCreationAnswers(state, creation, answers, { variables = [] } = {}) {
  const next = isPlain(state) ? clonePlain(state) : {}
  if (!creation?.fields?.length || !answers || typeof answers !== 'object') return next
  const root = creation.root || DEFAULT_ROOT
  for (const field of creation.fields) {
    const val = answers[field.label]
    if (val === undefined) continue
    if (field.kind === 'points') {
      if (!isPlain(val)) continue
      for (const option of field.options) {
        const n = Number(val[option])
        if (!Number.isInteger(n) || n < 0) continue
        const path = field.path ? `${field.path}.${option}` : `${root}.${option}`
        writePathValue(next, path, n)
      }
    } else if (field.target === 'inventory') {
      const path = creationFieldPath(field, root, variables)
      writeInventoryValue(next, path, val, field, root)
    } else {
      const path = field.path || `${root}.${field.label}`
      writePathValue(next, path, typeof val === 'string' ? val : String(val ?? ''), { isList: field.type === 'list' })
    }
  }
  return next
}

/** Build a valid random answer object matching `creation` (useful for roll-all & automated playtest). */
export function randomCreationAnswers(creation, random = Math.random) {
  if (!creation?.fields?.length) return {}
  const one = list => list[Math.floor(random() * list.length)]
  const out = {}
  for (const field of creation.fields) {
    if (field.kind === 'pick') {
      out[field.label] = one(field.options)
    } else if (field.kind === 'points') {
      const dist = Object.fromEntries(field.options.map(option => [option, 0]))
      for (let i = 0; i < field.total; i++) dist[one(field.options)]++
      out[field.label] = dist
    } else {
      out[field.label] = ''
    }
  }
  return out
}
