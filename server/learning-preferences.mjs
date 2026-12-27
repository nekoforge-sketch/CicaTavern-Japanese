import path from 'node:path'
import { cleanColor, STORY_SCALE } from '../web/shared/appearance.js'
import { msg } from './i18n.mjs'
import { httpError, readJsonFile, writeJson } from './store.mjs'

const identifier = /^[\w-]{1,80}$/
const levels = ['low', 'medium', 'high']
const languages = ['ja', 'en', 'zh']
const voiceLanguages = ['follow', 'auto', ...languages]
const rubyModes = ['auto', 'ja', 'off']
export const learningDictionaries = Object.freeze(['wiktionary', 'jmdict'])
const defaults = Object.freeze({
  expression: 'medium',
  dictation: 'low',
  language: {
    dialogue: 'follow', narration: 'follow', explanation: 'zh', speech: 'follow', reading: 'follow',
    subtitles: false, translation: 'zh', translationSize: 100, translationColor: null,
  },
  ruby: null,
  dictionaries: { order: learningDictionaries, enabled: learningDictionaries, englishEnabled: true },
})

function pick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback
}

function clean(input, previous = defaults) {
  const language = input?.language
  const size = language?.translationSize
  const validSize = Number.isInteger(size) && size >= STORY_SCALE.min * 100 && size <= STORY_SCALE.max * 100
    && size % (STORY_SCALE.step * 100) === 0
  const color = language?.translationColor
  const customColor = typeof color === 'string' ? cleanColor(color) : ''
  const dictionaries = input?.dictionaries
  const order = dictionaries?.order
  const enabled = dictionaries?.enabled
  return {
    expression: pick(input?.expression, levels, previous.expression),
    dictation: pick(input?.dictation, levels, previous.dictation),
    language: {
      dialogue: pick(language?.dialogue, ['follow', ...languages], previous.language.dialogue),
      narration: pick(language?.narration, ['follow', 'dialogue', ...languages], previous.language.narration),
      explanation: pick(language?.explanation, ['zh', 'en', 'ja'], previous.language.explanation),
      speech: pick(language?.speech, voiceLanguages, previous.language.speech),
      reading: pick(language?.reading, ['follow', ...languages], previous.language.reading),
      subtitles: typeof language?.subtitles === 'boolean' ? language.subtitles : previous.language.subtitles,
      translation: pick(language?.translation, languages, previous.language.translation),
      translationSize: validSize ? size : previous.language.translationSize,
      translationColor: color === null ? null : customColor || previous.language.translationColor,
    },
    ruby: pick(input?.ruby, rubyModes, previous.ruby),
    dictionaries: {
      order: Array.isArray(order) && order.length === learningDictionaries.length && learningDictionaries.every(id => order.includes(id))
        ? order : previous.dictionaries.order,
      enabled: Array.isArray(enabled) ? learningDictionaries.filter(id => enabled.includes(id)) : previous.dictionaries.enabled,
      englishEnabled: typeof dictionaries?.englishEnabled === 'boolean' ? dictionaries.englishEnabled : previous.dictionaries.englishEnabled,
    },
  }
}

export function learningLanguageInstruction(language) {
  const names = { ja: '日本語', en: 'English', zh: '简体中文' }
  if (!language) return ''
  const lines = []
  if (names[language.dialogue]) lines.push('人物对白使用' + names[language.dialogue] + '。')
  if (names[language.narration]) lines.push('旁白、动作和场景描写使用' + names[language.narration] + '。')
  if (language.narration === 'dialogue') lines.push('旁白和场景描写使用人物对白的主要语言。')
  if (!lines.length) return ''
  if (language.dialogue === 'ja' || language.narration === 'ja') {
    lines.push('日语部分请严格使用标准日文汉字（新字体）与假名，禁止混入简体中文汉字或中文虚词（如「的」「了」「这」「红」「见」等）。')
  }
  return '\n\n<本轮语言方案>\n' + lines.join('\n') + '\n仅调整正文的呈现语言。语言要求以本段为准，保留角色身份、剧情约束、专名、引用、输出格式及变量字段。\n</本轮语言方案>'
}

export function createLearningPreferences(store) {
  const file = path.join(store.dirs.root, 'learning', 'preferences.json')
  const read = () => readJsonFile(file, { common: {}, languages: {} })
  let pending = Promise.resolve()

  function forChat(saved, chatId) {
    const common = clean(saved.common)
    return { ...common, language: clean({ language: saved.languages?.[chatId] }, common).language }
  }

  async function load(chatId) {
    if (typeof chatId !== 'string' || !identifier.test(chatId)) throw httpError(400, msg`请先打开对话。`)
    await pending
    const saved = await read().catch(error => {
      console.warn('[learning preferences]', error.code ?? error.name)
      return { common: {}, languages: {} }
    })
    return forChat(saved, chatId)
  }

  async function save(chatId, patch) {
    if (typeof chatId !== 'string' || !identifier.test(chatId)) throw httpError(400, msg`请先打开对话。`)
    await store.getChat(chatId)
    const operation = pending.then(async () => {
      const saved = await read()
      const updated = clean(patch, forChat(saved, chatId))
      const { language, ...common } = updated
      const languages = { ...saved.languages }
      if (patch?.language) languages[chatId] = language
      await writeJson(file, { common, languages })
      return updated
    })
    pending = operation.catch(() => {})
    return operation
  }

  return { load, save }
}
