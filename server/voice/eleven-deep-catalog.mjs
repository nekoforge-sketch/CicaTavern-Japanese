// The shipped snapshot combines Deepgram's public /v1/models (Aura) and
// developers.deepgram.com/docs/flux-tts/voices. ElevenLabs defaults and the
// published Infinity alternatives come from /v1/voices and its official
// "What are Default voices?" table. Snapshot checked 2026-11-25.
import snapshot from './eleven-deep-voices.json' with { type: 'json' }
export { elevenUsesDialogueSocket, synthElevenDialogue } from './eleven-dialogue.mjs'

export const DEEPGRAM_MODELS = Object.freeze(['flux', 'aura-2', 'aura-1'])
export const ELEVENLABS_MODELS = Object.freeze([
  'eleven_v4', 'eleven_v4_turbo', 'eleven_v3', 'eleven_v3_conversational', 'eleven_multilingual_v2',
  'eleven_flash_v2_5', 'eleven_flash_v2', 'eleven_turbo_v2_5', 'eleven_turbo_v2',
])

// The voice's own accent is independent of the languages the model can speak.
// https://elevenlabs.io/docs/overview/models#supported-languages
const v4 = 'af am ar hy as ast az be bn bs bg my yue ca ceb hr cs da nl en et fil fi fr ff gl ka de el gu ha he hi hu is id it ja jv kam kn kk ko ky lo lv ln lt lg lb mk ms ml mt zh mi mr mn ne no oc or ps fa pl pt pa ro ru sr sn sd sk sl so ckb es sw sv tg ta te th tr uk ur uz vi cy wo zu'.split(' ')
const v3 = 'af ar hy as ast az be bn bs bg my yue ca ceb ny hr cs da nl en et fil fi fr gl ka de el gu ha he hi hu is id ga it ja jv kn kk ko lv ln lt lb mk ms ml mt zh mi mr mn ne no oc or ps fa pl pt pa ro ru sr sd sk sl so es sw sv tg ta te th tr uk ur uz vi cy yo'.split(' ')
const multilingual = 'en ja zh de hi fr ko pt it es id nl tr fil pl sv bg ro ar cs el fi hr ms sk da ta uk ru'.split(' ')
const flash = [...multilingual, 'hu', 'no', 'vi']
const standardLanguages = new Map([
  ['eleven_v4', v4], ['eleven_v4_turbo', v4], ['eleven_v3', v3], ['eleven_v3_conversational', v3],
  ['eleven_multilingual_v2', multilingual], ['eleven_flash_v2_5', flash], ['eleven_turbo_v2_5', flash],
  ['eleven_flash_v2', ['en']], ['eleven_turbo_v2', ['en']], ['eleven_monolingual_v1', ['en']],
])
const discoveredLanguages = new Map()
export const elevenModelLanguages = id => discoveredLanguages.get(id) ?? standardLanguages.get(id) ?? []

