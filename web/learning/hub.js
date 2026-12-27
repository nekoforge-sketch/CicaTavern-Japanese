import { lang } from '/i18n.js'
import { STORY_SCALE } from '/shared/appearance.js'
import { initDictionaryPanel } from './dictionary-panel.js'

const l = (zh, en) => lang === 'en' ? en : zh
export const learningLevelName = level => ({ low: l('低', 'Low'), medium: l('中', 'Medium'), high: l('高', 'High') })[level]
const levelOptions = ['low', 'medium', 'high'].map(value => [value, learningLevelName(value)])

export function initLearningHub({ api, el, getChat, beforeOpen, notes, loadNotes, lookup, renderEntries, onPreferences, onDictionaryCatalog, readRuby }) {
  const button = (text, onclick, attrs = {}) => el('button', { type: 'button', class: 'btn small', text, onclick, ...attrs })
  const description = text => el('p', { class: 'learning-field-description', text })
  const statusLine = () => el('p', { role: 'status', class: 'learning-status' })
  const title = l('学习助手', 'Study assistant')
  const tabNames = {
    tutor: l('学习伙伴', 'Study partner'), notes: l('学习笔记', 'Study notes'),
    feedback: l('检查设置', 'Review settings'), language: l('语言方案', 'Languages'),
    translation: l('翻译', 'Translation'), dictionary: l('词典管理', 'Dictionaries'),
  }
  const buttons = new Map()
  const sections = new Map()
  let chatId, preferences, preferencesJob, prefsVersion = 0
  let saving = false, tutorJob = null, historyJob = null, history = [], reference = ''
  const tablist = el('nav', { class: 'learning-hub-tabs', role: 'tablist', 'aria-label': title })
  for (const [id, label] of Object.entries(tabNames)) {
    const tab = button(label, () => selectTab(id), {
      id: 'learning-tab-' + id, role: 'tab', 'aria-controls': 'learning-panel-' + id, 'aria-selected': 'false',
    })
    const pane = el('section', {
      id: 'learning-panel-' + id, role: 'tabpanel', 'aria-labelledby': tab.id, class: 'learning-hub-panel', hidden: true,
    })
    tab.addEventListener('keydown', event => {
      const order = [...buttons.keys()]
      const at = order.indexOf(id)
      const next = { ArrowLeft: (at + order.length - 1) % order.length, ArrowRight: (at + 1) % order.length, Home: 0, End: order.length - 1 }[event.key]
      if (next === undefined) return
      event.preventDefault()
      selectTab(order[next])
      buttons.get(order[next]).focus()
    })
    buttons.set(id, tab)
    sections.set(id, pane)
    tablist.append(tab)
  }
  const dialog = el('dialog', { class: 'learning-notes learning-hub', 'aria-labelledby': 'learning-hub-title' }, [
    el('header', {}, [
      el('h2', { id: 'learning-hub-title', text: title }),
      button('×', () => dialog.close(), { 'aria-label': l('关闭学习助手', 'Close study assistant') }),
    ]),
    tablist, ...sections.values(),
  ])
  document.body.append(dialog)
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    historyJob?.abort()
    tutorJob?.abort()
    tutorStatus.textContent = ''
  })
  sections.get('notes').append(...notes)

  function selectTab(id) {
    for (const [name, tab] of buttons) {
      tab.setAttribute('aria-selected', String(name === id))
      tab.tabIndex = name === id ? 0 : -1
      sections.get(name).hidden = name !== id
    }
    if (id === 'notes') loadNotes()
    if (id === 'tutor' && !tutorJob) loadHistory()
    if (id === 'translation' && preferences) drawTranslationSettings()
    if (id === 'dictionary') dictionaryPanel.loadCatalog()
    if (saveStatus[id]) {
      loadPreferences().catch(error => saveStatus[id].textContent = error.message)
    }
  }

  function open(id = 'tutor', quote = '') {
    if (!getChat()) return
    beforeOpen()
    if (quote) {
      reference = quote.slice(0, 2200)
      renderReference()
    }
    selectTab(id)
    if (!dialog.open) dialog.showModal()
  }

  function sync() {
    const id = getChat()?.id
    if (chatId === id) return
    chatId = id
    preferences = null
    preferencesJob = null
    ++prefsVersion
    historyJob?.abort()
    tutorJob?.abort()
    setBusy()
    for (const line of Object.values(saveStatus)) line.textContent = ''
    reference = ''
    history = []
    question.value = ''
    renderReference()
    renderTutor()
    dictionaryPanel.close()
    if (dialog.open) dialog.close()
    if (id) {
      loadPreferences().catch(() => {})
      dictionaryPanel.loadCatalog()
    }
  }

  function loadPreferences() {
    if (!chatId) return Promise.resolve(null)
    if (preferences) return Promise.resolve(preferences)
    if (preferencesJob) return preferencesJob
    const version = ++prefsVersion
    preferencesJob = api('/api/learning/preferences?chatId=' + encodeURIComponent(chatId)).then(value => {
      if (version !== prefsVersion) return null
      preferences = value
      onPreferences(value)
      drawSettings()
      return value
    }).finally(() => {
      if (version === prefsVersion) preferencesJob = null
    })
    return preferencesJob
  }

  async function writePreferences(owner, patch) {
    const data = await api('/api/learning/preferences', { method: 'PUT', body: { chatId: owner, preferences: patch } })
    if (owner === chatId) {
      preferences = data
      onPreferences(data)
      drawSettings()
    }
    return data
  }

  async function save(id, patch) {
    if (saving || !chatId || !preferences) return
    const owner = chatId
    saving = true
    setBusy()
    saveStatus[id].textContent = l('正在保存…', 'Saving…')
    try {
      await writePreferences(owner, patch)
      if (owner !== chatId) return
      saveStatus[id].textContent = l('已保存', 'Saved')
    } catch (error) {
      if (owner === chatId) {
        drawSettings()
        saveStatus[id].textContent = error.message
      }
    } finally {
      saving = false
      setBusy()
    }
  }

  // Learning questions use their own conversation, with optional source text attached.
  const feed = el('div', { class: 'learning-tutor-feed', role: 'log', 'aria-label': l('学习问答记录', 'Study conversation') })
  const tutorStatus = statusLine()
  const quoteText = el('span')
  const removeQuote = button('×', () => { reference = ''; renderReference() }, { 'aria-label': l('移除引用', 'Remove quote') })
  const quoteBox = el('div', { class: 'learning-tutor-reference', hidden: true }, [
    quoteText, removeQuote,
  ])
  const question = el('textarea', { rows: 2, maxlength: 3000, placeholder: l('用中文问词义、语法，或怎么回复…', 'Ask about a word, grammar, or how to reply…'), 'aria-label': l('学习问题', 'Study question') })
  const send = button(l('提问', 'Ask'), sendQuestion, { class: 'btn small primary' })
  const cancel = button(l('停止', 'Stop'), () => tutorJob?.abort(), { hidden: true })
  sections.get('tutor').classList.add('learning-tutor-panel')
  sections.get('tutor').append(feed, tutorStatus, quoteBox, el('div', { class: 'learning-tutor-compose' }, [question, send, cancel]))
  question.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      sendQuestion()
    }
  })

  function renderReference() {
    quoteText.textContent = reference
    quoteBox.hidden = !reference
  }

  function renderTutor(pendingText = '') {
    const rows = pendingText ? [...history, { role: 'user', text: pendingText, reference }] : history
    feed.replaceChildren(...rows.map(row => el('article', { class: 'learning-tutor-turn ' + row.role }, [
      el('strong', { text: row.role === 'user' ? l('我', 'You') : tabNames.tutor }),
      row.reference ? el('blockquote', { class: 'learning-quote', text: row.reference }) : null,
      el('p', { text: row.text }),
    ])))
    if (!rows.length) {
      feed.append(el('p', { class: 'learning-tutor-empty', text: l('可以问词义、语法、翻译，或练习怎么回复。', 'Ask about vocabulary, grammar, translation, or how to reply.') }))
    }
    feed.scrollTop = feed.scrollHeight
  }

  async function loadHistory() {
    if (!chatId) return
    const owner = chatId
    historyJob?.abort()
    const controller = new AbortController()
    historyJob = controller
    try {
      const data = await api('/api/learning/tutor?chatId=' + encodeURIComponent(owner), { signal: controller.signal })
      if (historyJob !== controller || controller.signal.aborted || owner !== chatId || tutorJob) return
      history = data.messages
      tutorStatus.textContent = ''
      renderTutor()
    } catch (error) {
      if (!controller.signal.aborted && owner === chatId) tutorStatus.textContent = error.message
    } finally {
      if (historyJob === controller) historyJob = null
    }
  }

  async function sendQuestion() {
    const text = question.value.trim()
    if (!chatId || !text || tutorJob) return
    const owner = chatId
    historyJob?.abort()
    const controller = new AbortController()
    tutorJob = controller
    send.hidden = true
    cancel.hidden = false
    question.disabled = true
    removeQuote.disabled = true
    tutorStatus.textContent = l('学习伙伴正在回答…', 'The study partner is responding…')
    renderTutor(text)
    try {
      const data = await api('/api/learning/tutor', {
        method: 'POST', body: { chatId: owner, question: text, reference }, signal: controller.signal,
      })
      if (owner !== chatId || controller.signal.aborted) return
      history = data.messages
      question.value = ''
      reference = ''
      tutorStatus.textContent = ''
      renderReference()
    } catch (error) {
      if (owner === chatId) tutorStatus.textContent = controller.signal.aborted ? l('已停止，可继续编辑问题。', 'Stopped. You can keep editing the question.') : error.message
    } finally {
      if (tutorJob === controller) {
        tutorJob = null
        send.hidden = false
        cancel.hidden = true
        question.disabled = false
        removeQuote.disabled = false
        renderTutor()
      }
    }
  }

  // Shared review depth and per-conversation language selections.
  const saveStatus = Object.fromEntries(['feedback', 'language', 'translation', 'dictionary'].map(id => [id, statusLine()]))
  function picker(label, values, changed) {
    const select = el('select', { 'aria-label': label, onchange: event => changed?.(event.currentTarget.value) },
      values.map(([value, text]) => el('option', { value, text })))
    return { select, row: el('label', { class: 'learning-field' }, [el('span', { text: label }), select]) }
  }
  const expression = picker(l('检查表达', 'Check expression'), levelOptions, value => save('feedback', { expression: value }))
  const dictation = picker(l('修正听写', 'Correct dictation'), levelOptions, value => save('feedback', { dictation: value }))
  const expressionHint = description('')
  const dictationHint = description('')
  sections.get('feedback').append(
    el('div', { class: 'learning-settings-card' }, [expression.row, expressionHint]),
    el('div', { class: 'learning-settings-card' }, [dictation.row, dictationHint]),
    saveStatus.feedback,
  )
  const langs = [['ja', l('日语', 'Japanese')], ['zh', l('简体中文', 'Simplified Chinese')], ['en', l('英语', 'English')]]
  const subtitles = el('input', {
    type: 'checkbox', role: 'switch', class: 'switch',
    onchange: event => save('translation', { language: { subtitles: event.currentTarget.checked } }),
  })
  const translation = picker(l('翻译语言', 'Translate into'), [langs[1], langs[0], langs[2]],
    value => save('translation', { language: { translation: value } }))
  const minSize = Math.round(STORY_SCALE.min * 100)
  const maxSize = Math.round(STORY_SCALE.max * 100)
  const stepSize = Math.round(STORY_SCALE.step * 100)
  const sizes = []
  for (let size = minSize; size <= maxSize; size += stepSize) {
    sizes.push([size, size === 100 ? l('100%（同正文）', '100% (same as original)') : `${size}%`])
  }
  const translationSize = picker(l('译文字号', 'Translation size'), sizes,
    value => save('translation', { language: { translationSize: Number(value) } }))
  const translationColor = el('input', {
    type: 'color', id: 'learning-translation-color',
    onchange: event => save('translation', { language: { translationColor: event.currentTarget.value } }),
  })
  const resetTranslationColor = button(l('恢复默认', 'Reset'), () => save('translation', { language: { translationColor: null } }), {
    class: 'btn small ghost', 'aria-label': l('恢复默认译文颜色', 'Reset translation color'),
  })
  sections.get('translation').append(
    el('div', { class: 'learning-settings-card' }, [
      el('label', { class: 'learning-field' }, [el('span', { text: l('显示翻译字幕', 'Show translation subtitles') }), subtitles]),
      translation.row,
      description(l('仅用于当前对话。普通聊天逐句显示译文，视觉小说在当前段落下显示译文。', 'Applies to this conversation. Translations appear below each sentence in chat and below the current passage in visual novel mode.')),
      description(l('用辅助模型翻译，未设置时使用当前聊天模型。', 'Uses your helper model or the current chat model.')),
    ]),
    el('div', { class: 'learning-settings-card' }, [
      translationSize.row,
      el('div', { class: 'learning-field' }, [
        el('label', { for: translationColor.id, text: l('译文颜色', 'Translation color') }),
        el('div', { class: 'learning-translation-color' }, [translationColor, resetTranslationColor]),
      ]),
      description(l('字号和颜色用于普通聊天的译文。', 'Size and color apply to translations in chat.')),
    ]),
    saveStatus.translation,
  )
  const follow = ['follow', l('跟随原设定', 'Keep existing setting')]
  const fields = Object.fromEntries([
    ['dialogue', l('人物对白', 'Dialogue'), [follow, ...langs]],
    ['narration', l('旁白与动作', 'Narration and action'), [follow, ['dialogue', l('跟随对白', 'Follow dialogue')], ...langs]],
    ['explanation', l('学习讲解', 'Explanations'), langs],
    ['speech', l('听写语言', 'Dictation language'), [follow, ['auto', l('自动识别', 'Automatic')], ...langs]],
  ].map(([key, label, values]) => [key, picker(label, values, value => save('language', { language: { [key]: value } }))]))
  function readingControl(owner, { compact = false } = {}) {
    const title = l('朗读语言', 'Read-aloud language')
    const hint = compact
      ? l('默认跟随全局，修改后仅本对话生效', 'Follows global by default; changes apply to this chat only')
      : l('中日混合时选自动。手动指定用于本对话的每段朗读（对支持语言提示的供应商生效）。', 'Use Automatic for mixed languages. A chosen language applies to every passage in this chat (used by providers supporting language hints).')
    const statusId = compact ? '' : 'reading-language-status'
    const status = el(compact ? 'small' : 'span', {
      ...(compact ? {} : { class: 'menu-entry-sub', id: statusId }),
      role: 'status',
      text: hint,
    })
    const select = el('select', {
      'aria-label': title, ...(statusId ? { 'aria-describedby': statusId } : {}), disabled: true,
    }, [['follow', l('跟随全局（自动）', 'Follow global (Auto)')], ...langs].map(([value, text]) => el('option', { value, text })))
    const current = () => chatId === owner && getChat()?.id === owner

    loadPreferences().then(data => {
      if (!data || !current()) return
      select.value = data.language.reading
      select.disabled = false
    }).catch(error => { status.textContent = error.message })

    select.onchange = async () => {
      if (!current()) return
      select.disabled = true
      status.textContent = l('正在保存…', 'Saving…')
      try {
        const data = await writePreferences(owner, { language: { reading: select.value } })
        if (!current()) return
        select.value = data.language.reading
        status.textContent = l('已保存，下次朗读生效。', 'Saved. Applies to the next playback.')
      } catch (error) {
        if (!current()) return
        select.value = preferences?.language.reading ?? 'follow'
        status.textContent = error.message
      } finally {
        select.disabled = !current()
      }
    }
    if (compact) {
      return el('label', { class: 'vn-pop-switch vn-pop-lang' }, [
        el('span', {}, [title, status]),
        select,
      ])
    }
    return el('label', { class: 'menu-entry learning-reading-language' }, [
      el('span', { class: 'menu-entry-main' }, [
        el('span', { class: 'menu-entry-title' }, [title, el('span', { class: 'menu-tag', text: l('当前对话', 'This chat') })]),
        status,
      ]),
      select,
    ])
  }
  const rubySwitch = el('input', {
    type: 'checkbox', role: 'switch', class: 'switch',
    onchange: event => save('language', { ruby: event.currentTarget.checked ? 'auto' : 'off' }),
  })
  const schemes = [
    ['follow', l('跟随原设定', 'Follow existing settings'), { dialogue: 'follow', narration: 'follow', explanation: 'zh', speech: 'follow' }],
    ['ja', l('日语练习（中文旁白）', 'Japanese practice (Chinese narration)'), { dialogue: 'ja', narration: 'zh', explanation: 'zh', speech: 'ja' }],
    ['ja-immersion', l('全日语沉浸', 'Full Japanese immersion'), { dialogue: 'ja', narration: 'ja', explanation: 'zh', speech: 'ja' }],
    ['en', l('英语练习', 'English practice'), { dialogue: 'en', narration: 'zh', explanation: 'zh', speech: 'en' }],
    ['zh', l('中文交流', 'Chinese conversation'), { dialogue: 'zh', narration: 'zh', explanation: 'zh', speech: 'zh' }],
  ]
  const languagePreset = picker(l('当前对话的方案', 'Conversation preset'),
    [...schemes.map(([id, label]) => [id, label]), ['custom', l('自定义', 'Custom')]],
    value => { const preset = schemes.find(item => item[0] === value); if (preset) save('language', { language: preset[2] }) })
  sections.get('language').append(
    el('div', { class: 'learning-settings-card' }, [
      languagePreset.row,
      description(l('对白和旁白的语言从下一条新回复起生效。', 'Dialogue and narration languages apply to the next new reply.')),
      ...Object.values(fields).map(field => field.row),
    ]),
    el('div', { class: 'learning-settings-card' }, [
      el('label', { class: 'learning-field' }, [el('span', { text: l('日语注音', 'Japanese readings') }), rubySwitch]),
      description(l('自动为日语汉字标上假名，并避开中文旁白与简体错字。', 'Automatically adds furigana to Japanese kanji while skipping Chinese narration and simplified typos.')),
    ]), saveStatus.language,
  )

  const dictionaryPanel = initDictionaryPanel({
    api, el, lookup, renderEntries, loadPreferences,
    onCatalog: onDictionaryCatalog,
    panel: sections.get('dictionary'), getPreferences: () => preferences, isSaving: () => saving,
    savePreferences: patch => save('dictionary', patch),
  })
  sections.get('dictionary').append(saveStatus.dictionary)

  function setBusy() {
    for (const field of dialog.querySelectorAll('.learning-field select, .learning-field input')) field.disabled = saving || !preferences
    dictionaryPanel.setBusy()
    resetTranslationColor.disabled = saving || !preferences?.language.translationColor
  }

  function drawTranslationSettings() {
    const { language } = preferences
    subtitles.checked = language.subtitles
    translation.select.value = language.translation
    translationSize.select.value = language.translationSize
    const defaultColor = getComputedStyle(document.documentElement).getPropertyValue('--learning-translation-default-color').trim()
    translationColor.value = language.translationColor ?? (defaultColor || '#9fcbe4')
  }

  function drawSettings() {
    if (!preferences) return
    expression.select.value = preferences.expression
    dictation.select.value = preferences.dictation
    drawTranslationSettings()
    expressionHint.textContent = {
      low: l('只挑明显的语法、拼写和用词错误。', 'Flag clear grammar, spelling and word-choice errors.'),
      medium: l('参考最近四条消息，补充自然度、语气和表达亮点。', 'Use up to four preceding messages to discuss tone, natural phrasing and strengths.'),
      high: l('参考更多前文，细讲语境、敬语和替代表达，并可给整段修改稿。', 'Use more context for detailed advice, alternatives and a full revision when useful.'),
    }[preferences.expression]
    dictationHint.textContent = {
      low: l('只提示把握较高的识别错词。', 'Flag only likely transcription mistakes.'),
      medium: l('结合近期上下文核对同音词、人名和漏词。', 'Use recent context to check homophones, names and missing words.'),
      high: l('仔细查听错、漏听和重复，附上判断理由。', 'Look more closely for misheard, missing or repeated words and explain the evidence.'),
    }[preferences.dictation]
    for (const [key, field] of Object.entries(fields)) field.select.value = preferences.language[key]
    rubySwitch.checked = (preferences.ruby ?? readRuby()) !== 'off'
    languagePreset.select.value = schemes.find(([, , value]) => Object.entries(value).every(([key, item]) => preferences.language[key] === item))?.[0] ?? 'custom'
    dictionaryPanel.draw()
    setBusy()
  }

  setBusy()
  return { open, sync, close: () => dialog.close(), isOpen: () => dialog.open, getPreferences: () => preferences, readingControl,
    englishReady: dictionaryPanel.englishReady }
}
