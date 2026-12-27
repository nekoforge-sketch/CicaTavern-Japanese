import { locale, t, zh } from '/i18n.js'
import { hasVoiceCategories } from '/minimax-voice-filters.js'

const languageNames = new Intl.DisplayNames([locale], { type: 'language' })
const languageName = code => code === 'ja' ? t`日语` : languageNames.of(code) || code
const aliases = new Map([
  [zh`日语`, 'ja'], [zh`日文`, 'ja'], [zh`日語`, 'ja'], [zh`日本語`, 'ja'], ['japanese', 'ja'],
  [zh`中文`, 'zh'], [zh`简体中文`, 'zh'], [zh`繁体中文`, 'zh'], ['chinese', 'zh'],
  [zh`英语`, 'en'], [zh`英文`, 'en'], ['english', 'en'],
])

export function pickLanguage(...values) {
  for (const value of values) {
    const text = String(value || '').trim().toLowerCase()
    if (aliases.has(text)) return aliases.get(text)
    if (/^[a-z]{2,3}(?:[-_][a-z0-9]+)*$/.test(text) && !['und', 'mul', 'zxx'].includes(text)) return text.split(/[-_]/)[0]
  }
  return ''
}

/** The recommendation only fills entries that still have the requested identity and an empty voice. */
export function aiVoiceControl({ el, stream, toast, loadChoices, findVoice, defaultLanguage, defaultVoice }, options) {
  const { getTargets, onApply, getScope, getVoice, getLanguage, kind, chatId, cardId, draftId } = options
  const pool = kind === 'pool'
  const wrap = el('div', { class: 'ai-voice-control', 'data-ai-voice-control': kind })
  const select = (key, title) => el('select', { 'aria-label': title, 'data-voice-pick-scope': key })
  const platform = select('source', t`选音平台`)
  const model = select('model', t`选音模型`)
  const language = select('language', t`选音语言`)
  const summary = el('summary', { class: 'ai-voice-scope-label' })
  const modelInfo = el('span', { class: 'hint', text: t`选音优先使用模型总控的辅助模型，留空时跟随对话或向导。` })
  const details = el('details', { class: 'ai-voice-scope' }, [summary,
    el('div', { class: 'ai-voice-scope-fields' }, [...(getScope ? [] : [platform, model]), language]), modelInfo])
  const status = el('span', { class: 'hint ai-voice-status', role: 'status', 'aria-live': 'polite' })
  const button = el('button', { class: 'btn small', type: 'button', 'data-ai-voice-pick': '', text: t`AI 选音色`, disabled: true })
  wrap.append(button, details, status)
  let sources = [], tree = [], busy = false, initialized = false, languageEdited = false, sourceEdited = false
  let activeRequest = null
  let lastAnchor = ''
  let loadError = ''
  const option = (value, text) => el('option', { value, text })
  const scope = () => {
    const external = getScope?.()
    return { source: external?.source ?? platform.value, model: external?.model ?? model.value, language: language.value }
  }
  function populateModels(preferred) {
    const source = sources.find(s => s.id === platform.value)
    const models = source?.models.filter(m => m.items.length) || []
    model.replaceChildren(...models.map(m => option(m.name, m.name)))
    model.value = models.some(m => m.name === preferred) ? preferred : models.find(m => m.name === source?.defaultModel)?.name || models[0]?.name || ''
  }
  function refresh() {
    if (!initialized) return
    const anchor = getVoice?.() || defaultVoice() || ''
    if (!getScope && !sourceEdited && anchor !== lastAnchor) {
      const match = findVoice(tree, anchor)
      platform.value = anchor ? sources.find(s => s.id === match?.p.id)?.id || '' : sources[0]?.id || ''
      populateModels(match?.m.name)
      lastAnchor = anchor
    }
    const preferred = pickLanguage(getLanguage?.(), getScope?.()?.language, defaultLanguage())
    if (!languageEdited && preferred && [...language.options].some(o => o.value === preferred)) language.value = preferred
    const current = scope()
    const source = sources.find(s => s.id === current.source)
    const allowed = source?.models.some(m => m.name === current.model && m.items.length)
    const present = source || tree.find(p => p.id === current.source)
    const labels = [present?.name, current.model, current.language && languageName(current.language)]
    summary.textContent = labels.filter(Boolean).join(' · ') || t`选音范围`
    const why = loadError || options.getDisabledReason?.() ||
      (!allowed ? (sources.length ? t`请选择已配置且有音色目录的朗读模型。` : t`请先在朗读设置配置带音色目录的平台。`) : '') ||
      (!current.language ? t`请选择选音语言。` : '') ||
      (!getTargets().length ? (pool ? t`没有待配音的标签。` : t`没有待配音的 NPC。`) : '')
    if (busy) return
    button.disabled = Boolean(why)
    button.title = why || (pool ? t`为未分配的路人标签选音色` : t`按人设为未配音的 NPC 选音色`)
    status.textContent = why
  }
  wrap.refreshScope = refresh
  platform.addEventListener('change', () => { sourceEdited = true; populateModels(); refresh() })
  model.addEventListener('change', () => { sourceEdited = true; refresh() })
  language.addEventListener('change', () => { languageEdited = true; refresh() })
  button.addEventListener('click', async () => {
    if (activeRequest) {
      button.disabled = true
      activeRequest.abort()
      return
    }
    refresh()
    if (button.disabled) return
    const startScope = scope()
    const targets = getTargets()
    const requested = new Map(targets.map(target => [target.key, JSON.stringify([target.name, target.profile])]))
    const controller = new AbortController()
    activeRequest = controller
    busy = true
    button.textContent = button.title = t`取消选音`
    status.textContent = t`正在读取人物和音色目录…`
    let message = '', modelLabel = '', result, failure
    try {
      await stream('/api/media/voices/auto-pick', { ...startScope, kind, cardId, chatId, draftId, targets }, event => {
        if (controller.signal.aborted) return
        if (event.type === 'progress') {
          modelLabel = event.label || event.model
          modelInfo.textContent = t`本次由 ${modelLabel} 选音`
          status.textContent = t`${modelLabel} 正在选音 · 第 ${event.batch} / ${event.batches} 批`
        } else if (event.type === 'done') result = event.result
        else if (event.type === 'error') failure = new Error(event.message)
      }, { signal: controller.signal })
      if (controller.signal.aborted) return
      if (failure) throw failure
      if (!result) throw new Error(t`选音连接已中断，请重试。`)
      activeRequest = null
      button.disabled = true
      button.textContent = button.title = t`正在应用…`
      if (!wrap.isConnected || wrap.closest('dialog:not([open]), [hidden]') || options.getDisabledReason?.() ||
          JSON.stringify(startScope) !== JSON.stringify(scope())) return
      const stillMissing = new Set(getTargets().filter(target => requested.get(target.key) === JSON.stringify([target.name, target.profile])).map(target => target.key))
      const picks = (result.picks || []).filter(p => stillMissing.has(p.key))
      const count = picks.length ? await onApply(picks, startScope) : 0
      const assigned = typeof count === 'number' ? count : count?.count ?? 0
      message = assigned ? (pool ? t`已为 ${assigned} 个标签选好音色。` : t`已为 ${assigned} 个角色选好音色。`) :
        (result.message || t`这次没有填入音色。`)
      const missed = result.unmatched?.length ?? 0
      if (missed && assigned) {
        message += pool ? t`另有 ${missed} 个标签未匹配。` : t`另有 ${missed} 个角色未匹配。`
        if (result.message) message += ' ' + result.message
      }
      toast(message)
    } catch (error) {
      if (!controller.signal.aborted) {
        message = [modelLabel, error.message || t`选音失败，请重试。`].filter(Boolean).join(' · ')
        if (wrap.isConnected) toast(message)
      }
    } finally {
      if (controller.signal.aborted) message = t`已取消选音。`
      activeRequest = null
      busy = false
      button.textContent = t`AI 选音色`
      refresh()
      if (message) status.textContent = message
    }
  })
  async function init() {
    try {
      const choices = await loadChoices()
      tree = choices.tree || []
      sources = tree.filter(p => hasVoiceCategories(p.id) && choices.sources[p.id]?.configured && p.models.some(m => m.items.length))
      const anchor = getVoice?.() || defaultVoice() || ''
      lastAnchor = anchor
      const match = findVoice(tree, anchor)
      platform.replaceChildren(option('', t`选择平台…`), ...sources.map(p => option(p.id, p.name)))
      platform.value = anchor ? sources.find(p => p.id === match?.p.id)?.id || '' : sources[0]?.id || ''
      populateModels(match?.m.name)
      const languages = new Set(['zh', 'ja', 'en'])
      for (const s of Object.values(choices.sources)) {
        if (!hasVoiceCategories(s.id)) continue
        for (const voice of s.voices ?? []) {
          for (const code of [].concat(voice.category?.language || [], voice.category?.languages || [])) {
            if (pickLanguage(code)) languages.add(pickLanguage(code))
          }
        }
        for (const supported of Object.values(s.modelLanguages || {})) for (const code of supported) {
          if (pickLanguage(code)) languages.add(pickLanguage(code))
        }
      }
      const preferred = pickLanguage(getLanguage?.(), getScope?.()?.language, defaultLanguage())
      if (preferred) languages.add(preferred)
      language.replaceChildren(option('', t`选择语言…`), ...[...languages].map(code => option(code, languageName(code))))
    } catch (error) {
      loadError = error.message || t`读取音色目录失败。`
    } finally {
      initialized = true
      refresh()
    }
  }
  init()
  return wrap
}
