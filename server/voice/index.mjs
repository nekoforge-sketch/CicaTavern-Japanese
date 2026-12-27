// Voice sources on the server. A card names a voice as `<source>:<id>`:
//   openai:<provider id>:<voice>  a provider's /audio/speech (openai.mjs)
//   fish:<reference_id>           Fish Audio (cloud.mjs)
//   minimax:<voice_id>            MiniMax (cloud.mjs)
//   moss:<voice_id>               MOSS, the MOSI platform's moss-tts (cloud.mjs)
//   qwen:<voice>[@model]          standalone Qwen, or an unambiguous pre-fusion Bailian reference
//   qwen-bailian:<voice>          Qwen-Audio-TTS via a provider on Alibaba Cloud Bailian (qwen.mjs)
//   gemini:<voice name>           Gemini's speech models via a provider with Google's key (gemini.mjs)
//   bridge:<name>, or no prefix   an external voice service (bridge.mjs)
// browser:<name> is spoken by the page and never reaches the server.
// On this machine's own install the xiaoya bridge also calls cloud voices by
// name (fish:<id>): a name the voice service lists goes to it first, so cards
// keep sounding as they did; the tavern's own Fish key is used only for names
// the service does not list.
// Each source says how it treats the [emotion] tags speechChunks puts before a
// line: 'tags' keeps them, 'instruction' turns them into the request's
// instructions, 'none' drops them.
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createLocks, httpError, writeJson } from '../store.mjs'
import { createAccountCatalogCache } from './account-catalog-cache.mjs'
import { createBridge } from './bridge.mjs'
import { AUDIO_EXT, QWEN_VOICES as DIRECT_QWEN_VOICES, audioOf, cloneCloudVoice, createCloudSource, minimaxJapaneseNormalization, legacyQianwenSource, qianwenRegions } from './cloud.mjs'
import { readingLanguage } from '../../web/shared/speech.js'
import { cloneGeminiVoice, createGeminiSource, createVertexSource } from './gemini.mjs'
import { createOpenaiSource, instructionsFor } from './openai.mjs'
import { createQwenSource } from './qwen.mjs'
import { msg } from '../i18n.mjs'

// Services whose key the tavern keeps (voice-keys.json); a provider's key stays in providers.json.
export const KEYED = ['fish', 'minimax', 'moss', 'qwen', 'qianwen', 'qianwenPayg', 'qianwenPlan', 'elevenlabs', 'deepgram']
const MAX_TEXT = 500
// media/tts/ kept at most this big: several hours of speech (keep, pruneCache).
const TTS_CACHE_MAX = 300 * 1024 * 1024
// [emotion] tags speechChunks puts before a line (from 小白X voice tags).
const DELIVERY_TAG = /\[([^\]\n]{1,40})\]\s*/g
const PREVIEW_TEXT = '你好呀，很高兴见到你。今天想听我讲点什么呢？'
const readingLanguages = new Set(['ja', 'zh', 'en'])

/** The text to send and, for a source that takes them, the instructions. */
export function prepareText(text, emotion) {
  const raw = String(text ?? '')
  if (emotion === 'tags') return { text: raw.trim().slice(0, MAX_TEXT), instructions: '' }
  const tags = [...raw.matchAll(DELIVERY_TAG)].map(match => match[1].trim()).filter(Boolean)
  const clean = raw.replace(DELIVERY_TAG, '').trim().slice(0, MAX_TEXT)
  return { text: clean, instructions: emotion === 'instruction' ? instructionsFor(tags) : '' }
}

const FISH_ID = /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/i
const VOICE_ID = /^[\w.:/@+-]{1,200}$/
const WIDE_VOICE_ID = /^[\w.:/@+()（） -]{1,200}$/
const BARE_IDS = /^[\w.:/@+-]+(\s*[,，]\s*[\w.:/@+-]+)+$/

