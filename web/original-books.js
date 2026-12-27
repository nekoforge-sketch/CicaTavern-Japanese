import { t } from '/i18n.js'

const originalBooksPath = '/api/original-books'
const bookPath = id => originalBooksPath + '/' + encodeURIComponent(id)
const sectionPath = (bookId, sectionId) => bookPath(bookId) + '/sections/' + encodeURIComponent(sectionId)
const originalChatPath = id => '/api/chats/' + encodeURIComponent(id) + '/original'
const PAGE_SIZE = 30
const SEMANTIC_RESULTS = 12
const INDEX_POLL_MS = 1800

async function readOriginal(file) {
  const bytes = await file.arrayBuffer()
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    try {
      return new TextDecoder('gb18030', { fatal: true }).decode(bytes)
    } catch {
      throw new Error(t`无法读取这份文本。请保存为 UTF-8 或 GB18030 后再导入。`)
    }
  }
}

const positionLabel = side => side === 'after' ? t`事件发生后` : t`事件发生前`
const analysisLabel = cached => cached ? t`已复用分析` : t`已完成分析`

function sceneOf(hit, section = null) {
  const scene = hit?.scene
  if (!Number.isSafeInteger(scene?.start) || !Number.isSafeInteger(scene?.end) ||
      scene.start < 0 || scene.end <= scene.start || typeof scene.text !== 'string' ||
      scene.text.length !== scene.end - scene.start || !scene.text.trim()) return null
  if (section) {
    const start = scene.start - section.start
    const end = scene.end - section.start
    if (start < 0 || end > section.text?.length || section.text?.slice(start, end) !== scene.text) return null
  }
  return scene
}

function sceneFocus(section, scene) {
  const phrase = typeof scene?.focus === 'string' ? scene.focus.trim() : ''
  if (phrase.length < 5 || phrase.length > 150 || !scene.text.includes(phrase)) return ''
  const index = section.text.indexOf(phrase)
  return index >= 0 && index === section.text.lastIndexOf(phrase) ? phrase : ''
}

