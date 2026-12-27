// Gemini's speech models (generateContent answering with audio) through a
// provider holding Google's key, the one the Gemini template sets up for chat.
// 配图与朗读 picks the provider, the model and, if wanted, which voices to offer;
// none listed = Google's prebuilt voices. A reply's [emotion] tags become a
// spoken-style prompt before the line ("用…的语气说：…"), which these models follow.
import { googleBase, googleRequest, isGoogle, providerError } from '../providers.mjs'
import { httpError } from '../store.mjs'
import { audioOf } from './cloud.mjs'
import { msg } from '../i18n.mjs'
import { isModernVertexTts, isVertexSpeechModel, vertexCatalogModels, vertexLibraryVoice, vertexModelId, vertexPresetCategory, vertexVoiceTarget, VERTEX_MODEL_LANGUAGES, VERTEX_TTS_MODELS } from './google-catalog.mjs'

export { VERTEX_TTS_MODELS } from './google-catalog.mjs'

// Google's prebuilt voices with the character Google gives each (and how they are usually heard).
const PREBUILT = [
  ['Zephyr', 'girl', 'Bright'], ['Puck', 'boy', 'Upbeat'], ['Charon', 'boy', 'Informative'], ['Kore', 'girl', 'Firm'],
  ['Fenrir', 'boy', 'Excitable'], ['Leda', 'girl', 'Youthful'], ['Orus', 'boy', 'Firm'], ['Aoede', 'girl', 'Breezy'],
  ['Callirrhoe', 'girl', 'Easy-going'], ['Autonoe', 'girl', 'Bright'], ['Enceladus', 'boy', 'Breathy'], ['Iapetus', 'boy', 'Clear'],
  ['Umbriel', 'boy', 'Easy-going'], ['Algieba', 'boy', 'Smooth'], ['Despina', 'girl', 'Smooth'], ['Erinome', 'girl', 'Clear'],
  ['Algenib', 'boy', 'Gravelly'], ['Rasalgethi', 'boy', 'Informative'], ['Laomedeia', 'girl', 'Upbeat'], ['Achernar', 'girl', 'Soft'],
  ['Alnilam', 'boy', 'Firm'], ['Schedar', 'boy', 'Even'], ['Gacrux', 'girl', 'Mature'], ['Pulcherrima', 'girl', 'Forward'],
  ['Achird', 'boy', 'Friendly'], ['Zubenelgenubi', 'boy', 'Casual'], ['Vindemiatrix', 'girl', 'Gentle'], ['Sadachbia', 'boy', 'Lively'],
  ['Sadaltager', 'boy', 'Knowledgeable'], ['Sulafat', 'girl', 'Warm'],
]
export const GEMINI_VOICES = PREBUILT.map(([id]) => id)

const traits = () => ({
  Bright: msg`明亮`, Upbeat: msg`欢快`, Informative: msg`清楚`, Firm: msg`坚定`, Excitable: msg`激动`, Youthful: msg`年轻`,
  Breezy: msg`轻快`, 'Easy-going': msg`随和`, Breathy: msg`气声`, Clear: msg`清亮`, Smooth: msg`顺滑`, Gravelly: msg`沙哑`,
  Soft: msg`柔和`, Even: msg`平稳`, Mature: msg`成熟`, Forward: msg`直率`, Friendly: msg`友好`, Casual: msg`随意`,
  Gentle: msg`温柔`, Lively: msg`活泼`, Knowledgeable: msg`博学`, Warm: msg`温暖`,
})

/** The prebuilt voices as listed when none are written: Kore（女 · 坚定）. */
export function geminiDefaultVoices() {
  const words = traits()
  return PREBUILT.map(([id, kind, trait]) => ({ id, name: `${kind === 'girl' ? msg`女` : msg`男`} · ${words[trait] ?? trait}` }))
}

const DELIVERY_TAG = /\[([^\]\n]{1,40})\]\s*/g

