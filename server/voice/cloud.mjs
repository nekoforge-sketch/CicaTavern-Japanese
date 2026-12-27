// Cloud speech services called with the user's own key: Fish Audio, MiniMax
// and MOSS (the MOSI platform's moss-tts). requestSpec() and listAccountVoices()
// are ported from xiaoya-voice's bridge/cloud_tts.py (request_spec / unpack_audio /
// list_account_voices): service → URL, headers, body, never falling back to another
// service or voice. All are asked for MP3, which a phone on the LAN fetches faster than
// WAV. The audio helpers below are shared by every server-side source: what
// kind of audio came back, and a WAV header for raw PCM.
import { errorCode, fetchBytes, postJson, postRaw, withCode } from '../providers.mjs'
import { httpError } from '../store.mjs'
import { msg } from '../i18n.mjs'
import { hanScript } from '../../web/shared/speech.js'
import { qianwenModels, qianwenVoices, qianwenVoiceCategory, qianwenRequestSpec, qianwenSupportsModel, resolveQianwenModel, canonicalQianwenVoice } from './qianwen-catalog.mjs'
import { ELEVENLABS_MODELS, DEEPGRAM_MODELS, ELEVENLABS_VOICES, DEEPGRAM_VOICES, listElevenVoices, listElevenModels, listDeepgramVoices, elevenSpeechBody, deepgramSpeechSpec, elevenCategoryForModel, deepgramVoiceModel, elevenModelLanguages, elevenUsesDialogueSocket, synthElevenDialogue } from './eleven-deep-catalog.mjs'
import minimaxSystemVoices from './minimax-system-voices.json' with { type: 'json' }

export const FISH_URL = 'https://api.fish.audio'
// 国内站 / 国际站: a key works on the site it was made on only.
export const MINIMAX_URLS = Object.freeze({ cn: 'https://api.minimaxi.com', intl: 'https://api.minimax.io' })
// The MOSI platform (platform.moss.cn), in mainland China: reached directly.
export const MOSS_URL = 'https://api.mosi.cn'
export const QWEN_URL = 'https://dashscope.aliyuncs.com'
export const QIANWEN_URLS = Object.freeze({ tokenplan: 'https://token-plan.maas.qianwenaiapi.com', payg: 'https://maas.qianwenaiapi.com' })
export const ELEVENLABS_URL = 'https://api.elevenlabs.io'
export const DEEPGRAM_URL = 'https://api.deepgram.com'

// Fish answers an unknown model with its default one instead of an error: only these are sent.
export const FISH_MODELS = ['drama-3', 's2.1-pro', 's2.1-pro-free', 's2-pro']
// The one Fish model that is free (fair use); the others bill the account, which answers 402 when it is empty.
export const FISH_FREE_MODEL = 's2.1-pro-free'
export const MINIMAX_MODELS = ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo']
// moss-tts-1.5-flash takes [pause 0.8s] in the text; 1.0-pro does not.
export const MOSS_MODELS = ['moss-tts-1.5-flash', 'moss-tts-1.0-pro']
export const QWEN_MODELS = ['qwen3-tts-flash', 'qwen-tts', 'cosyvoice-v2', 'cosyvoice-v3-plus']
export const QIANWEN_MODELS = qianwenModels('payg')
export { ELEVENLABS_MODELS, DEEPGRAM_MODELS, ELEVENLABS_VOICES, DEEPGRAM_VOICES }
// System catalog from MiniMax's /v1/get_voice (2026-11-25). Keep the familiar
// localized names for the original voices.

const minimaxShortList = [
  ['female-shaonv', () => msg`少女`],
  ['female-yujie', () => msg`御姐`],
  ['female-chengshu', () => msg`成熟女性`],
  ['female-tianmei', () => msg`甜美女性`],
  ['male-qn-qingse', () => msg`青涩青年`],
  ['male-qn-jingying', () => msg`精英青年`],
  ['male-qn-badao', () => msg`霸道青年`],
  ['male-qn-daxuesheng', () => msg`青年大学生`],
].map(([id, name]) => Object.freeze({ id, get name() { return name() } }))
// System IDs and languages: platform.minimax.cn/docs/faq/system-voice-id.
// Age groups and editorial tags follow MiniMax-AI/skills, frontend-dev/references/minimax-voice-catalog.md.
const minimaxCategories = new Map(minimaxSystemVoices.map(({ id, name, category }) =>
  [id, category.alias ? { ...category, originalName: name } : category]))
// These recommendations appear only if the account actually supplies the corresponding voice.
for (const [id, category] of [
  ['audiobook_female_1', { gender: 'female', uses: ['narration'], recommended: 'narration' }],
  ['audiobook_male_1', { gender: 'male', uses: ['narration'], recommended: 'narration' }],
  ['doc_commentary', { uses: ['documentary'], recommended: 'documentary' }],
]) minimaxCategories.set(id, category)
const familiarMiniMaxIds = new Set(minimaxShortList.map(voice => voice.id))
export const MINIMAX_VOICES = Object.freeze([
  ...minimaxShortList,
  ...minimaxSystemVoices.filter(voice => !familiarMiniMaxIds.has(voice.id)).map(Object.freeze),
])
// Voices from the MOSS Create voice library (create.moss.cn/voice/library), offered while none are listed;
// 周周 is the one MOSI's own examples use.
export const MOSS_VOICES = Object.freeze([
  ['94aa4989-c7e9-5007-ae42-ab401823e6c9', () => msg`周周（女声）`],
  ['beba366f-e9bf-45e9-882f-7ecc5261145e', () => msg`温柔女友声`],
  ['806c9695-6160-404e-8722-4f788d935af3', () => msg`轻快灵动女声`],
  ['d683998f-d9ea-4216-a018-e58cdc42db73', () => msg`温柔专业青女`],
  ['b3adf22d-e173-4b3c-a2e4-d11e5e6699c9', () => msg`冷静古风御姐`],
  ['fe85a513-9bf3-4ef7-aa0b-8b2d11e4db93', () => msg`少年感人声（男）`],
  ['b1dde58c-3610-460e-b318-af08821dcfc6', () => msg`冷静理性温柔帅哥`],
  ['d14533d5-f27c-40c4-99fb-5ff4c7ffd8c1', () => msg`潇洒仙侠男主`],
  ['be117169-bc14-40bd-a63c-0763066d9af9', () => msg`智慧独白老人`],
  ['5e2e4b81-3f26-4c58-afe4-eb8ed342393f', () => msg`旁白（男声）`],
].map(([id, name]) => Object.freeze({ id, get name() { return name() } })))

