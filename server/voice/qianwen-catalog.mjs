// Public fixed-voice catalogs checked 2026-11-25.
// https://platform.qianwenai.com/docs/developer-guides/speech/voice-list/qwen-audio-tts
// https://platform.qianwenai.com/docs/developer-guides/speech/voice-list/qwen-tts
// https://platform.qianwenai.com/docs/developer-guides/speech/voice-list/cosyvoice
// The two linked spreadsheets have the same 597 suffixes and metadata; only their model prefixes differ.
import catalog from './qianwen-system-voices.json' with { type: 'json' }
import { httpError } from '../store.mjs'

const plus30 = 'qwen-audio-3.0-tts-plus'
const flash30 = 'qwen-audio-3.0-tts-flash'
const flash31 = 'qwen-audio-3.1-tts-flash'
const qwen3 = 'qwen3-tts-flash'
const paygModels = Object.freeze([
  'qwen-audio-3.1-tts-plus', flash31, plus30, flash30, qwen3,
  // CosyVoice 3.5 only accepts account-owned cloned or designed voices.
  'cosyvoice-v3.5-plus', 'cosyvoice-v3.5-flash', 'cosyvoice-v3-plus', 'cosyvoice-v3-flash', 'cosyvoice-v2',
])
// https://platform.qianwenai.com/docs/token-plan/best-practices/speech-synthesis
const planModels = Object.freeze([plus30])
export const QIANWEN_CATALOG_URLS = Object.freeze({
  payg: 'https://maas.qianwenaiapi.com', tokenplan: 'https://token-plan.maas.qianwenaiapi.com',
})

export function qianwenModels(region = 'tokenplan') {
  if (region === 'tokenplan') return planModels
  return region === 'payg' ? paygModels : []
}

// Identification of non-realtime speech protocols when the service advertises new models.
// Token Plan publishes its own entitlement list. Never infer entitlement from its general model discovery.
export function qianwenSupportsModel(model, region = 'tokenplan') {
  if (region === 'tokenplan') return model === plus30
  if (region !== 'payg' || typeof model !== 'string') return false
  return paygModels.includes(model) || model === 'qwen-tts' ||
    /^(?:qwen-audio-\d+\.\d+-tts-(?:plus|flash)|qwen3-tts-flash|cosyvoice-v\d+(?:\.\d+)?(?:-(?:plus|flash))?)(?:-\d{4}-\d{2}-\d{2})?$/.test(model)
}

const voicesByModel = new Map()
for (const model of paygModels) {
  const voices = (catalog[model] ?? []).map(voice => ({ ...voice, model }))
  if (model === plus30 || model === flash30) {
    for (const base of catalog.base30) voices.push({ ...base, id: model + '-' + base.id, model })
  }
  voicesByModel.set(model, voices)
}
// The dedicated Token Plan guide additionally names this default for its 3.0 Plus route.
const planDefault = voicesByModel.get(flash30).find(v => v.id === 'longanhuan_v3.6')
const planVoices = Object.freeze([...voicesByModel.get(plus30), { ...planDefault, model: plus30 }])
const paygVoices = Object.freeze(paygModels.flatMap(model => voicesByModel.get(model)))
export function qianwenVoices(region = 'tokenplan') {
  if (region === 'tokenplan') return planVoices
  return region === 'payg' ? paygVoices : []
}