/** The line as Gemini is asked to say it: its [emotion] tags as a spoken-style prompt in front. */
function geminiSpeechParts(text) {
  const raw = String(text ?? '')
  const tags = [...new Set([...raw.matchAll(DELIVERY_TAG)].map(match => match[1].trim().replace(/地$/, '')).filter(Boolean))]
  const line = raw.replace(DELIVERY_TAG, '').trim()
  return { tags, line }
}

export function geminiSpeechText(text) {
  const { tags, line } = geminiSpeechParts(text)
  return tags.length ? `用${tags.join('、')}的语气说：${line}` : line // i18n-ignore: a prompt for the voice, in the story's language
}

function speechAudio(json, provider, model) {
  const part = json?.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data || p.inline_data?.data)
  if (!part) {
    const why = json?.promptFeedback?.blockReason || json?.candidates?.[0]?.finishReason || ''
    throw httpError(502, msg`${provider.name} · ${model} 没有返回声音${why ? msg`（${why}）` : ''}`)
  }
  const data = part.inlineData ?? part.inline_data
  try {
    return audioOf(Buffer.from(data.data, 'base64'), { contentType: data.mimeType ?? data.mime_type ?? '', pcmRate: 24000 })
  } catch (error) {
    throw httpError(502, msg`${provider.name}：${error.message}`)
  }
}

export function createGeminiSource({
  id = 'gemini',
  label = () => msg`Gemini 朗读（AI Studio）`,
  providerField = 'geminiTtsProvider',
  modelField = 'geminiTtsModel',
  voicesField = 'geminiTtsVoices',
  allowAccount = true,
} = {}) {
  const voicesOf = media => (media[voicesField]?.length ? media[voicesField] : geminiDefaultVoices())
  const providerOf = ({ media, providers }) => providers.find(p => p.id === media[providerField])
  const missingMsg = () => id === 'vertex'
    ? msg`还没选 Google Cloud 朗读用的供应商：在「配图与朗读 → 朗读来源 → Google Cloud 朗读（Vertex AI）」里选用「Gemini Agent Platform」模板建的那个`
    : msg`还没选 Gemini 朗读用的供应商：在「配图与朗读 → 朗读来源 → Gemini 朗读（AI Studio）」里选用「Gemini API」模板建的那个`
  const source = {
    id,
    get label() {
      return label()
    },
    chunkMax: 300,
    // Kept in the text: geminiSpeechText turns them into the style prompt.
    emotion: () => 'tags',
    model: media => media[modelField],
    configured: ctx => Boolean(ctx.media[modelField]) && Boolean(providerOf(ctx)) && providerOf(ctx).api !== 'anthropic-messages',
    listed: media => media[voicesField] ?? [],
    list: ({ media }) => voicesOf(media).map(v => ({ ref: `${id}:${v.id}`, label: v.name ? `${v.id}（${v.name}）` : v.id })),
    target(rest) {
      if (!rest) return null
      const match = /^(.+)@(gemini-[a-z\d.-]*tts[a-z\d.-]*)$/i.exec(rest)
      return match ? { voice: match[1], model: match[2] } : { voice: rest }
    },
    async synth({ voice, model: selected, text }, ctx) {
      const { media, proxy, signal } = ctx
      const provider = providerOf(ctx)
      if (!provider) throw httpError(400, missingMsg())
      const model = selected || media[modelField]
      let json
      try {
        json = await googleRequest(provider, `/models/${model}:generateContent`, {
          body: {
            contents: [{ role: 'user', parts: [{ text: geminiSpeechText(text) }] }],
            generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
          },
          signal,
          proxy: proxy(),
        })
      } catch (error) {
        if (signal?.aborted) throw error
        const hint = error.providerStatus === 404 ? msg`（模型名不对，或者「${provider.name}」不是 Google 的地址${isGoogle(provider) ? '' : msg`：要选用「Gemini API」或「Gemini Agent Platform」模板建的供应商`}）` : ''
        throw httpError(502, `${providerError(provider, error)}${hint}`)
      }
      return speechAudio(json, provider, model)
    },
  }
  if (allowAccount) source.account = ctx => listGeminiVoices(ctx)
  return source
}