export function initOriginalBooks({ api, el, getChat, onStart, openRelationships }) {
  const button = (text, attrs = {}) => el('button', { type: 'button', class: 'btn small', text, ...attrs })
  const textList = (items, sources) => el('ul', { class: 'original-facts' }, items.map((item, index) => el('li', {}, [
    item, sourceBlock(t`查看原文出处`, sources?.[index]),
  ])))

  function dialogOf(id, title, classes) {
    const dialog = el('dialog', { id, class: 'dialog ' + classes, 'aria-labelledby': id + '-title' })
    const body = el('div', { class: 'original-body', 'aria-busy': 'false' })
    dialog.append(
      button('×', {
        class: 'btn ghost icon dialog-x', 'aria-label': t`关闭`, onclick: () => dialog.close(),
      }),
      el('h2', { id: id + '-title', text: title }),
      body,
    )
    const abort = new AbortController()
    dialog.addEventListener('close', () => {
      abort.abort()
      dialog.remove()
    }, { once: true })
    document.body.append(dialog)
    return { dialog, body, signal: abort.signal }
  }

  function jobRunner(panel, state, render) {
    return async (label, work) => {
      if (state.busy || panel.signal.aborted) return
      state.busy = label
      state.error = ''
      render()
      try {
        await work(panel.signal)
      } catch (error) {
        if (!panel.signal.aborted) state.error = error?.message ?? t`操作失败，请重试。`
      } finally {
        state.busy = ''
        if (!panel.signal.aborted) render()
      }
    }
  }

  function feedback(body, state) {
    body.setAttribute('aria-busy', String(Boolean(state.busy)))
    return [
      el('p', { class: 'hint original-feedback', role: 'status', hidden: !state.busy, text: state.busy }),
      el('p', { class: 'original-error', role: 'alert', hidden: !state.error, text: state.error }),
    ]
  }

  function sourceBlock(title, evidence) {
    if (!evidence) return null
    return el('details', { class: 'original-source' }, [
      el('summary', { text: title }),
      el('pre', { text: evidence }),
    ])
  }

  function knowledgeRows(rows, { personLabel, includePerson = false } = {}) {
    const labels = { heard: t`亲耳听见`, witnessed: t`亲眼见到`, told: t`亲口告知` }
    return el('ul', { class: 'original-graph-list' }, rows.map(row =>
      el('li', { class: 'original-graph-knowledge-row' }, [
        el('div', { class: 'original-graph-meta' }, [
          includePerson ? el('b', { text: personLabel(row.personId) }) : null,
          labels[row.kind] ? el('span', { class: 'hint', text: labels[row.kind] }) : null,
        ]),
        el('p', { text: row.text }),
        sourceBlock(t`查看原文出处`, row.evidence),
        row.witnessEvidence !== row.evidence ? sourceBlock(t`查看人物如何获知`, row.witnessEvidence) : null,
      ])))
  }

  function openOpening({ bookId = '', query = '', onStarted, onUse } = {}) {
    if (document.getElementById('original-opening-dialog')?.open) return
    const panel = dialogOf('original-opening-dialog', t`一句话原作开局`, 'original-library original-opening')
    const state = { books: [], bookId, query, located: null, candidateId: '', side: '', player: { kind: 'custom', name: '' },
      preview: null, characterId: '', busy: '', error: '', confirmed: false, playerEdited: false }
    const run = jobRunner(panel, state, render)
    const endpoint = action => bookPath(state.bookId) + '/opening/' + action
    const post = (action, body, signal) => api(endpoint(action), { method: 'POST', body, signal })
    const selected = () => state.located?.candidates?.find(item => item.id === state.candidateId)
    const availableRoles = () => selected()?.rolesBySide?.[state.side || 'before'] ?? state.located?.roles ?? []
    function updatePlayerForSelection() {
      const roles = availableRoles()
      if (state.playerEdited && (state.player.kind === 'custom' || roles.some(person => person.id === state.player.personId))) return
      const parsed = selected()?.playerBySide?.[state.side || 'before']
      state.player = parsed?.player ?? state.located?.player ?? { kind: 'custom', name: '' }
      state.playerEdited = false
    }
    async function discardPreview() {
      const preview = state.preview
      if (!preview || state.confirmed) return
      await post('cancel', { previewId: preview.previewId })
      if (state.preview === preview) state.preview = null
    }
    panel.dialog.addEventListener('close', () => { void discardPreview().catch(() => {}) }, { once: true })
    const change = work => run(t`正在更新开局选择…`, async () => { await discardPreview(); work() })
    const locate = () => run(t`正在定位开局…`, async signal => {
      await discardPreview()
      state.located = await post('locate', { query: state.query.trim() }, signal)
      state.candidateId = state.located.status === 'matched' || state.located.candidates?.length === 1 ? state.located.candidates[0]?.id ?? '' : ''
      state.side = state.located.side ?? selected()?.side ?? ''
      state.player = state.located.player ?? { kind: 'custom', name: '' }
      state.playerEdited = false
      updatePlayerForSelection()
      state.characterId = ''
    })
    const preview = () => run(t`正在生成当前时点预览…`, async signal => {
      await discardPreview()
      state.preview = await post('preview', { versionId: state.located.versionId, eventId: selected().eventId,
        side: state.side, player: state.player }, signal)
      state.characterId = state.preview.characters?.[0]?.id ?? ''
    })
    const confirm = () => {
      if (onUse) {
        const { previewId, label, player } = state.preview
        onUse({ bookId: state.bookId, previewId, characterId: state.characterId,
          name: state.books.find(book => book.id === state.bookId)?.name ?? '', label, player: player.name, query: state.query })
        state.confirmed = true
        panel.dialog.close()
        return
      }
      return run(t`正在创建故事和对话…`, async signal => {
        const result = await post('confirm', { previewId: state.preview.previewId, characterId: state.characterId || undefined }, signal)
        state.confirmed = true
        panel.dialog.close()
        onStarted?.(result)
        await onStart?.(result)
      })
    }
    const goBuild = candidate => run(t`正在打开关系世界书…`, async () => {
      await discardPreview()
      panel.dialog.close()
      await openRelationships?.({ relationshipBookId: state.bookId, buildRange: candidate?.buildRange,
        review: state.located?.status === 'needs-publish' })
    })
    function render() {
      const busy = Boolean(state.busy)
      const result = state.located
      const candidate = selected()
      const book = el('select', { 'data-opening-book': '', 'aria-label': t`关系世界书`, disabled: busy }, [
        el('option', { value: '', text: t`选择关系世界书` }),
        ...state.books.map(item => el('option', { value: item.id, text: item.name })),
      ])
      book.value = state.bookId
      book.addEventListener('change', () => change(() => {
        state.bookId = book.value; state.located = null; state.candidateId = ''; state.side = ''; state.player = { kind: 'custom', name: '' }
      }))
      const idea = el('textarea', { rows: 3, maxlength: 500, 'data-opening-query': '', disabled: busy,
        'aria-label': t`一句话描述开局`, placeholder: t`例如：我是送信人，在密信送达之前进入故事。` })
      idea.value = state.query
      const locateButton = button(t`查找开局位置`, { class: 'btn primary small', 'data-opening-action': 'locate',
        disabled: busy || !state.bookId || !state.query.trim(), onclick: locate })
      idea.addEventListener('input', () => {
        state.query = idea.value
        locateButton.disabled = busy || !state.bookId || !state.query.trim()
        state.located = null
        state.candidateId = ''
        panel.body.querySelector('[data-opening-result]')?.remove()
        panel.body.querySelector('[data-opening-preview]')?.remove()
      })
      const statusText = { matched: t`找到候选开局，请核对玩家身份与事件前后。`, ambiguous: t`这句话有多个可能的开局，请选择其中一个。`,
        'not-found': t`没有找到可靠匹配。请补充人物名或事件描述，或使用原作事件选择器。`,
        'needs-build': t`相关分段尚未分析，无法据此生成开局。请先构建，再回来查找。`,
        'needs-publish': t`关系世界书尚未发布。请先核对草稿并发布版本，再回来查找。` }
      const choices = (result?.candidates ?? []).map(item => el('div', { class: 'original-opening-candidate' }, [
        button(item.label || item.eventId || item.sectionId, { class: 'original-section-card', 'data-opening-candidate': item.id,
          'aria-pressed': String(item.id === state.candidateId), disabled: busy || !item.available,
          onclick: () => change(() => { state.candidateId = item.id; state.side = item.side ?? result.side ?? ''; updatePlayerForSelection() }) }),
        !item.available ? button(t`去构建相关分段`, { 'data-opening-build': item.id, disabled: busy, onclick: () => goBuild(item) }) : null,
      ]))
      const side = el('select', { 'data-opening-side': '', disabled: busy, 'aria-label': t`开局时点` }, [
        el('option', { value: '', text: t`选择事件前后` }), el('option', { value: 'before', text: t`事件发生前` }), el('option', { value: 'after', text: t`事件发生后` }),
      ])
      side.value = state.side
      side.addEventListener('change', () => change(() => { state.side = side.value; updatePlayerForSelection() }))
      const role = el('select', { 'data-opening-player': '', disabled: busy, 'aria-label': t`玩家身份` }, [
        ...(state.player.kind === 'canon' && !state.player.personId ? [el('option', { value: '', text: t`请选择玩家身份` })] : []),
        el('option', { value: 'custom', text: t`自定义玩家` }), ...availableRoles().map(item => el('option', { value: item.id, text: item.label || item.name })),
      ])
      role.value = state.player.kind === 'canon' ? state.player.personId : 'custom'
      role.addEventListener('change', () => change(() => {
        const person = availableRoles().find(item => item.id === role.value)
        state.player = person ? { kind: 'canon', personId: person.id, name: person.name } : { kind: 'custom', name: '' }
        state.playerEdited = true
      }))
      const name = el('input', { value: state.player.name ?? '', maxlength: 40, disabled: busy, 'data-opening-player-name': '', 'aria-label': t`玩家姓名` })
      name.addEventListener('input', () => {
        state.player.name = name.value.trim()
        state.playerEdited = true
        panel.body.querySelector('[data-opening-preview]')?.remove()
        const previewButton = panel.body.querySelector('[data-opening-action="preview"]')
        if (previewButton) previewButton.disabled = busy || !state.side || !state.player.name
      })
      const visible = state.preview
      const npc = el('select', { disabled: busy, 'data-opening-character': '', 'aria-label': t`对话人物` }, [
        el('option', { value: '', text: t`旁白（不指定对话人物）` }),
        ...(visible?.characters ?? []).map(item => el('option', { value: item.id, text: item.name })),
      ])
      npc.value = state.characterId
      npc.addEventListener('change', () => { state.characterId = npc.value })
      const rows = items => el('ul', { class: 'original-facts' }, (items ?? []).map(item => el('li', { text: typeof item === 'string' ? item : item.text ?? item.summary ?? item.name ?? '' })))
      panel.body.replaceChildren(...[
        ...feedback(panel.body, state),
        el('p', { class: 'hint', text: t`选择关系世界书，用一句话说明你是谁、从哪件事之前或之后进入。定位和预览只读取本地已有资料，不调用外部模型。` }),
        el('label', {}, [el('span', { text: t`关系世界书` }), book]),
        el('label', {}, [el('span', { text: t`一句话描述开局` }), idea]), locateButton,
        !state.books.length && !busy ? el('p', { class: 'hint', text: t`还没有原作。请先导入原作并构建关系世界书。` }) : null,
        button(t`导入或查看原作`, { disabled: busy, onclick: () => { panel.dialog.close(); openLibrary({ relationship: true }) } }),
        result ? el('section', { 'data-opening-result': result.status }, [
          el('p', { role: 'status', text: statusText[result.status] ?? result.status }),
          result.versionId ? el('p', { class: 'hint', text: t`开局固定使用版本：${result.versionId}` }) : null,
          el('div', { class: 'original-choices' }, choices),
          ['needs-build', 'needs-publish'].includes(result.status) ? button(result.status === 'needs-publish' ? t`去审阅并发布` : t`去构建关系世界书`, { disabled: busy, 'data-opening-action': 'build', onclick: () => goBuild(candidate) }) : null,
          candidate?.available ? el('div', { class: 'canon-fields' }, [
            el('label', {}, [el('span', { text: t`开局时点` }), side]), el('label', {}, [el('span', { text: t`玩家身份` }), role]),
            state.player.kind === 'custom' ? el('label', {}, [el('span', { text: t`玩家姓名` }), name]) : null,
          ]) : null,
          candidate?.available && state.player.kind === 'canon' && !state.player.personId ? el('p', { class: 'hint', role: 'status', text: t`同名人物有多个，请明确选择玩家身份。` }) : null,
          candidate?.available ? button(t`预览当前时点`, { 'data-opening-action': 'preview', disabled: busy || !state.side || !state.player.name?.trim() || state.player.kind === 'canon' && !state.player.personId, onclick: preview }) : null,
        ]) : null,
        visible ? el('section', { class: 'original-opening-preview', 'data-opening-preview': visible.previewId }, [
          el('h3', { text: visible.label || t`开局预览` }),
          el('p', { class: 'hint', text: onUse ? t`采用后回到创建向导，继续选择人物卡、世界书和故事设定。` : t`这里只显示该时点的公开信息与玩家已知内容。确认前不会创建故事或对话。` }),
          el('p', { text: visible.overview }),
          el('h4', { text: t`当前公开事实` }), rows(visible.facts),
          el('h4', { text: t`玩家此时已知` }), rows(visible.playerKnowledge),
          el('h4', { text: t`当前可见人物` }), rows((visible.characters ?? []).map(person => [person.name, person.summary].filter(Boolean).join(' · '))),
          el('label', {}, [el('span', { text: t`对话人物` }), npc]),
          button(onUse ? t`采用这个原作起点` : t`确认并开始故事`, { class: 'btn primary small', disabled: busy, 'data-opening-action': 'confirm', onclick: confirm }),
          button(t`取消预览`, { disabled: busy, 'data-opening-action': 'cancel', onclick: () => run(t`正在取消预览…`, discardPreview) }),
        ]) : null,
      ].filter(Boolean))
    }
    panel.dialog.showModal()
    run(t`正在读取关系世界书…`, async signal => { state.books = (await api(originalBooksPath, { signal })).books ?? [] })
  }

  function openLibrary({ progress = null, bookId = '', relationship = false, event = null, versionId = '', onStarted, onAdvance } = {}) {
    if (document.getElementById('original-library-dialog')?.open) return
    const advancing = Boolean(progress)
    const panel = dialogOf('original-library-dialog', advancing ? t`推进原作事件` : relationship ? t`从关系世界书开局` : t`原作开局`, 'original-library')
    const state = {
      books: [], bookId: progress?.bookId ?? bookId, sections: [], sectionTotal: 0, section: null,
      eventId: '', events: null, side: advancing ? 'after' : 'before', character: '',
      preview: null, query: '', page: 0, busy: '', error: '', initialized: false,
      searchMode: advancing ? 'literal' : 'semantic', semanticQuery: '', semanticSections: [], semanticSearched: false, sceneState: '',
      index: null, indexError: '',
      readerMode: 'opening', graph: null, graphPerson: '', graphEvent: null,
      useRelationship: relationship, playerName: '', versionId,
    }
    const run = jobRunner(panel, state, render)
    const post = (path, body, signal) => api(path, { method: 'POST', body, signal })
    const semanticMode = () => state.searchMode !== 'literal'

    const indexPath = () => bookPath(state.bookId) + '/semantic/index'
    let indexTimer
    let indexGeneration = 0

    function stopIndexPolling() {
      clearTimeout(indexTimer)
      indexGeneration += 1
    }

    panel.signal.addEventListener('abort', stopIndexPolling, { once: true })

    function scheduleIndexPoll() {
      clearTimeout(indexTimer)
      if (!panel.signal.aborted && state.index?.state === 'running') {
        indexTimer = setTimeout(readIndex, INDEX_POLL_MS)
      }
    }

    async function readIndex() {
      if (advancing || !state.bookId || panel.signal.aborted) return
      stopIndexPolling()
      const generation = indexGeneration
      try {
        const result = await api(indexPath(), { signal: panel.signal })
        if (generation !== indexGeneration) return
        state.index = result
        state.indexError = ''
        scheduleIndexPoll()
      } catch (error) {
        if (generation !== indexGeneration) return
        state.indexError = error?.message ?? t`操作失败，请重试。`
      }
      paintIndexStatus()
    }

    function resetSemantic() {
      stopIndexPolling()
      state.semanticQuery = ''
      state.semanticSections = []
      state.semanticSearched = false

      state.sceneState = ''
      state.index = null
      state.indexError = ''
    }

    function changeSearchMode(mode, control) {
      if (mode === state.searchMode) return
      const restoreFocus = control === document.activeElement
      state.searchMode = mode
      state.error = ''
      clearSelection()
      render()
      if (restoreFocus) {
        panel.body.querySelector(`.original-search-mode[data-mode="${mode}"]`)?.focus({ preventScroll: true })
      }
    }

    function changeIndex(action) {
      if (action === 'refresh') {
        state.indexError = ''
        state.index = null
        paintIndexStatus()
        return readIndex()
      }
      return run(action === 'stop' ? t`正在暂停索引…` : t`正在启动索引…`, async signal => {
        stopIndexPolling()
        try {
          state.index = await post(indexPath(), { action }, signal)
          state.indexError = ''
        } finally {
          scheduleIndexPoll()
        }
      })
    }

    async function loadSections(signal, page = 0) {
      const query = new URLSearchParams({ q: state.query.trim(), offset: String(page * PAGE_SIZE), limit: String(PAGE_SIZE) })
      const result = await api(bookPath(state.bookId) + '/sections?' + query, { signal })
      state.sections = Array.isArray(result?.sections) ? result.sections : []
      state.sectionTotal = Number.isFinite(result?.total) ? result.total : state.sections.length
      state.page = page
    }

    async function searchSemantic(signal) {
      const q = state.semanticQuery.trim()
      try {
        const result = await post(bookPath(state.bookId) + '/semantic/locate', { q, limit: SEMANTIC_RESULTS }, signal)
        state.semanticSections = Array.isArray(result?.sections) ? result.sections : []
        state.semanticSearched = true
        state.sceneState = result?.sceneState ?? ''
      } catch (error) {
        void readIndex()
        throw error
      }
    }

    async function loadBooks(signal) {
      const result = await api(originalBooksPath, { signal })
      const books = Array.isArray(result) ? result : (result?.books ?? [])
      state.books = advancing ? books.filter(book => book.id === progress.bookId) : books
      if (!state.books.some(book => book.id === state.bookId)) state.bookId = state.books[0]?.id ?? ''
      if (state.bookId) await loadSections(signal)
      state.initialized = true
      if (advancing && state.bookId && progress.sectionId) await readSection(progress.sectionId, signal)
      if (event?.sectionId && state.bookId === bookId && !state.section) {
        await readSection(event.sectionId, signal)
        state.graphEvent = event
        state.eventId = event.id
      }
      void readIndex()
    }

    function clearSelection() {
      state.section = null
      state.events = null
      state.eventId = ''
      state.preview = null
      state.character = ''
      state.readerMode = 'opening'
      state.graph = null
      state.graphPerson = ''
      state.graphEvent = null
    }

    const pickBook = id => run(t`正在读取原作…`, async signal => {
      resetSemantic()
      state.bookId = id
      state.versionId = ''
      state.query = ''
      state.sections = []
      state.sectionTotal = 0
      state.page = 0
      clearSelection()
      if (id) await loadSections(signal)
      void readIndex()
    })

    const importBook = file => run(t`正在导入全本…`, async signal => {
      const text = await readOriginal(file)
      const result = await post(originalBooksPath, { name: file.name.replace(/\.(?:txt|md|markdown)$/i, ''), text }, signal)
      state.bookId = (result.book ?? result).id
      state.query = ''
      resetSemantic()
      clearSelection()
      await loadBooks(signal)
    })

    async function readSection(id, signal) {
      clearSelection()
      state.section = await api(sectionPath(state.bookId, id), { signal })
    }

    const chosenHit = () => semanticMode() ? state.semanticSections.find(section => section.id === state.section?.id) : null

    async function selectSection(id) {
      await run(t`正在读取原文…`, signal => readSection(id, signal))
      if (state.section?.id === id && !state.busy) {
        const excerpt = panel.body.querySelector('.original-scene-hit')
        excerpt?.focus({ preventScroll: true })
        excerpt?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }

    const graphPath = () => sectionPath(state.bookId, state.section.id) + '/graph'
    const readGraph = () => run(t`正在读取本段图谱…`, async signal => {
      state.graph = await api(graphPath(), { signal })
    })
    const analyzeGraph = () => run(t`正在分析本段图谱…`, async signal => {
      state.graph = await post(graphPath(), {}, signal)
      state.graphPerson = ''
    })

    async function changeReaderMode(mode) {
      if (state.readerMode === mode) return
      state.readerMode = mode
      state.error = ''
      if (mode === 'graph' && !state.graph) await readGraph()
      else render()
      panel.body.querySelector(mode === 'graph' ? '.original-graph-open' : '.original-opening-open')?.focus({ preventScroll: true })
    }

    function chooseGraphEvent(event) {
      state.graphEvent = event
      state.eventId = event.id
      state.useRelationship = true
      state.preview = null
      changeReaderMode('opening')
      panel.body.querySelector('.original-event-card[aria-pressed="true"]')?.focus({ preventScroll: true })
    }

    function eventFocus() {
      if (semanticMode()) return sceneFocus(state.section, sceneOf(chosenHit(), state.section))
      const query = state.query.trim()
      return query.length >= 4 && state.section.text?.includes(query) && !state.section.title?.includes(query) ? query : ''
    }

    const analyze = () => run(t`正在提取本段事件…`, async signal => {
      const focus = eventFocus()
      state.events = await post(sectionPath(state.bookId, state.section.id) + '/events', focus ? { focus } : {}, signal)
      state.eventId = state.events.events?.some(event => event.id === progress?.eventId)
        ? progress.eventId : (state.events.events?.[0]?.id ?? '')
      state.preview = null
    })

    const preview = () => run(t`正在准备当时的局势和人物…`, async signal => {
      const result = await post(sectionPath(state.bookId, state.section.id) + '/snapshot', {
        eventId: state.eventId, side: state.side, relationship: relationshipSelected(), ...(state.versionId ? { versionId: state.versionId } : {}),
      }, signal)
      state.preview = result
      if (relationshipSelected() && result.snapshot?.versionId) state.versionId = result.snapshot.versionId
      const choices = result.snapshot?.characters ?? []
      const identity = person => result.snapshot?.versionId ? person?.id : person?.name
      state.character = choices.some(person => identity(person) === state.character)
        ? state.character : (identity(choices[0]) ?? '')
    })

    const start = () => run(advancing ? t`正在推进事件…` : t`正在创建故事和对话…`, async signal => {
      const choice = { sectionId: state.section.id, eventId: state.eventId, side: state.side }
      if (advancing) {
        await onAdvance(choice, signal)
        panel.dialog.close()
        return
      }
      const ids = await post(bookPath(state.bookId) + '/start', {
        ...choice, character: state.character, relationship: relationshipSelected(), playerName: state.playerName,
        ...(state.versionId ? { versionId: state.versionId } : {}),
      }, signal)
      if (panel.signal.aborted) return
      await onStarted?.()
      await onStart(ids)
      if (!panel.signal.aborted) panel.dialog.close()
    })

    const relationshipSelected = () => Boolean(!advancing && state.useRelationship && state.graphEvent?.id === state.eventId)

    function snapshotPanel() {
      const snapshot = state.preview?.snapshot
      if (!snapshot) return null
      const chars = snapshot.characters ?? []
      const identity = person => snapshot.versionId ? person.id : person.name
      const label = (person, index) => chars.filter(row => row.name === person.name).length > 1 ? t`${person.name}（人物 ${index + 1}）` : person.name
      const facts = snapshot.facts ?? []
      return el('section', { class: 'original-preview', 'aria-label': t`开局预览`, 'data-cached': String(Boolean(state.preview.cached)) }, [
        el('div', { class: 'original-preview-title' }, [
          el('h3', { text: t`开局预览` }),
          el('span', { class: 'hint', text: analysisLabel(state.preview.cached) }),
        ]),
        snapshot.overview ? el('p', { class: 'original-context-text', text: snapshot.overview }) : null,
        sourceBlock(t`查看原文出处`, snapshot.sources?.overview),
        facts.length ? el('details', { class: 'original-source', open: true }, [
          el('summary', { text: t`公开信息` }), textList(facts, snapshot.sources?.facts),
        ]) : null,
        relationshipSelected() ? el('label', {}, [
          t`你扮演谁`,
          el('input', {
            class: 'original-player-name', type: 'text', value: state.playerName, maxlength: 40,
            placeholder: t`例如：来送信的旅人`, disabled: Boolean(state.busy),
            oninput: event => { state.playerName = event.target.value },
          }),
        ]) : null,
        !advancing ? el('label', {}, [
          t`和谁对话`,
          el('select', {
            class: 'original-character-select', disabled: Boolean(state.busy),
            onchange: event => { state.character = event.target.value; render() },
          }, [
            el('option', { value: '', text: t`旁白（只使用公开信息）`, selected: !state.character }),
            ...chars.map((person, index) => el('option', { value: identity(person), text: label(person, index), selected: identity(person) === state.character })),
          ]),
        ]) : null,
        chars.length ? el('div', { class: 'original-cast' }, chars.map((person, index) =>
          el('details', { class: 'original-person', open: identity(person) === state.character }, [
            el('summary', { text: label(person, index) }),
            person.summary ? el('p', { class: 'original-context-text', text: person.summary }) : null,
            sourceBlock(t`查看原文出处`, person.sources?.summary),
            person.knowledge?.length
              ? textList(person.knowledge, person.sources?.knowledge)
              : !person.graphKnowledge?.length ? el('p', { class: 'hint', text: t`这份资料里暂无此人的已知情报。` }) : null,
            state.character === identity(person) && person.graphKnowledge?.length
              ? el('section', { class: 'original-preview-graph-knowledge', 'data-person': person.name }, [
                el('h4', { text: t`原作图谱中的已知情报` }), knowledgeRows(person.graphKnowledge),
              ]) : null,
          ]))) : null,
        el('div', { class: 'original-actions' }, button(advancing ? t`确认推进至此事件` : t`从这里开局`, {
          class: 'btn primary original-start', disabled: Boolean(state.busy), onclick: start,
        })),
      ])
    }

    function eventPanel() {
      if (!state.events && !state.graphEvent) return null
      const events = state.events?.events ?? []
      const graphEvent = state.graphEvent
      const shown = graphEvent && !events.some(event => event.id === graphEvent.id) ? [graphEvent, ...events] : events
      if (!shown.length) return el('p', { class: 'hint', text: t`本段未找到可用事件。可以选择附近的原文再试。` })
      const chosen = shown.find(event => event.id === state.eventId)
      const cached = chosen?.id === graphEvent?.id ? true : Boolean(state.events?.cached)
      return el('div', { class: 'original-events' }, [
        el('div', { class: 'original-preview-title' }, [
          el('h3', { text: t`选择事件` }),
          el('span', { class: 'hint', 'data-cached': String(cached), text: analysisLabel(cached) }),
        ]),
        el('div', { class: 'original-choices original-event-list' }, shown.map(event => button(event.title, {
          class: 'original-event-card',
          'data-event-id': event.id,
          'aria-pressed': String(event.id === state.eventId),
          disabled: Boolean(state.busy),
          onclick: () => { state.eventId = event.id; state.preview = null; render() },
        }))),
        chosen?.boundary === 'passage' ? el('p', { class: 'hint', text: t`按引文所在段落定位，可在出处中核对。` }) : null,
        sourceBlock(t`查看事件出处（可能剧透）`, chosen?.evidence),
        !advancing && !relationship && chosen && graphEvent?.id === chosen.id ? el('label', {}, [
          el('input', {
            type: 'checkbox', checked: state.useRelationship, disabled: Boolean(state.busy),
            onchange: event => { state.useRelationship = event.target.checked; state.preview = null; render() },
          }),
          t`按关系世界书推进`,
        ]) : null,
        el('div', { class: 'original-actions original-preview-controls' }, [
          el('label', {}, [
            t`从何时开始`,
            el('select', {
              class: 'original-side-select', disabled: Boolean(state.busy),
              onchange: event => { state.side = event.target.value; state.preview = null; render() },
            }, ['before', 'after'].map(side => el('option', { value: side, selected: side === state.side, text: positionLabel(side) }))),
          ]),
          button(t`预览开局状态`, {
            class: 'btn small original-preview-button',
            disabled: !chosen || (relationship && !relationshipSelected()) || Boolean(state.busy), onclick: preview,
          }),
        ]),
        snapshotPanel(),
      ])
    }

    function sectionList() {
      const semantic = semanticMode()
      const browsing = !semantic || (!state.semanticSearched && !state.query.trim())
      const lastPage = browsing ? Math.max(0, Math.ceil(state.sectionTotal / PAGE_SIZE) - 1) : 0
      const shown = browsing ? state.sections : state.semanticSections
      const goToPage = page => run(t`正在查找原文…`, signal => loadSections(signal, page))
      const unavailable = state.sceneState === 'unavailable'
      return [
        semantic && state.semanticSearched && shown.length && (unavailable || !shown.some(section => sceneOf(section)))
          ? el('p', { class: 'hint original-precise-note', 'data-scene-state': unavailable ? 'unavailable' : 'unmatched',
            text: unavailable ? t`模型精确定位暂不可用，已显示相关段落。` : t`找到相关段落，暂未定位到具体场景。`,
          }) : null,
        el('div', { class: 'original-choices original-section-list' + (semantic ? ' original-semantic-results' : '') }, shown.map(section => {
          const scene = semantic ? sceneOf(section) : null
          const excerpt = scene?.text ?? section.excerpt
          return el('button', {
            type: 'button', class: 'original-section-card', 'data-section-id': section.id,
            'data-scene-start': scene?.start, 'data-scene-end': scene?.end,
            'aria-pressed': String(section.id === state.section?.id), disabled: Boolean(state.busy),
            onclick: () => selectSection(section.id),
          }, [
            el('b', { text: section.title }),
            excerpt ? el('span', { class: 'original-excerpt', text: excerpt }) : null,
          ])
        })),
        !shown.length && !state.busy && (!semantic || state.semanticSearched)
          ? el('p', { class: 'hint', text: t`没有匹配的原文段落。` }) : null,
        lastPage ? el('div', { class: 'original-actions original-page-nav' }, [
          button(t`上一页`, {
            disabled: state.page === 0 || Boolean(state.busy),
            onclick: () => goToPage(state.page - 1),
          }),
          el('span', { class: 'hint', text: t`第 ${state.page + 1} / ${lastPage + 1} 页` }),
          button(t`下一页`, {
            disabled: state.page === lastPage || Boolean(state.busy),
            onclick: () => goToPage(state.page + 1),
          }),
        ]) : null,
      ]
    }

    function indexState() {
      return state.indexError ? 'unavailable' : state.index?.state ?? 'loading'
    }

    function canSearch() {
      return !state.busy && (!semanticMode() || indexState() === 'ready')
    }

    function indexContents() {
      const status = indexState()
      const action = (text, name, disabled = false) => button(text, {
        class: 'btn small original-index-action', 'data-action': name,
        disabled: disabled || Boolean(state.busy), onclick: () => changeIndex(name),
      })
      const details = (text, control = null) => el('div', { class: 'original-index-details' }, [
        el('p', { class: 'hint', role: 'status', text }), control,
      ])
      const error = message => el('p', { class: 'original-error', role: 'alert', text: message })
      if (status === 'unavailable') return [
        error(state.indexError), action(t`重读索引状态`, 'refresh'),
      ]
      if (status === 'loading') return [details(t`正在读取索引状态…`, action(t`建立向量索引`, 'start', true))]
      if (status === 'ready') return [details(t`索引已就绪`, action(t`建立向量索引`, 'start', true))]
      if (status === 'idle') return [
        details(t`使用本地向量模型处理本书，索引可重复使用。`, action(t`建立向量索引`, 'start')),
      ]
      const { completed, total } = state.index
      if (status === 'error') {
        return [
          error(state.index.error || t`索引建立失败。`),
          details(total ? t`已完成 ${completed} / ${total} 个片段` : '', action(t`重试`, 'start')),
        ]
      }
      const building = status === 'running'
      const label = building ? t`正在建立索引` : t`索引已暂停`
      return [
        details(total ? t`${label} · ${completed} / ${total} 个片段` : label,
          building ? action(t`暂停索引`, 'stop') : action(t`继续索引`, 'start')),
      ]
    }

    function indexPanelContents() {
      const { completed = 0, total = 0 } = state.index ?? {}
      const status = indexState()
      return [...indexContents(), el('progress', {
        max: total || 1,
        value: status === 'ready' ? total || 1 : status === 'running' && !total ? undefined : completed,
        'aria-label': t`索引进度`,
      })]
    }

    function paintIndexStatus() {
      const region = panel.body.querySelector('.original-index-status')
      if (!region) return
      const activeAction = region.contains(document.activeElement) ? document.activeElement.dataset.action : ''
      region.dataset.state = indexState()
      region.replaceChildren(...indexPanelContents())
      if (activeAction) region.querySelector(`[data-action="${activeAction}"]`)?.focus({ preventScroll: true })
      const form = panel.body.querySelector('.original-search-form')
      form.querySelector('.original-query').disabled = !canSearch()
      form.querySelector('.original-search').disabled = !canSearch() || (semanticMode() && !state.semanticQuery.trim())
    }

    function searchPanel() {
      const semantic = semanticMode()

      const modes = [['semantic', t`按意思找`], ['literal', t`原句搜索`]]
      return [
        !advancing ? el('div', {
          class: 'original-index-status', 'data-state': indexState(),
        }, indexPanelContents()) : null,
        !advancing ? el('div', { class: 'original-search-modes', role: 'group', 'aria-label': t`搜索方式` },
          modes.map(([mode, label]) => button(label, {
            class: 'original-search-mode', 'data-mode': mode, 'aria-pressed': String(state.searchMode === mode),
            disabled: Boolean(state.busy), onclick: event => changeSearchMode(mode, event.currentTarget),
          }))) : null,
        semantic ? el('p', {
          class: 'hint original-precise-note', id: 'original-precise-info',
          text: t`搜索时会把候选原文片段发给当前模型。`,
        }) : null,
        el('form', {
          class: 'original-actions original-search-form',
          onsubmit: event => {
            event.preventDefault()
            if (!canSearch()) return
            const query = event.currentTarget.querySelector('.original-query').value
            if (semantic) {
              if (!query.trim()) return
              state.semanticQuery = query
              state.semanticSections = []
              state.semanticSearched = false
            } else state.query = query
            clearSelection()
            return semantic ? run(t`正在定位对应场景…`, searchSemantic) : run(t`正在查找原文…`, loadSections)
          },
        }, [
          el('input', {
            class: 'original-query', type: 'search', maxlength: 180,
            value: semantic ? state.semanticQuery : state.query, disabled: !canSearch(),
            'aria-label': semantic ? t`按意思找` : t`搜索原文`,
            'aria-describedby': semantic ? 'original-precise-info' : undefined,
            placeholder: semantic ? t`用自己的话描述事件` : t`搜人名、地点或原文`,
            oninput: semantic ? event => {
              state.semanticQuery = event.target.value
              event.currentTarget.form.querySelector('.original-search').disabled = !canSearch() || !state.semanticQuery.trim()
            } : undefined,
          }),
          el('button', {
            type: 'submit', class: 'btn small original-search', text: t`搜索`,
            disabled: !canSearch() || (semantic && !state.semanticQuery.trim()),
          }),
        ]),
      ]
    }

    function browserPanel() {
      const busy = Boolean(state.busy)
      const file = el('input', {
        id: 'original-file', type: 'file', accept: '.txt,.md,.markdown,text/plain,text/markdown',
        hidden: true, disabled: busy,
        onchange: event => {
          const pick = event.target.files[0]
          if (pick) importBook(pick)
        },
      })
      return el('div', { class: 'original-browser' }, [
        !advancing ? el('div', { class: 'original-actions original-library-upload' }, [
          file,
          button(t`导入全本 TXT 或 Markdown`, { disabled: busy, onclick: () => file.click() }),
        ]) : null,
        state.books.length ? el('label', {}, [
          t`选择原作`,
          el('select', {
            class: 'original-book-select', disabled: busy || advancing,
            onchange: event => pickBook(event.target.value),
          }, state.books.map(book => el('option', {
            value: book.id, selected: book.id === state.bookId,
            text: t`${book.name} · ${book.sectionCount ?? 0} 段`,
          }))),
        ]) : null,
        ...(state.bookId ? [...searchPanel(), ...sectionList()] : []),
      ])
    }

    function graphSection(title, list) {
      return el('section', { class: 'original-graph-section' }, [el('h4', { text: title }), list])
    }

    function graphPanel() {
      const result = state.graph
      const busy = Boolean(state.busy)
      const ready = Boolean(result?.ready)
      const coverage = result?.coverage
      const status = coverage ? el('p', {
        class: 'hint original-graph-coverage',
        text: t`全书已分析 ${coverage.analyzed} / ${coverage.total} 段`,
      }) : null
      const contents = [status]
      if (!result && !busy) {
        contents.push(button(t`重试`, { class: 'btn small original-graph-reload', onclick: readGraph }))
      } else if (result && !ready) {
        contents.push(
          el('p', { class: 'hint', text: t`分析会将本段原文发送给当前模型。` }),
          button(t`分析本段`, { class: 'btn small original-graph-analyze', disabled: busy, onclick: analyzeGraph }),
        )
      }
      if (ready && result.graph) {
        const graph = result.graph
        const person = state.graphPerson
        const names = new Map(graph.people.map(row => [row.id, row.name]))
        const name = id => names.get(id) ?? ''
        const eventIndex = new Map(graph.events.map(row => [row.id, row]))
        const events = graph.events.filter(row => !person || row.people.includes(person))
        const relations = graph.relations.filter(row => !person || row.from === person || row.to === person)
        const knowledge = graph.knowledge.filter(row => !person || row.personId === person)
        const causes = graph.causes.filter(row => !person || [row.from, row.to]
          .some(id => eventIndex.get(id)?.people.includes(person)))
        if (graph.people.length) {
          contents.push(el('label', { class: 'original-graph-filter' }, [
            t`按人物查看`,
            el('select', { class: 'original-graph-person-select', disabled: busy, onchange: event => {
              state.graphPerson = event.target.value
              render()
              panel.body.querySelector('.original-graph-person-select')?.focus({ preventScroll: true })
            } }, [
              el('option', { value: '', text: t`所有人物`, selected: !person }),
              ...graph.people.map(row => el('option', { value: row.id, text: row.name, selected: row.id === person })),
            ]),
          ]))
        }
        if (events.length) {
          contents.push(graphSection(t`事件顺序`, el('ol', { class: 'original-graph-list original-graph-timeline' },
            events.map(event => el('li', { class: 'original-graph-event', 'data-event-id': event.id }, [
              el('div', { class: 'original-graph-meta' }, [
                el('b', { text: event.title }),
                button(t`选为开局事件`, {
                  class: 'btn small original-graph-choose',
                  disabled: busy, onclick: () => chooseGraphEvent(event),
                }),
              ]),
              event.people.length ? el('p', { class: 'hint', text: event.people.map(name).filter(Boolean).join(' · ') }) : null,
              sourceBlock(t`查看原文出处`, event.evidence),
            ])))))
        }
        if (causes.length) {
          contents.push(graphSection(t`事件因果`, el('ul', { class: 'original-graph-list' },
            causes.map(row => el('li', { class: 'original-graph-cause' }, [
              el('b', { text: t`${eventIndex.get(row.from)?.title ?? ''} 导致 ${eventIndex.get(row.to)?.title ?? ''}` }),
              el('p', { text: row.text }),
              sourceBlock(t`查看原文出处`, row.evidence),
            ])))))
        }
        if (relations.length) {
          contents.push(graphSection(t`人物关系`, el('ul', { class: 'original-graph-list' },
            relations.map(row => el('li', { class: 'original-graph-relation' }, [
              el('b', { text: `${name(row.from)} → ${name(row.to)}` }),
              el('p', { text: row.text }),
              sourceBlock(t`查看原文出处`, row.evidence),
            ])))))
        }
        if (knowledge.length) {
          contents.push(graphSection(t`人物所知`, knowledgeRows(knowledge, { personLabel: name, includePerson: !person })))
        }
        if (!events.length && !relations.length && !knowledge.length && !causes.length) {
          contents.push(el('p', { class: 'hint', text: t`没有可显示的原文记录。` }))
        }
      }
      return el('div', { class: 'original-graph', 'data-graph-ready': String(ready) }, contents)
    }

    function sourceWithScene(scene) {
      const start = scene.start - state.section.start
      const end = scene.end - state.section.start
      const text = state.section.text
      const marker = el('mark', { class: 'original-scene-marker', text: scene.text })
      return el('details', {
        class: 'original-source original-scene-context',
        ontoggle: event => {
          if (event.currentTarget.open) marker.scrollIntoView({ block: 'center', inline: 'nearest' })
        },
      }, [
        el('summary', { text: t`查看本段原文（可能剧透）` }),
        el('pre', {}, [text.slice(0, start), marker, text.slice(end)]),
      ])
    }

    function readerPanel(hit, busy) {
      const scene = sceneOf(hit, state.section)
      return el('div', { class: 'original-reader' }, [
        el('h3', { class: 'original-section-title', text: state.section.title }),
        !advancing ? el('div', { class: 'original-search-modes original-reader-modes', role: 'group', 'aria-label': t`段落视图` }, [
          button(t`选事件开局`, {
            class: 'original-search-mode original-opening-open', 'aria-pressed': String(state.readerMode === 'opening'),
            disabled: busy, onclick: () => changeReaderMode('opening'),
          }),
          button(t`本段图谱（含剧透）`, {
            class: 'original-search-mode original-graph-open', 'aria-pressed': String(state.readerMode === 'graph'),
            disabled: busy, onclick: () => changeReaderMode('graph'),
          }),
        ]) : null,
        ...(state.readerMode === 'graph' ? [graphPanel()] : [
          scene ? el('section', { class: 'original-scene-hit', tabindex: -1, 'aria-labelledby': 'original-scene-title',
            'data-scene-start': scene.start, 'data-scene-end': scene.end,
          }, [
            el('h4', { id: 'original-scene-title', text: t`定位到的原文（可能剧透）` }),
            el('p', { class: 'original-scene-excerpt', text: scene.text }),
          ]) : sourceBlock(t`查看命中的原文片段（可能剧透）`, hit?.excerpt),
          scene ? sourceWithScene(scene) : sourceBlock(t`查看本段原文（可能剧透）`, state.section.text),
          relationship && !state.graphEvent
            ? el('p', { class: 'hint', text: t`在「本段图谱」里分析并选择一幕，就能用关系世界书开局。` }) : null,
          !relationship && !state.events && !semanticMode()
            ? el('p', { class: 'hint', text: t`可以用原文里的一句话搜索，让事件提取聚焦到这一段。` }) : null,
          !relationship && !state.events ? button(sceneFocus(state.section, scene) ? t`从这幕提取事件` : t`提取本段事件`, {
            class: 'btn small original-analyze', disabled: busy, onclick: analyze,
          }) : null,
          eventPanel(),
        ]),
      ])
    }

    function render() {
      const busy = Boolean(state.busy)
      panel.body.replaceChildren(...[
        ...feedback(panel.body, state),
        !state.initialized && !busy ? button(t`重试`, { onclick: () => run(t`正在读取原作…`, loadBooks) }) : null,
        state.initialized ? el('div', { class: 'original-reader-grid' }, [
          browserPanel(),
          state.section ? readerPanel(chosenHit(), busy) : null,
        ]) : null,
      ].filter(Boolean))
    }

    panel.dialog.showModal()
    run(t`正在读取原作…`, loadBooks)
  }

  function openProgress() {
    const chat = getChat()
    if (!chat?.id || document.getElementById('original-progress-dialog')?.open) return
    const panel = dialogOf('original-progress-dialog', t`原作进度`, 'original-progress')
    const state = { status: null, note: '', shareCharacterId: '', changeOpen: false, busy: '', error: '' }
    const run = jobRunner(panel, state, render)
    const route = originalChatPath(chat.id)
    let followTimer
    panel.signal.addEventListener('abort', () => clearTimeout(followTimer), { once: true })
    const load = async signal => { state.status = await api(route, { signal }) }
    function pollFollow() {
      clearTimeout(followTimer)
      if (panel.signal.aborted || state.status?.follow?.status !== 'building') return
      followTimer = setTimeout(async () => {
        if (state.busy) return pollFollow()
        const previous = state.status
        try {
          const latest = await api(route, { signal: panel.signal })
          if (panel.signal.aborted || state.busy || state.status !== previous || JSON.stringify(latest) === JSON.stringify(previous)) return pollFollow()
          const editing = panel.body.querySelector('.original-canon-change-note')
          const selection = editing === document.activeElement ? [editing.selectionStart, editing.selectionEnd] : null
          state.status = latest
          render()
          if (selection) {
            const input = panel.body.querySelector('.original-canon-change-note')
            input?.focus({ preventScroll: true })
            input?.setSelectionRange(...selection)
          }
        } catch { pollFollow() }
      }, 1500)
    }
    async function update(choice, signal) {
      state.status = await api(route, {
        method: 'POST', signal, body: { ...choice, nodeId: state.status.nodeId ?? chat.path?.at(-1)?.id },
      })
      if (!panel.signal.aborted) render()
    }

    const writeNote = (action, input) => run(t`正在记录本局变化…`, async signal => {
      await update({ action, note: input.value.trim() }, signal)
      state.note = ''
    })

    function relationshipNavigation(relationship, busy) {
      if (relationship.versionId) return canonNavigation(relationship, busy)
      const advance = action => run(t`正在推进事件…`, signal => update({ action }, signal))
      const report = relationship.pendingReport
      const next = relationship.next?.status
      return el('section', { class: 'original-notes', 'data-relationship-progress': next ?? 'end' }, [
        report ? el('div', { class: 'original-context-text', 'data-original-report': report.outcome }, [
          el('p', { text: t`正文中的进展建议：${report.evidence}` }),
          report.change ? button(t`采用这次变化`, {
            class: 'btn small original-change-suggested', disabled: busy,
            onclick: () => run(t`正在记录本局变化…`, signal => update({ action: 'change', note: report.change }, signal)),
          }) : null,
        ]) : null,
        next === 'blocked' ? el('p', { class: 'hint', text: t`下一幕的前置事件未成立，本局可继续自由发展。` }) : null,
        next === 'gap' ? el('p', { class: 'hint', text: t`下一幕之前还有未分析的原文。` }) : null,
        next === 'diverged' ? el('p', { class: 'hint', text: t`本局已改变原作，后续按本局经历继续。` }) : null,
        !next && !relationship.canComplete ? el('p', { class: 'hint', text: t`已到这份关系世界书的已分析范围末尾。` }) : null,
        el('div', { class: 'original-actions' }, [
          relationship.canComplete ? button(t`确认本事件已发生`, {
            class: 'btn small primary original-advance-current', disabled: busy, onclick: () => advance('complete'),
          }) : null,
          next === 'available' ? button(t`开始下一事件`, {
            class: 'btn small primary original-next-event', disabled: busy, onclick: () => advance('next'),
          }) : null,
        ].filter(Boolean)),
      ].filter(Boolean))
    }

    function canonNavigation(relationship, busy) {
      const events = relationship.events ?? []
      const available = events.filter(event => event.status === 'available')
      const blocked = events.filter(event => ['blocked', 'gap', 'review'].includes(event.status))
      const proposals = relationship.pendingReports ?? []
      const pageOf = (rows, key) => {
        const last = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1)
        const page = state[key] = Math.min(state[key] ?? 0, last)
        return { rows: rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE), nav: last ? el('div', { class: 'original-actions' }, [
          button(t`上一页`, { disabled: busy || page === 0, onclick: () => { state[key]--; render() } }),
          el('span', { class: 'hint', text: t`第 ${page + 1} / ${last + 1} 页` }),
          button(t`下一页`, { disabled: busy || page === last, onclick: () => { state[key]++; render() } }),
        ]) : null }
      }
      const availablePage = pageOf(available, 'availablePage')
      const blockedPage = pageOf(blocked, 'blockedPage')
      const action = choice => run(t`正在更新本局结果…`, signal => update(choice, signal))
      const eventLabel = event => t`第 ${Number(event.index ?? events.findIndex(row => row.id === event.id)) + 1} 个事件`
      const character = el('select', { class: 'original-canon-character', disabled: busy, 'aria-label': t`当前对话人物` }, [
        el('option', { value: '', text: t`选择当前对话人物` }),
        ...(relationship.people ?? []).map(person => el('option', { value: person.id, text: person.name })),
      ])
      character.value = relationship.characterId ?? ''
      character.addEventListener('change', () => {
        if (!character.value) return
        state.shareCharacterId = ''
        action({ action: 'character', personId: character.value })
      })
      const currentCharacterId = (relationship.people ?? []).some(person => person.id === relationship.characterId) ? relationship.characterId : ''
      const share = currentCharacterId ? el('label', { class: 'row' }, [
        el('input', { type: 'checkbox', disabled: busy, checked: state.shareCharacterId === currentCharacterId,
          onchange: event => { state.shareCharacterId = event.target.checked ? currentCharacterId : '' } }),
        el('span', { text: t`当前对话人物知道这项变化` }),
      ]) : null
      const change = el('textarea', { rows: 2, maxlength: 500, disabled: busy, class: 'original-canon-change-note',
        'aria-label': t`当前事件的实际变化`, oninput: event => {
          state.note = event.target.value
          const submit = panel.body.querySelector('[data-canon-runtime-change]')
          if (submit) submit.disabled = busy || !state.note.trim()
        } })
      change.value = state.note
      return el('section', { class: 'original-canon-runtime', 'data-canon-runtime': relationship.versionId }, [
        el('p', { class: 'hint', text: t`本局起始图谱版本：${relationship.versionId}` }),
        followPanel(busy, action),
        (relationship.people ?? []).length ? el('label', {}, [el('span', { text: t`当前对话人物` }), character]) : null,
        (relationship.facts ?? []).length ? el('details', { class: 'original-notes', open: true }, [
          el('summary', { text: t`本局已确认的公开事实` }),
          el('ul', {}, relationship.facts.map(fact => el('li', { text: fact.value === false ? t`不成立：${fact.text}` : fact.text }))),
        ]) : null,
        (relationship.knowledge ?? []).length ? el('details', { class: 'original-notes', open: true }, [
          el('summary', { text: t`当前人物已经知道` }),
          el('ul', {}, relationship.knowledge.map(row => el('li', {}, [
            el('span', { text: row.value === false ? t`不成立：${row.text}` : row.text }),
            el('small', { class: 'hint', text: t`${row.personName || state.status.character} · ${knowledgeKind(row.kind)} · 获知位置 ${row.learnedAt ?? '—'}` }),
          ]))),
        ]) : el('p', { class: 'hint', text: t`当前人物尚无已确认的本局情报。` }),
        proposals.length ? el('section', { class: 'original-notes original-canon-proposals' }, [
          el('h4', { text: t`正文中待确认的结果` }),
          ...proposals.map(proposal => el('article', { class: 'canon-condition-group', 'data-canon-proposal': proposal.id }, [
            el('strong', { text: proposal.outcome === 'completed' ? t`建议确认事件已发生` : t`建议记录不同结果` }),
            el('p', { text: proposal.evidence }),
            proposal.reason ? el('p', { class: 'hint', text: proposal.reason }) : null,
            proposal.participants?.length ? el('p', { class: 'hint', text: t`涉及人物：${proposal.participants.map(person => person.name).join(t`、`)}` }) : null,
            el('div', { class: 'original-actions' }, [
              button(t`确认此结果`, { disabled: busy, 'data-proposal-confirm': proposal.id, onclick: () => action({ action: 'confirm', proposalId: proposal.id }) }),
              button(t`不采用`, { class: 'btn small ghost', disabled: busy, 'data-proposal-reject': proposal.id, onclick: () => action({ action: 'reject', proposalId: proposal.id }) }),
            ]),
          ])),
        ]) : null,
        relationship.canComplete ? el('div', { class: 'original-actions' }, [
          button(t`确认本事件已发生`, { class: 'btn small primary original-advance-current', disabled: busy, onclick: () => action({ action: 'complete' }) }),
        ]) : null,
        relationship.canChange ? el('details', { class: 'original-notes', open: state.changeOpen }, [
          el('summary', { text: t`本事件发生了其他结果`, onclick: event => { state.changeOpen = !event.currentTarget.parentElement.open } }),
          el('p', { class: 'hint', text: t`例如信被拦下。只改变当前事件，其他不依赖它的事件仍可发生。新事实与获知者按本轮正文核对。` }),
          change,
          share,
          button(t`记录当前事件变化`, { disabled: busy || !state.note.trim(), 'data-canon-runtime-change': '',
            onclick: () => {
              const shareWithCurrent = Boolean(currentCharacterId && state.shareCharacterId === currentCharacterId)
              const choice = { action: 'change', note: state.note.trim(), ...(shareWithCurrent ? { shareWithCurrent: true } : {}) }
              run(t`正在更新本局结果…`, async signal => {
                await update(choice, signal)
                state.note = ''
                state.shareCharacterId = ''
              })
            } }),
        ]) : null,
        el('section', { class: 'original-notes' }, [
          el('h4', { text: t`可以开始的事件（${available.length}）` }),
          el('p', { class: 'hint', text: t`这里仅显示事件序号，避免提前透露后续情报。` }),
          el('div', { class: 'original-actions' }, availablePage.rows.map(event => button(eventLabel(event), {
            disabled: busy || relationship.canComplete, 'data-canon-available-event': event.id, onclick: () => action({ action: 'next', eventId: event.id }),
          }))),
          availablePage.nav,
          relationship.canComplete && available.length ? el('p', { class: 'hint', text: t`先确认当前事件结果，再选择可开始的事件。` }) : null,
          !available.length ? el('p', { class: 'hint', text: t`当前没有可进入的新事件。可继续本局剧情或补齐条件。` }) : null,
        ]),
        blocked.length ? el('details', { class: 'original-notes', open: true }, [
          el('summary', { text: t`暂不能开始的事件（${blocked.length}）` }),
          el('ul', {}, blockedPage.rows.map(event => el('li', { 'data-canon-blocked-event': event.id, text: event.status === 'gap'
            ? t`${eventLabel(event)}：原文仍有未分析区间`
            : event.status === 'review' ? t`${eventLabel(event)}：必要条件仍待核对`
              : t`${eventLabel(event)}：尚有 ${event.blockedBy?.length ?? 0} 项前置条件未满足` }))),
          blockedPage.nav,
        ]) : null,
      ])
    }

    function followPanel(busy, action) {
      const info = state.status.follow
      if (!info) return null
      const progress = t`当前第 ${info.current} 段 · 已准备到第 ${info.prepared} / ${info.total} 段`
      const message = info.status === 'building' ? t`正在后台补建后续分段。`
        : info.status === 'review' ? t`后续图谱与本局已使用的记录有冲突。请在关系世界书核对后再试。`
          : info.status === 'paused' ? t`自动补建已暂停。可查看构建记录后重试。` : ''
      return el('div', { class: 'original-follow-panel', 'data-original-follow': info.enabled ? info.status : 'off' }, [
        el('p', { role: 'status', text: progress }),
        message ? el('p', { class: 'hint', text: message }) : null,
        info.reviewCount ? el('p', { class: 'hint', text: t`新段落中有 ${info.reviewCount} 个事件需要核对。` }) : null,
        !info.enabled ? el('p', { class: 'hint', text: t`用构建模型提前分析接下来 3 段，推进时自动接入。每批最多 6 次调用、120,000 token。` }) : null,
        el('div', { class: 'original-actions' }, [
          info.enabled && info.status === 'paused' ? button(t`重试自动补建`, {
            class: 'btn small', disabled: busy, 'data-follow-retry': '', onclick: () => action({ action: 'follow', enabled: true }),
          }) : null,
          button(info.enabled ? t`关闭自动补建` : t`开启自动补建`, {
            class: 'btn small', disabled: busy || !info.enabled && info.prepared >= info.total,
            'data-follow-toggle': '', onclick: () => action({ action: 'follow', enabled: !info.enabled }),
          }),
        ]),
      ])
    }

    function knowledgeKind(kind) {
      return ({ heard: t`亲耳听见`, witnessed: t`亲眼见到`, told: t`亲口告知`, reported: t`转述`, public: t`公开信息` })[kind] || t`已确认`
    }

    function render() {
      pollFollow()
      const status = state.status
      const busy = Boolean(state.busy)
      const note = el('textarea', {
        class: 'original-note', rows: 3, maxlength: 500, disabled: busy,
        oninput: event => {
          state.note = event.target.value
          for (const control of panel.body.querySelectorAll('.original-note-action')) control.disabled = !state.note.trim()
        },
      })
      note.value = state.note
      const notes = (status?.notes ?? []).map(item => typeof item === 'string' ? item : item.note ?? item.text).filter(Boolean)
      panel.body.replaceChildren(...[
        ...feedback(panel.body, state),
        !status && !busy ? button(t`重试`, { onclick: () => run(t`正在读取本局进度…`, load) }) : null,
        status ? el('div', { class: 'original-current', 'data-original-node-id': status.nodeId }, [
          el('div', { class: 'original-preview-title' }, [
            el('h3', { text: status.title }),
            el('span', { class: 'hint', text: status.diverged ? t`已沿本局变化继续` : positionLabel(status.side) }),
          ]),
          status.overview ? el('p', { class: 'original-context-text', text: status.overview }) : null,
          status.character ? el('p', { class: 'hint', text: t`当前人物：${status.character}` }) : null,
          notes.length ? el('section', { class: 'original-notes' }, [
            el('h3', { text: t`本局已记录的信息` }), textList(notes),
          ]) : null,
          !status.relationship?.versionId ? el('label', {}, [t`本局已经知道的事或玩家造成的变化`, note]) : null,
          !status.relationship?.versionId ? el('div', { class: 'original-actions' }, [
            button(t`记录本局情报`, {
              class: 'btn small original-note-action original-learn', disabled: busy || !state.note.trim(),
              onclick: () => writeNote('learn', note),
            }),
            button(t`记录为剧情变化`, {
              class: 'btn small original-note-action original-diverge', disabled: busy || !state.note.trim(),
              onclick: () => writeNote(status.relationship?.canChange ? 'change' : 'diverge', note),
            }),
          ]) : null,
          status.relationship ? relationshipNavigation(status.relationship, busy) : el('div', { class: 'original-actions original-progress-navigation' }, [
            status.side === 'before' && !status.diverged ? button(t`确认本事件已发生`, {
              class: 'btn small primary original-advance-current', disabled: busy,
              onclick: () => run(t`正在推进事件…`, signal => update({
                action: 'advance', sectionId: status.sectionId, eventId: status.eventId, side: 'after',
              }, signal)),
            }) : null,
            button(t`推进原作事件`, {
              class: 'btn small original-advance-open', disabled: busy,
              onclick: () => openLibrary({
                progress: state.status, onAdvance: (choice, signal) => update({ action: 'advance', ...choice }, signal),
              }),
            }),
          ]),
        ]) : null,
      ].filter(Boolean))
    }

    panel.dialog.showModal()
    run(t`正在读取本局进度…`, load)
  }

  return { openLibrary, openProgress, openOpening }
}