export const QWEN_VOICES = Object.freeze([
  ['Cherry', () => msg`Cherry（甜美女声）`],
  ['Serena', () => msg`Serena（温柔女声）`],
  ['Ethan', () => msg`Ethan（阳光男声）`],
  ['Chelsie', () => msg`Chelsie（知性女声）`],
].map(([id, name]) => Object.freeze({ id, get name() { return name() } })))

export const QIANWEN_VOICES = qianwenVoices('payg')

export const qianwenRegions = Object.freeze({ qianwenPayg: 'payg', qianwenPlan: 'tokenplan' })
export const legacyQianwenSource = media => media.qianwenRegion === 'payg' ? 'qianwenPayg' : 'qianwenPlan'

export const CLOUD = Object.freeze({
  fish: { label: 'Fish Audio', emotion: 'tags', chunkMax: 250 },
  minimax: { label: 'MiniMax', emotion: 'none', chunkMax: 300 },
  moss: { label: 'MOSS', emotion: 'none', chunkMax: 300 },
  qwen: { label: '阿里千问 (Qwen)', emotion: 'none', chunkMax: 300 },
  qianwen: { label: '千问 AI 平台 (QianwenAI)', emotion: 'none', chunkMax: 300 },
  elevenlabs: { label: 'ElevenLabs', emotion: 'none', chunkMax: 300 },
  deepgram: { label: 'Deepgram', emotion: 'none', chunkMax: 300 },
})

const minimaxBase = (region, urls) => urls.minimax?.[region] ?? MINIMAX_URLS[region] ?? MINIMAX_URLS.cn
const qianwenBase = (region, urls) => urls.qianwen?.[region] ?? QIANWEN_URLS[region] ?? QIANWEN_URLS.tokenplan
const minimaxLanguages = new Map([['ja', 'Japanese'], ['zh', 'Chinese'], ['en', 'English']])
const qwenLanguages = new Map([['ja', 'Japanese'], ['zh', 'Chinese'], ['en', 'English']])

/**
 * The request for one piece of speech.
 * @param config - { service, key, model, voice, region, urls }; urls overrides the
 *   services' addresses (tests point them at a fake server).
 */
export function minimaxJapaneseNormalization(model, language, text) {
  return language === 'ja' && /^speech-2\.[68]-(?:turbo|hd)$/.test(model) && hanScript.test(text)
}

export function requestSpec({ service, key, model, voice, region = 'cn', urls = {}, language }, text) {
  if (!key) throw httpError(400, msg`${CLOUD[service]?.label ?? service} 还没填密钥：在「配图与朗读 → 朗读」里填`)
  if (!voice || !model) throw httpError(400, msg`还没选模型或音色`)
  if (service === 'fish') {
    if (!FISH_MODELS.includes(model)) throw httpError(400, msg`Fish 不认模型 ${model}：只能选 ${FISH_MODELS.join(' / ')}`)
    return {
      url: `${urls.fish ?? FISH_URL}/v1/tts`,
      headers: { authorization: `Bearer ${key}`, model },
      // Fish acts on bracketed delivery tags ([害羞地小声]) from where they stand.
      body: { text, reference_id: voice, format: 'mp3', mp3_bitrate: 128, latency: 'normal' },
    }
  }
  if (service === 'minimax') {
    return {
      url: `${minimaxBase(region, urls)}/v1/t2a_v2`,
      headers: { authorization: `Bearer ${key}` },
      body: {
        model,
        text,
        stream: false,
        output_format: 'hex',
        language_boost: minimaxLanguages.get(language) ?? 'auto',
        ...(minimaxJapaneseNormalization(model, language, text) ? { text_normalization_mode: 'quality' } : {}),
        voice_setting: { voice_id: voice, speed: 1, vol: 1, pitch: 0 },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
      },
    }
  }
  if (service === 'moss') {
    // Without delivery_method it answers with the audio itself.
    return {
      url: `${urls.moss ?? MOSS_URL}/v1/audio/speech`,
      headers: { authorization: `Bearer ${key}` },
      body: { model, input: text, voice_id: voice, response_format: 'mp3' },
    }
  }
  if (service === 'qwen') {
    const lang = qwenLanguages.get(language) ?? 'Auto'
    return {
      url: `${urls.qwen ?? QWEN_URL}/api/v1/services/aigc/multimodal-generation/generation`,
      headers: { authorization: `Bearer ${key}` },
      body: { model, input: { text, voice, language_type: lang } },
    }
  }
  if (service === 'qianwen') {
    return qianwenRequestSpec({ key, model, voice, region, urls, language }, text)
  }
  if (service === 'elevenlabs') {
    return {
      url: `${urls.elevenlabs ?? ELEVENLABS_URL}/v1/text-to-speech/${encodeURIComponent(voice)}`,
      headers: { 'xi-api-key': key, accept: 'audio/mpeg' },
      body: elevenSpeechBody(model, text, language),
    }
  }
  if (service === 'deepgram') {
    return deepgramSpeechSpec(urls.deepgram ?? DEEPGRAM_URL, key, voice, text)
  }
  throw httpError(400, msg`不认识的语音服务：${service}`)
}

