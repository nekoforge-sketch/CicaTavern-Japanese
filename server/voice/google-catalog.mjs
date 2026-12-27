// Cloud TTS voices and model compatibility. Public references:
// https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/text-to-speech/overview
// https://docs.cloud.google.com/text-to-speech/docs/gemini-tts
export const VERTEX_TTS_MODELS = Object.freeze([
  'gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts', 'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-tts', 'gemini-2.5-pro-tts', 'gemini-2.5-flash-lite-preview-tts',
])
const modernModels = VERTEX_TTS_MODELS.slice(0, 2)
const legacyModels = { 'gemini-2.5-flash-preview-tts': 'gemini-2.5-flash-tts', 'gemini-2.5-pro-preview-tts': 'gemini-2.5-pro-tts' }

export function vertexModelId(model) {
  return Object.hasOwn(legacyModels, model) ? legacyModels[model] : model
}

// Only single-speaker text-to-speech families supported by this adapter. Live/chat models have another wire format.
export const isVertexSpeechModel = model => typeof model === 'string' && model.length <= 80 &&
  /^gemini-\d+(?:\.\d+)?-(?:flash(?:-lite)?|pro)(?:-preview)?-tts(?:-preview)?(?:-\d+(?:-\d+)*)?$/.test(model)

export function vertexCatalogModels(media = {}) {
  const extra = Array.isArray(media.vertexCatalogModels) ? media.vertexCatalogModels : []
  return [...new Set([...VERTEX_TTS_MODELS, ...extra.filter(isVertexSpeechModel).map(vertexModelId)])]
}

export function isModernVertexTts(model) {
  const version = /^gemini-(\d+)\.(\d+)-/.exec(model)
  return !!version && (Number(version[1]) > 3 || (version[1] === '3' && Number(version[2]) >= 8))
}

// Language families for filtering. Google also lists languages separately by script and locale.
const earlierLanguages = 'ar bn nl en fr de hi id it ja ko mr pl pt ro ru es ta te th tr uk vi af sq am hy az eu be bg my ca ceb zh hr cs da et fil fi gl ka el gu ht he hu is jv kn kok lo la lv lt lb mk mai or ps fa pa sr sd si sk sl sw sv ur'.split(' ')
const liteLanguages = 'ace af ak am hy as awa ban bn bjn eu be bho bs bug bg yue ca ceb ckb hne zh hr cs da nl ar en et fil fr gl lg ka de el gu ht mn ha he hi hu is ilo id fa it ja jv kam kn ks kk km ki rw kg ko ky lo ln mk mag mai ml mt mni mr min lus ne fuv az nso uz nb nn ny or pl pt pa ro ru sat sr si sk ps es lv ms ta te tr vi'.split(' ')
const flashLanguages = [...liteLanguages, ...'ba bem my crh dyu dz fi gn ig kab ltg lt lb oc pag sd sl so st sw ss sv tg th ti sq ug'.split(' ')]
export const VERTEX_MODEL_LANGUAGES = Object.fromEntries(VERTEX_TTS_MODELS.map(model =>
  [model, model === modernModels[0] ? liteLanguages : model === modernModels[1] ? flashLanguages : earlierLanguages]))
const sharedLanguages = earlierLanguages.filter(language => liteLanguages.includes(language))

// Google's descriptive traits. Leave age and use unset when the source does not specify them.
const traitStyles = {
  Bright: 'bright', Upbeat: 'bright', Firm: 'firm', Excitable: 'bright', Clear: 'clear',
  Soft: 'gentle', Friendly: 'warm', Gentle: 'gentle', Lively: 'bright', Warm: 'warm',
}

export function vertexPresetCategory(kind, trait) {
  return {
    language: 'multi', languages: sharedLanguages, gender: kind === 'girl' ? 'female' : 'male',
    ...(trait === 'Youthful' ? { age: 'youth' } : {}), ...(trait === 'Mature' ? { age: 'adult' } : {}),
    ...(traitStyles[trait] ? { styles: [traitStyles[trait]] } : {}),
    trait, kind: 'prebuilt',
  }
}

export function vertexVoiceTarget(rest) {
  if (!rest) return null
  const match = /^(.*)@(gemini-[a-z\d.-]*tts[a-z\d.-]*)$/i.exec(rest)
  return match ? { voice: match[1], model: vertexModelId(match[2]) } : { voice: rest }
}

const languageOf = value => {
  const language = String(value || '').toLowerCase().split(/[-_]/)[0]
  return language === 'cmn' ? 'zh' : /^[a-z]{2,3}$/.test(language) ? language : ''
}

export function vertexLibraryVoice(raw) {
  const resource = String(raw?.id || raw?.name || '').trim()
  const id = resource.split('/').pop()
  if (!id) return null
  const name = String(raw.displayName || raw.display_name || id).slice(0, 160)
  // Official library entries expose these fields; do not infer gender or age from a name.
  const language = languageOf(raw.languageCode || raw.language_code)
  const gender = String(raw.gender || '').trim().toLowerCase().split('_').pop()
  const persona = String(raw.persona || '').slice(0, 160)
  const desc = String(raw.description || '').slice(0, 500)
  const accent = String(raw.accent || '').slice(0, 120)
  const pitch = String(raw.pitch || '').slice(0, 60)
  const kind = String(raw.type || '').toLowerCase().split('_').pop()
  const uses = [['narration', /narrat|audiobook/i], ['news', /news(caster)?|broadcast/i],
    ['everyday', /conversational agent|conversational assistant/i]].filter(([,pattern]) => pattern.test(persona)).map(([use]) => use)
  const category = {
    ...(language ? { language, languages: [language] } : {}),
    ...(['male','female'].includes(gender) ? { gender } : {}), ...(uses.length ? { uses } : {}),
    ...(accent ? { accent } : {}), ...(['prompted','replicated','prebuilt'].includes(kind) ? { kind } : {}),
    ...(desc || persona || pitch ? { description: [desc, persona, pitch].filter(Boolean).join(' · ') } : {}),
  }
  return { id, name, models: modernModels, category }
}