const rowsByKey = new Map()
const keyOf = (model, id) => model + ':' + id
for (const voice of [...paygVoices, ...planVoices]) {
  rowsByKey.set(keyOf(voice.model, voice.id), voice)
}
function modelsByVoice(voices) {
  const byVoice = new Map()
  for (const voice of voices) {
    if (!byVoice.has(voice.id)) byVoice.set(voice.id, new Set())
    byVoice.get(voice.id).add(voice.model)
  }
  return byVoice
}
const modelIndex = { payg: modelsByVoice(paygVoices), tokenplan: modelsByVoice(planVoices) }
// Version 2.7 previously offered three English system IDs in lowercase.
// The vendor documents their case-sensitive IDs as Beth_v3.1, Betty_v3.1, and Cally_v3.1.
const oldIds = new Map(['Beth_v3.1', 'Betty_v3.1', 'Cally_v3.1'].map(id => [id.toLowerCase(), id]))
export function canonicalQianwenVoice(model, id) {
  return model === flash31 ? oldIds.get(id) ?? id : id
}
export function qianwenVoiceCategory(model, id) {
  return rowsByKey.get(keyOf(model, canonicalQianwenVoice(model, id)))?.category
}
export function resolveQianwenModel(id, preferredModel, region = 'tokenplan') {
  const name = String(id ?? '')
  const embedded = name.match(/^(qwen-audio-\d+\.\d+-tts-(?:flash|plus)|cosyvoice-v\d+(?:\.\d+)?(?:-(?:flash|plus))?)-/i)?.[1]
  // Preserve a clone's model prefix, including when its saved route cannot use that model.
  // A later request reports that mismatch instead of sending it under a different model.
  if (embedded) return embedded
  const canonical = oldIds.get(name) ?? name
  const candidates = modelIndex[region]?.get(canonical) ?? modelIndex.payg.get(canonical)
  if (candidates?.has(preferredModel)) return preferredModel
  // Older bare 3.1 references were created when this picker only offered Flash.
  if (candidates?.has(flash31) && canonical.endsWith('_v3.1')) return flash31
  if (candidates?.size) return [...candidates].find(model => qianwenSupportsModel(model, region)) ?? [...candidates][0]
  return preferredModel || qianwenModels(region)[0]
}

const qwen3Languages = new Map(Object.entries({
  zh: 'Chinese', en: 'English', ja: 'Japanese', ko: 'Korean', fr: 'French', de: 'German',
  it: 'Italian', pt: 'Portuguese', es: 'Spanish', ru: 'Russian',
}))
const speechHints = new Set('fr de ja ko ru pt th id vi es it ms fil ar'.split(' '))
function languageHint(model, voice, language) {
  if (!language || language === 'auto' || language === 'zh' || language === 'en') return undefined
  const known = qianwenVoiceCategory(model, voice)?.language
  const matching = !known || [].concat(known).some(code => code === language || code.split('-')[0] === language)
  if (!matching) return undefined
  if (language === 'tl') return 'fil'
  if (speechHints.has(language)) return language
  // Only 3.1 Flash defines "other" for these additional system-voice languages.
  return model === flash31 && known ? 'other' : undefined
}

export function qianwenRequestSpec({ key, model, voice, region = 'tokenplan', urls = {}, language }, text) {
  if (!key) throw httpError(400, '请先设置所选千问线路的密钥')
  if (!model || !voice) throw httpError(400, '请先选择千问模型和音色')
  if (!qianwenSupportsModel(model, region)) {
    throw httpError(400, region === 'tokenplan' ? '千问 Token Plan 的语音合成支持 ' + plus30 : '所选千问线路不支持这个固定音色朗读模型')
  }
  const base = urls.qianwen?.[region] ?? QIANWEN_CATALOG_URLS[region]
  const headers = { authorization: 'Bearer ' + key }
  const id = canonicalQianwenVoice(model, voice)
  const code = String(language ?? '').toLowerCase().split(/[-_]/)[0]
  const knownModels = modelIndex[region].get(id) ?? modelIndex.payg.get(id)
  if (paygModels.includes(model) && knownModels && !knownModels.has(model)) {
    throw httpError(400, '该千问系统音色与所选模型不匹配，请从该模型的音色列表中选择')
  }
  if (/^qwen3-tts-flash(?:-|$)/.test(model) || model === 'qwen-tts') {
    return {
      url: base + '/api/v1/services/aigc/multimodal-generation/generation', headers,
      body: { model, input: { text, voice: id, language_type: qwen3Languages.get(code) ?? 'Auto' } },
    }
  }
  const hint = languageHint(model, id, code)
  return {
    url: base + '/api/v1/services/audio/tts/SpeechSynthesizer', headers,
    body: { model, input: { text, voice: id, format: 'mp3', sample_rate: 24000, ...(hint ? { language_hints: [hint] } : {}) } },
  }
}