const minimaxCodes = () => ({
  1002: msg`限流，稍后再试`,
  1004: msg`密钥不对，或者和站点（国内站 / 国际站）不一致`,
  1008: msg`余额不足`,
  1039: msg`限流，稍后再试`,
  2013: msg`参数不对：检查模型和音色 ID`,
})

function parseReply(buffer, label) {
  try {
    return JSON.parse(buffer.toString('utf8'))
  } catch {
    throw new Error(msg`${label} 返回的不是 JSON`)
  }
}

/** MiniMax answers 200 with a status of its own, which may be an error. */
function checkMinimax(json) {
  const status = json?.base_resp ?? {}
  if (status.status_code) throw new Error(msg`MiniMax 错误 ${status.status_code}：${minimaxCodes()[status.status_code] ?? String(status.status_msg ?? '').slice(0, 120)}`)
}

/** The audio in a service's answer. MiniMax sends JSON with the audio as hex, and a status that may be an error. */
export function unpack(service, payload) {
  if (service !== 'minimax') return payload
  const json = parseReply(payload, 'MiniMax')
  checkMinimax(json)
  const hex = json?.data?.audio
  if (typeof hex !== 'string' || !hex || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) throw new Error(msg`MiniMax 没有返回音频：检查音色 ID 和额度`)
  return Buffer.from(hex, 'hex')
}

const FISH_PAGE = 100
// How long a cloud request may take. A connection that stalls (a site blocked
// from where the user is, a dead proxy node) would otherwise wait for the
// socket's ten-minute idle limit, with 从账户读取音色 or 试听 spinning all the
// while. A voice list comes back in about a second; a piece of speech (up to
// 300 characters, then the MP3) in well under half a minute.
export const TIMEOUTS = Object.freeze({ list: 20_000, speech: 60_000 })

/** A service in mainland China, reached without the proxy: MiniMax's mainland site, MOSS, Qwen. */
const atHome = (service, region) => service === 'moss' || service === 'qwen' || service === 'qianwen' || (service === 'minimax' && region === 'cn')

/** How a request travels: 'proxy', 'direct' (no proxy set) or 'home' (a service at home, direct on purpose). */
const routeOf = (service, region, proxy) => (proxy ? 'proxy' : atHome(service, region) ? 'home' : 'direct')

/** Where to look when a service cannot be reached. proxyMenu: this app has 设置 → 网络代理 (the phone does not). */
function reachHint(route, proxyMenu = true) {
  if (route === 'proxy') return msg`检查网络，以及「设置 → 连接 → 网络代理」里的代理是否在运行。`
  if (route === 'home') return msg`检查网络。`
  if (route === 'direct' && proxyMenu) return msg`现在没走代理：要开代理才能上这个网站的话，去「设置 → 连接 → 网络代理」选「跟随系统代理」或填代理地址。`
  if (route === 'direct') return msg`手机应用不经过代理设置：这个网站在国内多半要开手机上的加速器才能连（全局模式，或把它加进代理规则；能按应用分流的，要把 CicaTavern 勾上），也可以改用国内能直连的 MiniMax 国内站或 MOSS。`
  return msg`检查网络和代理设置。`
}

/**
 * run(signal) with a deadline: the caller's signal still cancels it; past the
 * deadline the error carries `timedOut` (ms) for cloudError.
 */