const genderKeys = { female: 'female', feminine: 'female', male: 'male', masculine: 'male', neutral: 'neutral', nonbinary: 'neutral', 'non-binary': 'neutral' }
const ageKeys = { baby: 'child', child: 'child', young: 'youth', teen: 'youth', 'young adult': 'youth', adult: 'adult', 'middle aged': 'adult', mature: 'adult', old: 'elder', senior: 'elder', elderly: 'elder' }
const styleKeys = {
  gentle: 'gentle', soft: 'gentle', kind: 'warm', friendly: 'warm', warm: 'warm', empathetic: 'warm',
  confident: 'firm', dominant: 'firm', assertive: 'firm', firm: 'firm', calm: 'calm', chill: 'calm',
  relaxed: 'calm', cool: 'cool', deep: 'deep', baritone: 'deep', clear: 'clear', crisp: 'clear',
  energetic: 'bright', bright: 'bright', upbeat: 'bright', enthusiastic: 'bright', cheerful: 'bright',
  cute: 'sweet', playful: 'playful', elegant: 'elegant', classy: 'elegant', serious: 'serious',
}
const useKeys = {
  storytelling: 'narration', narration: 'narration', 'narrative story': 'narration', audiobook: 'narration',
  'casual chat': 'everyday', conversational: 'everyday', conversation: 'everyday',
  ivr: 'service', 'customer service': 'service', 'customer support': 'service', healthcare: 'service',
  'financial services': 'business', professional: 'business', promotion: 'advertising', advertising: 'advertising',
  advertisement: 'advertising', commercial: 'advertising', sales: 'advertising', 'commercial sales': 'advertising',
  'social media': 'entertainment', 'entertainment tv': 'entertainment', entertainment: 'entertainment',
  education: 'learning', 'informative educational': 'learning', informative: 'learning', explainer: 'learning',
  'characters animation': 'drama', characters: 'drama', gaming: 'drama', news: 'news', 'news broadcast': 'news',
  meditation: 'comfort', interview: 'stage', 'documentary': 'documentary',
}
const normalizeLabel = value => typeof value === 'string' ? value.toLowerCase().replaceAll('_', ' ').trim() : ''
const languageCode = value => {
  const language = normalizeLabel(value).split(/[-_ ]/)[0]
  return /^[a-z]{2,3}$/.test(language) ? language : ''
}
const lookup = (keys, value) => {
  const key = normalizeLabel(value)
  return Object.hasOwn(keys, key) ? keys[key] : ''
}
const collect = (value, keys) => [...new Set([].concat(value || []).map(item => lookup(keys, item)).filter(Boolean))]

function categoryOf(record) {
  const category = {}
  const language = languageCode(record.language)
  if (language) category.language = language
  const gender = lookup(genderKeys, record.gender)
  if (gender) category.gender = gender
  const age = lookup(ageKeys, record.age)
  if (age) category.age = age
  for (const [field, source, keys] of [['styles', record.traits, styleKeys], ['uses', record.uses, useKeys]]) {
    const values = collect(source, keys)
    if (values.length) category[field] = values
  }
  if (typeof record.accent === 'string' && record.accent.trim()) category.accent = record.accent.trim().slice(0, 48)
  if (record.earlyAccess) category.earlyAccess = true
  return category
}

export function deepgramVoiceModel(id) {
  if (id?.startsWith('flux-')) return 'flux'
  if (id?.startsWith('aura-2-')) return 'aura-2'
  if (id?.startsWith('aura-')) return 'aura-1'
  return ''
}
const voiceOf = record => ({ id: record.id, name: record.name, category: categoryOf(record) })
export const ELEVENLABS_VOICES = Object.freeze(snapshot.elevenlabs.map(voiceOf))
export const DEEPGRAM_VOICES = Object.freeze(snapshot.deepgram.map(record => ({ ...voiceOf(record), model: deepgramVoiceModel(record.id) })))
const elevenById = new Map(ELEVENLABS_VOICES.map(voice => [voice.id, voice]))

export function elevenCategoryForModel(voice, modelId) {
  const category = { ...elevenById.get(voice.id)?.category, ...voice.category }
  const languages = elevenModelLanguages(modelId)
  if (!languages.length) return category
  return {
    ...category,
    language: languages.length === 1 ? languages[0] : (languages.includes(category.language) ? category.language : 'multi'),
    languages,
  }
}