/** One listed voice: `<id> <name>`; for Fish, a voice page link (fish.audio/m/<id>) works too. */
function parseVoice(item, { fish, wide }) {
  const idPattern = wide ? WIDE_VOICE_ID : VOICE_ID
  let text = typeof item === 'string' ? item.trim() : `${String(item?.id ?? '').trim()} ${String(item?.name ?? '').trim()}`.trim()
  if (!text) return null
  let id
  let model = typeof item === 'object' && typeof item?.model === 'string' ? item.model.trim().slice(0, 60) : ''
  const fishId = fish ? FISH_ID.exec(text)?.[0] : null
  if (fishId) {
    id = fishId.toLowerCase()
    text = text.replace(/\S*fish\.audio\S*/i, '').replace(FISH_ID, '')
  } else if (wide && typeof item === 'object') {
    id = String(item?.id ?? '').trim()
    text = String(item?.name ?? '').trim()
  } else if (wide && text.includes('\t')) {
    const tab = text.indexOf('\t')
    id = text.slice(0, tab).trim()
    text = text.slice(tab + 1)
  } else {
    ;[, id, text] = /^(\S+)\s*(.*)$/s.exec(text)
  }
  const tag = /(?:^|\s)@([a-zA-Z0-9._-]{2,60})$/.exec(text)
  if (tag) {
    if (!model) model = tag[1]
    text = text.slice(0, tag.index)
  }
  if (!idPattern.test(id)) throw httpError(400, msg`音色 ID「${id.slice(0, 60)}」不对：每行写一个音色，ID 在前，后面可以空一格写名字`)
  const name = text.replace(/^[\s·|:：\-–—]+|[\s·|]+$/g, '').slice(0, 40)
  return model ? { id, name, model } : { id, name }
}

/**
 * The voices listed for a source: [{ id, name }] from the settings form's
 * lines (`<id> <name>`, or ids separated by commas on one line) or a saved list.
 */
const catalogSources = new Set(['qianwen','qianwenPayg','qianwenPlan','elevenlabs','deepgram','vertex'])
const cachedSources = ['qianwenPayg', 'qianwenPlan', 'vertex', 'elevenlabs', 'deepgram']
const withLanguage = id => id === 'minimax' || id === 'qwen' || catalogSources.has(id) && id !== 'deepgram'

function catalogMetadata(item) {
  const words = (v, limit = 160) => Array.isArray(v) ? [...new Set(v.filter(x => typeof x === 'string' && x.length > 0 && x.length <= 96))].slice(0,limit) : []
  const meta = {}
  const models = words(item?.models, 48)
  if (models.length) meta.models = models
  const cat = item?.category
  if (cat && typeof cat === 'object') {
    const clean = {}
    for (const field of ['language','gender','age','alias','originalName','accent','description','trait','kind','nativeLanguage']) {
      if (typeof cat[field] === 'string' && cat[field]) clean[field] = cat[field].slice(0,220)
    }
    for (const field of ['languages','uses','styles','traits','tags','keywords','verifiedLanguages']) {
      const list = words(cat[field])
      if (list.length) clean[field] = list
    }
    if (Array.isArray(cat.language)) clean.language = words(cat.language)
    if (cat.earlyAccess === true) clean.earlyAccess = true
    if (Object.keys(clean).length) meta.category = clean
  }
  return meta
}

export function cleanVoiceList(input, { fish = false, minimax = false, source = '', previous = [], account = false } = {}) {
  const catalog = catalogSources.has(source)
  const identity = v => source.startsWith('qianwen') ? v.id + '@' + (v.model || '') : v.id
  const old = new Map(catalog ? previous.map(v => [identity(v), v]) : [])

  const items = typeof input === 'string'
    ? input.split(/\r?\n/).flatMap(line => (BARE_IDS.test(line.trim()) ? line.split(/[,，]/) : [line]))
    : Array.isArray(input) ? input : []
  const seen = new Set()
  const out = []
  for (const item of items) {
    const voice = parseVoice(item, { fish, wide: minimax || catalog })
    if (!voice) continue
    const key = identity(voice)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(catalog ? { ...voice, ...catalogMetadata(old.get(key)), ...catalogMetadata(item) } : voice)
  }
  return out.slice(0, catalog ? (account ? 100000 : 15000) : minimax ? 1000 : 100)
}

/** A pasted key: printable, no spaces; a leading "Bearer " is dropped. */
export function cleanVoiceKey(value) {
  const key = String(value ?? '').trim().replace(/^Bearer\s+/i, '')
  if (!/^[!-~]{8,4000}$/.test(key)) throw httpError(400, msg`密钥格式不对：只粘贴密钥本身，不要带空格或换行`)
  return key
}

/**
 * @param root - the data folder: voice-keys.json, tts-key.json, media/tts/.
 * @param settings - async () → the media settings (media.mjs cleanMedia).
 * @param providers - async () → providers.json, keys included.
 * @param proxy - () → the app's proxy now (the setting can change while running).
 * @param urls - test addresses for the cloud services: { fish, minimax: { cn, intl }, moss }.
 * @param cacheMax - how big media/tts/ may grow (TTS_CACHE_MAX; smaller in tests).
 */