async function bounded(ms, signal, run) {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), ms)
  const cancel = () => deadline.abort()
  if (signal?.aborted) cancel()
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    return await run(deadline.signal)
  } catch (error) {
    if (deadline.signal.aborted && !signal?.aborted) error.timedOut = ms
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

/**
 * The account's own voices as [{ id, name }]: the ones cloned or designed on
 * it, not the service's system voices. Fish lists them a page at a time.
 * @param config - { service, key, region, urls } as for requestSpec().
 * @param options - proxy, signal; timeoutMs for the whole list; proxyMenu as for reachHint.
 */
export async function listAccountVoices({ service, key, region = 'cn', urls = {} }, { proxy = null, signal, timeoutMs = TIMEOUTS.list, proxyMenu = true, includeSystem = false } = {}) {
  const label = CLOUD[service]?.label
  if (!label) throw httpError(400, msg`不认识的语音服务：${service}`)
  if (!key) throw httpError(400, msg`${label} 还没填密钥：在「配图与朗读 → 朗读」里填`)
  const found = []
  const list = async bound => {
    const options = { headers: { authorization: `Bearer ${key}` }, proxy, signal: bound }
    if (service === 'fish') {
      for (let page = 1; page <= 20; page++) {
        const { buffer } = await fetchBytes(`${urls.fish ?? FISH_URL}/model?self=true&page_size=${FISH_PAGE}&page_number=${page}`, options)
        const json = parseReply(buffer, label)
        const items = Array.isArray(json?.items) ? json.items : []
        for (const model of items) {
          if (!model?._id) continue
          const unready = (model.state ?? 'trained') === 'trained' ? '' : msg`（未训练完）`
          found.push({ id: String(model._id), name: `${String(model.title ?? '').trim().slice(0, 30)}${unready}` })
        }
        if (items.length < FISH_PAGE || json.has_more === false) break
      }
      return
    }
    if (service === 'moss') {
      let after = ''
      for (let page = 0; page < 10; page++) {
        const { buffer } = await fetchBytes(`${urls.moss ?? MOSS_URL}/v1/audio/voices?limit=150${after ? `&after=${encodeURIComponent(after)}` : ''}`, options)
        const json = parseReply(buffer, label)
        for (const voice of Array.isArray(json?.data) ? json.data : []) {
          if (voice?.id) found.push({ id: String(voice.id), name: String(voice.name ?? '').trim().slice(0, 30) })
        }
        after = json?.has_more && typeof json.next_cursor === 'string' ? json.next_cursor : ''
        if (!after) break
      }
      return
    }
    const readCatalog = async (base, pathname, headers) => {
      const { buffer } = await fetchBytes(base + pathname, { headers, proxy, signal: bound })
      return parseReply(buffer, label)
    }
    if (service === 'elevenlabs') {
      found.push(...await listElevenVoices(path => readCatalog(urls.elevenlabs ?? ELEVENLABS_URL, path, { 'xi-api-key': key })))
      return
    }
    if (service === 'qwen') {
      const { buffer } = await postJson(`${urls.qwen ?? QWEN_URL}/api/v1/services/audio/tts/customization`, {
        model: 'voice-enrollment',
        input: { action: 'list_voices' },
      }, options)
      const json = parseReply(buffer, label)
      if (json?.code) throw new Error(`${json.code}: ${json.message ?? ''}`.slice(0, 120))
      for (const voice of Array.isArray(json?.output?.voice_list) ? json.output.voice_list : []) {
        const id = voice?.voice_id ?? voice?.voice
        if (id) found.push({ id: String(id), name: String(voice.prefix || voice.name || id).trim().slice(0, 30) })
      }
      return
    }
    if (service === 'qianwen') {
      if (region === 'tokenplan') return
      const endpoint = qianwenBase(region, urls) + '/api/v1/services/audio/tts/customization'
      const seen = new Set()
      for (let page = 0; ; page++) {
        const { buffer } = await postJson(endpoint, { model: 'voice-enrollment',
          input: { action: 'list_voice', page_index: page, page_size: 50 } }, options)
        const json = parseReply(buffer,label)
        if (json?.code) throw new Error(String(json.code) + ' ' + String(json.message ?? '').slice(0,120))
        const rows = json?.output?.voice_list
        if (!Array.isArray(rows)) throw new Error(msg`千问没有返回音色列表`)
        const before = seen.size
        for (const row of rows) {
          const id = String(row.voice_id || row.voice || '')
          if (!id || seen.has(id)) continue
          seen.add(id)
          const model = row.target_model || resolveQianwenModel(id, '', region)
          if (qianwenSupportsModel(model,region)) found.push({ id, name: String(row.prefix || row.name || id), model })
        }
        if (rows.length < 50) break
        if (seen.size === before) throw new Error(msg`千问返回了重复的音色页，请重试`)
      }
      return
    }
    if (service === 'deepgram') {
      found.push(...await listDeepgramVoices(path => readCatalog(urls.deepgram ?? DEEPGRAM_URL, path, { authorization: `Token ${key}` })))
      return
    }
    const { buffer } = await postJson(`${minimaxBase(region, urls)}/v1/get_voice`, { voice_type: 'all' }, options)
    const json = parseReply(buffer, label)
    checkMinimax(json)
    const minimaxGroups = [['voice_cloning', msg`复刻`], ['voice_generation', msg`设计`], ...(includeSystem ? [['system_voice', msg`系统`]] : [])]
    for (const [group, kind] of minimaxGroups) {
      for (const voice of Array.isArray(json[group]) ? json[group] : []) {
        if (voice?.voice_id && !found.some(v => v.id === String(voice.voice_id))) {
          found.push({ id: String(voice.voice_id), name: voice.voice_name ? msg`${String(voice.voice_name).trim().slice(0, 30)}（${kind}）` : kind })
        }
      }
    }
  }
  try {
    await bounded(timeoutMs, signal, list)
  } catch (error) {
    if (signal?.aborted) throw error
    throw cloudFailure(label, error, key, { route: routeOf(service, region, proxy), proxyMenu })
  }
  return found
}

const statusText = () => ({ 400: msg`请求参数或音色不匹配`, 401: msg`密钥无效或已过期`, 402: msg`额度不足`, 403: msg`没有权限`, 404: msg`模型或音色不存在`, 429: msg`限流或额度不足` })
// Node's codes and messages for a connection that failed; a reset during the TLS handshake says only the latter.
const UNREACHABLE = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|socket hang up|secure TLS connection|请求超时/i

/**
 * What went wrong, with the key taken out of anything the service echoed back.
 * @param options - { route, proxyMenu }: where to look when it cannot be reached (reachHint).
 */
export function cloudError(label, error, key, { route = '', proxyMenu = true } = {}) {
  const status = error?.providerStatus
  const raw = String(error?.message ?? error)
  const text = (key ? raw.split(key).join(msg`[密钥已隐藏]`) : raw).replace(/^\d{3} /, '').slice(0, 160)
  if (error?.timedOut) return msg`连不上 ${label}：等了 ${Math.ceil(error.timedOut / 1000)} 秒没有回应。${reachHint(route, proxyMenu)}`
  if (status) return msg`${label} HTTP ${status}：${statusText()[status] ?? msg`服务暂时异常`}${text ? msg`（${text}）` : ''}`
  // The code says how it failed (refused, no route, reset, no address): for the error log and whoever reads it.
  if (UNREACHABLE.test(`${errorCode(error)} ${raw}`)) {
    const words = msg`连不上 ${label}：${reachHint(route, proxyMenu)}`
    return errorCode(error) ? withCode(words, error) : `${words}${msg`（${text}）`}`
  }
  return withCode(msg`${label}：${text}`, error)
}

/** cloudError as the error to throw: 504 when the service never answered, else 502. */
const cloudFailure = (label, error, key, options) => httpError(error?.timedOut ? 504 : 502, cloudError(label, error, key, options))

// ─── Audio ──────────────────────────────────────────────────────────────

export const AUDIO_EXT = Object.freeze({ 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/flac': 'flac', 'audio/aac': 'aac' })
const TYPE_ALIASES = { 'audio/mp3': 'audio/mpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/vnd.wave': 'audio/wav', 'audio/x-flac': 'audio/flac', 'audio/opus': 'audio/ogg' }

/** The type a container header names (WAV, ID3, Ogg, FLAC), or null: what bare frame bytes cannot be mistaken for. */
function containerType(buffer) {
  const head = buffer.subarray(0, 12)
  if (head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WAVE') return 'audio/wav'
  if (head.subarray(0, 3).toString('latin1') === 'ID3') return 'audio/mpeg'
  if (head.subarray(0, 4).toString('latin1') === 'OggS') return 'audio/ogg'
  if (head.subarray(0, 4).toString('latin1') === 'fLaC') return 'audio/flac'
  return null
}

/** The audio type from the bytes, else from the Content-Type; null when neither says. */
export function audioType(buffer, contentType = '') {
  const head = buffer.subarray(0, 12)
  const container = containerType(buffer)
  if (container) return container
  // A frame sync: MPEG audio has a layer, ADTS (AAC) has layer 0.
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return (head[1] & 0x06) === 0 ? 'audio/aac' : 'audio/mpeg'
  const type = String(contentType).split(';')[0].trim().toLowerCase()
  const known = TYPE_ALIASES[type] ?? type
  return AUDIO_EXT[known] ? known : null
}

/** 16-bit little-endian PCM with a WAV header, so a browser can play it. */
export function wavFromPcm(pcm, rate = 24000, channels = 1) {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'latin1')
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8, 'latin1')
  header.write('fmt ', 12, 'latin1')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(channels, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * channels * 2, 28)
  header.writeUInt16LE(channels * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'latin1')
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

const PCM_TYPE = /^audio\/(pcm|l16|x-pcm|raw)\b/i

/**
 * { buffer, mime } for audio a service sent. Raw PCM (said by the Content-Type,
 * e.g. audio/L16;rate=24000, or expected with pcmRate) gets a WAV header.
 * @param fallback - the type when nothing says (a voice service that answers WAV by protocol).
 */
export function audioOf(buffer, { contentType = '', pcmRate = 0, fallback = '' } = {}) {
  if (!buffer?.length) throw new Error(msg`返回的音频是空的`)
  const declared = String(contentType)
  // Said or expected to be raw PCM: only a container header says otherwise. Its first sample can look like an
  // MPEG frame sync (FF Fx), which was taken for MP3 and played as noise, with no WAV header.
  if (!containerType(buffer) && (PCM_TYPE.test(declared) || pcmRate)) {
    const rate = Number(/rate=(\d+)/i.exec(declared)?.[1]) || pcmRate || 24000
    const channels = Number(/channels=(\d)/i.exec(declared)?.[1]) || 1
    return { buffer: wavFromPcm(buffer, rate, channels), mime: 'audio/wav' }
  }
  const mime = audioType(buffer) ?? audioType(Buffer.alloc(0), declared) ?? fallback
  if (!mime) {
    // A JSON error with a 200 status is the usual reason.
    const text = buffer.subarray(0, 200).toString('utf8')
    throw new Error(/^\s*[{[]/.test(text) ? msg`返回的不是音频：${text.replace(/\s+/g, ' ').slice(0, 160)}` : msg`返回的不是认得的音频格式`)
  }
  return { buffer, mime }
}

// ─── Source ─────────────────────────────────────────────────────────────

/**
 * A cloud service as a voice source (voice/index.mjs). Voices are the IDs
 * listed in 配图与朗读. MiniMax merges saved voices with its system catalog.
 * @param urls - test addresses: { fish, minimax: { cn, intl } }.
 * @param proxyMenu - this app has 设置 → 网络代理 to point to when a service cannot be reached.
 * @param timeouts - { list, speech } in ms (TIMEOUTS; tests shorten them).
 */
export function createCloudSource(id, { urls = {}, proxyMenu = true, timeouts = TIMEOUTS } = {}) {
  const service = Object.hasOwn(qianwenRegions, id) ? 'qianwen' : id
  const { emotion, chunkMax } = CLOUD[service]
  const label = id === 'qianwenPlan' ? msg`千问套餐（Token Plan）` : id === 'qianwenPayg' ? msg`千问 AI 平台（按量付费）` : CLOUD[service].label
  const accountRows = media => media[id + 'Voices'] ?? (id === legacyQianwenSource(media) ? media.qianwenVoices : null) ?? []
  const regionOf = media => qianwenRegions[id] ?? media.qianwenRegion ?? 'tokenplan'
  function modelCatalog(media) {
    if (service === 'qianwen') {
      const region = regionOf(media)
      return [...new Set([...qianwenModels(region), ...(region === 'payg' ? media.qianwenPaygCatalogModels ?? [] : [])].filter(model => qianwenSupportsModel(model, region)))]
    }
    if (service === 'elevenlabs') return [...new Set([...ELEVENLABS_MODELS, ...(media.elevenlabsCatalogModels ?? [])])]
    if (service === 'deepgram') return [...new Set([...DEEPGRAM_MODELS, ...accountRows(media).map(v => v.model).filter(Boolean)])]
  }
  const settingsOf = media => {
    if (service === 'fish') return { model: media.fishModel, voices: media.fishVoices ?? [], region: '' }
    if (service === 'moss') return { model: media.mossModel, voices: media.mossVoices?.length ? media.mossVoices : MOSS_VOICES, region: '' }
    if (service === 'qwen') return { model: media.qwenModel || 'qwen3-tts-flash', voices: media.qwenVoices?.length ? media.qwenVoices : QWEN_VOICES, region: '' }
    if (service === 'qianwen') {
      const region = regionOf(media)
      const models = qianwenModels(region)
      const saved = media[id + 'Model'] || (id === legacyQianwenSource(media) ? media.qianwenModel : '')
      return { region, model: qianwenSupportsModel(saved, region) ? saved : models[0] }
    }
    if (service === 'elevenlabs' || service === 'deepgram') {
      const defaults = service === 'deepgram' ? DEEPGRAM_VOICES : ELEVENLABS_VOICES
      const voices = new Map(defaults.map(v => [v.id, v]))
      for (const row of accountRows(media)) {
        const original = voices.get(row.id)
        voices.set(row.id, { ...original, ...row, name: row.name || original?.name || row.id,
          model: service === 'deepgram' ? deepgramVoiceModel(row.id) || row.model : row.model,
          category: { ...original?.category, ...row.category } })
      }
      return { voices: [...voices.values()], model: media[service + 'Model'] || modelCatalog(media)[0], region: '' }
    }
    const saved = media.minimaxVoices ?? []
    const savedIds = new Set(saved.map(voice => voice.id))
    const voices = [...saved, ...MINIMAX_VOICES.filter(voice => !savedIds.has(voice.id))]
    return { model: media.minimaxModel, voices, region: media.minimaxRegion }
  }
  // Fish and MiniMax's international site are abroad; MiniMax's mainland site and MOSS are reached directly.
  const via = (region, proxy) => (atHome(service, region) ? null : proxy())
  return {
    id,
    label,
    catalogModels: modelCatalog,
    ...(service === 'elevenlabs' ? { modelLanguages: Object.fromEntries(ELEVENLABS_MODELS.map(model => [model, elevenModelLanguages(model)])) } : {}),
    chunkMax,
    emotion: () => emotion,
    model: media => settingsOf(media).model,
    configured: ({ keys }) => Boolean(keys[id]),
    /** The voices offered now: [{ id, name }]. */
    listed: media => ['qianwen', 'elevenlabs', 'deepgram'].includes(service) ? accountRows(media) : settingsOf(media).voices,
    list({ media }) {
      const { model, voices, region } = settingsOf(media)
      if (service === 'qianwen') {
        const official = qianwenVoices(region)
        const inferModel = v => v.model || resolveQianwenModel(v.id,model,region)
        const merged = new Map()
        for (const v of [...official, ...accountRows(media)]) {
          const voiceModel = inferModel(v)
          if (!qianwenSupportsModel(voiceModel,region)) continue
          const ref = `${id}:${canonicalQianwenVoice(voiceModel,v.id)}@${voiceModel}`
          const previous = merged.get(ref)
          merged.set(ref, { ref, label: v.name ? `${v.name} · ${v.id}` : previous?.label || v.id,
            model: voiceModel, category: v.category || previous?.category || qianwenVoiceCategory(voiceModel, v.id) })
        }
        return [...merged.values()]
      }
      return voices.map(v => {
        const voiceModel = v.model || model
        const ref = `${service}:${v.id}`
        const category = service === 'minimax' ? minimaxCategories.get(v.id)
          : service === 'elevenlabs' ? elevenCategoryForModel(v, voiceModel) : v.category
        return { ref, label: v.name ? `${v.name} · ${['minimax','deepgram','elevenlabs'].includes(service) ? v.id : v.id.slice(0, 8)}` : v.id, ...(v.model ? { model: voiceModel } : {}), ...(category ? { category } : {}), ...(v.models?.length ? { models: v.models } : {}) }
      })
    },
    /** The voice id (and optional @model) from the part of a reference after `<service>:`. */
    target: rest => {
      if (!rest) return null
      const at = rest.lastIndexOf('@')
      if (at > 0 && /^[a-zA-Z0-9._-]{2,60}$/.test(rest.slice(at + 1))) {
        return { voice: rest.slice(0, at), model: rest.slice(at + 1) }
      }
      return { voice: rest }
    },
    async synth({ voice, model: targetModel, text, language }, { media, keys, proxy, signal }) {
      const { model, region } = settingsOf(media)
      const activeModel = targetModel || (service === 'qianwen' ? resolveQianwenModel(voice,model,region) : model)
      const key = keys[id]
      const through = via(region, proxy)
      let result
      try {
        if (service === 'elevenlabs' && elevenUsesDialogueSocket(activeModel)) {
          result = await bounded(timeouts.speech, signal, bound => synthElevenDialogue({ baseURL: urls.elevenlabs ?? ELEVENLABS_URL, key, voice, model: activeModel, text, language, signal: bound, proxy: through }))
        } else {
          const spec = requestSpec({ service, key, model: activeModel, voice, region, urls, language }, text)
          result = await bounded(timeouts.speech, signal, bound => postJson(spec.url, spec.body, { headers: spec.headers, signal: bound, proxy: through }))
        }
      } catch (error) {
        if (signal?.aborted) throw error
        if (service === 'fish' && error?.providerStatus === 402 && model !== FISH_FREE_MODEL) {
          throw httpError(502, msg`Fish Audio 余额不足（HTTP 402）：${model} 按用量计费。去 fish.audio 充值，或在「配图与朗读 → 朗读来源 → Fish Audio」把模型换成 ${FISH_FREE_MODEL}（免费）。`)
        }
        throw cloudFailure(label, error, key, { route: routeOf(service, region, through), proxyMenu })
      }
      try {
        if (service === 'qwen' || service === 'qianwen') {
          const json = parseReply(result.buffer, label)
          if (json?.code) throw new Error(`${json.code}: ${json.message ?? ''}`.slice(0, 120))
          const audio = json?.output?.audio ?? {}
          const fallback = service === 'qianwen' ? 'audio/mpeg' : 'audio/wav'
          if (typeof audio.data === 'string' && audio.data) {
            return audioOf(Buffer.from(audio.data, 'base64'), { contentType: fallback })
          }
          if (typeof audio.url === 'string' && audio.url) {
            const downloaded = await bounded(timeouts.speech, signal, bound => fetchBytes(audio.url, { proxy: through, signal: bound }))
            return audioOf(downloaded.buffer, { contentType: downloaded.contentType, fallback })
          }
          throw new Error(msg`${label} 没有返回音频`)
        }
        return audioOf(unpack(service, result.buffer), { contentType: result.contentType })
      } catch (error) {
        throw httpError(502, cloudError(label, error, key))
      }
    },
    /** The account's own voices (listAccountVoices), with the key in `keys`. */
    account({ media, keys, proxy, signal, includeSystem = false }) {
      const { region } = settingsOf(media)
      return listAccountVoices({ service, key: keys[id], region, urls }, { proxy: via(region, proxy), signal, proxyMenu, timeoutMs: timeouts.list, includeSystem })
    },
    /** Available TTS models from the provider API (currently QianwenAI). */
    async models({ media, keys, proxy, signal }) {
      if (service === 'deepgram') return { models: modelCatalog(media) }
      if (service !== 'qianwen' && service !== 'elevenlabs') return { models: [] }
      const { region } = settingsOf(media)
      if (region === 'tokenplan') return { models: qianwenModels(region) }
      const key = keys[id]
      const through = via(region, proxy)
      try {
        if (service === 'elevenlabs') {
          const discovered = await bounded(timeouts.list, signal, bound => listElevenModels(async path => {
            const { buffer } = await fetchBytes((urls.elevenlabs ?? ELEVENLABS_URL) + path, { headers: { 'xi-api-key': key }, proxy: through, signal: bound })
            return parseReply(buffer, label)
          }))
          return { models: [...new Set([...discovered, ...ELEVENLABS_MODELS])] }
        }
        const { buffer } = await bounded(timeouts.list, signal, bound =>
          fetchBytes(`${qianwenBase(region, urls)}/compatible-mode/v1/models`, {
            headers: { authorization: `Bearer ${key}` },
            proxy: through,
            signal: bound,
          }))
        const json = parseReply(buffer, label)
        if (!Array.isArray(json?.data)) throw new Error(msg`千问没有返回完整的模型目录`)
        const models = json.data.map(m => String(m?.id ?? ''))
          .filter(id => qianwenSupportsModel(id, region))
        const supported = qianwenModels(region)
        return { models: [...new Set([...models.filter(id => qianwenSupportsModel(id, region)), ...supported])] }
      } catch (error) {
        if (signal?.aborted) throw error
        throw cloudFailure(label, error, key, { route: routeOf(service, region, through), proxyMenu })
      }
    },
  }
}

// ─── Voice Cloning ──────────────────────────────────────────────────────

function multipartBody(fields, file) {
  const boundary = `----CicaTavern${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  const chunks = []
  for (const { name, value } of fields) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`, 'utf8'))
  }
  if (file) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`, 'utf8'))
    chunks.push(file.data)
    chunks.push(Buffer.from('\r\n', 'utf8'))
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'))
  return { boundary, body: Buffer.concat(chunks) }
}

const extForMime = mime => AUDIO_EXT[String(mime).split(';')[0].trim().toLowerCase()] ?? 'wav'

/**
 * Clone a voice on a cloud service (`minimax`, `fish`, `qwen`, `elevenlabs`).
 * Returns `{ id, name }`.
 */
export async function cloneCloudVoice({ service, key, model, region = 'cn', urls = {} }, { name, voiceId = '', refText = '', audioB64, audioType = 'audio/wav' }, { proxy = null, signal, timeoutMs = 60_000, proxyMenu = true } = {}) {
  const label = CLOUD[service]?.label
  if (!label) throw httpError(400, msg`不认识的语音服务：${service}`)
  if (!key) throw httpError(400, msg`${label} 还没填密钥：在「配图与朗读 → 朗读来源」里填`)
  if (!audioB64) throw httpError(400, msg`缺少参考音频`)
  const audioBuf = Buffer.from(audioB64, 'base64')
  if (!audioBuf.length) throw httpError(400, msg`音频数据为空`)
  const through = atHome(service, region) ? null : proxy
  const ext = extForMime(audioType)
  const displayName = String(name || '').trim().slice(0, 40) || `clone_${Date.now().toString(36)}`

  const run = async bound => {
    if (service === 'minimax') {
      const base = minimaxBase(region, urls)
      const { boundary, body } = multipartBody(
        [{ name: 'purpose', value: 'voice_clone' }],
        { name: 'file', filename: `sample.${ext}`, contentType: audioType, data: audioBuf },
      )
      const up = await postRaw(`${base}/v1/files/upload`, body, {
        headers: { authorization: `Bearer ${key}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
        proxy: through,
        signal: bound,
      })
      const upJson = parseReply(up.buffer, label)
      checkMinimax(upJson)
      const fileId = upJson?.file?.file_id
      if (!fileId) throw new Error(msg`MiniMax 文件上传未返回 file_id`)
      const targetId = String(voiceId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '') || `cica_${Date.now().toString(36)}`
      const clonePayload = {
        file_id: fileId,
        voice_id: targetId,
        model: model || 'speech-2.8-hd',
        ...(refText ? { clone_prompt: { prompt_audio: fileId, prompt_text: refText } } : {}),
      }
      const res = await postJson(`${base}/v1/voice_clone`, clonePayload, {
        headers: { authorization: `Bearer ${key}` },
        proxy: through,
        signal: bound,
      })
      const json = parseReply(res.buffer, label)
      checkMinimax(json)
      return { id: targetId, name: displayName }
    }

    if (service === 'fish') {
      const fields = [
        { name: 'visibility', value: 'private' },
        { name: 'type', value: 'tts' },
        { name: 'title', value: displayName },
        { name: 'train_mode', value: 'fast' },
        ...(refText ? [{ name: 'texts', value: refText }] : []),
      ]
      const { boundary, body } = multipartBody(fields, { name: 'voices', filename: `sample.${ext}`, contentType: audioType, data: audioBuf })
      const res = await postRaw(`${urls.fish ?? FISH_URL}/model`, body, {
        headers: { authorization: `Bearer ${key}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
        proxy: through,
        signal: bound,
      })
      const json = parseReply(res.buffer, label)
      const id = json?._id ?? json?.id
      if (!id) throw new Error(msg`Fish Audio 未返回模型 ID`)
      return { id: String(id), name: displayName }
    }

    if (service === 'elevenlabs') {
      const fields = [
        { name: 'name', value: displayName },
        ...(refText ? [{ name: 'description', value: refText }] : []),
      ]
      const { boundary, body } = multipartBody(fields, { name: 'files', filename: `sample.${ext}`, contentType: audioType, data: audioBuf })
      const res = await postRaw(`${urls.elevenlabs ?? ELEVENLABS_URL}/v1/voices/add`, body, {
        headers: { 'xi-api-key': key, 'content-type': `multipart/form-data; boundary=${boundary}` },
        proxy: through,
        signal: bound,
      })
      const json = parseReply(res.buffer, label)
      const id = json?.voice_id
      if (!id) throw new Error(msg`ElevenLabs 未返回 voice_id`)
      return { id: String(id), name: displayName }
    }

    if (service === 'qwen' || service === 'qianwen') {
      const targetModel = model || (service === 'qianwen' ? 'qwen-audio-3.0-tts-plus' : 'qwen3-tts-flash')
      const enrollModel = service === 'qianwen'
        ? (/^qwen3-tts|^qwen-tts$/i.test(targetModel) ? 'qwen-voice-enrollment' : 'voice-enrollment')
        : (targetModel.startsWith('qwen') ? 'qwen-voice-enrollment' : 'voice-enrollment')
      const prefix = displayName.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 10) || 'cica'
      const endpoint = `${service === 'qianwen' ? qianwenBase(region, urls) : (urls.qwen ?? QWEN_URL)}/api/v1/services/audio/tts/customization`
      const res = await postJson(endpoint, {
        model: enrollModel,
        input: {
          action: 'create_voice',
          target_model: targetModel,
          prefix,
          audio: `data:${audioType};base64,${audioB64}`,
        },
      }, { headers: { authorization: `Bearer ${key}` }, proxy: through, signal: bound })
      const json = parseReply(res.buffer, label)
      if (json?.code) throw new Error(`${json.code}: ${json.message ?? ''}`.slice(0, 120))
      const createdId = json?.output?.voice_id
      if (!createdId) throw new Error(msg`阿里千问未返回 voice_id`)
      for (let i = 0; i < 15; i += 1) {
        const qRes = await postJson(endpoint, {
          model: enrollModel,
          input: { action: 'query_voice', voice_id: createdId },
        }, { headers: { authorization: `Bearer ${key}` }, proxy: through, signal: bound })
        const qJson = parseReply(qRes.buffer, label)
        const st = qJson?.output?.status
        if (!st || st === 'OK') break
        if (st !== 'DEPLOYING' && st !== 'QUEUED') throw new Error(msg`阿里千问音色训练失败：${st}`)
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
      return { id: String(createdId), name: displayName }
    }

    throw httpError(400, msg`${label} 不支持上传音频克隆音色`)
  }

  try {
    return await bounded(timeoutMs, signal, run)
  } catch (error) {
    if (signal?.aborted) throw error
    if (error?.status) throw error
    throw cloudFailure(label, error, key, { route: routeOf(service, region, through), proxyMenu })
  }
}