// This API returns private or shared voices visible to the caller. A failed
// page must not replace the saved catalog with a partial result.
export async function listElevenVoices(readJSON) {
  const voices = new Map()
  const seenTokens = new Set()
  const query = new URLSearchParams({ page_size: '100', include_total_count: 'false' })
  for (;;) {
    const page = await readJSON('/v2/voices?' + query)
    if (!Array.isArray(page?.voices)) throw new Error('ElevenLabs 没有返回音色列表')
    for (const row of page.voices) {
      if (typeof row?.voice_id !== 'string' || !row.voice_id || voices.has(row.voice_id)) continue
      const labels = row.labels ?? {}
      const verified = [...new Set((Array.isArray(row.verified_languages) ? row.verified_languages : [])
        .map(entry => languageCode(entry?.language)).filter(Boolean))]
      const voice = voiceOf({
        id: row.voice_id, name: (String(row.name ?? '').trim() || row.voice_id).slice(0, 140),
        language: labels.language || (verified.length === 1 ? verified[0] : ''),
        gender: labels.gender, age: labels.age, accent: labels.accent,
        uses: labels.use_case, traits: labels.descriptive,
      })
      if (verified.length) voice.category.verifiedLanguages = verified
      voices.set(voice.id, voice)
    }
    if (!page.has_more) return [...voices.values()]
    const next = page.next_page_token
    if (typeof next !== 'string' || !next || seenTokens.has(next)) throw new Error('ElevenLabs 返回了无效的下一页标记，请重试音色同步')
    seenTokens.add(next)
    query.set('next_page_token', next)
  }
}

export async function listElevenModels(readJSON) {
  const rows = await readJSON('/v1/models')
  if (!Array.isArray(rows)) throw new Error('ElevenLabs 没有返回模型列表')
  const ids = new Set()
  for (const row of rows) {
    if (row?.can_do_text_to_speech !== true || typeof row.model_id !== 'string' || !/^[\w.-]{2,100}$/.test(row.model_id)) continue
    ids.add(row.model_id)
    const languages = [...new Set((Array.isArray(row.languages) ? row.languages : [])
      .map(entry => languageCode(entry?.language_id)).filter(Boolean))]
    if (languages.length) discoveredLanguages.set(row.model_id, languages)
  }
  return [...ELEVENLABS_MODELS.filter(id => ids.has(id)), ...[...ids].filter(id => !ELEVENLABS_MODELS.includes(id))]
}

export async function listDeepgramVoices(readJSON) {
  const data = await readJSON('/v1/models')
  if (!Array.isArray(data?.tts)) throw new Error('Deepgram 没有返回语音合成模型列表')
  // The v1 inventory may omit Flux, whose synthesis endpoint is v2.
  const voices = new Map(DEEPGRAM_VOICES.map(voice => [voice.id, voice]))
  for (const row of data.tts) {
    const id = row?.canonical_name
    if (typeof id !== 'string' || !id) continue
    const model = deepgramVoiceModel(id)
    if (!model) continue
    const metadata = row.metadata ?? {}
    const tags = Array.isArray(metadata.tags) ? metadata.tags : []
    const base = voices.get(id)
    const remote = categoryOf({
      language: row.languages?.[0], gender: tags.find(tag => lookup(genderKeys, tag)),
      age: metadata.age, accent: metadata.accent, traits: tags, uses: metadata.use_cases,
    })
    voices.set(id, {
      id, model, name: String(metadata.display_name || base?.name || row.name || id).slice(0, 140),
      category: { ...base?.category, ...remote },
    })
  }
  return [...voices.values()]
}

// https://elevenlabs.io/docs/api-reference/text-to-speech/convert
export function elevenSpeechBody(model, text, language) {
  const code = languageCode(language)
  const hint = model !== 'eleven_multilingual_v2' && code && (!elevenModelLanguages(model).length || elevenModelLanguages(model).includes(code))
  return { text, model_id: model, ...(hint ? { language_code: code } : {}) }
}

// Both generations take the exact voice ID in the model query parameter;
// the family (flux/aura-2/aura-1) is only for browsing the catalog.
export function deepgramSpeechSpec(baseURL, key, voice, text) {
  const apiVersion = voice.startsWith('flux-') ? 'v2' : 'v1'
  return {
    url: baseURL.replace(/\/$/, '') + '/' + apiVersion + '/speak?model=' + encodeURIComponent(voice),
    headers: { authorization: 'Token ' + key },
    body: { text },
  }
}