export function createVoices({ root, settings, providers, proxy = () => null, features = null, urls = {}, cacheMax = TTS_CACHE_MAX }) {
  const bridge = createBridge({ root, features })
  // The phone has no 设置 → 网络代理 to point to.
  const proxyMenu = features?.proxy !== false
  const sources = [
    createOpenaiSource(),
    createCloudSource('fish', { urls, proxyMenu }),
    createCloudSource('minimax', { urls, proxyMenu }),
    createCloudSource('moss', { urls, proxyMenu }),
    createCloudSource('qwen', { urls, proxyMenu }),
    createCloudSource('qianwenPayg', { urls, proxyMenu }),
    createCloudSource('qianwenPlan', { urls, proxyMenu }),
    createCloudSource('elevenlabs', { urls, proxyMenu }),
    createCloudSource('deepgram', { urls, proxyMenu }),
    createQwenSource(),
    createGeminiSource(),
    createVertexSource(),
  ]
  const byId = new Map(sources.map(source => [source.id, source]))
  const accounts = createAccountCatalogCache(root)
  const refreshLocked = createLocks()
  // Sources speaking through a provider: what is missing is a provider and a model, not a key.
  const viaProvider = new Set(['openai', 'qwen-bailian', 'gemini', 'vertex'])
  const ttsDir = path.join(root, 'media', 'tts')

  // The cloud services' keys live in their own file, so /api/settings and the page never carry them.
  const keyFile = path.join(root, 'voice-keys.json')

  async function readKeys() {
    try {
      const json = JSON.parse(await readFile(keyFile, 'utf8'))
      return Object.fromEntries(KEYED.filter(id => typeof json[id] === 'string' && json[id]).map(id => [id, json[id]]))
    } catch {
      return {}
    }
  }

  function scopedKeys(media, stored) {
    const own = { ...stored }
    const legacy = legacyQianwenSource(media)
    if (!own[legacy]) own[legacy] = stored.qianwen
    own.qianwenPlan ||= process.env.QWEN_TOKEN_PLAN_API_KEY
    own.qianwenPayg ||= process.env.QWEN_AI
    if (own.qianwenPayg && (own.qianwenPayg === own.qianwenPlan || own.qianwenPayg === process.env.QWEN_TOKEN_PLAN_API_KEY)) delete own.qianwenPayg
    return own
  }

  /** What the page may know about the keys: whether each is set, and its last four characters. */
  async function keyStatus() {
    const media = await settings(), stored = await readKeys()
    const keys = scopedKeys(media, stored)
    return Object.fromEntries(KEYED.map(id => [id, { hasKey: Boolean(keys[id]), keyHint: keys[id] ? `…${keys[id].slice(-4)}` : '',
      environment: id === 'qianwenPlan' && !!keys[id] && keys[id] === process.env.QWEN_TOKEN_PLAN_API_KEY && !stored[id] && !(legacyQianwenSource(media) === id && stored.qianwen) }]))
  }

  async function realtimePaygKey() {
    return scopedKeys(await settings(), await readKeys()).qianwenPayg || ''
  }

  /** Save a pasted key; '' removes it. */
  let updatingKeys = Promise.resolve()
  function setKey(id, value) {
    const pending = updatingKeys.then(() => changeKey(id, value))
    updatingKeys = pending.catch(() => {})
    return pending
  }

  async function changeKey(id, value) {
    if (!KEYED.includes(id)) throw httpError(400, msg`不认识的语音服务：${id}`)
    const keys = await readKeys()
    const media = await settings()
    const legacy = legacyQianwenSource(media)
    if (id === 'qianwen') id = legacy
    const current = scopedKeys(media, keys)
    const incoming = value === '' ? '' : cleanVoiceKey(value)
    if (incoming && id === 'qianwenPayg' && (incoming === process.env.QWEN_TOKEN_PLAN_API_KEY || incoming === current.qianwenPlan)) throw httpError(400, msg`请为千问按量付费填写独立的按量密钥`)
    if (incoming && id === 'qianwenPlan' && incoming === current.qianwenPayg) throw httpError(400, msg`请为千问套餐填写独立的套餐密钥`)
    if (id === legacy) delete keys.qianwen
    if (value === '') delete keys[id]
    else keys[id] = incoming
    if (Object.keys(keys).length) await writeJson(keyFile, keys)
    else await rm(keyFile, { force: true })
    return keyStatus()
  }

  /** Everything a request needs; `draft` overrides settings and keys for 试听 before saving. */
  async function context(draft = {}, requestedCatalogs = []) {
    const [media, list, keys] = await Promise.all([settings(), providers(), readKeys()])
    const typed = { ...draft.keys }
    if (typed.qianwen) typed[legacyQianwenSource(media)] = typed.qianwen
    delete typed.qianwen
    const saved = scopedKeys(media, keys)
    if (typed.qianwenPlan && (typed.qianwenPlan === saved.qianwenPayg || typed.qianwenPlan === typed.qianwenPayg)) throw httpError(400, msg`请为千问套餐填写独立的套餐密钥`)
    if (typed.qianwenPayg && typed.qianwenPayg === saved.qianwenPlan) throw httpError(400, msg`请为千问按量付费填写独立的按量密钥`)
    const effective = { ...(draft.media ?? media), qianwenRegion: media.qianwenRegion }
    const ctx = { media: effective, providers: list, keys: scopedKeys(media, { ...keys, ...typed }), proxy }
    await Promise.all(requestedCatalogs.map(async prefix => {
      const id = prefix === 'qianwen' ? legacyQianwenSource(effective) : prefix
      const identity = accountIdentity(id, ctx)
      if (!identity) return
      applyAccountCatalog(id, ctx, await accounts.read(id, identity))
    }))
    return ctx
  }

  // Only the digest is retained in memory or sent to the cache. Key rotations, projects and lines have separate directories.
  function accountIdentity(id, ctx) {
    if (!cachedSources.includes(id) || !byId.get(id).configured(ctx)) return ''
    let owner = ctx.keys[id]
    if (id === 'vertex') {
      const p = ctx.providers.find(p => p.id === ctx.media.vertexTtsProvider)
      owner = [p.id, p.baseURL, p.apiKey || (p.apiKeyEnv ? process.env[p.apiKeyEnv] : '') || '', Object.entries(p.headers || {}).sort()]
    }
    return createHash('sha256').update(JSON.stringify([id, owner])).digest('hex')
  }

  function applyAccountCatalog(id, ctx, snapshot) {
    if (!snapshot) return
    const m = ctx.media
    if (snapshot.voices) {
      const keyFor = v => qianwenRegions[id] ? v.id + '@' + (v.model || '') : v.id
      const merged = new Map(snapshot.voices.map(v => [keyFor(v), v]))
      for (const local of byId.get(id).listed(m)) {
        const key = keyFor(local), remote = merged.get(key)
        merged.set(key, { ...remote, ...local, name: local.name || remote?.name || '',
          ...(remote?.models?.length ? {models:remote.models} : {}),
          ...(remote?.category || local.category ? {category:{...local.category, ...remote?.category}} : {}) })
      }
      m[id === 'vertex' ? 'vertexTtsVoices' : id + 'Voices'] = [...merged.values()]
    }
    if (snapshot.models) {
      const field = id + 'CatalogModels'
      m[field] = [...new Set([...(m[field] || []), ...snapshot.models])]
    }
  }

  // 3.1 used qwen: for Bailian. Never reinterpret an explicit R2 model or a direct voice.
  function legacyBailian(id, media) {
    if (id.includes('@') || DIRECT_QWEN_VOICES.some(v => v.id === id) || media.qwenVoices?.some(v => v.id === id)) return false
    return /_v3\.1$/i.test(id) || media.qwenTtsVoices?.some(v => v.id === id)
  }

  /**
   * Which source speaks a voice reference, and how: { source, voice, emotion,
   * speaker } plus what that source needs (the provider id).
   */
  async function route(ref, ctx) {
    const value = String(ref ?? '').trim()
    if (value.startsWith('browser:')) throw httpError(400, msg`浏览器音色在页面里朗读，不经过服务端`)
    const viaBridge = async name => ({ source: bridge, ...(await bridge.target(name, ctx.media)) })
    const hasBridge = bridge.configured(ctx)
    // The service's own names first, prefixes and all (the xiaoya bridge's fish:<id>).
    if (hasBridge && !/^qianwen(?:Payg|Plan)?:/.test(value) && (!value || (await bridge.voiceService(ctx.media)).names.has(value))) return viaBridge(value)
    if (value.startsWith('bridge:')) {
      if (!hasBridge) throw httpError(400, msg`这个音色属于本地语音桥接，还没填桥接地址`)
      return viaBridge(value.slice('bridge:'.length))
    }
    const cut = value.indexOf(':')
    const prefix = value.slice(0, cut)
    const sourceId = prefix === 'qianwen' ? legacyQianwenSource(ctx.media)
      : prefix === 'qwen' && legacyBailian(value.slice(cut + 1), ctx.media) ? 'qwen-bailian' : prefix
    const source = cut > 0 ? byId.get(sourceId) : null
    const target = source?.target(value.slice(cut + 1))
    // A source the tavern has no key for: the voice service may still know the name (or say it is down).
    // A provider's voice says what is wrong with its provider rather than going to the bridge.
    if (source && target && (source.configured(ctx) || viaProvider.has(source.id) || qianwenRegions[source.id] || !hasBridge)) {
      const model = source.model(ctx.media)
      return { source, ...target, emotion: source.emotion(ctx.media), speaker: `${source.id}${source.id === 'vertex' ? ':cloud-tts-v2' : ''}|${target.model || model}|${value.slice(cut + 1)}` }
    }
    if (hasBridge) return viaBridge(value)
    if (!value) throw httpError(400, msg`这张卡没选音色，也没有本地语音桥接：在「配图与朗读」里给它选一个浏览器音色或云端音色`)
    throw httpError(400, msg`认不出音色「${value}」：在「配图与朗读」里给这张卡重新选音色`)
  }

  /** One piece of speech, not cached. */
  async function synthesize(target, { text, instructions, stable, fresh, language }, ctx, signal) {
    const result = await target.source.synth({ ...target, text, instructions, stable, fresh, language }, { ...ctx, signal })
    if (target.source !== bridge) return result
    // The bridge protocol answers WAV; another tavern says what it relays.
    try {
      return audioOf(result.buffer, { contentType: result.contentType, fallback: 'audio/wav' })
    } catch (error) {
      throw httpError(502, msg`本地语音桥接：${error.message}`)
    }
  }

  const cacheFile = (key, mime) => path.join(ttsDir, `${key}.${AUDIO_EXT[mime] ?? 'bin'}`)

  async function cached(key) {
    for (const [mime, ext] of Object.entries(AUDIO_EXT)) {
      try {
        const file = path.join(ttsDir, `${key}.${ext}`)
        const buffer = await readFile(file)
        // Played again: the last the cache lets go of (pruneCache goes by this time).
        const now = new Date()
        utimes(file, now, now).catch(() => {})
        return { buffer, mime }
      } catch {
        // not this type
      }
    }
    return null
  }

  async function keep(key, audio) {
    await mkdir(ttsDir, { recursive: true })
    // A take in another format would be found first next time.
    await Promise.all(Object.values(AUDIO_EXT).map(ext => rm(path.join(ttsDir, `${key}.${ext}`), { force: true })))
    await writeFile(cacheFile(key, audio.mime), audio.buffer)
    cacheBytes = cacheBytes === null ? null : cacheBytes + audio.buffer.length
    if (cacheBytes === null || cacheBytes > cacheMax) pruning ??= pruneCache().catch(() => {}).finally(() => { pruning = null })
  }

  // Read-aloud takes are kept up to cacheMax in all; past it the ones played longest ago go, down to four fifths.
  let cacheBytes = null // as last counted (null: not yet), then grown by each take kept
  let pruning = null
  async function pruneCache() {
    const files = []
    for (const name of await readdir(ttsDir).catch(() => [])) {
      const info = await stat(path.join(ttsDir, name)).catch(() => null)
      if (info?.isFile()) files.push({ name, size: info.size, time: info.mtimeMs })
    }
    let total = files.reduce((sum, file) => sum + file.size, 0)
    if (total > cacheMax) {
      files.sort((a, b) => a.time - b.time)
      for (const file of files) {
        if (total <= cacheMax * 0.8) break
        await rm(path.join(ttsDir, file.name), { force: true }).catch(() => {})
        total -= file.size
      }
    }
    cacheBytes = total
  }

  /**
   * One chunk of speech as { buffer, mime }, from the cache or its source.
   * Cached by source + model + voice + text and, for MiniMax, language and site (the bridge keeps its old keys,
   * so audio read before stays). fresh: synthesise again and replace the
   * cached take.
   */
  async function speak({ text, voice, stable, fresh, language }, signal) {
    const ctx = await context({}, [String(voice || '').split(':')[0]])
    const target = await route(voice, ctx)
    const prepared = prepareText(text, target.emotion)
    if (!prepared.text) throw httpError(400, msg`没有要读的文字`)
    // Only the bridge has a steady mode.
    const steady = target.source === bridge && stable ? 1 : 0
    const spokenLanguage = withLanguage(target.source.id)
      ? (readingLanguages.has(language) ? language : readingLanguage(prepared.text))
      : undefined
    const normalized = target.source.id === 'minimax'
      && minimaxJapaneseNormalization(target.model || target.source.model(ctx.media), spokenLanguage, prepared.text)
    const site = target.source.id === 'minimax' ? ':' + ctx.media.minimaxRegion : ''
    const languageKey = spokenLanguage ? `\n${spokenLanguage}${normalized ? ':quality' : ''}` : ''
    const key = createHash('sha256')
      .update(`${target.speaker}${site}${languageKey}\n${steady}\n${prepared.text}${prepared.instructions ? `\n${prepared.instructions}` : ''}`)
      .digest('hex')
      .slice(0, 32)
    if (!fresh) {
      const hit = await cached(key)
      if (hit) return hit
    }
    let audio
    try {
      audio = await synthesize(target, { ...prepared, stable: Boolean(stable), fresh: Boolean(fresh), language: spokenLanguage }, ctx, signal)
    } catch (error) {
      if (signal?.aborted || target.source !== bridge || String(voice ?? '').trim()) throw error
      throw httpError(error.status ?? 502, noVoiceTrouble(error, ctx))
    }
    await keep(key, audio)
    return audio
  }

  /**
   * A card without a voice of its own reads with the voice service's current
   * voice. When that service fails, say so, and name voices that would work.
   */
  function noVoiceTrouble(error, ctx) {
    // Up to two voices from each source that is set up.
    const ready = sources.filter(source => source.configured(ctx)).flatMap(source => source.list(ctx).slice(0, 2).map(v => msg`${source.label}「${v.label.split(' · ')[0]}」`))
    const pick = ready.length ? msg`给这张卡选一个音色（可用：${ready.join(msg`、`)}）` : msg`给这张卡选一个音色`
    return msg`这张卡还没选对白音色，默认用本地语音桥接当前的音色，可是${error.message.replace(/[。.]$/, '')}。在「配图与朗读」里${pick}，就不用本地语音桥接了。`
  }

  /**
   * 试听: a voice with the settings as the form shows them (not saved yet),
   * never cached. `draft` is { media, keys } with the typed values. Without a
   * voice, `source` names a source and its first voice is used.
   */
  async function preview({ voice, source: sourceId = '', text, draft }, signal) {
    const ctx = await context(draft, [voice ? String(voice).split(':')[0] : sourceId])
    if (sourceId === 'qianwen') sourceId = legacyQianwenSource(ctx.media)
    let ref = String(voice ?? '')
    if (!ref && sourceId) {
      const source = byId.get(sourceId === 'qianwen' ? legacyQianwenSource(ctx.media) : sourceId)
      if (!source) throw httpError(400, msg`不认识的语音来源：${sourceId}`)
      if (!source.configured(ctx)) throw httpError(400, viaProvider.has(source.id) ? msg`先选一个供应商并填模型` : msg`${source.label} 还没填密钥`)
      const listed = source.list(ctx)
      const activeModel = source.model(ctx.media)
      const item = listed.find(v => v.model === activeModel) || listed.find(v => !v.model && (!v.models?.length || v.models.includes(activeModel)))
      ref = item?.ref || (!cachedSources.includes(sourceId) ? listed[0]?.ref : '') || ''
      if (!ref) throw httpError(400, msg`${source.label} 当前模型没有兼容音色，请选择音色后试听。`)
    }
    const target = await route(ref, ctx)
    const prepared = prepareText(String(text ?? '').trim() || PREVIEW_TEXT, target.emotion)
    const language = withLanguage(target.source.id) ? readingLanguage(prepared.text) : undefined
    return synthesize(target, { ...prepared, stable: false, fresh: true, language }, ctx, signal)
  }

  /**
   * 从账户读取音色: the account's own voices merged into the source's list as
   * the form shows it (`draft`, a typed key included). Listed voices keep their
   * place and the names written for them; the account's others follow with
   * the account's names. Nothing is saved: the page puts the list in the form.
   * → { voices, found, added, changed, full }; the key is never in it.
   */
  async function accountVoices({ source: sourceId, draft, includeSystem = false, refreshCatalog = false }, signal) {
    if (refreshCatalog) {
      if (draft !== undefined || !cachedSources.includes(sourceId)) throw httpError(400, msg`请使用已保存的渠道设置同步官方目录。`)
      return refreshCatalogFor(sourceId, signal)
    }
    const ctx = await context(draft)
    if (sourceId === 'qianwen') sourceId = legacyQianwenSource(ctx.media)
    const source = byId.get(sourceId)
    if (!source) throw httpError(400, msg`不认识的语音来源：${String(sourceId).slice(0, 40)}`)
    if (!source.account) throw httpError(400, msg`${source.label} 没有账户音色可读`)
    if (!source.configured(ctx)) throw httpError(400, viaProvider.has(source.id) ? msg`${source.label} 尚未配置` : msg`${source.label} 还没填密钥`)
    if (catalogSources.has(sourceId)) {
      const listed = source.listed(ctx.media)
      const received = await source.account({ ...ctx, signal, includeSystem })
      const nameKey = v => qianwenRegions[sourceId] ? v.id + '@' + (v.model || '') : v.id
      const merged = new Map(listed.map(v => [nameKey(v), v]))
      for (const v of received) {
        const key = nameKey(v), old = merged.get(key)
        merged.set(key, { ...old, ...v, name: old?.name || v.name || '' })
      }
      const voices = cleanVoiceList([...merged.values()], { source: sourceId })
      const field = sourceId === 'vertex' ? 'vertexTtsVoices' : sourceId + 'Voices'
      const updated = { ...ctx, media: { ...ctx.media, [field]: voices } }
      return { voices, found: received.length, added: Math.max(0, voices.length - listed.length),
        changed: JSON.stringify(voices) !== JSON.stringify(listed), full: voices.length < merged.size,
        choices: source.list(updated), catalogModels: source.catalogModels?.(updated.media) }
    }
    const idPattern = sourceId === 'minimax' ? WIDE_VOICE_ID : VOICE_ID
    const account = new Map()
    for (const voice of await source.account({ ...ctx, signal, includeSystem })) {
      if (idPattern.test(voice.id) && !account.has(voice.id)) account.set(voice.id, { name: voice.name, model: voice.model || '' })
    }
    // MiniMax's and MOSS's lists start as their own voices: they stay offered;
    // QianwenAI's fallback preset (longanqian) is not mixed into account-only sync.
    const listed = sourceId === 'qianwen' ? (ctx.media.qianwenVoices ?? [])
      : sourceId === 'minimax' ? (ctx.media.minimaxVoices ?? []) : source.listed(ctx.media)
    const known = new Set(listed.map(v => v.id))
    const named = listed.map(v => {
      const info = account.get(v.id)
      const model = v.model || info?.model || ''
      return { id: v.id, name: v.name || info?.name || '', ...(model ? { model } : {}) }
    })
    const extra = [...account].filter(([id]) => !known.has(id)).map(([id, info]) => ({ id, name: info.name, ...(info.model ? { model: info.model } : {}) }))
    const voices = cleanVoiceList([...named, ...extra], { fish: source.id === 'fish', minimax: source.id === 'minimax' })
    const added = voices.length - listed.length
    return { voices, found: account.size, added, changed: added > 0 || named.some((v, i) => v.name !== listed[i].name), full: added < extra.length }
  }

  function syncWarning(id, error, ctx) {
    let message = String(error?.message || msg`服务没有返回可用目录`)
    const secrets = [ctx.keys[id]]
    if (id === 'vertex') {
      const provider = ctx.providers.find(p => p.id === ctx.media.vertexTtsProvider)
      secrets.push(provider?.apiKey, provider?.apiKeyEnv && process.env[provider.apiKeyEnv], ...Object.values(provider?.headers || {}))
    }
    for (const secret of secrets) if (typeof secret === 'string' && secret.length >= 4) message = message.replaceAll(secret, '…')
    return message.replace(/Bearer\s+[^\s,"]+/gi, 'Bearer …').slice(0, 260)
  }

  async function refreshCatalogFor(id, signal) {
    const ctx = await context(), source = byId.get(id), identity = accountIdentity(id, ctx)
    if (!identity) throw httpError(400, msg`${source.label} 尚未配置，请先保存朗读来源。`)
    return refreshLocked(identity, async () => {
      signal?.throwIfAborted()
      const before = await accounts.read(id, identity)
      if (accountIdentity(id, await context()) !== identity) throw httpError(409, msg`朗读账号已变更，请重新同步。`)
      const voices = source.account({ ...ctx, signal, includeSystem: true }).then(rows => {
        if (!Array.isArray(rows) || rows.length > 100000) throw new Error(msg`官方音色目录不完整或超出上限。`)
        return cleanVoiceList(rows, { source:id, account:true })
      })
      // Deepgram publishes voice IDs and their model families in the same inventory response.
      const models = id === 'deepgram'
        ? voices.then(rows => source.catalogModels({ ...ctx.media, deepgramVoices:rows }))
        : source.models({ ...ctx, signal }).then(response => response?.models)
      const [voiceResult, modelResult] = await Promise.allSettled([voices, models.then(ids => {
        if (!Array.isArray(ids) || ids.length > 10000) throw new Error(msg`官方没有返回完整的朗读模型目录。`)
        return [...new Set(ids.filter(model => typeof model === 'string' && /^[a-z\d._-]{1,100}$/i.test(model)))]
      })])
      signal?.throwIfAborted()
      const active = await context()
      if (accountIdentity(id, active) !== identity) throw httpError(409, msg`朗读账号已变更，请重新同步。`)
      const update = {}
      const voicesUpdated = voiceResult.status === 'fulfilled', modelsUpdated = modelResult.status === 'fulfilled'
      if (voicesUpdated) update.voices = voiceResult.value
      if (modelsUpdated) update.models = modelResult.value
      const saved = voicesUpdated || modelsUpdated ? await accounts.write(id, identity, update) : before
      applyAccountCatalog(id, active, saved)
      return {
        source:id, voicesUpdated, modelsUpdated, cachedVoiceCount:saved?.voices?.length || 0,
        availableVoiceCount:source.list(active).length, modelCount:source.catalogModels(active.media)?.length || 0,
        voiceWarning:voicesUpdated ? '' : syncWarning(id, voiceResult.reason, ctx),
        modelWarning:modelsUpdated ? '' : syncWarning(id, modelResult.reason, ctx),
      }
    })
  }

  async function voiceModels({ source: sourceId, draft }, signal) {
    const ctx = await context(draft)
    const source = byId.get(sourceId === 'qianwen' ? legacyQianwenSource(ctx.media) : sourceId)
    if (!source) throw httpError(400, msg`不认识的语音来源：${String(sourceId).slice(0, 40)}`)
    if (!source.configured(ctx)) throw httpError(400, msg`${source.label} 还没填密钥`)
    if (!source.models) return { models: [] }
    return source.models({ ...ctx, signal })
  }

  /** Every source with its voices, for 配图与朗读; each says how long a piece it takes (chunkMax). */
  async function list(only = '') {
    const ctx = await context({}, only ? cachedSources.filter(id => id === only) : cachedSources)
    const { media } = ctx
    let external = { id: bridge.id, label: bridge.label, chunkMax: bridge.chunkMax, configured: false, ok: true, voices: [], cloud: [], current: null }
    if (!only && media.ttsUrl) {
      try {
        external = { ...external, configured: true, ...(await bridge.voiceList(media, 5000)) }
      } catch (error) {
        external = { ...external, configured: true, ok: false, error: bridge.voiceTrouble(media, error) }
      }
    }
    const own = sources.filter(source => !only || source.id === only).map(source => {
      const configured = source.configured(ctx)
      const voices = configured ? source.list(ctx) : []
      if (source.id === 'qwen-bailian') {
        for (const voice of voices) {
          const id = voice.ref.slice('qwen-bailian:'.length)
          if (legacyBailian(id, media)) voice.legacyRef = 'qwen:' + id
        }
      }
      const models = source.catalogModels?.(media)
      return {
        id: source.id,
        label: source.label,
        chunkMax: source.chunkMax,
        emotion: source.emotion(media),
        model: source.model(media),
        ...(models && { catalogModels: models }),
        ...(source.modelLanguages && { modelLanguages: source.modelLanguages }),
        ...(source.id === legacyQianwenSource(media) ? { legacyPrefix: 'qianwen' } : {}),
        configured,
        voices,
      }
    })
    return { sources: only ? own : [external, ...own] }
  }

  /**
   * The bridge's voice list in its own shape, so another tavern (the phone)
   * can use this one as its voice service: the service's voices, plus this
   * tavern's own cloud voices as named cloud voices.
   */
  async function personaList() {
    const [external, ...own] = (await list()).sources
    const cloud = own.flatMap(source =>
      source.voices.map(v => ({ name: v.ref, label: v.label, provider: source.label, model: source.model, tags: source.emotion !== 'none', chunkMax: source.chunkMax })),
    )
    if (!external.ok && !cloud.length) throw httpError(502, external.error)
    return { voices: external.voices.map(name => ({ name })), cloud_voices: [...external.cloud, ...cloud], current: { voice: external.current }, via: 'agent-tavern' }
  }

  async function cloneVoice({ source: sourceId, name = '', voiceId = '', refText = '', audio = '', audioType = 'audio/wav', consentAudio = '', consentType = 'audio/wav', draft }, signal) {
    const ctx = await context(draft)
    const id = sourceId === 'qianwen' ? legacyQianwenSource(ctx.media) : String(sourceId ?? '').trim()
    if (id === 'gemini') {
      const voice = await cloneGeminiVoice(ctx, { name, sourceB64: audio, sourceType: audioType, consentB64: consentAudio, consentType }, signal)
      return { source: 'gemini', voice, ref: `gemini:${voice.id}` }
    }
    if (!['minimax', 'fish', 'qwen', 'qianwenPayg', 'qianwenPlan', 'elevenlabs'].includes(id)) {
      throw httpError(400, msg`「${id || '未选择'}」不支持网页上传音频克隆音色`)
    }
    const source = byId.get(id)
    const region = qianwenRegions[id] ?? ctx.media.minimaxRegion
    const voice = await cloneCloudVoice(
      { service: qianwenRegions[id] ? 'qianwen' : id, key: ctx.keys[id], model: source?.model(ctx.media), region, urls },
      { name, voiceId, refText, audioB64: audio, audioType },
      { proxy: proxy(), signal, proxyMenu },
    )
    return { source: id, voice, ref: `${id}:${voice.id}` }
  }

  return { list, personaList, speak, preview, accountVoices, voiceModels, cloneVoice, keyStatus, setKey, realtimePaygKey, ttsKeyStatus: bridge.ttsKeyStatus, setTtsKey: bridge.setTtsKey }
}