const vertexHost = /^(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com$|^aiplatform\.(?:us|eu)\.rep\.googleapis\.com$/

function vertexProvider({ providers, media }) {
  const provider = providers.find(p => p.id === media.vertexTtsProvider)
  if (!provider || provider.api === 'anthropic-messages') return null
  try {
    const url = new URL(googleBase(provider))
    if (url.protocol !== 'https:' || !vertexHost.test(url.hostname) || url.username || url.password || url.search || url.hash || url.port) return null
    const path = /^\/v1(?:beta1)?(?:\/projects\/([^/]+)\/locations\/([^/]+))?\/publishers\/google$/.exec(url.pathname)
    return path ? { provider, url, project: path[1], region: path[2] } : null
  } catch { return null }
}

const vertexPreset = new Map(PREBUILT.map(([id, kind, trait]) => [id, vertexPresetCategory(kind, trait)]))
const vertexNames = new Map(PREBUILT.map(([id]) => [id.toLowerCase(), id]))

function vertexVoices(media) {
  const compatibleLibraryModels = vertexCatalogModels(media).filter(isModernVertexTts)
  const voices = new Map(geminiDefaultVoices().map(v => [v.id, { ...v, category: vertexPreset.get(v.id) }]))
  for (const saved of media.vertexTtsVoices || []) {
    const target = vertexVoiceTarget(saved.id)
    if (!target) continue
    const id = vertexNames.get(target.voice.toLowerCase()) || target.voice
    const model = vertexModelId(saved.model || target.model)
    const key = model ? `${id}@${model}` : id
    const builtin = vertexPreset.has(id)
    voices.set(key, {
      id: key, name: saved.name || voices.get(id)?.name || id, model,
      models: model ? [model] : (builtin ? undefined : compatibleLibraryModels),
      category: vertexPreset.get(id) || saved.category,
    })
  }
  return [...voices.values()].map(v => ({
    ref: `vertex:${v.id}`, model: v.model, models: v.models, category: v.category,
    label: vertexPreset.has(vertexVoiceTarget(v.id).voice) ? `${v.id} · ${v.name}` : v.id === v.name ? v.id : `${v.name} · ${v.id}`,
  }))
}

export function vertexSpeechBody(model, voice, text, language) {
  const modern = isModernVertexTts(model)
  const { line, tags } = geminiSpeechParts(text)
  const part = { text: modern ? line : geminiSpeechText(text) }
  if (modern && tags.length) part.speechMetadata = { style: tags.join('、') }
  const langCode = { ja: 'ja-JP', zh: 'cmn-CN', en: 'en-US' }[language]
  const voiceConfig = modern ? { voice } : { prebuiltVoiceConfig: { voiceName: voice } }
  const speechConfig = { voiceConfig, ...(langCode ? { languageCode: langCode } : {}) }
  return { contents: [{ role: 'user', parts: [part] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig } }
}

// Collect every page or reject the refresh: a partial response must not replace a user's existing catalogue.
async function vertexPages(readPage, rowsKey, signal) {
  let token = ''
  const all = []
  const seen = new Set()
  do {
    signal?.throwIfAborted()
    const page = await readPage(token)
    all.push(...(page[rowsKey] || []))
    token = page.nextPageToken || page.next_page_token || ''
    if (token && seen.has(token)) throw httpError(502, msg`Google Cloud 目录返回了重复的分页标记，请重试。`)
    seen.add(token)
  } while (token)
  return all
}

/** Gemini Enterprise / Vertex AI. The account catalogue is requested only during an explicit sync. */
export function createVertexSource({ request = googleRequest } = {}) {
  function endpoint(ctx) {
    const selected = vertexProvider(ctx)
    if (!selected) throw httpError(400, msg`请在 Google Cloud 朗读来源中选用 Google Cloud Agent Platform 供应商。`)
    return selected
  }
  return {
    id: 'vertex', get label() { return msg`Google Cloud 朗读（Vertex AI）` }, chunkMax: 300,
    emotion: () => 'tags',
    model: media => vertexModelId(media.vertexTtsModel) || VERTEX_TTS_MODELS[0],
    configured: ctx => !!vertexProvider(ctx),
    catalogModels: vertexCatalogModels,
    modelLanguages: VERTEX_MODEL_LANGUAGES,
    listed: media => media.vertexTtsVoices || [],
    list: ({ media }) => vertexVoices(media),
    target: vertexVoiceTarget,
    async account(ctx) {
      const { provider, project } = endpoint(ctx)
      if (!project) throw httpError(400, msg`读取扩展音色需要在供应商地址中填写 Google Cloud 项目 ID。现有预置音色仍可选择。`)
      const baseURL = `https://aiplatform.googleapis.com/v1beta1/projects/${project}/locations/global`
      const rows = await vertexPages(token => request({ ...provider, baseURL },
        '/voices?' + new URLSearchParams({ pageSize: '50', ...(token && { pageToken: token }) }),
        { method: 'GET', signal: ctx.signal, proxy: ctx.proxy() }), 'voices', ctx.signal)
      const registered = vertexCatalogModels(ctx.media)
      const compatibleLibraryModels = registered.filter(isModernVertexTts)
      return rows.map(vertexLibraryVoice).filter(Boolean).map(v => ({
        ...v, models: vertexPreset.has(v.id) ? registered : compatibleLibraryModels,
        category: vertexPreset.get(v.id) || v.category,
      }))
    },
    async models(ctx) {
      const { provider, url } = endpoint(ctx)
      const baseURL = `${url.origin}/v1beta1/publishers/google`
      const rows = await vertexPages(token => request({ ...provider, baseURL },
        '/models?' + new URLSearchParams({ pageSize: '100', ...(token && { pageToken: token }) }),
        { method: 'GET', signal: ctx.signal, proxy: ctx.proxy() }), 'publisherModels', ctx.signal)
      const models = rows.map(row => String(row.name || '').split('/').pop().replace(/@\d+$/, '')).filter(isVertexSpeechModel).map(vertexModelId)
      return { models: [...new Set([...VERTEX_TTS_MODELS, ...models])] }
    },
    async synth({ voice, model: chosenModel, text, language }, ctx) {
      const { provider, url, region } = endpoint(ctx)
      const model = vertexModelId(chosenModel || ctx.media.vertexTtsModel) || VERTEX_TTS_MODELS[0]
      const builtin = vertexNames.get(voice.toLowerCase())
      const modern = isModernVertexTts(model)
      if (!modern && !builtin) throw httpError(400, msg`Google Cloud 扩展音色需要 Gemini 3.8 朗读模型。`)
      if (modern && region && !['global', 'us', 'eu'].includes(region)) {
        throw httpError(400, msg`${model} 支持 global、us 和 eu。当前 Google Cloud 供应商使用 ${region}，请更换朗读模型或选择对应地区的供应商。`)
      }
      if (modern && region && region !== 'global' && !builtin) {
        const kind = ctx.media.vertexTtsVoices?.find(v => v.id === voice)?.category?.kind
        if (voice.startsWith('voicekey_') || kind === 'prompted' || kind === 'replicated') {
          throw httpError(400, msg`Google Cloud 的项目自建音色仅支持 global 地区，请选择 global 的朗读供应商。`)
        }
      }
      if (modern && region) {
        url.hostname = region === 'global' ? 'aiplatform.googleapis.com' : `aiplatform.${region}.rep.googleapis.com`
        url.pathname = url.pathname.replace(/^\/v1beta1\//, '/v1/')
      }
      let json
      try {
        json = await request({ ...provider, baseURL: url.href }, `/models/${encodeURIComponent(model)}:generateContent`,
          { body: vertexSpeechBody(model, builtin || voice, text, language), signal: ctx.signal, proxy: ctx.proxy() })
      } catch (error) {
        if (ctx.signal?.aborted) throw error
        throw httpError(502, `${providerError(provider, error)}${error.providerStatus === 404 ? msg`（请核对 Google Cloud 项目、地区和朗读模型的可用性）` : ''}`)
      }
      return speechAudio(json, provider, model)
    },
  }
}

/**
 * Clone a voice via Gemini's Voices API (`/v1beta/voices`, Voice Replication).
 * Requires both `sourceAudio` (~10s reference) and `consentAudio` (verbal consent).
 */
export async function cloneGeminiVoice({ media, providers, proxy }, { name, sourceB64, sourceType = 'audio/wav', consentB64, consentType = 'audio/wav' }, signal) {
  const provider = providers.find(p => p.id === media.geminiTtsProvider)
  if (!provider || provider.api === 'anthropic-messages') {
    throw httpError(400, msg`还没选 Gemini 朗读用的供应商：在「配图与朗读 → 朗读来源」里选用「Gemini API」或「Gemini Agent Platform」模板建的那个`)
  }
  if (/aiplatform\.googleapis\.com/i.test(provider.baseURL)) {
    throw httpError(400, msg`「${provider.name}」是 Vertex AI 地址，不支持音色克隆接口（/v1beta/voices）；请改用「Gemini API」模板（generativelanguage.googleapis.com）+ AI Studio 密钥`)
  }
  if (!sourceB64) throw httpError(400, msg`缺少参考音频`)
  if (!consentB64) throw httpError(400, msg`Gemini 音色克隆必须同时提供授权声明音频（consent audio）`)
  const model = media.geminiTtsModel || 'gemini-3.8-flash-tts'
  let json
  try {
    json = await googleRequest(provider, '/voices', {
      body: {
        store: true,
        voice: {
          model,
          type: 'replicated',
          display_name: name || 'Cloned Voice',
          replicated: {
            source_audio: { mime_type: sourceType, data: sourceB64 },
            consent_audio: { mime_type: consentType, data: consentB64 },
          },
        },
      },
      signal,
      proxy: proxy(),
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw httpError(502, providerError(provider, error))
  }
  const rawId = String(json?.id ?? json?.name ?? '').trim()
  const id = rawId.includes('/') ? rawId.split('/').pop() : rawId
  if (!id) throw httpError(502, msg`${provider.name} 没有返回克隆音色 ID`)
  return { id, name: String(json?.display_name || json?.displayName || name || id).slice(0, 40) }
}

/** List replicated voices stored on the Gemini account (`GET /v1beta/voices`). */
export async function listGeminiVoices({ media, providers, proxy, signal }) {
  const provider = providers.find(p => p.id === media.geminiTtsProvider)
  if (!provider || provider.api === 'anthropic-messages') {
    throw httpError(400, msg`还没选 Gemini 朗读用的供应商`)
  }
  if (/aiplatform\.googleapis\.com/i.test(provider.baseURL)) {
    throw httpError(400, msg`「${provider.name}」是 Vertex AI 地址，不支持读取账户音色（/v1beta/voices）；请改用「Gemini API」模板（generativelanguage.googleapis.com）+ AI Studio 密钥`)
  }
  let json
  try {
    json = await googleRequest(provider, '/voices', { method: 'GET', signal, proxy: proxy() })
  } catch (error) {
    if (signal?.aborted) throw error
    throw httpError(502, providerError(provider, error))
  }
  const items = Array.isArray(json?.voices) ? json.voices : []
  return items.map(v => {
    const rawId = String(v?.id ?? v?.name ?? '').trim()
    const id = rawId.includes('/') ? rawId.split('/').pop() : rawId
    const name = String(v?.display_name || v?.displayName || '').trim().slice(0, 30)
    return id ? { id, name } : null
  }).filter(Boolean)
}
