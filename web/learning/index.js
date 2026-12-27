import { lang } from '/i18n.js'
import { initLearningAssistant } from './assistant.js'
import { dictionariesApi, englishDictionaryApi } from './dictionary-panel.js'
import { initLearningHub } from './hub.js'
import { initSubtitles } from './subtitles.js'
import { combineReadings, readingProjection } from './pronunciation.js'
import { isEnglishQuery, locateQuote, readPassage, readSelection, sourceRevision, textMap } from './selection.js'

const prose = '.msg-body .story'
const sourceSelector = '.msg[data-id] .msg-body .story, .vn-text[data-learning-node], .vn-log-line[data-learning-node]'
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const han = /\p{Script=Han}/u
const chinese = /[这们说语绘钟张赵义词见门风话闻让从实应为无对]|(?:这是|不是|意思是|指的是|中文|英语|日语|没有|不能)/u
const simplifiedOnly = /[这们说语绘钟张赵义词见门风话闻让从实应为无对红谢边书东听买车开过进头脸个时间发现样么错请给还问]/u
const preferenceKey = 'cicatavern.learning.ruby'

export function initLearning({ api, stream, el, getChat, play, jump, pauseVn, input, toast, updateTranscript, onLanguageChange = () => {} }) {
  const l = (zh, en) => lang === 'en' ? en : zh
  const label = l('学习助手', 'Study assistant')
  const button = (text, action, options = {}) => el('button', { type: 'button', class: 'btn small', text, onclick: action, ...options })
  const registered = new Set()
  const completed = new WeakMap()
  const revisions = new WeakMap()
  const tasks = new Map()
  let worker, number = 0, annotationFrame = 0, selectionTimer, current, selectionVersion = 0
  let jumpHighlight, explanationPress, pointerDown = false, notes = [], notesVersion = 0
  let ruby = localStorage.getItem(preferenceKey) === 'off' ? 'off' : 'auto'

  document.head.append(el('link', { rel: 'stylesheet', href: '/learning/learning.css' }))
  document.documentElement.dataset.learningRuby = ruby

  const popTitle = el('strong', { id: 'learning-word' })
  const popStatus = el('div', { class: 'learning-status', role: 'status' })
  const popEntries = el('div', { class: 'learning-entries' })
  const quote = el('blockquote', { class: 'learning-quote', lang: 'ja' })
  const playButton = button(l('听原句', 'Play original'), () => {
    if (current && getChat()?.id === current.source.chatId) play({ ...current.source, readingId: current.readingId })
  })
  const saveButton = button(l('收藏原句', 'Save original'), saveCurrent, { class: 'btn small primary' })
  const explainButton = button(l('讲解选中内容', 'Explain selected text'), () => {
    const chat = getChat()
    if (current?.passage && chat?.id === current.source.chatId) {
      assistant.openMessage(chat, current.source.node, { passage: current.passage })
    }
  })
  const askButton = button(l('问学习伙伴', 'Ask study partner'), () => {
    if (current) hub.open('tutor', current.source.quote)
  })
  const pop = el('div', { class: 'learning-pop', popover: 'manual', role: 'region', 'aria-labelledby': 'learning-word' }, [
    el('header', {}, [popTitle, button('×', closeLookup, { 'aria-label': l('关闭查词', 'Close lookup') })]),
    popStatus, popEntries, quote, el('footer', {}, [explainButton, askButton, playButton, saveButton]),
  ])
  document.body.append(pop)
  document.addEventListener('cicatavern:reading', ({ detail }) => {
    const state = current && detail.readingId === current.readingId ? detail.state : ''
    playButton.textContent = state === 'loading' ? l('正在合成…', 'Preparing audio…')
      : state ? l('停止朗读', 'Stop reading') : l('听原句', 'Play original')
  })

  const notesStatus = el('p', { class: 'learning-status', role: 'status' })
  const list = el('div', { class: 'learning-notes-list' })
  const search = el('input', {
    type: 'search', placeholder: l('搜索词语、原句或对话', 'Search words, quotes or chats'),
    'aria-label': l('搜索学习笔记', 'Search study notes'), oninput: () => drawNotes(),
  })
  let dictionaries = { order: ['wiktionary', 'jmdict'], enabled: ['wiktionary', 'jmdict'], englishEnabled: true }
  const readingPlans = new Map()
  let dictionaryCatalogJob, catalogVersion = ''

  function readingPlan(nodeId) {
    const chat = getChat()
    const node = chat?.path.find(item => item.id === nodeId)
    if (!node || node.auto || node.compaction) return Promise.resolve(() => [])
    const parent = chat.path[chat.path.indexOf(node) - 1]
    const language = hub.getPreferences()?.language ?? {}
    const key = JSON.stringify([chat.id, node.id, node.raw, node.text, parent?.text,
      language.dialogue, language.narration, language.reading, dictionaries.enabled])
    if (readingPlans.has(key)) return readingPlans.get(key)
    const identity = globalThis.crypto?.subtle
      ? sourceRevision(node.raw ?? node.text ?? '').then(revision => ({ revision }))
      : Promise.resolve({ edit: node.edited?.count ?? 0 })
    const job = identity.then(version => api('/api/learning/readings', {
      method: 'POST', body: { chatId: chat.id, nodeId, ...version },
    })).catch(async error => {
      if (error.status === 409 || error.status === 404) throw error
      const text = node.display ?? node.text ?? ''
      const [spans] = await request('ruby', [text]).catch(() => [[]])
      return { provisional: true, text, words: spans.map(({ start, end, reading }) => ({ start, word: text.slice(start, end), reading })) }
    }).then(plan => {
      const project = readingProjection(plan)
      project.provisional = !!plan.provisional
      if (plan.provisional) {
        setTimeout(() => { if (readingPlans.get(key) === job) readingPlans.delete(key) }, 30000)
      } else if (getChat()?.id === chat.id) {
        for (const root of document.querySelectorAll('[data-reading-provisional]')) {
          if (sourceOf(root)?.nodeId !== nodeId) continue
          completed.set(root, 'retry')
          scan()
        }
      }
      return project
    }).catch(error => {
      if (readingPlans.get(key) === job) readingPlans.delete(key)
      throw error
    })
    readingPlans.set(key, job)
    if (readingPlans.size > 64) readingPlans.delete(readingPlans.keys().next().value)
    return job
  }
  const subtitles = initSubtitles({
    api, el, getChat, updateTranscript,
    onProseSplit: root => {
      completed.delete(root)
      scan()
    },
  })

  function request(kind, value) {
    if (!worker) {
      worker = new Worker(new URL('./japanese-worker.js', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }) => {
        const task = tasks.get(data.id)
        if (!task) return
        tasks.delete(data.id)
        if (data.failed) task.reject(new Error('Japanese resources failed'))
        else task.resolve(data.result)
      }
      worker.onerror = () => {
        worker.terminate()
        worker = null
        for (const task of tasks.values()) task.reject(new Error('Japanese worker failed'))
        tasks.clear()
      }
    }
    const id = ++number
    return new Promise((resolve, reject) => {
      tasks.set(id, { resolve, reject })
      worker.postMessage({ id, kind, value })
    })
  }

  const visibility = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const root = entry.target
      visibility.unobserve(root)
      registered.delete(root)
      annotate(root)
    }
  }, { rootMargin: '240px' })

  function changeRuby(value) {
    const next = value === 'off' ? 'off' : 'auto'
    if (ruby === next) return
    ruby = next
    localStorage.setItem(preferenceKey, next)
    document.documentElement.dataset.learningRuby = next
    scan()
  }

  async function lookup(query) {
    if (dictionaries.englishEnabled && isEnglishQuery(query)) {
      const data = await api(englishDictionaryApi + '/lookup?q=' + encodeURIComponent(query)).catch(error => {
        if (error.status !== 404) throw error
        return null
      })
      if (data?.entries.length) return data.entries
    }
    const enabled = dictionaries.order.filter(id => dictionaries.enabled.includes(id))
    if (!enabled.length) return []
    // Consult current install state before using a cached index, including across tabs.
    dictionaryCatalogJob = dictionaryCatalogJob ?? api(dictionariesApi + '/japanese-versions').then(({ revisions }) => {
      worker?.postMessage({ kind: 'dictionary-catalog', value: revisions })
      return revisions
    })
      .finally(() => { dictionaryCatalogJob = null })
    const revisions = await dictionaryCatalogJob
    const sources = enabled.filter(id => revisions[id]).map(id => ({ id, revision: revisions[id] }))
    return sources.length ? request('lookup', { query, sources }) : []
  }

  function dictionaryCatalogChanged(items) {
    const revisions = Object.fromEntries(items.filter(item => item.installed).map(item => [item.id, item.revision]))
    const version = JSON.stringify(revisions)
    if (version !== catalogVersion) {
      catalogVersion = version
      readingPlans.clear()
      scan()
    }
    worker?.postMessage({ kind: 'dictionary-catalog', value: revisions })
    return revisions
  }

  function renderEntries(entries) {
    return entries.map(entry => {
      const language = entry.sourceLanguage ?? 'ja'
      const wiktionary = entry.sourceUrl?.startsWith('https://zh.wiktionary.org/wiki/')
      const sourceName = wiktionary ? l('中文维基词典', 'Chinese Wiktionary') : entry.sourceName ?? 'JMdict'
      const trustedSource = wiktionary || (entry.sourceName === 'ECDICT' && entry.sourceUrl?.startsWith('https://github.com/skywind3000/ECDICT/'))
      return el('div', { class: 'learning-entry' }, [
        el('strong', { text: entry.headword, lang: language }),
        entry.reading && entry.reading !== entry.headword
          ? el('span', { class: 'learning-reading', text: language === 'en' ? '/' + entry.reading + '/' : entry.reading, lang: language }) : null,
        el('small', {}, [
          trustedSource ? el('a', {
            href: entry.sourceUrl, target: '_blank', rel: 'noopener noreferrer',
            text: sourceName,
          }) : el('span', { text: sourceName }),
          entry.pos.length ? ' · ' + entry.pos.join(' · ') : null,
        ]),
        ...(language === 'en' ? entry.meanings.map(meaning => el('p', { text: meaning, lang: entry.language }))
          : [el('p', { text: entry.meanings.join(' · '), lang: entry.language })]),
      ])
    })
  }

  function rubyKey(mode = ruby) {
    const scheme = hub.getPreferences()?.language ?? {}
    return JSON.stringify([mode, scheme.dialogue, scheme.narration, scheme.reading, dictionaries.enabled, catalogVersion])
  }

  function annotate(root) {
    const mode = ruby
    const completionKey = rubyKey(mode)
    if (mode === 'off' || completed.get(root) === completionKey || !available(root)) return
    const range = getSelection()
    if (range && !range.isCollapsed && root.contains(range.anchorNode)) return
    const scheme = hub.getPreferences()?.language ?? {}
    const hasJa = scheme.dialogue === 'ja' || scheme.narration === 'ja'
    const pureJa = scheme.dialogue === 'ja' && scheme.narration === 'ja'
    if (completed.has(root) && root.querySelector('ruby.learning-ruby')) {
      for (const mark of root.querySelectorAll('ruby.learning-ruby')) mark.replaceWith(mark.firstChild.textContent)
      root.normalize()
    }
    const mapped = textMap(root, true)
    const parts = mapped.parts.map(part => part.node).filter(node => {
      if (node.parentElement.closest('ruby') || node.length > 4000 || !han.test(node.data)) return false
      if (kana.test(node.data)) return hasJa || !chinese.test(node.data)
      return pureJa && !chinese.test(node.data) && !simplifiedOnly.test(node.data)
    })
    const texts = parts.map(node => node.data)
    completed.set(root, completionKey)
    if (!parts.length) return
    const owner = sourceOf(root)
    Promise.all([request('ruby', texts), readingPlan(owner?.nodeId)]).then(([rows, project]) => {
      if (!root.isConnected || completionKey !== rubyKey() || owner?.nodeId !== sourceOf(root)?.nodeId) return
      root.toggleAttribute('data-reading-provisional', !!project.provisional)
      const selection = getSelection()
      if (selection && !selection.isCollapsed && root.contains(selection.anchorNode)) {
        completed.delete(root)
        return
      }
      const contextual = project(mapped.text)
      const starts = new Map(mapped.parts.map(part => [part.node, part.start]))
      rows.forEach((baseline, i) => {
        const node = parts[i], text = texts[i], offset = starts.get(node)
        const chosen = contextual.filter(span => span.start >= offset && span.end <= offset + text.length)
          .map(span => ({ start: span.start - offset, end: span.end - offset, reading: span.reading }))
        const spans = combineReadings(baseline, chosen)
        if (!spans.length || !root.contains(node) || node.data !== text) return
        const out = document.createDocumentFragment()
        let from = 0
        for (const span of spans) {
          const surface = text.slice(span.start, span.end)
          if (simplifiedOnly.test(surface)) continue
          out.append(text.slice(from, span.start), el('ruby', { class: 'learning-ruby' }, [
            surface, el('rt', { text: span.reading }),
          ]))
          from = span.end
        }
        out.append(text.slice(from))
        node.replaceWith(out)
      })
      if (jumpHighlight?.root === root) {
        const found = locateQuote(root, jumpHighlight.note)
        if (found) mark('learning-source', found)
      }
    }).catch(() => { completed.delete(root) })
  }

  function available(root) {
    return root.isConnected && !root.closest('[hidden], .stage.vn-on #transcript')
  }

  function scan() {
    if (annotationFrame || ruby === 'off') return
    annotationFrame = requestAnimationFrame(() => {
      annotationFrame = 0
      for (const root of registered) {
        if (root.isConnected) continue
        visibility.unobserve(root)
        registered.delete(root)
      }
      const activeView = document.querySelector('.stage.vn-on .vn') ?? document.getElementById('transcript')
      const completionKey = rubyKey()
      for (const root of activeView.querySelectorAll(sourceSelector)) {
        if (!available(root) || completed.get(root) === completionKey || registered.has(root)) continue
        registered.add(root)
        visibility.observe(root)
      }
    })
  }

  function vnReady(root, chat, node, index, speaker) {
    if (!node || !chat?.path.includes(node)) return
    if (current?.root === root) closeLookup()
    root.dataset.learningNode = node.id
    root.dataset.learningBlock = String(index)
    root.dataset.learningSpeaker = speaker ?? ''
    completed.delete(root)
    scan()
  }

  function clearMark(which) {
    if (globalThis.CSS?.highlights) CSS.highlights.delete(which)
  }

  function mark(which, range) {
    if (globalThis.CSS?.highlights && globalThis.Highlight) CSS.highlights.set(which, new Highlight(range))
  }

  function closeLookup() {
    ++selectionVersion
    const selection = getSelection()
    if (selection?.anchorNode && current?.root.contains(selection.anchorNode)) selection.removeAllRanges()
    current = null
    clearMark('learning-picked')
    if (pop.matches(':popover-open')) pop.hidePopover()
  }

  function placePopup(rect) {
    if (!pop.matches(':popover-open')) pop.showPopover()
    const inset = 10
    const below = innerHeight - rect.bottom
    const above = rect.top
    const putBelow = below >= Math.min(pop.offsetHeight + inset, 260) || below >= above
    const room = Math.max(115, (putBelow ? below : above) - inset * 2)
    pop.style.maxHeight = Math.min(430, room, innerHeight - 20) + 'px'
    pop.style.left = Math.max(inset, Math.min(rect.left, innerWidth - pop.offsetWidth - inset)) + 'px'
    pop.style.top = Math.max(inset, putBelow ? rect.bottom + inset : rect.top - pop.offsetHeight - inset) + 'px'
  }

  function sourceOf(root) {
    const chat = getChat()
    const article = root.closest('.msg[data-id]')
    const nodeId = article?.dataset.id ?? root.dataset.learningNode
    const node = chat?.path.find(item => item.id === nodeId)
    if (!node || node.auto || nodeId === 'pending-user' || !available(root)) return null
    return {
      chatId: chat.id, nodeId, node, view: article ? 'chat' : 'vn',
      block: article ? Array.from(article.querySelectorAll(prose)).indexOf(root) : Number(root.dataset.learningBlock),
      speaker: root.dataset.learningSpeaker || null,
    }
  }

  function selectedProse() {
    const selection = getSelection()
    if (!selection || selection.isCollapsed || !selection.rangeCount) return
    const range = selection.getRangeAt(0)
    const element = node => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement
    const root = element(range.startContainer)?.closest(sourceSelector)
    if (!root || element(range.endContainer)?.closest(sourceSelector) !== root) return
    const source = sourceOf(root)
    if (source) return { root, range, source }
  }

  function pickPassage(chat, node, event, line) {
    const pressed = event?.detail && explanationPress?.button === event.currentTarget ? explanationPress : null
    explanationPress = null
    const selected = pressed ?? selectedProse()
    if (selected?.source.chatId === chat.id && selected.source.nodeId === node.id
        && (!line || selected.root === line)) {
      const passage = pressed ? pressed.passage : readPassage(selected.root, selected.range)
      if (passage) return passage
    }
    return line && available(line) && line.dataset.learningNode === node.id ? readPassage(line) : null
  }

  function inspectSelection() {
    if (pointerDown || hub.isOpen() || assistant.isOpen()) return
    const picked = selectedProse()
    if (!picked) return
    const { root, range } = picked
    const node = picked.source.node
    const passage = node.role === 'assistant' && !node.compaction ? readPassage(root, range) : null
    const word = readSelection(root, range, hub.englishReady())
    if (!word && !passage) return
    const source = { ...picked.source, ...(word ?? { start: passage.start, quote: passage.quote, term: '' }) }
    if (source.view === 'vn') pauseVn()
    const rect = range.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const previous = current?.source
    if (previous && current.root === root && previous.chatId === source.chatId && previous.nodeId === source.nodeId
        && previous.view === source.view && previous.block === source.block && previous.start === source.start
        && previous.term === source.term && previous.termOffset === source.termOffset && current.passage?.quote === passage?.quote) return
    const stamp = ++selectionVersion
    current = { source, passage, entries: [], root, readingId: stamp }
    mark('learning-picked', range.cloneRange())
    popTitle.textContent = source.term || l('对白讲解', 'Dialogue explanation')
    quote.textContent = source.quote
    quote.lang = isEnglishQuery(source.quote) ? 'en' : 'ja'
    popStatus.textContent = word ? l('正在查本地词典…', 'Looking up locally…') : ''
    popEntries.replaceChildren()
    explainButton.hidden = !passage
    playButton.hidden = !word
    saveButton.hidden = !word
    playButton.textContent = l('听原句', 'Play original')
    saveButton.textContent = l('收藏原句', 'Save original')
    saveButton.disabled = true
    placePopup(rect)
    if (!word) return
    lookup(source.term).then(entries => {
      if (stamp !== selectionVersion || getChat()?.id !== source.chatId || !available(root)) return
      current.entries = entries
      popStatus.textContent = entries.length ? l('本地查词', 'Local lookup')
        : l('本地词典没有匹配词条。', 'No matching local entry.')
      popEntries.replaceChildren(...renderEntries(entries))
      saveButton.disabled = false
      placePopup(rect)
    }).catch(() => {
      if (stamp !== selectionVersion) return
      popStatus.textContent = l('词典加载失败，重新选词可重试。', 'Dictionary unavailable. Select the word again to retry.')
      current.entries = []
      saveButton.disabled = false
    })
  }

  function selectLater() {
    clearTimeout(selectionTimer)
    selectionTimer = setTimeout(inspectSelection, 100)
  }

  document.addEventListener('pointerdown', event => {
    pointerDown = true
    const button = event.target.closest?.('button[data-learning-explain]')
    const picked = button && selectedProse()
    explanationPress = picked ? {
      button, root: picked.root, source: picked.source, passage: readPassage(picked.root, picked.range),
    } : null
    if (!pop.contains(event.target) && current) closeLookup()
  }, true)
  document.addEventListener('pointerup', () => { pointerDown = false; selectLater() }, true)
  document.addEventListener('pointercancel', () => { pointerDown = false; selectLater() }, true)
  document.addEventListener('selectionchange', selectLater)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && pop.matches(':popover-open')) {
      event.stopImmediatePropagation()
      closeLookup()
    }
  }, true)

  async function saveCurrent() {
    const picked = current
    if (!picked || getChat()?.id !== picked.source.chatId) return
    saveButton.disabled = true
    const { node, voiceQuote, speaker, ...source } = picked.source
    try {
      if (!revisions.has(node)) revisions.set(node, sourceRevision(node.raw ?? node.text))
      const revision = await revisions.get(node)
      if (picked.entries.length) popStatus.textContent = l('正在确认原句中的词义…', 'Finding the sense used here…')
      let options = picked.entries.flatMap(entry => {
        const readings = entry.sourceLanguage === 'en' ? [entry.reading || ''] : (entry.reading || '').split(/\s+\/\s+/)
        return readings.flatMap(reading => entry.meanings.map(meaning => ({
          headword: entry.headword, reading, meaning: meaning.slice(0, 600),
        })))
      })
      if (!isEnglishQuery(source.term) && han.test(source.term) && new Set(options.map(row => row.reading)).size > 1) {
        const plan = await readingPlan(source.nodeId)
        const offset = source.start + source.termOffset
        const reading = !plan.provisional && plan(textMap(picked.root).text)
          .find(span => span.start === offset && span.end === offset + source.term.length)?.reading
        if (reading) {
          const hira = text => text.normalize('NFKC').replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 96))
          const matched = options.filter(row => hira(row.reading) === hira(reading))
          if (!matched.length) throw Error(l('词典中没有与本句读音匹配的词义。', 'The dictionary has no sense matching the reading in this sentence.'))
          options = matched
        }
      }
      if (getChat()?.id !== source.chatId || current !== picked) return
      const { note } = await api('/api/learning/notes', { method: 'POST', body: {
        ...source, revision, options, headword: '', reading: '', meaning: '',
      } })
      if (current === picked) {
        saveButton.textContent = l('已收藏', 'Saved')
        popStatus.textContent = [note.reading, note.meaning].filter(Boolean).join(' · ') || l('已收藏原句', 'Saved original sentence')
      }
    } catch (error) {
      if (current !== picked) return
      popStatus.textContent = error.message
      saveButton.disabled = false
    }
  }

  function drawNotes() {
    const term = search.value.trim().toLowerCase()
    const shown = notes.filter(note => [note.term, note.quote, note.headword, note.reading, note.meaning, note.chatTitle].some(value => value?.toLowerCase().includes(term)))
    list.replaceChildren(...shown.map(note => el('article', { class: 'learning-note' }, [
      el('div', { class: 'learning-note-head' }, [
        el('strong', { text: note.term, lang: isEnglishQuery(note.term) ? 'en' : 'ja' }),
        note.reading ? el('span', { class: 'learning-reading', text: note.reading, lang: isEnglishQuery(note.headword || note.term) ? 'en' : 'ja' }) : null,
        el('small', { text: note.chatTitle }),
      ]),
      el('blockquote', { class: 'learning-quote', text: note.quote, lang: isEnglishQuery(note.quote) ? 'en' : 'ja' }),
      note.meaning ? el('p', { text: note.meaning }) : null,
      el('footer', {}, [
        button(l('跳回原句', 'Go to original'), event => goToNote(note, event.currentTarget), { class: 'btn small primary' }),
        button(l('取消收藏', 'Remove bookmark'), event => removeNote(note, event.currentTarget)),
      ]),
    ])))
    notesStatus.textContent = shown.length ? '' : term ? l('没有匹配的笔记。', 'No matching notes.')
      : l('在对白里划选词语，再点「收藏原句」。', 'Select a word in the story, then save the original.')
  }

  async function loadNotes() {
    const stamp = ++notesVersion
    notesStatus.textContent = l('正在读取笔记…', 'Loading notes…')
    try {
      const result = await api('/api/learning/notes')
      if (stamp !== notesVersion) return
      notes = result.notes
      drawNotes()
    } catch (error) {
      if (stamp === notesVersion) notesStatus.textContent = error.message
    }
  }

  async function goToNote(note, trigger) {
    trigger.disabled = true
    try {
      const found = await jump(note, locateQuote, sourceRevision)
      if (!found) {
        notesStatus.textContent = l('这个原句已修改、删除或在另一条分支。可继续查看收藏的原文。', 'The source changed, was deleted, or is on another branch. Its saved quote is still available.')
        return
      }
      hub.close()
      const { root, range } = found
      mark('learning-source', range)
      jumpHighlight?.root.classList.remove('learning-source')
      const target = { root, note }
      jumpHighlight = target
      root.classList.add('learning-source')
      requestAnimationFrame(() => {
        if (jumpHighlight !== target || !available(root)) return
        const scroller = root.closest('.vn-log-body, #transcript')
        const rect = (locateQuote(root, note) ?? range).getBoundingClientRect()
        if (scroller && rect.height) {
          const offset = rect.top - scroller.getBoundingClientRect().top
          scroller.scrollTo({ top: scroller.scrollTop + offset - (scroller.clientHeight - rect.height) / 2, behavior: 'instant' })
        }
      })
      setTimeout(() => {
        if (jumpHighlight !== target) return
        jumpHighlight = null
        root.classList.remove('learning-source')
        clearMark('learning-source')
      }, 3800)
    } catch (error) {
      notesStatus.textContent = error.message
    } finally {
      trigger.disabled = false
    }
  }

  async function removeNote(note, trigger) {
    trigger.disabled = true
    try {
      await api('/api/learning/notes/' + note.id, { method: 'DELETE' })
      notes = notes.filter(item => item.id !== note.id)
      drawNotes()
    } catch (error) {
      notesStatus.textContent = error.message
      trigger.disabled = false
    }
  }

  const hub = initLearningHub({
    api, el, getChat, lookup, renderEntries, loadNotes,
    onDictionaryCatalog: dictionaryCatalogChanged,
    beforeOpen: () => { closeLookup(); pauseVn() },
    notes: [el('div', { class: 'learning-notes-controls' }, [search]), notesStatus, list],
    onPreferences: value => {
      dictionaries = value.dictionaries
      if (value.ruby) changeRuby(value.ruby)
      subtitles.sync(value.language)
      onLanguageChange()
      scan()
    },
    readRuby: () => ruby,
  })
  const top = button(label, () => hub.open(), { class: 'pill learning-open topbar-action', title: label, hidden: true })
  top.insertAdjacentHTML('afterbegin', '<svg class="topbar-action-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 5.4c-2.4-1.8-4.5-2-7-1v10.7c2.5-1 4.6-.8 7 1 2.4-1.8 4.5-2 7-1V4.4c-2.5-1-4.6-.8-7 1Zm0 0V16" /></svg>')
  document.getElementById('quick-media').before(top)
  const assistant = initLearningAssistant({
    api, stream, el, getChat, input, toast,
    beforeOpen: () => { closeLookup(); pauseVn() },
    getPreferences: hub.getPreferences, pickPassage,
    askTutor: quote => hub.open('tutor', quote),
  })

  function sync() {
    const chatId = getChat()?.id
    top.hidden = !chatId
    if (current && (current.source.chatId !== chatId || !available(current.root))) closeLookup()
    hub.sync()
    subtitles.sync(hub.getPreferences()?.language)
    assistant.sync()
    scan()
  }

  const speechLanguage = () => {
    const setting = hub.getPreferences()?.language.speech
    return setting === 'auto' ? '' : setting === 'follow' ? undefined : setting
  }
  const readingLanguages = () => hub.getPreferences()?.language
  return { openHub: tab => hub.open(tab), scan, sync, vnReady, assistant, subtitles, speechLanguage, readingLanguages, readingPlan, readingControl: hub.readingControl }
}
