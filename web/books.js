// 世界书 (the card list's 世界书; 设置 → 世界书与状态 → 挂载的世界书 → 查看条目):
// every imported book as a whole — its name, a note, how far back its keywords
// are looked for, the cards that use it, an export for SillyTavern, a copy —
// and the entries of a book (from the settings, a card's own one too), each with
// its switch and an editor in the preset window's layout, or many at once. A
// chat renders its constant entries into the frozen prefix when it starts, so an
// edit that reaches them leaves the open chat on the old text until the prefix
// is applied again (the bar the preset window shows too); keyword entries and
// templated ones are read every turn.
import { t } from '/i18n.js'
import { NOVEL_TYPES, novelDigest, novelFile, novelPick, novelTiers, novelTop, readModelContext, readModelPicker, rememberReadModel } from '/novel-read.js'

// SillyTavern positions; 2–4 all go to the end of the context here (server/worldbook.mjs isLate).
// 位置 (server/worldbook.mjs depthOf), by SillyTavern's numbers: a constant entry before or after the character data in
// the frozen prefix, or in the chat at a depth; a keyword one with the turn's message (随这一轮), or at a depth.
const AT_DEPTH = 4
const POSITIONS = [[0, t`角色定义前`], [1, t`角色定义后`], [AT_DEPTH, t`聊天中（按深度）`]]
const KEYWORD_POSITIONS = [['turn', t`随这一轮（默认）`], [AT_DEPTH, t`聊天中（按深度）`]]
const DEPTH_TIP = t`深度：从最新一条消息往前数，你说的话和 AI 的回复各算一层。0 是紧挨着回复（你这一轮的话后面），1 是你这一轮的话前面，2 是上一条回复前面，以此类推；9999 是所有聊天消息之前。和酒馆一样，每轮都在这个位置重发，旧的拿掉。深度越大，每轮重新写入缓存的消息越多，花费略高；订阅模型没法改历史，会随这一轮一起发。`

/** { entries, enabled, constant } as the settings count a book. */
export function countEntries(entries) {
  const enabled = entries.filter(e => e.enabled !== false)
  return { entries: entries.length, enabled: enabled.length, constant: enabled.filter(e => e.constant).length }
}

/** "27 条（启用 26，其中常驻 19）" */
export function countText({ entries, enabled, constant }) {
  return t`${entries} 条（启用 ${enabled}，其中常驻 ${constant}）`
}

/** A search box's words, lower-cased: a match has every one of them (the card list, the books, a book's entries). */
export const searchTerms = query => String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
export const matchesTerms = (text, terms) => {
  const hay = String(text ?? '').toLowerCase()
  return terms.every(term => hay.includes(term))
}

/** A search box above a list, with the magnifier the history panel has. */
export function searchBox(el, { placeholder, label, onInput }) {
  const input = el('input', { type: 'search', placeholder, 'aria-label': label, autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search' })
  input.addEventListener('input', () => onInput(input.value))
  const box = el('label', { class: 'list-search' }, [
    el('span', { class: 'list-search-icon', 'aria-hidden': 'true', html: '<svg viewBox="0 0 20 20"><circle cx="9" cy="9" r="5.5" /><path d="m13.2 13.2 3.3 3.3" /></svg>' }),
    input,
  ])
  return { box, input }
}

const titleOf = e => e.comment || e.content.replace(/\s+/g, ' ').trim().slice(0, 24) || t`未命名条目`
// What a book's entry search looks through.
const entryText = e => `${e.comment ?? ''}\n${e.keys?.join('\n') ?? ''}\n${e.content ?? ''}`
const splitKeys = text => text.split(/[,，]/).map(key => key.trim()).filter(Boolean)
// Entries a chat freezes into its prefix (server/worldbook.mjs inPrefix).
const inPrefix = e => e.enabled && e.constant && !e.initvar && !e.dynamic
const relationshipsUrl = id => '/api/original-books/' + encodeURIComponent(id) + '/relationships'
const buildUrl = id => '/api/original-books/' + encodeURIComponent(id) + '/build'
const canonUrl = id => '/api/original-books/' + encodeURIComponent(id) + '/canon'
const linkBuildUrl = id => '/api/original-books/' + encodeURIComponent(id) + '/link-build'
const TIMELINE_PAGE_SIZE = 30

/** The tag beside an entry's name: what makes it reach the model. */
function kindOf(e) {
  if (e.initvar) return [t`初始变量`, 'off', t`不发给模型：开新对话时读出来当初始状态`]
  if (e.constant) return [t`常驻`, 'on', e.dynamic ? t`每轮按当前状态渲染后随消息发送` : t`写进对话开局时的固定前缀`]
  return [t`关键词`, 'key', t`最近的对话提到关键词时随消息发送`]
}

/** What changing an entry does, under its fields. */
function noteOf(e) {
  if (e.initvar) return t`初始变量（MVU）：不发给模型，开新对话时读出来当初始状态。改了对之后新开的对话生效。`
  if (e.constant && e.dynamic) return t`常驻，含模板或变量宏：每轮按当前状态渲染后随消息发送，改了下一轮就生效。`
  if (e.constant && e.depth != null) return t`常驻，聊天中深度 ${e.depth}：每轮都放在聊天记录里这个位置，关键词不起作用。改了下一轮就生效；这个功能之前开的对话，要先「应用到当前对话」。`
  if (e.constant) return t`常驻：写进对话开局时的固定前缀，关键词不起作用。改了之后，进行中的对话要「应用到当前对话」才会用上。`
  if (e.depth != null) return t`关键词，聊天中深度 ${e.depth}：最近的对话里提到任意一个时，每轮都放在聊天记录里这个位置，改了下一轮就生效。顺序小的排在前面。`
  return t`关键词：最近的对话里提到任意一个时，这一轮随消息发送，改了下一轮就生效。顺序小的排在前面。`
}

/**
 * @param deps - { api, el, toast, guard, saveFile, getChat, getCards, getScanDepth, isGenerating, onChatChanged(chatView), onChanged({ mounts }) }
 *   onChanged runs after every save, so the settings page and the card list
 *   count again; `mounts` names the books whose cards changed here.
 */
/**
 * @param deps - { …, openTalk(options) (talk-dialog.js: 对话修改 on the book shown) }
 */
export function initBooks({ api, el, toast, guard, saveFile, getChat, getCards, getScanDepth, isGenerating, onChatChanged, onChanged, openTalk, openOriginal }) {
  const $ = id => document.getElementById(id)
  const dialog = $('book-dialog')
  const state = {
    card: null, // the card the settings page is for; null from the card list's 世界书
    books: [], // nav: [{ id, name, own, counts }]; a card's own book is card-<card id>, as chats know it
    mounted: new Set(), // imported books ticked for the card in the settings page
    selected: null,
    detail: null, // { id, name, description, scanDepth, complete, entries }
    query: '',
    open: new Set(), // expanded entry uids
    panels: new Set(), // open sections above the entries: 'settings', 'cards'
    picking: false, // 多选
    picked: new Set(), // entry uids ticked in 多选
    target: null, // the book picked to copy or move them to ('' a new one), kept while ticking more
    stale: new Set(), // book ids edited in the prefix since the open chat applied them
    remounted: new Set(), // of those, books the open chat's card took on or let go of here
    find: '', // the search above the books: names, notes, and every book's entries
    everything: new Map(), // book id → its entries, read once for that search; dropped when the books change
    reading: null, // while they are read
    relationship: null,
    mode: 'ordinary',
  }
  let buildTimer
  let buildDialog
  dialog.addEventListener('close', () => {
    clearTimeout(buildTimer)
    buildDialog?.dialog.close()
  })
  const urlOf = id => (id.startsWith('card-') ? `/api/cards/${id.slice(5)}/book` : `/api/worldbooks/${id}`)
  const navOf = id => state.books.find(b => b.id === id)
  const usedBy = id => getCards().filter(c => (c.worldbookIds ?? []).includes(id))

  /** Whether the open chat has this book in its prefix: its card's own, or one its card has mounted. */
  function chatUses(chat, id) {
    if (!chat) return false
    if (id === `card-${chat.cardId}` || navOf(id)?.global) return true
    return (getCards().find(c => c.id === chat.cardId)?.worldbookIds ?? []).includes(id)
  }
  // The open chat's prefix is behind this book: edited, or taken on or let go of by its card.
  const staleInChat = id => state.stale.has(id) && (chatUses(getChat(), id) || (Boolean(getChat()) && state.remounted.has(id)))

  /**
   * The nav from the imported books (GET /api/worldbooks); the card's own book keeps its place and counts. With a card,
   * what it uses comes first: its own book, then the ones it mounts and the global ones, then the rest.
   */
  function setBooks(list) {
    const card = state.card
    const own = state.books.find(b => b.own)
    const imported = list.map(b => ({ id: b.id, name: b.name, description: b.description ?? '', own: false, global: Boolean(b.global), counts: { entries: b.entries, enabled: b.enabled, constant: b.constant } }))
    const inUse = b => b.global || state.mounted.has(b.id)
    state.books = [
      ...(card && (card.bookEntries || own) ? [own ?? { id: `card-${card.id}`, name: t`卡里自带（${card.name}）`, own: true, counts: { entries: card.bookEntries, enabled: card.bookEnabled, constant: card.bookConstant } }] : []),
      ...(card ? [...imported.filter(inUse), ...imported.filter(b => !inUse(b))] : imported),
    ]
  }

  /** What a book is to the card the window is for (or, with none, to the cards): its tag in the nav. */
  function navTag(b) {
    if (b.own) return t`自带 · 在用`
    if (state.card) return b.global ? t`全局 · 在用` : state.mounted.has(b.id) ? t`在用` : ''
    const users = usedBy(b.id).length
    return b.global ? t`全局` : users ? t`${users} 张卡在用` : ''
  }

  // Searching the books: a name or note matches at once; entries match once every book has been read.
  const finder = searchBox(el, {
    placeholder: t`搜索书名、备注或条目`,
    label: t`搜索世界书`,
    onInput: value => {
      state.find = value
      renderNav()
      if (searchTerms(value).length) guard(readEverything)()
    },
  })
  $('book-list').before(finder.box)

  const buttons = [
    el('button', { id: 'book-mode-ordinary', type: 'button', 'aria-pressed': 'true', text: t`普通世界书`, onclick: () => switchMode('ordinary') }),
    el('button', { id: 'book-mode-relationships', type: 'button', 'aria-pressed': 'false', text: t`关系世界书`, onclick: guard(() => switchMode('relationship')) }),
  ]
  const normalActions = $('book-new').closest('.row-actions')
  const normalNavNote = dialog.querySelector('.preset-nav-note')
  normalActions.before(el('div', { class: 'seg book-mode-tabs' }, buttons))
  const originalActions = el('div', { class: 'row-actions', hidden: true }, [
    el('button', { id: 'relationship-book-open-original', type: 'button', class: 'btn small', text: t`导入或查看原作`, onclick: () => openReference() }),
  ])
  normalActions.after(originalActions)
  const referenceFinder = searchBox(el, {
    placeholder: t`搜索原作名称`,
    label: t`搜索关系世界书`,
    onInput: value => {
      state.relationship.find = value
      renderNav()
    },
  })
  finder.box.after(referenceFinder.box)
  referenceFinder.box.hidden = true

  function switchMode(mode) {
    clearTimeout(buildTimer)
    state.mode = mode
    const relational = mode === 'relationship'
    finder.box.hidden = normalActions.hidden = normalNavNote.hidden = relational
    originalActions.hidden = referenceFinder.box.hidden = !relational
    buttons[0].setAttribute('aria-pressed', String(!relational))
    buttons[1].setAttribute('aria-pressed', String(relational))
    renderNav()
    renderMain()
    if (relational && !state.relationship.books) return loadReferences()
    if (relational) void readBuild(state.relationship.drafts.get(state.relationship.selected))
  }

  function openReference(work, event, versionId) {
    const onStarted = () => dialog.close()
    openOriginal({ bookId: work?.bookId, relationship: true, event, versionId, onStarted })
    $('original-library-dialog')?.addEventListener('close', guard(async () => {
      if (dialog.open && state.mode === 'relationship') await loadReferences(true)
    }), { once: true })
  }

  async function loadReferences(refresh = false) {
    const session = state.relationship
    if (session.loading) return
    session.loading = true
    session.listError = ''
    renderNav()
    try {
      const result = await api('/api/original-books')
      if (state.relationship !== session) return
      session.books = result.books
    } catch (error) {
      session.listError = error.message
    } finally {
      session.loading = false
      if (state.relationship === session) {
        renderNav()
        renderMain()
      }
    }
    if (state.relationship !== session || !dialog.open || !session.books) return
    const selected = session.books.find(book => book.id === session.selected) ?? session.books[0]
    if (!selected) return
    const doc = session.drafts.get(selected.id)
    await selectRelationship(selected.id, refresh && !relationDirty(doc) && !canonDirty(doc) && !doc?.saving)
  }

  const relationshipDocument = (saved = null) => ({
    saved, links: saved?.links, mounts: saved?.mounts,
    loading: !saved, saving: false, error: '', stale: false,
    build: null, buildOptions: null, buildBusy: false, buildReading: false, buildError: '',
    buildForm: { from: 1, to: saved?.coverage.total ?? 1, maxCalls: 20, maxTokens: 200000, model: '' },
    linkBuild: null, linkBusy: false, linkError: '', linkPage: 0,
    linkForm: { from: 1, to: 1, maxCalls: 10, maxTokens: 100000, model: '' },
    inventory: null, inventoryBusy: false, inventoryError: '', inventoryBook: '', visibilityForms: {},
    canon: { value: null, busy: false, error: '', tab: 'events', query: '', page: 0, forms: {}, sources: {} },
    sourceEvents: { open: false, query: '', page: 0 },
  })
  const relationDirty = doc => Boolean(doc?.saved && (doc.links !== doc.saved.links || doc.mounts !== doc.saved.mounts))
  const canonDirty = doc => Object.values(doc?.canon?.forms ?? {}).some(form => form.dirty || form.effects?.knowledge?.some(row => row.dirty))

  async function selectRelationship(id, reload = false) {
    clearTimeout(buildTimer)
    const session = state.relationship
    const previous = session.drafts.get(id)
    session.selected = id
    if (!reload && previous) {
      renderNav()
      renderMain()
      void readBuild(previous)
      void readCanon(previous)
      return
    }
    const doc = relationshipDocument()
    session.drafts.set(id, doc)
    renderNav()
    renderMain()
    try {
      const saved = await api(relationshipsUrl(id))
      if (session.drafts.get(id) === doc) {
        const fresh = relationshipDocument(saved)
        if (previous?.sourceEvents.open) {
          Object.assign(fresh.sourceEvents, previous.sourceEvents)
          const { query, page, eventId } = previous.canon
          Object.assign(fresh.canon, { query, page, eventId })
        }
        session.drafts.set(id, fresh)
        void readBuild(fresh)
        void readCanon(fresh)
      }
    } catch (error) {
      doc.error = error.message
    } finally {
      doc.loading = false
      if (session === state.relationship && state.mode === 'relationship' && session.selected === id) renderMain()
    }
  }

  function renderReferenceNav() {
    const { books, selected, find, loading, listError } = state.relationship
    const terms = searchTerms(find)
    const rows = (books ?? []).filter(book => matchesTerms(book.name, terms)).map(book =>
      el('li', { class: selected === book.id ? 'active relationship-book-row' : 'relationship-book-row' }, [
        el('button', { class: 'relationship-book-choice', type: 'button', 'data-relationship-book': book.id,
          'aria-pressed': String(selected === book.id), onclick: () => {
            dialog.querySelector('.preset-layout').classList.add('show-main')
            return selectRelationship(book.id)
          } }, [
          el('span', { class: 'item-title item-main', text: book.name }),
          el('span', { class: 'item-sub', text: t`${book.sectionCount} 段` }),
        ]),
      ]))
    if (loading) rows.push(el('li', { class: 'list-none', role: 'status', text: t`正在读取原作…` }))
    if (listError) rows.push(el('li', { class: 'list-none' }, [
      el('p', { role: 'alert', text: listError }),
      el('button', { class: 'btn small', type: 'button', text: t`重试`, onclick: guard(() => loadReferences()) }),
    ]))
    else if (terms.length && !rows.length) rows.push(el('li', { class: 'list-none', text: t`没有找到「${find.trim()}」` }))
    $('book-list').replaceChildren(...rows)
  }

  async function saveRelationships(doc) {
    if (doc.saving || doc.stale || !relationDirty(doc)) return
    const session = state.relationship
    const id = doc.saved.bookId
    const redraw = () => {
      if (session === state.relationship && state.mode === 'relationship' && session.selected === id) renderMain()
    }
    doc.saving = true
    doc.error = ''
    redraw()
    try {
      const saved = await api(relationshipsUrl(id), {
        method: 'PUT',
        body: { revision: doc.saved.revision, links: doc.links, mounts: doc.mounts },
      })
      Object.assign(doc, { saved, links: saved.links, mounts: saved.mounts })
      if (dialog.open) toast(t`关系世界书已保存`)
    } catch (error) {
      doc.stale = error.code === 'STALE_RELATIONSHIP_WORLDBOOK'
      doc.error = error.message
    } finally {
      doc.saving = false
      redraw()
    }
  }

  function relationshipSelect(label, items, attrs, placeholder = label) {
    const input = el('select', attrs, [
      el('option', { value: '', text: placeholder }),
      ...items.map(item => el('option', { value: item.id, text: item.title || item.name })),
    ])
    return { input, label: el('label', {}, [el('span', { text: label }), input]) }
  }

  function renderRelationshipLinks(doc, eventOf) {
    const { events, canonicalLinks } = doc.saved
    const choice = doc.linkChoice ?? (doc.linkChoice = { from: '', to: '' })
    const block = (name, rows, onRemove) => rows.length ? el('div', {}, [
      el('h5', { text: name }),
      el('ul', { class: 'relationship-edit-list' }, rows.map((link, index) => el('li', {}, [
        el('span', { text: t`${eventOf(link.from)?.title ?? link.from} 导致 ${eventOf(link.to)?.title ?? link.to}` }),
        onRemove ? el('button', { class: 'btn small ghost', type: 'button', disabled: doc.saving, text: t`移除`, onclick: () => onRemove(index) }) : null,
      ]))),
    ]) : null
    if (events.length < 2) return null
    const from = relationshipSelect(t`前置事件`, events, { 'data-relationship-link-from': '', disabled: doc.saving })
    const to = relationshipSelect(t`后续事件`, events, { 'data-relationship-link-to': '', disabled: true })
    from.input.value = choice.from
    to.input.value = choice.to
    const canAdd = () => {
      const one = eventOf(from.input.value)
      const two = eventOf(to.input.value)
      return !doc.saving && one && two && one.end <= two.start &&
        ![...doc.links, ...canonicalLinks].some(link => link.from === one.id && link.to === two.id)
    }
    const add = el('button', { class: 'btn small', type: 'button', 'data-relationship-add-link': '', text: t`添加因果`, disabled: true, onclick: () => {
      if (!canAdd()) return
      doc.links = [...doc.links, { from: from.input.value, to: to.input.value }]
      doc.linkChoice = { from: '', to: '' }
      renderMain()
    } })
    const onChange = () => { add.disabled = !canAdd() }
    const updateFrom = () => {
      choice.from = from.input.value
      const current = eventOf(from.input.value)
      const related = new Set([...doc.links, ...canonicalLinks].filter(link => link.from === current?.id).map(link => link.to))
      to.input.disabled = doc.saving || !current
      for (const option of to.input.options) {
        if (!option.value) continue
        option.disabled = !current || eventOf(option.value).start < current.end || related.has(option.value)
      }
      if (to.input.selectedOptions[0]?.disabled) to.input.value = ''
      choice.to = to.input.value
      onChange()
    }
    from.input.addEventListener('change', updateFrom)
    to.input.addEventListener('change', () => { choice.to = to.input.value; onChange() })
    updateFrom()
    return el('details', { class: 'relationship-details', open: true }, [
      el('summary', { text: t`事件因果` }),
      block(t`原作分析`, canonicalLinks),
      block(t`手动添加`, doc.links, index => {
        doc.links = doc.links.filter((_, i) => i !== index)
        renderMain()
      }),
      el('div', { class: 'relationship-edit-row' }, [from.label, to.label, add]),
    ])
  }

  function renderRelationshipMounts(doc, eventOf) {
    const available = state.books.filter(book => !book.own && !doc.mounts.some(mount => mount.bookId === book.id))
    const choice = doc.mountChoice ?? (doc.mountChoice = { bookId: '', afterEventId: '' })
    const startsLabel = t`开局可用`
    const when = relationshipSelect(t`启用时机`, doc.saved.events, { 'data-relationship-mount-after': '', disabled: doc.saving }, startsLabel)
    const book = relationshipSelect(t`选择普通世界书`, available, { 'data-relationship-mount-book': '', disabled: doc.saving })
    when.input.value = choice.afterEventId
    book.input.value = choice.bookId
    const add = el('button', { class: 'btn small', type: 'button', 'data-relationship-add-mount': '', text: t`添加世界书`, disabled: true, onclick: () => {
      if (doc.saving || !book.input.value) return
      doc.mounts = [...doc.mounts, { bookId: book.input.value, afterEventId: when.input.value }]
      choice.bookId = ''
      renderMain()
    } })
    book.input.addEventListener('change', () => { choice.bookId = book.input.value; add.disabled = !book.input.value || doc.saving })
    when.input.addEventListener('change', () => { choice.afterEventId = when.input.value })
    add.disabled = !book.input.value || doc.saving
    return el('details', { class: 'relationship-details', open: true }, [
      el('summary', { text: t`搭配普通世界书` }),
      doc.mounts.length ? el('ul', { class: 'relationship-edit-list' }, doc.mounts.map((mount, index) => {
        const name = navOf(mount.bookId)?.name ?? t`世界书已删除`
        const event = eventOf(mount.afterEventId)?.title ?? mount.afterEventId
        return el('li', {}, [
          el('span', {}, [el('strong', { text: name }), el('small', { text: event ? t`完成「${event}」后` : startsLabel })]),
          el('button', { class: 'btn small ghost', type: 'button', disabled: doc.saving, text: t`移除`, onclick: () => {
            doc.mounts = doc.mounts.filter((_, i) => i !== index)
            renderMain()
          } }),
        ])
      })) : null,
      available.length
        ? el('div', { class: 'relationship-edit-row' }, [book.label, when.label, add])
        : el('p', { class: 'hint', text: t`没有其他可添加的普通世界书。` }),
      el('p', { class: 'hint', text: t`挂载不等于公开所有内容。关系开局中的普通世界书条目需逐条审核可见性，未经审核默认不发送。` }),
      renderEntryVisibility(doc),
    ])
  }

  async function readEntryInventory(doc, bookId = doc.inventoryBook) {
    if (doc.inventoryBusy) return
    doc.inventoryBusy = true
    doc.inventoryError = ''
    renderMain()
    try {
      doc.inventory = await api('/api/original-books/' + encodeURIComponent(doc.saved.bookId) + '/entry-inventory' +
        (bookId ? '?bookId=' + encodeURIComponent(bookId) : ''))
      doc.inventoryBook = bookId
      for (const [key, form] of Object.entries(doc.canon.forms)) if (key.startsWith('entry:') && !form.dirty) delete doc.canon.forms[key]
    } catch (error) { doc.inventoryError = error.message }
    finally { doc.inventoryBusy = false; if (buildShown(doc)) renderMain() }
  }

  function renderEntryVisibility(doc) {
    const value = doc.canon.value
    const all = (doc.inventory?.books ?? []).flatMap(book => (book.entries ?? []).map(entry => ({ ...entry, bookId: book.id, bookName: book.name })))
    const selectBook = el('select', { 'data-entry-visibility-book': '', disabled: doc.inventoryBusy, 'aria-label': t`读取普通世界书条目` }, [
      el('option', { value: '', text: t`已挂载世界书` }), ...state.books.filter(book => !book.own).map(book => el('option', { value: book.id, text: book.name })),
    ])
    selectBook.value = doc.inventoryBook
    const selected = all.find(entry => entry.bookId + ':' + entry.entryId === doc.inventoryEntry) ?? all[0]
    const picker = el('select', { 'data-entry-visibility-entry': '', 'aria-label': t`选择要审核的条目`, disabled: doc.inventoryBusy },
      all.map(entry => el('option', { value: entry.bookId + ':' + entry.entryId, text: entry.bookName + ' · ' + entry.title })))
    if (selected) picker.value = selected.bookId + ':' + selected.entryId
    picker.addEventListener('change', () => { doc.inventoryEntry = picker.value; renderMain() })
    const controls = []
    if (selected && value) {
      const key = 'entry:' + selected.bookId + ':' + selected.entryId
      const saved = value.entryVisibility?.find(row => row.bookId === selected.bookId && String(row.entryId) === String(selected.entryId)) ?? selected.policy
      const form = canonForm(doc, key, () => ({ scope: saved?.scope ?? '', personIds: [...(saved?.personIds ?? [])],
        afterEventId: saved?.afterEventId ?? '', sourceRevealAt: saved?.sourceRevealAt ?? 0,
        groups: structuredClone(saved?.conditions?.anyOf ?? []), reviewed: false }))
      const change = work => { work(); dirtyCanon(doc, form); renderMain() }
      const check = el('input', { type: 'checkbox', checked: form.reviewed, disabled: doc.canon.busy, 'data-entry-visibility-reviewed': '',
        onchange: () => change(() => { form.reviewed = check.checked }) })
      const scope = canonSelect(doc, form, 'scope', t`谁能接收这条内容`, [{ id: 'public', name: t`公开信息（满足条件后）` }, { id: 'person', name: t`仅指定人物` }], { placeholder: t`未审核，不发送`, onChange: () => renderMain() })
      const factRow = (condition, group, index) => el('div', { class: 'canon-inline-fields' }, [
        canonSelect(doc, condition, 'factId', t`所需事实`, value.facts ?? [], { onChange: () => dirtyCanon(doc, form) }),
        el('label', { class: 'check-row' }, [el('input', { type: 'checkbox', checked: condition.value !== false, disabled: doc.canon.busy,
          onchange: event => change(() => { condition.value = event.target.checked }) }), el('span', { text: t`事实成立` })]),
        el('button', { type: 'button', class: 'btn small ghost', text: t`移除`, disabled: doc.canon.busy,
          onclick: () => change(() => { group.allOf.splice(index, 1); if (!group.allOf.length) form.groups.splice(form.groups.indexOf(group), 1) }) }),
      ])
      controls.push(
        el('p', { class: 'hint', 'data-entry-visibility-status': '', text: saved
          ? saved.reviewedSourceHash === selected.sourceHash ? t`当前内容已有审核规则；新版本发布后用于新开局。` : t`条目内容已变化，旧审核不再适用。请重新核对。`
          : t`这条内容尚未审核，在关系开局中默认不发送。` }),
        el('details', { class: 'original-source', open: true }, [el('summary', { text: t`审核当前完整条目` }), el('pre', { text: selected.text })]),
        el('div', { class: 'canon-fields' }, [scope,
          canonSelect(doc, form, 'afterEventId', t`完成事件后才可见`, value.events ?? [], { placeholder: t`无事件限制` }),
          canonInput(doc, form, 'sourceRevealAt', t`最早作品透露位置`, { type: 'number', min: 0 }),
        ]),
        form.scope === 'person' ? el('fieldset', { class: 'canon-condition-group' }, [el('legend', { text: t`可接收内容的人物` }),
          ...(value.people ?? []).map(person => el('label', { class: 'check-row' }, [el('input', { type: 'checkbox', checked: form.personIds.includes(person.id),
            disabled: doc.canon.busy, 'data-entry-visibility-person': person.id, onchange: event => change(() => {
              form.personIds = event.target.checked ? [...form.personIds, person.id] : form.personIds.filter(id => id !== person.id)
            }) }), el('span', { text: person.name })])),
        ]) : null,
        el('p', { class: 'hint', text: t`人物、已完成事件、透露时点和事实条件需同时满足。事实条件内满足任一路径即可，每条路径中的条件需全部成立。没有事实路径时不加事实限制。` }),
        ...form.groups.map((group, index) => el('fieldset', { class: 'canon-condition-group' }, [
          el('legend', { text: t`可行路径 ${index + 1}` }), ...(group.allOf ?? []).map((condition, i) => factRow(condition, group, i)),
          el('button', { type: 'button', class: 'btn small', disabled: doc.canon.busy, text: t`添加必要条件`, onclick: () => change(() => group.allOf.push({ factId: '', value: true })) }),
        ])),
        el('button', { type: 'button', class: 'btn small', disabled: doc.canon.busy, text: t`添加替代路径`, onclick: () => change(() => form.groups.push({ allOf: [{ factId: '', value: true }] })) }),
        el('label', { class: 'check-row' }, [check, el('span', { text: t`我已核对当前完整条目及上述可见性规则` })]),
        canonActionButton(doc, t`保存条目可见性审核`, () => [{ type: 'entryVisibility', entry: {
          bookId: selected.bookId, entryId: selected.entryId, scope: form.scope, personIds: form.scope === 'person' ? form.personIds : [],
          afterEventId: form.afterEventId, conditions: { anyOf: form.groups }, sourceRevealAt: Number(form.sourceRevealAt), reviewedSourceHash: selected.sourceHash,
        } }], [key], { 'data-entry-visibility-save': '', disabled: doc.canon.busy || !form.reviewed || !form.scope || form.scope === 'person' && !form.personIds.length }),
      )
    }
    return el('details', { class: 'relationship-entry-visibility', open: doc.inventoryOpen ?? Boolean(doc.inventory), 'data-entry-visibility': '',
      ontoggle: event => { doc.inventoryOpen = event.target.open } }, [
      el('summary', { text: t`逐条审核可见性` }),
      el('div', { class: 'canon-inline-fields' }, [selectBook, el('button', { type: 'button', class: 'btn small', text: t`读取条目`, disabled: doc.inventoryBusy || canonDirty(doc) || relationDirty(doc),
        onclick: () => readEntryInventory(doc, selectBook.value) })]),
      doc.inventoryBusy ? el('p', { role: 'status', text: t`正在读取条目…` }) : null,
      doc.inventoryError ? el('p', { class: 'original-error', role: 'alert', text: doc.inventoryError }) : null,
      doc.inventory && !all.length ? el('p', { class: 'hint', text: t`没有可审核条目。先保存世界书挂载，或选择一本普通世界书。` }) : null,
      all.length ? picker : null, ...controls,
    ])
  }

  function renderRelationshipTimeline(doc) {
    const terms = searchTerms(doc.sourceEvents.query)
    const events = doc.saved.events.filter(event => matchesTerms([event.title, ...event.people].join(' '), terms))
    const { item: event, picker } = renderCanonPicker(doc, events, 'eventId', t`分段提取结果`, doc.sourceEvents)
    if (!event) return [el('p', { class: 'canon-empty', text: doc.saved.events.length
      ? t`没有找到匹配的事件。` : t`这本原作还没有可用的事件。打开原作后，可以选一段分析。` })]
    return [picker, el('section', { class: 'canon-editor', 'data-relationship-event': event.id }, [
      el('div', { class: 'relationship-event-head' }, [
        el('h5', { text: event.title }),
        el('button', { class: 'btn small', type: 'button', 'data-relationship-start': '', text: t`从这里开局`, disabled: relationDirty(doc), onclick: () => openReference(doc.saved, event) }),
      ]),
      event.people.length ? el('p', { class: 'hint', text: event.people.join(t`、`) }) : null,
      event.evidence ? el('details', { class: 'original-source' }, [
        el('summary', { text: t`查看原文出处` }),
        el('pre', { text: event.evidence }),
      ]) : null,
    ])]
  }

  const buildActive = value => value?.inFlight || ['queued', 'running', 'pausing'].includes(value?.status)
  const buildReason = reason => typeof reason === 'string' ? reason : reason?.message || reason?.code || ''
  const sectionBuildReason = section => {
    const reason = section.lastStopReason ?? section.error
    const text = buildReason(reason) || t`等待重试`
    return reason?.step === 'supplemental' ? t`需补充提取：${text}` : text
  }
  const buildShown = doc => doc?.saved && dialog.open && state.mode === 'relationship' &&
    state.relationship.selected === doc.saved.bookId && state.relationship.drafts.get(doc.saved.bookId) === doc

  function renderBuildActivity(doc) {
    const region = el('div', { class: 'relationship-build-summary' })
    const summary = el('div', { class: 'preset-meta' })
    const running = el('div', { class: 'relationship-active-build', 'aria-live': 'polite' })
    region.append(summary, running)
    let previous = ''
    doc.paintBuildActivity = () => {
      const coverage = doc.build?.coverage ?? doc.saved.coverage
      summary.textContent = [
        t`全书已分析 ${coverage.analyzed} / ${coverage.total} 段`,
        doc.canon.value?.publishedVersionId ? t`已有发布版本` : doc.canon.value?.events?.length ? t`图谱待发布` : '',
      ].filter(Boolean).join(' · ')
      const jobs = []
      if (buildActive(doc.build)) jobs.push({
        kind: 'sections', label: t`正在构建`, current: canonSectionLabel(doc.build.currentSection || ''),
        done: coverage.analyzed ?? 0, total: coverage.total, busy: doc.buildBusy || doc.build.status === 'pausing',
        pause: () => changeBuild(doc, 'pause'),
      })
      if (buildActive(doc.linkBuild)) {
        const link = doc.linkBuild
        const group = link.groups?.find(row => row.id === link.currentGroup)
        jobs.push({
          kind: 'links', label: t`正在关联候选组`, current: group?.sectionIds?.map(canonSectionLabel).join(' + ') ?? '',
          done: link.coverage?.processedGroups ?? 0, total: link.coverage?.totalGroups ?? link.groups?.length ?? 0,
          busy: doc.linkBusy || link.status === 'pausing', pause: () => changeLinkBuild(doc, 'pause'),
        })
      }
      const next = JSON.stringify(jobs)
      if (next === previous) return
      previous = next
      const focused = document.activeElement?.dataset.graphPause
      running.replaceChildren(...jobs.map(job => el('div', { class: 'relationship-active-row' }, [
        el('span', { text: [job.label, job.current, job.total ? t`${job.done} / ${job.total}` : ''].filter(Boolean).join(' · ') }),
        el('progress', { max: Math.max(1, job.total), value: job.done, 'aria-label': job.label }),
        el('button', { class: 'btn small ghost', type: 'button', text: t`暂停`, disabled: job.busy, 'data-graph-pause': job.kind, onclick: job.pause }),
      ])))
      if (focused) running.querySelector(`[data-graph-pause="${focused}"]`)?.focus({ preventScroll: true })
    }
    doc.paintBuildActivity()
    return region
  }

  function buildDetails(doc, key, attrs, children) {
    if (!doc.buildDetails) doc.buildDetails = {}
    return el('details', { ...attrs, open: doc.buildDetails[key] ?? attrs.open ?? false,
      ontoggle: event => { doc.buildDetails[key] = event.currentTarget.open } }, children)
  }

  function openBuildDialog(doc) {
    if (buildDialog?.dialog.open) return
    const sheet = el('dialog', { id: 'relationship-build-dialog', class: 'dialog relationship-build-dialog', 'aria-labelledby': 'relationship-build-title' })
    const content = el('div', { class: 'relationship-build-content' })
    const tabs = [['sections', t`分段分析`], ['links', t`跨章关联`]]
    let active = doc.buildTab ?? 'sections'
    const buttons = tabs.map(([id, text]) => el('button', { type: 'button', text, 'data-graph-build-tab': id,
      onclick: () => { doc.buildTab = active = id; draw(); content.scrollTop = 0 },
    }))
    function draw() {
      for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.graphBuildTab === active))
      doc.buildView = doc.linkView = null
      content.replaceChildren(...[
        active === 'sections' ? renderRelationshipBuild(doc) : renderLinkBuild(doc),
        active === 'sections' ? el('div', { class: 'relationship-build-footer' }, [
          el('p', { class: 'hint', text: t`同步会把已验证分段整理为跨章草稿。` }),
          el('button', { class: 'btn small', type: 'button', text: t`同步跨章草稿`, 'data-canon-action': 'sync',
            disabled: doc.canon.busy || canonDirty(doc) || relationDirty(doc), onclick: () => changeCanon(doc, 'sync') }),
        ]) : doc.canon.value ? renderCanonAssist(doc) : null,
        doc.canon.error ? el('p', { class: 'original-error', role: 'alert', text: doc.canon.error }) : null,
      ].filter(Boolean))
    }
    const view = { dialog: sheet, doc, draw, focus: '[data-graph-build-open]' }
    buildDialog = view
    sheet.append(
      el('button', { class: 'btn ghost icon dialog-x', type: 'button', text: '×', 'aria-label': t`关闭`, onclick: () => sheet.close() }),
      el('header', { class: 'relationship-build-dialog-head' }, [
        el('h3', { id: 'relationship-build-title', text: t`构建图谱` }),
        el('p', { class: 'hint', text: doc.saved.bookName }),
        el('div', { class: 'seg', role: 'group', 'aria-label': t`构建图谱` }, buttons),
      ]),
      content,
    )
    sheet.addEventListener('close', () => {
      if (buildDialog === view) {
        buildDialog = null
        doc.buildView = doc.linkView = null
        if (buildShown(doc)) $('book-main').querySelector(view.focus)?.focus({ preventScroll: true })
      }
      sheet.remove()
    }, { once: true })
    document.body.append(sheet)
    draw()
    sheet.showModal()
  }

  function showCanonReview(doc) {
    if (buildDialog?.doc === doc) {
      buildDialog.focus = '[data-canon-tab="review"]'
      buildDialog.dialog.close()
    }
    selectCanonTab(doc, 'review')
  }

  async function refreshBuildTimeline(doc) {
    if (!buildShown(doc) || relationDirty(doc) || canonDirty(doc) || doc.saving) return
    const saved = await api(relationshipsUrl(doc.saved.bookId))
    if (!buildShown(doc) || relationDirty(doc) || canonDirty(doc) || doc.saving) return
    Object.assign(doc, { saved, links: saved.links, mounts: saved.mounts })
    renderMain()
  }

  async function readBuild(doc) {
    if (!buildShown(doc) || doc.buildReading) return
    const mutation = doc.buildMutation ?? 0
    doc.buildReading = true
    try {
      const first = !doc.build
      const wasActive = buildActive(doc.build)
      const [value, options] = await Promise.all([
        api(buildUrl(doc.saved.bookId)),
        doc.buildOptions ? Promise.resolve(doc.buildOptions) : api(buildUrl(doc.saved.bookId) + '/options'),
      ])
      if (mutation !== (doc.buildMutation ?? 0)) return
      doc.build = value
      doc.buildOptions = options
      doc.buildError = ''
      if (first) {
        const batch = value.batches?.at(-1)
        Object.assign(doc.buildForm, { from: value.range?.from ?? 1, to: value.range?.to ?? value.coverage.total,
          model: value.model || options.defaultModel, maxCalls: batch?.maxCalls ?? 20, maxTokens: batch?.maxTokens ?? 200000 })
        if (doc.requestedBuildRange) Object.assign(doc.buildForm, doc.requestedBuildRange)
        if (buildShown(doc)) renderMain()
      } else if (buildShown(doc)) {
        doc.paintBuildActivity?.()
        doc.buildView?.paint()
      }
      if (wasActive && !buildActive(value)) await refreshBuildTimeline(doc)
      await readLinkBuild(doc)
    } catch (error) {
      doc.buildError = error.message
      if (buildShown(doc)) doc.buildView?.paint()
    } finally {
      doc.buildReading = false
      if (buildShown(doc)) {
        clearTimeout(buildTimer)
        buildTimer = setTimeout(() => void readBuild(doc), 1500)
      }
    }
  }

  async function changeBuild(doc, action, whole = false) {
    if (doc.buildBusy) return
    doc.buildMutation = (doc.buildMutation ?? 0) + 1
    doc.buildBusy = true
    doc.buildError = ''
    doc.paintBuildActivity?.()
    doc.buildView?.paint()
    try {
      const form = doc.buildForm
      const body = action === 'start' ? { ...form, from: whole ? 1 : Number(form.from),
        to: whole ? doc.saved.coverage.total : Number(form.to), maxCalls: Number(form.maxCalls),
        maxTokens: Number(form.maxTokens), action } : { action }
      if (action === 'start' && (!Number.isSafeInteger(body.from) || !Number.isSafeInteger(body.to) ||
        body.from < 1 || body.to < body.from || body.to > doc.saved.coverage.total ||
        !Number.isSafeInteger(body.maxCalls) || body.maxCalls < 1 || !Number.isSafeInteger(body.maxTokens) || body.maxTokens < 1)) {
        throw new Error(t`请输入有效分段范围和正整数预算。`)
      }
      doc.build = await api(buildUrl(doc.saved.bookId), { method: 'POST', body })
      if (whole) { form.from = 1; form.to = doc.saved.coverage.total }
      if (!buildActive(doc.build)) await refreshBuildTimeline(doc)
    } catch (error) {
      doc.buildError = error.message
    } finally {
      doc.buildBusy = false
      if (buildShown(doc)) {
        doc.paintBuildActivity?.()
        doc.buildView?.paint()
        clearTimeout(buildTimer)
        buildTimer = setTimeout(() => void readBuild(doc), 500)
      }
    }
  }

  function renderRelationshipBuild(doc) {
    const form = doc.buildForm
    const status = el('div', { class: 'relationship-build-status', 'data-build-status': '', 'aria-live': 'polite' })
    const inputs = []
    const field = (key, label, max) => {
      const input = el('input', { type: 'number', min: 1, ...(max ? { max } : {}), step: 1, value: form[key],
        'data-build-field': key, 'aria-label': label })
      input.addEventListener('input', () => { form[key] = input.value })
      inputs.push(input)
      return el('label', {}, [el('span', { text: label }), input])
    }
    const model = el('select', { 'data-build-field': 'model', 'aria-label': t`构建模型` }, [
      el('option', { value: '', text: t`选择构建模型` }),
      ...(doc.buildOptions?.choices ?? []).map(choice => el('option', { value: choice.id, text: choice.label || choice.id })),
    ])
    model.value = form.model
    model.addEventListener('change', () => { form.model = model.value })
    inputs.push(model)
    const action = (name, label, whole = false) => el('button', { class: 'btn small', type: 'button',
      'data-build-action': name === 'start' && !whole ? 'range' : name, text: label,
      onclick: () => changeBuild(doc, name, whole) })
    const start = action('start', t`构建全本`, true)
    const range = action('start', t`构建所选范围`)
    const pause = action('pause', t`暂停构建`)
    const resume = action('resume', t`继续构建`)
    const retry = action('retry', t`重试失败分段`)
    const refresh = el('button', { class: 'btn small ghost', type: 'button', text: t`刷新事件`,
      onclick: guard(() => refreshBuildTimeline(doc)) })
    const paint = () => {
      const value = doc.build
      const active = buildActive(value)
      const busy = doc.buildBusy
      for (const input of inputs) input.disabled = !value || active || busy
      start.disabled = range.disabled = !value || active || busy || !doc.buildOptions || !form.model
      pause.disabled = busy || !active
      resume.disabled = busy || active || !value?.id || value.status === 'completed'
      retry.disabled = busy || active || !value?.coverage.failed
      refresh.disabled = relationDirty(doc) || doc.saving
      const labels = { idle: t`尚未开始`, queued: t`排队中`, running: t`正在构建`, pausing: t`正在暂停`, paused: t`已暂停`,
        blocked: t`已保存断点`, completed: t`所选范围已完成`, completed_with_errors: t`所选范围仍有失败分段` }
      const coverage = value?.coverage ?? { total: doc.saved.coverage.total, analyzed: doc.saved.coverage.analyzed }
      const stats = value?.stats ?? {}
      const failures = (value?.sections ?? []).filter(section => section.status === 'failed')
      const pending = (value?.sections ?? []).filter(section => section.status === 'pending' && section.lastStopReason)
      const unknown = coverage.total - (coverage.analyzed ?? 0)
      status.replaceChildren(...[
        el('p', { class: 'relationship-build-heading', text: coverage.complete ? t`全本已构建` : labels[value?.status] ?? t`正在读取构建状态…` }),
        el('progress', { max: Math.max(1, coverage.total), value: coverage.analyzed ?? 0, 'aria-label': t`全本构建覆盖率` }),
        el('p', { text: t`已处理 ${coverage.analyzed ?? 0} / ${coverage.total} 段 · 有效事件分段 ${coverage.verified ?? 0} · 确认无事件 ${coverage.empty ?? 0} · 未知缺口 ${unknown}` }),
        el('p', { class: 'hint', text: t`待核对记录 ${coverage.reviewItems ?? 0} 项（未计入有效关系与事件）` }),
        value?.range ? el('p', { class: 'hint', text: t`本批范围：第 ${value.range.from}–${value.range.to} 段；当前分段：${value.currentSection || t`无`}` }) : null,
        el('p', { class: 'hint', text: t`复用 ${stats.reused ?? coverage.reused ?? 0} 段 · 新生成 ${stats.generated ?? coverage.generated ?? 0} 段 · 请求 ${stats.attempts ?? 0} 次 · 重试 ${stats.retries ?? 0} 次` }),
        el('p', { class: 'hint', text: t`输入 ${stats.inputTokens ?? 0} / 输出 ${stats.outputTokens ?? 0} token · 用量未返回 ${stats.unknownUsageCalls ?? 0} 次 · 耗时 ${Math.round((stats.elapsedMs ?? 0) / 1000)} 秒` }),
        value?.model ? el('p', { class: 'hint', text: t`固定模型：${value.model}；渠道：${value.channel}` }) : null,
        value?.stopReason ? el('p', { class: 'original-error', text: buildReason(value.stopReason) }) : null,
        doc.buildError ? el('p', { class: 'original-error', role: 'alert', text: doc.buildError }) : null,
        failures.length ? buildDetails(doc, 'section-failures', { class: 'relationship-build-failures', open: true }, [
          el('summary', { text: t`失败分段（${failures.length}）` }),
          el('ul', {}, failures.slice(0, 100).map(section => el('li', { text: t`${section.id}：${sectionBuildReason(section)}` }))),
          failures.length > 100 ? el('p', { class: 'hint', text: t`仅显示前 100 项；重试按钮会处理所有失败分段。` }) : null,
        ]) : null,
        pending.length ? buildDetails(doc, 'section-pending', { class: 'relationship-build-pending', 'data-build-pending': '', open: true }, [
          el('summary', { text: t`待继续分段（${pending.length}）` }),
          el('ul', {}, pending.slice(0, 100).map(section => el('li', { text: t`${section.id}：${sectionBuildReason(section)}` }))),
          el('p', { class: 'hint', text: t`将待继续分段纳入范围后，点击「构建所选范围」。列表最多显示 100 项。` }),
        ]) : null,
        value?.batches?.length ? buildDetails(doc, 'section-batches', { class: 'relationship-build-batches' }, [
          el('summary', { text: t`批次与用量记录` }),
          el('ol', {}, value.batches.map(batch => el('li', {}, [
            el('strong', { text: batch.model }),
            el('p', { class: 'hint', text: batch.channel }),
            el('p', { class: 'hint', text: t`调用上限 ${batch.maxCalls} 次；用量上限 ${batch.maxTokens} token` }),
            el('p', { class: 'hint', text: t`实际调用 ${batch.attempts ?? batch.stats?.attempts ?? 0} 次；累计用量 ${batch.totalTokens ?? batch.stats?.totalTokens ?? 0} token` }),
            batch.stopReason ? el('p', { class: 'original-error', 'data-build-batch-stop': '', text: t`停止原因：${sectionBuildReason({ lastStopReason: batch.stopReason })}` }) : null,
          ]))),
        ]) : null,
      ].filter(Boolean))
    }
    model.addEventListener('change', paint)
    doc.buildView = { paint }
    const block = el('section', { class: 'relationship-build', 'data-relationship-build': '' }, [

      el('p', { class: 'hint', text: t`构建会将待处理原文发给所选模型。兼容结果直接复用；达到本批预算后保存断点。继续会创建新批次并沿用原模型和上限；修改模型或上限后点击构建。` }),
      el('div', { class: 'relationship-build-fields' }, [
        field('from', t`起始分段`, doc.saved.coverage.total), field('to', t`结束分段`, doc.saved.coverage.total),
        field('maxCalls', t`批次调用上限`, 100000), field('maxTokens', t`批次 token 上限`, 1000000000),
        el('label', { class: 'relationship-build-model' }, [el('span', { text: t`构建模型` }), model]),
      ]),
      el('div', { class: 'relationship-build-actions' }, [start, range, pause, resume, retry, refresh]),
      status,
    ])
    paint()
    return block
  }

  async function readLinkBuild(doc) {
    if (!buildShown(doc) || doc.linkReading || doc.linkBusy) return
    doc.linkReading = true
    const generation = doc.linkMutation ?? 0
    try {
      const first = !doc.linkBuild
      const wasActive = buildActive(doc.linkBuild)
      const value = await api(linkBuildUrl(doc.saved.bookId))
      if (generation !== (doc.linkMutation ?? 0)) return
      doc.linkBuild = value
      doc.linkError = ''
      if (first) {
        Object.assign(doc.linkForm, { from: value.range?.from ?? 1, to: value.range?.to ?? Math.max(1, value.groups?.length ?? 0),
          model: value.model || doc.buildOptions?.defaultModel || '', maxCalls: value.batches?.at(-1)?.maxCalls ?? 10,
          maxTokens: value.batches?.at(-1)?.maxTokens ?? 100000 })
        if (buildShown(doc)) renderMain()
      } else if (buildShown(doc)) {
        doc.paintBuildActivity?.()
        doc.linkView?.paint()
      }
      if (wasActive && !buildActive(value)) await readCanon(doc, true)
    } catch (error) { doc.linkError = error.message; if (buildShown(doc)) doc.linkView?.paint() }
    finally { doc.linkReading = false }
  }

  async function changeLinkBuild(doc, action, restart = false) {
    if (doc.linkBusy) return
    doc.linkMutation = (doc.linkMutation ?? 0) + 1
    doc.linkBusy = true
    doc.linkError = ''
    doc.paintBuildActivity?.()
    doc.linkView?.paint()
    try {
      const form = doc.linkForm
      const body = action === 'start' ? { action, model: form.model, from: Number(form.from), to: Number(form.to),
        maxCalls: Number(form.maxCalls), maxTokens: Number(form.maxTokens), autoApply: false, restart }
        : ['resume', 'retry'].includes(action) ? { action, maxCalls: Number(form.maxCalls), maxTokens: Number(form.maxTokens) } : { action }
      if (action === 'start' && (!Number.isSafeInteger(body.from) || !Number.isSafeInteger(body.to) || body.from < 1 || body.to < body.from) ||
        ['start', 'resume', 'retry'].includes(action) && (!Number.isSafeInteger(body.maxCalls) || body.maxCalls < 1 || !Number.isSafeInteger(body.maxTokens) || body.maxTokens < 1)) {
        throw new Error(t`请输入有效候选组范围和正整数预算。`)
      }
      doc.linkBuild = await api(linkBuildUrl(doc.saved.bookId), { method: 'POST', body })
      if (!buildActive(doc.linkBuild)) await readCanon(doc, true)
    } catch (error) { doc.linkError = error.message }
    finally {
      doc.linkBusy = false
      if (buildShown(doc)) {
        doc.paintBuildActivity?.()
        doc.linkView?.paint()
      }
    }
  }

  function renderLinkBuild(doc) {
    const form = doc.linkForm
    const inputs = []
    const status = el('div', { 'data-link-build-status': '', 'aria-live': 'polite' })
    const field = (key, label) => {
      const input = el('input', { type: 'number', min: 1, step: 1, value: form[key], 'data-link-build-field': key, 'aria-label': label,
        oninput: () => { form[key] = input.value } })
      inputs.push(input)
      return el('label', {}, [el('span', { text: label }), input])
    }
    const model = el('select', { 'data-link-build-field': 'model', 'aria-label': t`关联模型` }, [
      el('option', { value: '', text: t`选择关联模型` }),
      ...(doc.buildOptions?.choices ?? []).map(choice => el('option', { value: choice.id, text: choice.label || choice.id })),
    ])
    model.value = form.model
    model.addEventListener('change', () => { form.model = model.value; paint() })
    inputs.push(model)
    const action = (name, label, restart = false) => el('button', { type: 'button', class: 'btn small',
      'data-link-build-action': restart ? 'restart' : name, text: label, onclick: () => changeLinkBuild(doc, name, restart) })
    const start = action('start', t`发送所选候选组并关联`)
    const pause = action('pause', t`暂停关联`)
    const resume = action('resume', t`继续关联`)
    const retry = action('retry', t`重试失败候选组`)
    const restart = action('start', t`重新规划并发送所选候选组`, true)
    const refresh = el('button', { type: 'button', class: 'btn small', text: t`刷新候选组`, onclick: () => readLinkBuild(doc) })
    const review = el('button', { type: 'button', class: 'btn small', text: t`审阅关联提议`, onclick: async () => {
      showCanonReview(doc)
      await readCanon(doc, true)
    } })
    const paint = () => {
      const value = doc.linkBuild
      const active = buildActive(value)
      const busy = doc.linkBusy
      const drift = value?.stopReason?.code === 'LINK_VERSION_CHANGED'
      const blockedEdit = canonDirty(doc) || relationDirty(doc) || doc.canon.busy
      inputs.forEach(input => { input.disabled = !value || active || busy })
      start.disabled = restart.disabled = busy || active || blockedEdit || !form.model || !value?.groups?.length
      pause.disabled = busy || !active
      resume.disabled = busy || active || blockedEdit || drift || !value?.id || value.status === 'completed'
      retry.disabled = busy || active || blockedEdit || drift || !value?.groups?.some(group => group.status === 'failed')
      refresh.disabled = busy
      review.disabled = busy || blockedEdit
      const coverage = value?.coverage ?? {}
      const stats = value?.stats ?? {}
      const labels = { idle: t`尚未开始`, running: t`正在关联候选组`, paused: t`已暂停`, blocked: t`已保存断点`,
        completed: t`所选候选组已处理`, completed_with_errors: t`所选候选组仍有失败` }
      const groupLabels = { pending: t`待处理`, verified: t`证据已核对`, review: t`待人工核对`, empty: t`模型未提出关联`, failed: t`失败` }
      const groups = value?.groups ?? []
      const candidateReason = reason => {
        const labels = { 'adjacent-verified-sections': t`相邻已验证分段`, 'shared-name-evidence': t`同名线索` }
        return typeof reason === 'string' ? labels[reason] ?? reason : reason.message || labels[reason.code] || reason.code
      }
      const currentGroup = groups.find(group => group.id === value?.currentGroup)
      const lastPage = Math.max(0, Math.ceil(groups.length / TIMELINE_PAGE_SIZE) - 1)
      doc.linkPage = Math.min(doc.linkPage, lastPage)
      const pageButton = (label, delta) => el('button', { type: 'button', class: 'btn small', text: label,
        disabled: delta < 0 ? doc.linkPage === 0 : doc.linkPage === lastPage, onclick: () => { doc.linkPage += delta; paint() } })
      status.replaceChildren(...[
        el('p', { class: 'relationship-build-heading', text: labels[value?.status] ?? t`正在读取关联状态…` }),
        el('p', { text: t`原文已构建 ${coverage.sourceSections ?? 0} / ${coverage.sourceTotal ?? doc.saved.coverage.total} 段；候选组已处理 ${coverage.processedGroups ?? 0} / ${coverage.totalGroups ?? groups.length}` }),
        el('p', { class: 'hint', text: t`自动通过 ${coverage.verifiedAuto ?? 0} 项 · 待人工核对 ${coverage.needsReview ?? 0} 项；候选处理不等于全本语义审校完成。` }),
        el('p', { class: 'hint', text: t`请求 ${stats.attempts ?? 0} 次 · 输入 ${stats.inputTokens ?? 0} / 输出 ${stats.outputTokens ?? 0} token · 用量未返回 ${stats.unknownUsageCalls ?? 0} 次` }),
        value?.currentGroup ? el('p', { class: 'hint', text: t`当前候选组：${currentGroup?.sectionIds?.map(canonSectionLabel).join(' + ') || value.currentGroup}` }) : null,
        value?.stopReason ? el('p', { class: 'original-error', text: buildReason(value.stopReason) }) : null,
        doc.linkError ? el('p', { class: 'original-error', role: 'alert', text: doc.linkError }) : null,
        buildDetails(doc, 'link-candidates', { class: 'link-build-candidates', open: true }, [
          el('summary', { text: t`候选组与实际发送范围（${groups.length}）` }),
          el('ol', { start: doc.linkPage * TIMELINE_PAGE_SIZE + 1 }, groups.slice(doc.linkPage * TIMELINE_PAGE_SIZE, (doc.linkPage + 1) * TIMELINE_PAGE_SIZE).map(group => el('li', {}, [
            el('b', { text: (group.sectionIds ?? []).map(canonSectionLabel).join(' + ') }),
            el('span', { class: 'hint', text: ' · ' + (groupLabels[group.status] ?? group.status) }),
            el('p', { class: 'hint', text: (group.reasons ?? []).map(candidateReason).join(' · ') }),
            group.error || group.lastStopReason ? el('p', { class: 'original-error', text: buildReason(group.lastStopReason ?? group.error) }) : null,
          ]))),
          lastPage ? el('div', { class: 'original-actions' }, [pageButton(t`上一页`, -1), el('span', { text: t`第 ${doc.linkPage + 1} / ${lastPage + 1} 页` }), pageButton(t`下一页`, 1)]) : null,
        ]),
        value?.batches?.length ? buildDetails(doc, 'link-batches', {}, [el('summary', { text: t`批次与用量记录` }), el('ul', {}, value.batches.map(batch => el('li', {}, [
          el('p', { text: t`固定模型：${batch.model}；渠道：${batch.channel}` }),
          el('p', { class: 'hint', text: t`调用上限 ${batch.maxCalls} 次；用量上限 ${batch.maxTokens} token` }),
          el('p', { class: 'hint', text: t`实际调用 ${batch.attempts ?? batch.stats?.attempts ?? 0} 次；累计用量 ${batch.totalTokens ?? batch.stats?.totalTokens ?? 0} token` }),
          batch.stopReason ? el('p', { class: 'original-error', text: buildReason(batch.stopReason) }) : null,
        ])))]) : null,
      ].filter(Boolean))
    }
    doc.linkView = { paint }
    const block = el('section', { class: 'relationship-link-build', 'data-link-build': '' }, [

      el('p', { class: 'hint', text: t`候选依据相邻已验证分段与原文同名线索规划。点击发送后，所选组内原文将发给所选模型；所有关联先进入提议，未经人工核对不会自动进入可玩结构。继续和重试会发出新请求并使用新批次预算。` }),
      el('div', { class: 'relationship-build-fields' }, [field('from', t`起始候选组`), field('to', t`结束候选组`),
        field('maxCalls', t`批次调用上限`), field('maxTokens', t`批次 token 上限`),
        el('label', { class: 'relationship-build-model' }, [el('span', { text: t`关联模型` }), model])]),
      el('div', { class: 'relationship-build-actions' }, [start, pause, resume, retry, restart, refresh, review]), status,
    ])
    paint()
    return block
  }

  async function readCanon(doc, force = false) {
    if (!buildShown(doc) || doc.canon.busy || doc.canon.value && !force) return
    doc.canon.busy = true
    doc.canon.error = ''
    try {
      doc.canon.value = await api(canonUrl(doc.saved.bookId))
      if (force && !canonDirty(doc)) doc.canon.forms = {}
    }
    catch (error) { doc.canon.error = error.message }
    finally {
      doc.canon.busy = false
      if (buildShown(doc)) renderMain()
    }
  }

  async function changeCanon(doc, action, operations = [], formKeys = [], extra = {}) {
    const canon = doc.canon
    if (canon.busy) return
    canon.busy = true
    canon.error = ''
    renderMain()
    try {
      await api(canonUrl(doc.saved.bookId), { method: 'POST', body: {
        ...extra, action, revision: canon.value?.revision ?? 0, ...(operations.length ? { operations } : {}),
      } })
      canon.value = await api(canonUrl(doc.saved.bookId))
      for (const [key, form] of Object.entries(canon.forms)) {
        if (formKeys.includes(key) || !form.dirty && !form.effects?.knowledge?.some(row => row.dirty)) delete canon.forms[key]
      }
      if (action === 'propose' && buildShown(doc)) showCanonReview(doc)
      if (dialog.open) toast(action === 'publish' ? t`已发布关系世界书版本` : action === 'sync' ? t`已同步跨章草稿`
        : action === 'propose' ? t`辅助提议已生成，尚未写入有效图谱。` : t`图谱修订已保存，请查看待核对项。`)
    } catch (error) { canon.error = error.message }
    finally {
      canon.busy = false
      if (buildShown(doc)) renderMain()
    }
  }

  const canonForm = (doc, key, make) => doc.canon.forms[key] ?? (doc.canon.forms[key] = { ...make(), dirty: false })
  function dirtyCanon(doc, form) {
    form.dirty = true
    if (!buildShown(doc)) return
    const main = $('book-main')
    for (const button of main.querySelectorAll('[data-canon-action], [data-canon-reload]')) button.disabled = true
    const discard = main.querySelector('[data-canon-discard]')
    if (discard) discard.hidden = false
  }
  const canonPersonName = (value, id) => value.people?.find(person => person.id === id)?.name || t`未知人物`
  const canonFactText = (value, id) => value.facts?.find(fact => fact.id === id)?.text || t`失效事实引用`
  const canonEventTitle = (value, id) => value.events?.find(event => event.id === id)?.title || t`失效事件引用`
  const canonSectionLabel = id => /^s\d+$/.test(id) ? t`第 ${Number(id.slice(1)) + 1} 段` : id

  function canonInput(doc, form, key, label, { type = 'text', rows, min, max, placeholder = '', wide = false, onInput } = {}) {
    const input = el(rows ? 'textarea' : 'input', { ...(rows ? { rows } : { type }), min, max,
      disabled: doc.canon.busy, placeholder, 'aria-label': label, 'data-canon-field': key })
    input.value = form[key] ?? ''
    input.addEventListener('input', () => { form[key] = type === 'number' ? input.value === '' ? '' : Number(input.value) : input.value; dirtyCanon(doc, form); onInput?.() })
    return el('label', { class: wide ? 'canon-wide' : '' }, [el('span', { text: label }), input])
  }

  function canonSelect(doc, form, key, label, items, { placeholder = t`请选择`, onChange } = {}) {
    const names = new Map()
    for (const item of items) if (item.name) names.set(item.name, (names.get(item.name) ?? 0) + 1)
    const title = item => item.name && names.get(item.name) > 1
      ? t`${item.name} · ${canonSectionLabel(item.provenance?.[0]?.sectionId || '')}` : item.name || item.text || item.title || item.id
    const select = el('select', { disabled: doc.canon.busy, 'aria-label': label, 'data-canon-field': key }, [
      el('option', { value: '', text: placeholder }), ...items.map(item => el('option', { value: item.id, text: title(item) })),
    ])
    select.value = form[key] ?? ''
    select.addEventListener('change', () => { form[key] = select.value; dirtyCanon(doc, form); onChange?.() })
    return el('label', {}, [el('span', { text: label }), select])
  }

  function canonEvidence(doc, form) {
    const value = doc.canon.value
    const ids = [...new Set([...(value?.coverage?.sectionIds ?? doc.saved.coverage.sectionIds ?? []),
      ...(value?.events ?? []).map(event => event.sectionId), ...(value?.mentions ?? []).map(mention => mention.sectionId)])]
      .filter(Boolean).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
    const source = doc.canon.sources[form.sectionId]
    return el('div', { class: 'canon-evidence-fields canon-wide' }, [
      canonSelect(doc, form, 'sectionId', t`证据所在分段`, ids.map(id => ({ id, name: canonSectionLabel(id) }))),
      el('button', { class: 'btn small ghost', type: 'button', text: t`读取这段原文`, disabled: doc.canon.busy,
        onclick: guard(async () => {
          if (!form.sectionId) { doc.canon.error = t`请先选择证据所在分段。`; renderMain(); return }
          const section = await api('/api/original-books/' + encodeURIComponent(doc.saved.bookId) + '/sections/' + encodeURIComponent(form.sectionId))
          doc.canon.sources[form.sectionId] = section
          if (buildShown(doc)) renderMain()
        }) }),
      canonInput(doc, form, 'quote', t`连续原文引文`, { rows: 3, wide: true, placeholder: t`从原文复制能证明这次修订的连续文字` }),
      source ? el('details', { class: 'original-source canon-wide', open: true }, [
        el('summary', { text: source.title || canonSectionLabel(form.sectionId) }), el('pre', { text: source.text }),
      ]) : null,
    ])
  }

  function canonSources(provenance, title = t`查看原文出处`) {
    const sources = Array.isArray(provenance) ? provenance.filter(source => source && typeof source === 'object') : []
    if (!sources.length) return null
    return el('details', { class: 'original-source' }, [el('summary', { text: title }),
      ...sources.map(source => source.kind === 'legacy-author' ? el('p', { class: 'hint', text: t`保留的作者手工关系` }) : el('div', {}, [
        el('p', { class: 'hint', text: t`${canonSectionLabel(source.sectionId || '')} · 原文位置 ${source.start ?? '—'}–${source.end ?? '—'}` }),
        el('pre', { text: typeof source.quote === 'string' ? source.quote : '' }),
      ])),
    ])
  }

  function canonActionButton(doc, label, operations, formKeys = [], attrs = {}) {
    return el('button', { class: 'btn small', type: 'button', disabled: doc.canon.busy, text: label,
      onclick: () => changeCanon(doc, 'revise', operations(), formKeys), ...attrs })
  }

  function renderCanonPeople(doc) {
    const canon = doc.canon
    const value = canon.value
    const people = value.people ?? []
    const filtered = people.filter(person => matchesTerms([person.name, ...(person.aliases ?? []).map(alias => typeof alias === 'string' ? alias : alias.name)].join(' '), searchTerms(canon.query)))
    const { item: person, picker } = renderCanonPicker(doc, filtered, 'personId', t`图谱人物`)
    if (!person) return [el('p', { class: 'canon-empty', text: t`没有匹配人物。同步已分析分段后再查看。` })]
    const key = 'person:' + person.id
    const form = canonForm(doc, key, () => ({ alias: '', mergeId: '', splitName: '', mentionIds: [], sectionId: '', quote: '' }))
    const mentions = (value.mentions ?? []).filter(mention => (person.mentionIds ?? []).includes(mention.id))
    const evidence = () => ({ sectionId: form.sectionId, quote: form.quote.trim() })
    const split = () => ({ type: 'splitPerson', personId: person.id, mentionIds: form.mentionIds, ...(form.splitName.trim() ? { name: form.splitName.trim() } : {}) })
    const knowledge = (value.events ?? []).flatMap(event => (event.effects?.knowledge ?? []).filter(row => row.personId === person.id).map(row => ({ ...row, event })))
    const relations = (value.relations ?? []).filter(relation => relation.from === person.id || relation.to === person.id)
    const detail = el('section', { class: 'canon-editor', 'data-canon-person-detail': person.id }, [
      el('h5', { text: person.name }),
      (person.aliases ?? []).length ? el('ul', { class: 'canon-plain-list' }, person.aliases.map(alias => el('li', {}, [
        el('strong', { text: typeof alias === 'string' ? alias : alias.name }), canonSources(alias.provenance),
      ]))) : null,
      ...(person.states ?? []).map(state => el('div', {}, [
        el('p', { text: t`原文位置 ${state.from}–${state.to ?? '…'}：${state.summary}` }), canonSources(state.provenance),
      ])),
      knowledge.length ? el('details', { class: 'relationship-details', open: true }, [
        el('summary', { text: t`人物获知记录（${knowledge.length}）` }),
        ...knowledge.map(row => renderCanonKnowledge(value, row, row.event.title)),
      ]) : null,
      relations.length ? el('details', { class: 'relationship-details', open: true }, [
        el('summary', { text: t`人物关系（${relations.length}）` }),
        ...relations.map(relation => el('div', { class: 'canon-knowledge' }, [
          el('p', { text: t`${canonPersonName(value, relation.from)} — ${canonPersonName(value, relation.to)}：${relation.text}` }),
          canonSources(relation.provenance),
        ])),
      ]) : null,
      el('details', { class: 'relationship-details', open: Boolean(form.aliasOpen), ontoggle: event => { form.aliasOpen = event.currentTarget.open } }, [
        el('summary', { text: t`别名与合并` }),
        el('p', { class: 'hint', text: t`人物别名仅在有原文证据时合并；同名人物可按提及拆开。` }),
        el('div', { class: 'canon-fields' }, [
          canonInput(doc, form, 'alias', t`添加别名`),
          canonActionButton(doc, t`保存别名`, () => [{ type: 'alias', personId: person.id, name: form.alias.trim(), evidence: evidence() }], [key], { 'data-canon-add-alias': '' }),
          canonSelect(doc, form, 'mergeId', t`合并另一个人物`, people.filter(row => row.id !== person.id)),
          canonActionButton(doc, t`按证据合并`, () => [{ type: 'mergePeople', personIds: [person.id, form.mergeId], targetId: person.id, evidence: evidence() }], [key], { 'data-canon-merge': '' }),
          canonEvidence(doc, form),
        ]),
      ]),
      el('details', { class: 'relationship-details', open: Boolean(form.splitOpen), ontoggle: event => { form.splitOpen = event.currentTarget.open } }, [
        el('summary', { text: t`提及与拆分（${mentions.length}）` }),
        el('p', { class: 'hint', text: t`选择属于另一个人的部分提及。拆分后会重新连接这些提及对应的事件与情报。` }),
        ...mentions.map(mention => el('div', { class: 'canon-mention' }, [
          el('label', { class: 'check-row' }, [el('input', { type: 'checkbox', checked: form.mentionIds.includes(mention.id), disabled: canon.busy,
            'data-canon-mention': mention.id, onchange: event => {
              form.mentionIds = event.target.checked ? [...form.mentionIds, mention.id] : form.mentionIds.filter(id => id !== mention.id)
              dirtyCanon(doc, form)
            } }), el('span', { text: t`${mention.name} · ${canonSectionLabel(mention.sectionId)}` })]),
          canonSources(mention.provenance),
        ])),
        canonInput(doc, form, 'splitName', t`拆出人物名称`),
        canonActionButton(doc, t`拆出选中提及`, () => [split()], [key], { 'data-canon-split': '', disabled: canon.busy || mentions.length < 2 }),
      ]),

    ])
    return [picker, detail]
  }

  function renderCanonPicker(doc, items, key, label, list = doc.canon) {
    const names = new Map()
    for (const item of items) if (item.name) names.set(item.name, (names.get(item.name) ?? 0) + 1)
    const lastPage = Math.max(0, Math.ceil(items.length / TIMELINE_PAGE_SIZE) - 1)
    list.page = Math.min(list.page, lastPage)
    const shown = items.slice(list.page * TIMELINE_PAGE_SIZE, (list.page + 1) * TIMELINE_PAGE_SIZE)
    const selected = shown.find(item => item.id === list[key]) ?? shown[0]
    const pick = (id, refocus) => {
      list[key] = id
      renderCanonBrowser(doc)
      if (refocus) $('book-main').querySelector('.canon-choice[aria-pressed="true"]')?.focus({ preventScroll: true })
    }
    const picker = el('nav', { class: 'canon-picker', 'aria-label': label }, [
      ...shown.map(item => el('button', {
        class: 'canon-choice', type: 'button', 'aria-pressed': String(item === selected), 'data-canon-item': item.id,
        text: item.name && names.get(item.name) > 1
          ? t`${item.name} · ${canonSectionLabel(item.provenance?.[0]?.sectionId || '')}` : item.name || item.title,
        onclick: event => pick(item.id, event.currentTarget === document.activeElement),
      })),
      items.length > TIMELINE_PAGE_SIZE ? el('div', { class: 'relationship-timeline-pages' }, [
        el('button', { class: 'btn small ghost', type: 'button', text: t`上一页`, disabled: list.page === 0, onclick: () => { list.page--; pick('', true) } }),
        el('span', { class: 'hint', text: t`第 ${list.page + 1} / ${lastPage + 1} 页` }),
        el('button', { class: 'btn small ghost', type: 'button', text: t`下一页`, disabled: list.page === lastPage, onclick: () => { list.page++; pick('', true) } }),
      ]) : null,
    ])
    return { item: selected, picker }
  }

  function renderCanonKnowledge(value, row, title = '') {
    const kinds = { heard: t`亲耳听见`, witnessed: t`亲眼见到`, told: t`亲口告知`, public: t`公开信息`, reported: t`转述`, inferred: t`推测`, uncertain: t`待核对` }
    return el('div', { class: 'canon-knowledge' }, [
      el('p', { text: t`${canonPersonName(value, row.personId)} · ${kinds[row.kind] || row.kind} · ${canonFactText(value, row.factId)}` }),
      el('p', { class: 'hint', text: t`获知位置 ${row.learnedAt ?? '—'} · 事件位置 ${row.eventTime ?? '—'} · 作品透露位置 ${row.sourceRevealAt ?? '—'}` }),
      title ? el('p', { class: 'hint', text: title }) : null,
      canonSources(row.provenance),
    ])
  }

  function renderCanonEventForm(doc, event) {
    const value = doc.canon.value
    const key = 'event:' + event.id
    const formJson = input => JSON.stringify(input, (field, entry) => field === 'dirty' || field === 'open' ? undefined : entry)
    const form = canonForm(doc, key, () => {
      const effects = structuredClone(event.effects ?? { facts: [], knowledge: [] })
      effects.knowledge = (effects.knowledge ?? []).map(row => ({ ...row,
        sectionId: row.provenance?.[0]?.sectionId ?? event.sectionId, quote: row.provenance?.[0]?.quote ?? '' }))
      const groups = structuredClone(event.preconditions?.anyOf ?? [])
      return { eventTime: event.eventTime ?? event.start, sourceRevealAt: event.sourceRevealAt ?? event.end,
        groups, effects, initialGroups: formJson(groups), initialEffects: formJson(effects),
        initialEventTime: event.eventTime ?? event.start, initialSourceRevealAt: event.sourceRevealAt ?? event.end,
        sectionId: event.sectionId, quote: event.provenance?.[0]?.quote ?? '' }
    })
    if (!form.effects.facts) form.effects.facts = []
    if (!form.effects.knowledge) form.effects.knowledge = []
    const redraw = work => { work(); dirtyCanon(doc, form); renderMain() }
    const facts = value.facts ?? []
    const boolSelect = (item, label) => {
      const input = el('select', { disabled: doc.canon.busy, 'aria-label': label }, [
        el('option', { value: 'true', text: t`成立` }), el('option', { value: 'false', text: t`不成立` }),
      ])
      input.value = String(item.value !== false)
      input.addEventListener('change', () => { item.value = input.value === 'true'; dirtyCanon(doc, form) })
      return el('label', {}, [el('span', { text: label }), input])
    }
    const factRow = (item, remove) => el('div', { class: 'canon-inline-fields' }, [
      canonSelect(doc, item, 'factId', t`事实条件`, facts, { onChange: () => { dirtyCanon(doc, form) } }),
      boolSelect(item, t`成立状态`),
      el('button', { class: 'btn small ghost', type: 'button', disabled: doc.canon.busy, text: t`移除`, onclick: () => redraw(remove) }),
    ])
    return el('details', { class: 'relationship-details canon-event-form', open: Boolean(form.open), ontoggle: change => { form.open = change.currentTarget.open } }, [
      el('summary', { text: t`编辑前置条件、后果与知情` }),
      el('p', { class: 'hint', text: t`同一路径中的条件须全部满足；不同路径满足任意一条即可。没有前置条件的事件可独立发生。` }),
      el('p', { class: 'hint', text: t`证据须包含所引用事实的原文短语；每位获知者分别填写能证明其实际获知的引文。` }),
      ...form.groups.map((group, index) => el('fieldset', { class: 'canon-condition-group' }, [
        el('legend', { text: t`可行路径 ${index + 1}` }),
        ...(group.allOf ?? []).map((item, itemIndex) => factRow(item, () => group.allOf.length === 1 ? form.groups.splice(index, 1) : group.allOf.splice(itemIndex, 1))),
        el('div', { class: 'original-actions' }, [
          el('button', { class: 'btn small', type: 'button', text: t`添加必要条件`, disabled: doc.canon.busy, onclick: () => redraw(() => group.allOf.push({ factId: '', value: true })) }),
          el('button', { class: 'btn small ghost', type: 'button', text: t`移除这条路径`, disabled: doc.canon.busy, onclick: () => redraw(() => form.groups.splice(index, 1)) }),
        ]),
      ])),
      el('button', { class: 'btn small', type: 'button', text: t`添加替代路径`, disabled: doc.canon.busy, onclick: () => redraw(() => form.groups.push({ allOf: [{ factId: '', value: true }] })) }),
      el('h5', { text: t`事件确认后的事实` }),
      ...form.effects.facts.map((item, index) => factRow(item, () => form.effects.facts.splice(index, 1))),
      el('button', { class: 'btn small', type: 'button', text: t`添加事实结果`, disabled: doc.canon.busy, onclick: () => redraw(() => form.effects.facts.push({ factId: '', value: true })) }),
      el('h5', { text: t`事件确认后的获知者` }),
      ...form.effects.knowledge.map((row, index) => el('div', { class: 'canon-condition-group canon-fields' }, [
        canonSelect(doc, row, 'personId', t`获知人物`, value.people ?? [], { onChange: () => { dirtyCanon(doc, form) } }),
        canonSelect(doc, row, 'factId', t`获知事实`, facts, { onChange: () => { dirtyCanon(doc, form) } }),
        canonSelect(doc, row, 'kind', t`获知方式`, [
          { id: 'heard', name: t`亲耳听见` }, { id: 'witnessed', name: t`亲眼见到` }, { id: 'told', name: t`亲口告知` },
          { id: 'reported', name: t`转述` }, { id: 'public', name: t`公开信息` },
        ], { onChange: () => { dirtyCanon(doc, form) } }),
        canonInput(doc, row, 'learnedAt', t`获知原文位置`, { type: 'number', min: 0, onInput: () => dirtyCanon(doc, form) }),
        canonEvidence(doc, row),
        el('button', { class: 'btn small ghost', type: 'button', text: t`移除`, disabled: doc.canon.busy, onclick: () => redraw(() => form.effects.knowledge.splice(index, 1)) }),
      ])),
      el('button', { class: 'btn small', type: 'button', text: t`添加获知者`, disabled: doc.canon.busy,
        onclick: () => redraw(() => form.effects.knowledge.push({ personId: '', factId: '', kind: 'heard', learnedAt: event.end,
          eventTime: event.eventTime ?? event.start, sourceRevealAt: event.sourceRevealAt ?? event.end, sectionId: event.sectionId, quote: '' })) }),
      el('div', { class: 'canon-fields' }, [
        canonInput(doc, form, 'eventTime', t`事件发生位置`, { type: 'number', min: 0 }),
        canonInput(doc, form, 'sourceRevealAt', t`作品透露位置`, { type: 'number', min: 0 }),
        canonEvidence(doc, form),
      ]),
      canonActionButton(doc, t`保存事件修订`, () => [{ type: 'event', eventId: event.id,
        ...(form.eventTime !== form.initialEventTime ? { eventTime: form.eventTime } : {}),
        ...(form.sourceRevealAt !== form.initialSourceRevealAt ? { sourceRevealAt: form.sourceRevealAt } : {}),
        ...(formJson(form.groups) !== form.initialGroups ? { preconditions: { anyOf: form.groups } } : {}),
        ...(formJson(form.effects) !== form.initialEffects ? { effects: {
          facts: form.effects.facts, knowledge: form.effects.knowledge.map(row => ({ ...row, evidence: { sectionId: row.sectionId, quote: row.quote.trim() } })),
        } } : {}),
        evidence: { sectionId: form.sectionId, quote: form.quote.trim() } }], [key], { 'data-canon-save-event': '' }),
    ])
  }

  function renderCanonEvents(doc) {
    const canon = doc.canon
    const value = canon.value
    const events = value.events ?? []
    const filtered = events.filter(event => matchesTerms([event.title, ...(event.people ?? []).map(id => canonPersonName(value, id))].join(' '), searchTerms(canon.query)))
    const { item: event, picker } = renderCanonPicker(doc, filtered, 'eventId', t`图谱事件`)
    if (!event) return [el('p', { class: 'canon-empty', text: t`没有匹配事件。同步已分析分段后再查看。` })]
    const describeFact = item => item.value === false ? t`不成立：${canonFactText(value, item.factId)}` : canonFactText(value, item.factId)
    const paths = event.preconditions?.anyOf ?? []
    const causes = (value.causes ?? []).filter(cause => cause.from === event.id || cause.to === event.id)
    const causeKey = 'cause:' + event.id
    const causeForm = canonForm(doc, causeKey, () => ({ targetId: '', kind: 'influence', sectionId: event.sectionId, quote: '' }))
    const factKey = 'fact:' + event.id
    const factForm = canonForm(doc, factKey, () => ({ text: '', eventTime: event.eventTime ?? event.start, sourceRevealAt: event.sourceRevealAt ?? event.end, public: false, sectionId: event.sectionId, quote: '' }))
    const mergeKey = 'merge-event:' + event.id
    const mergeForm = canonForm(doc, mergeKey, () => ({ otherId: '', sectionId: event.sectionId, quote: '' }))
    const detail = el('section', { class: 'canon-editor', 'data-canon-event-detail': event.id }, [
      el('h5', { text: event.title }),
      el('p', { class: 'hint', text: t`参与人物：${(event.people ?? []).map(id => canonPersonName(value, id)).join(t`、`) || t`无`}` }),
      el('p', { class: 'hint', text: t`事件位置 ${event.eventTime ?? event.start} · 作品透露位置 ${event.sourceRevealAt ?? event.end}` }),
      canonSources(event.provenance),
      event.sourceOccurrences?.length ? el('details', { class: 'original-source' }, [
        el('summary', { text: t`合并的原文事件（${event.sourceOccurrences.length}）` }),
        ...event.sourceOccurrences.map(occurrence => el('div', {}, [
          el('p', { class: 'hint', text: t`${occurrence.title || event.title} · ${canonSectionLabel(occurrence.sectionId || event.sectionId)}` }),
          canonSources(occurrence.provenance),
        ])),
      ]) : null,
      el('h5', { text: t`前置条件` }),
      paths.length ? el('p', { class: 'hint', text: t`满足任一路径即可开始；同一路径内的条件需全部成立。` }) : null,
      paths.length ? el('ul', {}, paths.map((group, index) => el('li', { text: index === 0
        ? t`路径 ${index + 1}：${(group.allOf ?? []).map(describeFact).join(t`，并且 `) || t`无需条件`}`
        : t`或者路径 ${index + 1}：${(group.allOf ?? []).map(describeFact).join(t`，并且 `) || t`无需条件`}` })))
        : el('p', { class: 'hint', text: t`无需条件，可独立发生。` }),
      el('h5', { text: t`事件后果` }),
      el('ul', {}, (event.effects?.facts ?? []).map(item => el('li', { text: describeFact(item) }))),
      ...(event.effects?.knowledge ?? []).map(row => renderCanonKnowledge(value, row)),
      causes.length ? el('details', { class: 'relationship-details', open: true }, [
        el('summary', { text: t`跨章因果与影响` }),
        ...causes.map(cause => el('div', {}, [
          el('p', { text: t`${canonEventTitle(value, cause.from)} → ${canonEventTitle(value, cause.to)}（${cause.kind === 'necessary' ? t`必要条件` : t`可能影响`}）` }),
          canonSources(cause.provenance),
        ])),
      ]) : null,
      renderCanonEventForm(doc, event),
      el('details', { class: 'relationship-details', open: Boolean(mergeForm.open), ontoggle: change => { mergeForm.open = change.currentTarget.open } }, [
        el('summary', { text: t`合并同一事件的重复记录` }),
        el('p', { class: 'hint', text: t`仅合并原文明示为同一次事件或对它的回忆、再述；发生先后或标题相似不足以证明相同。` }),
        el('div', { class: 'canon-fields' }, [
          canonSelect(doc, mergeForm, 'otherId', t`要并入的事件记录`, events.filter(row => row.id !== event.id)),
          canonEvidence(doc, mergeForm),
        ]),
        canonActionButton(doc, t`按证据合并事件`, () => [{ type: 'mergeEvents', eventIds: [event.id, mergeForm.otherId], targetId: event.id,
          evidence: { sectionId: mergeForm.sectionId, quote: mergeForm.quote.trim() } }], [mergeKey], { 'data-canon-merge-events': '' }),
      ]),
      el('details', { class: 'relationship-details', open: Boolean(causeForm.open), ontoggle: change => { causeForm.open = change.currentTarget.open } }, [
        el('summary', { text: t`添加跨章连接` }),
        el('div', { class: 'canon-fields' }, [
          canonSelect(doc, causeForm, 'targetId', t`受影响事件`, events.filter(row => row.id !== event.id)),
          canonSelect(doc, causeForm, 'kind', t`连接含义`, [{ id: 'necessary', name: t`必要条件` }, { id: 'influence', name: t`可能影响` }]),
          canonEvidence(doc, causeForm),
        ]),
        canonActionButton(doc, t`保存跨章连接`, () => [{ type: 'cause', from: event.id, to: causeForm.targetId,
          kind: causeForm.kind, evidence: { sectionId: causeForm.sectionId, quote: causeForm.quote.trim() } }], [causeKey], { 'data-canon-save-cause': '' }),
      ]),
      el('details', { class: 'relationship-details', open: Boolean(factForm.open), ontoggle: change => { factForm.open = change.currentTarget.open } }, [
        el('summary', { text: t`添加可引用事实` }),
        el('div', { class: 'canon-fields' }, [
          canonInput(doc, factForm, 'text', t`事实内容`, { rows: 2, wide: true }),
          canonInput(doc, factForm, 'eventTime', t`事实发生位置`, { type: 'number', min: 0 }),
          canonInput(doc, factForm, 'sourceRevealAt', t`作品透露位置`, { type: 'number', min: 0 }),
          el('label', { class: 'check-row canon-wide' }, [el('input', { type: 'checkbox', checked: factForm.public, disabled: canon.busy,
            onchange: change => { factForm.public = change.target.checked; dirtyCanon(doc, factForm) } }), el('span', { text: t`这是公开信息（仍受时间点约束）` })]),
          canonEvidence(doc, factForm),
        ]),
        canonActionButton(doc, t`保存事实`, () => [{ type: 'fact', fact: { text: factForm.text.trim(), eventTime: factForm.eventTime,
          sourceRevealAt: factForm.sourceRevealAt, public: factForm.public }, evidence: { sectionId: factForm.sectionId, quote: factForm.quote.trim() } }], [factKey], { 'data-canon-save-fact': '' }),
      ]),
    ])
    return [picker, detail]
  }

  function renderCanonReview(doc) {
    const value = doc.canon.value
    const rowsOf = rows => Array.isArray(rows) ? rows : []
    const terms = searchTerms(doc.canon.query)
    const operationLabel = operation => {
      if (operation.type === 'alias') return t`为 ${canonPersonName(value, operation.personId)} 添加别名：${operation.name}`
      if (operation.type === 'mergePeople') return t`合并人物：${rowsOf(operation.personIds).map(id => canonPersonName(value, id)).join(t`、`)}`
      if (operation.type === 'splitPerson') return t`从 ${canonPersonName(value, operation.personId)} 拆出 ${operation.mentionIds?.length ?? 0} 处提及`
      if (operation.type === 'event') return t`修订事件：${canonEventTitle(value, operation.eventId)}`
      if (operation.type === 'fact') return t`新增或修订事实：${operation.fact?.text || ''}`
      if (operation.type === 'cause') return t`${canonEventTitle(value, operation.from)} → ${canonEventTitle(value, operation.to)}（${operation.kind === 'necessary' ? t`必要条件` : t`可能影响`}）`
      if (operation.type === 'personState') return t`${canonPersonName(value, operation.personId)}：${operation.summary}`
      return t`未识别的提议类型，请核对后决定是否采用。`
    }
    const proposals = (value.proposals ?? []).map(proposal => ({
      id: proposal.id, proposal, title: rowsOf(proposal.operations).map(operationLabel).join(' · '),
    })).filter(item => matchesTerms(item.title, terms))
    const rows = (value.pendingReview ?? []).filter(row => row.code !== 'MODEL_PROPOSAL' && matchesTerms([row.code, row.message, row.raw?.name, row.raw?.fact?.text].filter(Boolean).join(' '), terms))
      .map(row => ({ id: row.id, row, title: row.message || row.code }))
    const { item, picker } = renderCanonPicker(doc, [...proposals, ...rows], 'reviewId', t`待核对`)
    const proposal = item?.proposal
    const row = item?.row
    const detail = proposal
      ? el('article', { class: 'canon-editor', 'data-canon-model-proposal': proposal.id }, [
        el('h5', { text: t`模型辅助提议（待人工决定）` }),
        el('p', { class: 'hint', text: t`模型 ${proposal.model} · ${proposal.sectionIds.map(canonSectionLabel).join(t`、`)}` }),
        ...proposal.operations.map(operation => el('div', { class: 'canon-proposed-operation' }, [
          el('p', { text: operationLabel(operation) }),
          operation.evidence ? canonSources([operation.evidence]) : null,
          operation.preconditions ? el('p', { class: 'hint', text: t`前置路径：${rowsOf(operation.preconditions.anyOf).map(group => rowsOf(group?.allOf).map(item => canonFactText(value, item?.factId)).join(t`，并且 `)).join(t`；或者 `)}` }) : null,
          rowsOf(operation.effects?.facts).length ? el('ul', {}, operation.effects.facts.filter(Boolean).map(item => el('li', { text: item.value === false ? t`不成立：${canonFactText(value, item.factId)}` : canonFactText(value, item.factId) }))) : null,
          ...rowsOf(operation.effects?.knowledge).filter(Boolean).map(row => renderCanonKnowledge(value, { ...row, provenance: row.evidence ? [row.evidence] : [] })),
        ])),
        el('p', { class: 'hint', text: proposal.usage
          ? t`本次输入 ${proposal.usage.prompt ?? proposal.usage.input ?? proposal.usage.prompt_tokens ?? 0} / 输出 ${proposal.usage.output ?? proposal.usage.completion_tokens ?? 0} token`
          : t`本次模型未返回用量。` }),
        el('div', { class: 'original-actions' }, [
          canonActionButton(doc, t`接受并核对证据`, () => [{ type: 'acceptProposal', proposalId: proposal.id }], [], { 'data-canon-proposal-accept': proposal.id }),
          canonActionButton(doc, t`拒绝此提议`, () => [{ type: 'rejectProposal', proposalId: proposal.id }], [], { 'data-canon-proposal-reject': proposal.id }),
        ]),
      ]) : row ? el('article', { class: 'canon-editor', 'data-canon-review': row.id }, [
        el('p', { class: 'hint', text: t`这条记录未通过证据或结构核对。请补充证据后重新保存。` }),
        el('p', { text: row.message || row.code }),
        row.raw?.evidence?.quote ? canonSources([row.raw.evidence]) : null,
        row.operationId ? canonActionButton(doc, t`撤销这次修订`, () => [{ type: 'removeOperation', operationId: row.operationId }], [], { 'data-canon-remove-operation': row.operationId }) : null,
      ]) : null
    return [
      ...(detail ? [picker, detail] : [el('p', { class: 'canon-empty', text: t`没有匹配的待核对项。` })]),
      value.coverage?.analyzed ? el('details', { class: 'book-panel canon-wide', open: Boolean(doc.canon.qualityOpen),
        ontoggle: event => { doc.canon.qualityOpen = event.currentTarget.open } }, [
        el('summary', { text: t`分段抽检` }),
        el('div', { class: 'book-panel-body' }, [renderCanonQuality(value)]),
      ]) : null,
    ]
  }

  function renderCanonAssist(doc) {
    const canon = doc.canon
    const assist = canon.assist ?? (canon.assist = { sectionIds: ['', '', ''], model: doc.buildOptions?.defaultModel || '' })
    const submit = el('button', { class: 'btn small', type: 'button', text: t`模型辅助核对（发送所选分段）`, 'data-canon-action': 'propose', onclick: () => {
      const sectionIds = [...new Set(assist.sectionIds.filter(Boolean))]
      if (!sectionIds.length || sectionIds.length > 3 || !assist.model) return
      return changeCanon(doc, 'propose', [], [], { sectionIds, model: assist.model })
    } })
    const ready = () => { submit.disabled = canon.busy || canonDirty(doc) || !assist.model || !assist.sectionIds.some(Boolean) }
    const sections = Array.from({ length: doc.saved.coverage.total }, (_, index) => ({ id: 's' + index, name: canonSectionLabel('s' + index) }))
    const fields = assist.sectionIds.map((id, index) => {
      const select = el('select', { disabled: canon.busy, 'data-canon-assist-section': index }, [
        el('option', { value: '', text: t`不发送` }), ...sections.map(section => el('option', { value: section.id, text: section.name })),
      ])
      select.value = id
      select.addEventListener('change', () => { assist.sectionIds[index] = select.value; ready() })
      return el('label', {}, [el('span', { text: t`原文分段 ${index + 1}` }), select])
    })
    const model = el('select', { disabled: canon.busy, 'data-canon-assist-model': '' }, [
      el('option', { value: '', text: t`选择构建模型` }),
      ...(doc.buildOptions?.choices ?? []).map(choice => el('option', { value: choice.id, text: choice.label || choice.id })),
    ])
    model.value = assist.model
    model.addEventListener('change', () => { assist.model = model.value; ready() })
    ready()
    return el('details', { class: 'relationship-details canon-assist', open: Boolean(assist.open), ontoggle: event => { assist.open = event.currentTarget.open } }, [
      el('summary', { text: t`可选：模型辅助跨章核对` }),
      el('p', { class: 'hint', text: t`点击后会发送最多 3 个所选原文分段给指定模型。结果只进入待审提议；接受时仍需通过证据核对。` }),
      el('div', { class: 'canon-fields' }, [...fields, el('label', {}, [el('span', { text: t`构建模型` }), model])]),
      submit,
    ])
  }

  async function openCanonVersion(doc, versionId) {
    if (document.getElementById('canon-version-dialog')) return
    const viewer = el('dialog', { id: 'canon-version-dialog', class: 'dialog canon-version-dialog', 'aria-label': t`已发布图谱` })
    const body = el('div', { class: 'canon-version-body' })
    viewer.append(el('button', { class: 'btn ghost icon dialog-x', type: 'button', text: '×', 'aria-label': t`关闭`, onclick: () => viewer.close() }), body)
    viewer.addEventListener('close', () => viewer.remove(), { once: true })
    document.body.append(viewer)
    viewer.showModal()
    body.append(el('p', { role: 'status', text: t`正在读取跨章图谱…` }))
    try {
      const version = await api(canonUrl(doc.saved.bookId) + '/versions/' + encodeURIComponent(versionId))
      if (!viewer.open) return
      const results = el('div', { class: 'canon-version-results' })
      const draw = query => {
        const terms = searchTerms(query)
        const events = (version.events ?? []).filter(event => matchesTerms([event.title, ...(event.people ?? []).map(id => canonPersonName(version, id))].join(' '), terms))
        const people = (version.people ?? []).filter(person => matchesTerms([person.name, ...(person.aliases ?? []).map(alias => alias.name)].join(' '), terms))
        results.replaceChildren(...[
          el('details', { class: 'relationship-details' }, [el('summary', { text: t`人物（${people.length}）` }),
            ...people.slice(0, 100).map(person => el('div', {}, [el('h5', { text: person.name }),
              el('p', { class: 'hint', text: (person.aliases ?? []).map(alias => alias.name).join(t`、`) }), canonSources(person.provenance)])),
          ]),
          el('h4', { text: t`事件（${events.length}）` }),
          ...events.slice(0, 100).map(event => el('article', { class: 'canon-condition-group' }, [
            el('div', { class: 'relationship-event-head' }, [el('strong', { text: event.title }),
              el('button', { class: 'btn small', type: 'button', text: t`从此版本开局`, 'data-canon-version-start': event.id,
                disabled: Boolean(event.reviewRequired), onclick: () => { viewer.close(); openReference(doc.saved, event, versionId) } }),
            ]),
            canonSources(event.provenance),
            ...(event.effects?.knowledge ?? []).map(row => renderCanonKnowledge(version, row)),
          ])),
          events.length > 100 || people.length > 100 ? el('p', { class: 'hint', text: t`仅显示前 100 项，请用搜索缩小范围。` }) : null,
        ].filter(Boolean))
      }
      const search = searchBox(el, { label: t`查找跨章人物或事件`, placeholder: t`搜索人物、别名、事件或待核对项`, onInput: draw })
      body.replaceChildren(...[el('h3', { text: t`已发布图谱` }),
        el('p', { class: 'hint', text: t`版本 ${versionId} · 修订 ${version.revision} · 只读` }), renderCanonQuality(version), search.box, results].filter(Boolean))
      draw('')
    } catch (error) { if (viewer.open) body.replaceChildren(el('p', { class: 'original-error', role: 'alert', text: error.message })) }
  }

  function renderCanonQuality(value) {
    if (!value?.coverage?.analyzed) return null
    const rows = Array.isArray(value.extractionReview) ? value.extractionReview : []
    const list = el('div', { class: 'canon-extraction-sections' })
    let page = 0
    const draw = () => {
      const totalPages = Math.max(1, Math.ceil(rows.length / TIMELINE_PAGE_SIZE))
      list.replaceChildren(...[
        ...rows.slice(page * TIMELINE_PAGE_SIZE, (page + 1) * TIMELINE_PAGE_SIZE).map(row => {
          const counts = row.counts ?? {}
          const rejected = Object.values(row.rejected ?? {}).reduce((total, count) => total + (Number.isFinite(count) ? count : 0), 0)
          return el('details', { class: 'canon-extraction-section', 'data-canon-extraction-section': row.sectionId }, [
            el('summary', { text: t`${canonSectionLabel(row.sectionId)} · 仍需语义抽检` }),
            el('p', { class: 'hint', text: t`已提取：人物 ${counts.people ?? 0} · 事件 ${counts.events ?? 0} · 知情 ${counts.knowledge ?? 0} · 因果 ${counts.causes ?? 0} · 关系 ${counts.relations ?? 0}` }),
            rejected ? el('p', { class: 'hint', text: t`未通过提取校验的记录：${rejected} 项` }) : null,
            el('ul', {}, (row.issues ?? []).map(issue => el('li', { text: issue.message || issue.code }))),
          ])
        }),
        totalPages > 1 ? el('div', { class: 'relationship-timeline-pages' }, [
          el('button', { class: 'btn small ghost', type: 'button', text: t`上一页`, disabled: page === 0, onclick: () => { page--; draw() } }),
          el('span', { class: 'hint', text: t`第 ${page + 1} / ${totalPages} 页` }),
          el('button', { class: 'btn small ghost', type: 'button', text: t`下一页`, disabled: page === totalPages - 1, onclick: () => { page++; draw() } }),
        ]) : null,
      ].filter(Boolean))
    }
    draw()
    return el('section', { class: 'canon-quality', 'data-canon-extraction-review': '' }, [
      el('h5', { text: t`构建质量与抽检` }),
      el('p', { text: t`出处覆盖 ${value.coverage.analyzed} / ${value.coverage.total} 段 · 图谱事件 ${value.events?.length ?? 0} 个` }),
      el('p', { class: 'hint', text: t`目前只确认所列记录的原文出处，仍需逐段核对语义完整度。提取数为 0 时，应回看原文核对是否遗漏；这里不代表全书已审校。` }),
      rows.length ? el('details', { class: 'canon-extraction-list' }, [
        el('summary', { text: t`查看分段抽检提醒（${rows.length}）` }), list,
      ]) : el('p', { class: 'hint', text: t`此版本尚无逐段语义抽检记录。` }),
    ])
  }

  function renderCanonSettings(doc) {
    const canon = doc.canon
    const value = canon.value
    const dirty = canonDirty(doc)
    const events = new Map(doc.saved.events.map(event => [event.id, event]))
    const eventOf = id => events.get(id)
    return el('div', { class: 'canon-settings' }, [
      el('section', { class: 'canon-version-settings' }, [
        el('h4', { text: t`跨章关系图谱` }),
        el('p', { class: 'hint', text: t`发布后，新开局使用该版本；已开的局保留原版本。` }),
        value ? el('p', { class: 'hint', text: t`草稿修订 ${value.revision} · 已发布版本 ${value.publishedVersionId || t`无`} · 人物 ${value.people?.length ?? 0} · 事件 ${value.events?.length ?? 0} · 待核对 ${value.pendingReview?.length ?? 0}` }) : null,
        el('div', { class: 'original-actions' }, [
          el('button', { class: 'btn small primary', type: 'button', text: t`发布此版本`, disabled: canon.busy || dirty || !value?.events?.length || relationDirty(doc), 'data-canon-action': 'publish', onclick: () => changeCanon(doc, 'publish') }),
          el('button', { class: 'btn small ghost', type: 'button', text: t`重新读取图谱`, disabled: canon.busy || dirty, 'data-canon-reload': '', onclick: () => readCanon(doc, true) }),
        ]),
        value?.versions?.length ? el('details', { class: 'canon-versions', open: Boolean(canon.versionsOpen),
          ontoggle: event => { canon.versionsOpen = event.currentTarget.open } }, [
          el('summary', { text: t`已发布版本记录` }),
          el('ul', {}, value.versions.map(version => el('li', {}, [
            el('span', { text: t`${version.versionId} · 修订 ${version.revision} · ${version.publishedAt}` }),
            el('button', { class: 'btn small ghost', type: 'button', text: t`回看此版本`, 'data-canon-version': version.versionId, onclick: () => openCanonVersion(doc, version.versionId) }),
          ]))),
        ]) : null,
      ]),
      relationDirty(doc) ? el('p', { class: 'hint', text: t`请先保存普通世界书挂载和手动因果，再同步或发布图谱。` }) : null,
      renderRelationshipLinks(doc, eventOf),
      renderRelationshipMounts(doc, eventOf),
    ])
  }

  function canonContents(doc) {
    const canon = doc.canon
    if (canon.tab === 'settings') return [renderCanonSettings(doc)]
    if (doc.sourceEvents.open) return renderRelationshipTimeline(doc)
    if (!canon.value) return [el('p', { class: 'canon-empty', role: 'status',
      text: canon.busy ? t`正在读取跨章图谱…` : t`同步已分析的分段，即可编辑跨章人物与因果。` })]
    if (canon.tab === 'review') return renderCanonReview(doc)
    return canon.tab === 'people' ? renderCanonPeople(doc) : renderCanonEvents(doc)
  }

  function renderCanonBrowser(doc) {
    $('book-main').querySelector('[data-canon-browser]')?.replaceChildren(...canonContents(doc).filter(Boolean))
  }

  function selectCanonTab(doc, tab) {
    if (tab === 'events' && doc.sourceEvents.open) return showSourceEvents(doc, false)
    doc.sourceEvents.open = false
    Object.assign(doc.canon, { tab, query: '', page: 0 })
    renderMain()
    $('book-main').querySelector('.relationship-body').scrollTop = 0
    $('book-main').querySelector(`[data-canon-tab="${tab}"]`)?.focus({ preventScroll: true })
  }

  function showSourceEvents(doc, open) {
    doc.sourceEvents.open = open
    renderMain()
    const main = $('book-main')
    main.querySelector('.relationship-body').scrollTop = 0
    main.querySelector('[data-source-events-toggle]')?.focus({ preventScroll: true })
  }

  function renderRelationshipCanon(doc) {
    const canon = doc.canon
    const showingSource = doc.sourceEvents.open
    const list = showingSource ? doc.sourceEvents : canon
    const pending = (canon.value?.proposals?.length ?? 0) + (canon.value?.pendingReview?.filter(row => row.code !== 'MODEL_PROPOSAL').length ?? 0)
    const tabs = [['people', t`人物`], ['events', t`事件`], ['review', pending ? t`待核对（${pending}）` : t`待核对`],
      ['settings', t`设置与版本`]]
    const search = searchBox(el, {
      label: showingSource ? t`搜索分段提取结果` : t`查找跨章人物或事件`,
      placeholder: showingSource ? t`搜索分段提取结果` : t`搜索人物、别名、事件或待核对项`,
      onInput: query => { list.query = query; list.page = 0; renderCanonBrowser(doc) },
    })
    search.input.value = list.query
    return el('section', { class: 'relationship-canon', 'data-relationship-canon': '', 'aria-busy': String(canon.busy) }, [
      el('div', { class: 'canon-toolbar' }, [
        el('div', { class: 'seg canon-tabs' }, tabs.map(([id, text]) => el('button', { type: 'button', text,
        'aria-pressed': String(canon.tab === id), 'data-canon-tab': id,
        onclick: () => selectCanonTab(doc, id),
        }))),
        canon.tab === 'settings' ? null : search.box,
        canon.tab === 'events' ? el('button', { type: 'button', class: 'btn small ghost canon-source-toggle', 'data-source-events-toggle': '',
          text: showingSource ? t`返回图谱事件` : t`查看分段提取结果`, onclick: () => showSourceEvents(doc, !showingSource) }) : null,
      ]),
      showingSource ? el('h4', { class: 'canon-source-title', text: t`分段提取结果` }) : null,
      canon.error ? el('p', { class: 'original-error', role: 'alert', text: canon.error }) : null,
      el('div', { class: 'canon-browser', 'data-canon-browser': '', 'data-canon-view': showingSource ? 'source' : canon.tab }, canonContents(doc)),
    ])
  }

  function renderRelationship() {
    const main = $('book-main')
    const { books, selected, drafts, loading } = state.relationship
    const doc = drafts.get(selected)
    if (!doc?.saved) {
      const message = loading || doc?.loading ? t`正在读取原作…` : doc?.error || (books?.length ? t`选择一本关系世界书。` : t`导入原作后，可以在这里查看事件和人物关系。`)
      const status = [el('p', { role: doc?.error ? 'alert' : 'status', text: message })]
      if (doc?.error) status.push(el('button', { class: 'btn small', type: 'button', text: t`重试`, onclick: () => selectRelationship(selected, true) }))
      main.replaceChildren(el('div', { class: 'preset-empty' }, status))
      return
    }
    const scroll = main.querySelector('.relationship-body')?.scrollTop
    const { saved } = doc
    main.replaceChildren(
      el('header', { class: 'preset-head relationship-head' }, [
        el('div', { class: 'relationship-header-line' }, [
          el('h3', { class: 'preset-title', text: saved.bookName }),
          el('div', { class: 'preset-actions' }, [
            el('button', { class: 'btn small', type: 'button', text: t`查看原作`, disabled: relationDirty(doc), onclick: () => openReference(saved) }),
            el('button', { class: 'btn small', type: 'button', text: t`构建图谱…`, 'data-graph-build-open': '', onclick: () => openBuildDialog(doc) }),
            el('button', { class: 'btn small primary', type: 'button', 'data-relationship-save': '', text: t`保存`, hidden: !relationDirty(doc), disabled: doc.saving || doc.stale, onclick: () => saveRelationships(doc) }),
            el('button', { class: 'btn small ghost', type: 'button', text: t`放弃未保存编辑`, disabled: doc.canon.busy, hidden: !canonDirty(doc), 'data-canon-discard': '', onclick: () => { doc.canon.forms = {}; renderMain() } }),
          ]),
        ]),
        renderBuildActivity(doc),
        doc.error ? el('p', { class: 'original-error', role: 'alert', text: doc.error }) : null,
        doc.stale ? el('button', { class: 'btn small', type: 'button', 'data-relationship-reload': '', text: t`重新加载最新状态`, onclick: () => selectRelationship(selected, true) }) : null,
      ]),
      el('div', { class: 'relationship-body', 'aria-busy': String(doc.saving) }, [renderRelationshipCanon(doc)]),
    )
    if (scroll) main.querySelector('.relationship-body').scrollTop = scroll
    if (buildDialog?.doc === doc && buildDialog.dialog.open) buildDialog.draw()
  }

  /** Every book's entries, for the search: the shown book's as they are now, the others read once. */
  async function readEverything() {
    const missing = state.books.filter(b => !state.everything.has(b.id) && b.id !== state.detail?.id)
    if (!missing.length || state.reading) return
    state.reading = Promise.all(missing.map(b => api(urlOf(b.id)).then(book => state.everything.set(b.id, book.entries))))
    try {
      await state.reading
    } finally {
      state.reading = null
      renderNav()
    }
  }

  /** How many of a book's entries the search finds; null while they are being read. */
  function hitsIn(b, terms) {
    const entries = b.id === state.detail?.id ? state.detail.entries : state.everything.get(b.id)
    return entries ? entries.filter(e => matchesTerms(entryText(e), terms)).length : null
  }

  /**
   * @param card - the card the settings page is for; none from the card list.
   * @param books - imported books (GET /api/worldbooks); fetched when not given.
   * @param mounted - ids of the books ticked for the card.
   * @param select - the book to show: card-<id> or an imported one's id.
   */
  async function open({ card = null, books, mounted = [], select: wanted, relationshipBookId, buildRange, review = false } = {}) {
    state.card = card
    state.mounted = new Set(mounted)
    state.books = []
    state.find = ''
    finder.input.value = ''
    referenceFinder.input.value = ''
    state.relationship = { books: null, selected: null, drafts: new Map(), find: '', loading: false, listError: '' }
    switchMode('ordinary')
    state.everything.clear()
    setBooks(books ?? await api('/api/worldbooks'))
    await select(navOf(wanted) ? wanted : state.books[0]?.id ?? null)
    if (!dialog.open) dialog.showModal()
    if (relationshipBookId) {
      state.relationship.selected = relationshipBookId
      await switchMode('relationship')
      const doc = state.relationship.drafts.get(relationshipBookId)
      if (doc && buildRange) { doc.requestedBuildRange = buildRange; Object.assign(doc.buildForm, buildRange) }
      if (doc && review) doc.canon.tab = 'review'
      renderMain()
      dialog.querySelector('.preset-layout').classList.add('show-main')
      if (doc?.saved && buildRange && !review) openBuildDialog(doc)
      return
    }
    // On a phone, straight to the book that was picked (style.css .show-main).
    dialog.querySelector('.preset-layout').classList.toggle('show-main', Boolean(wanted && navOf(wanted)))
  }

  /** @param query - the entry search to open the book with (from the search above the books). */
  async function select(id, query = '') {
    // The book left keeps its entries as edited here, for the search across books.
    if (state.detail) state.everything.set(state.detail.id, state.detail.entries)
    state.novelOpen = false
    state.selected = id
    state.query = query
    state.open.clear()
    state.picking = false
    state.picked.clear()
    state.detail = id ? await api(urlOf(id)) : null
    renderNav()
    renderMain()
  }

  async function refreshBooks() {
    setBooks(await api('/api/worldbooks'))
    // Entries may have gone to another book: read them again when searched.
    state.everything.clear()
    renderNav()
    if (searchTerms(state.find).length) await readEverything()
  }

  function renderNav() {
    if (state.mode === 'relationship') return renderReferenceNav()
    const terms = searchTerms(state.find)
    const rows = []
    for (const b of state.books) {
      const hits = terms.length ? hitsIn(b, terms) : 0
      if (terms.length && !hits && !matchesTerms(`${b.name}\n${b.description ?? ''}`, terms)) continue
      const tag = navTag(b)
      const using = Boolean(state.card) && (b.own || b.global || state.mounted.has(b.id))
      // Opened from the search, a book shows the entries it found.
      rows.push(el('li', { class: state.selected === b.id ? 'active' : '', onclick: () => guard(select)(b.id, hits ? state.find.trim() : '') }, [
        el('div', { class: 'item-title' }, [el('span', { class: 'item-main', text: b.name }), tag ? el('span', { class: `tag${using ? ' on' : ''}`, text: tag }) : null]),
        el('div', { class: 'item-sub' }, [hits ? el('span', { class: 'book-hits', text: t`${hits} 条匹配` }) : null, hits ? ' · ' : null, countText(b.counts)]),
      ]))
    }
    if (terms.length && !rows.length) rows.push(el('li', { class: 'list-none', text: state.reading ? t`正在搜索…` : t`没有找到「${state.find.trim()}」` }))
    else if (terms.length && state.reading) rows.push(el('li', { class: 'list-none', text: t`正在搜索条目…` }))
    $('book-list').replaceChildren(...rows)
  }

  // ─── Main column ──────────────────────────────────────────────────────
  /** Title, what the book is to the card (or to the cards), its actions, and the apply bar. */
  function headParts() {
    const detail = state.detail
    const own = navOf(detail.id)?.own
    const card = state.card
    const users = own ? [] : usedBy(detail.id)
    const where = own
      ? t`「${card.name}」卡里自带，这张卡的每个对话都用。重新导入这张卡来更新时，会换成文件里的版本，这里的修改不保留。`
      : navOf(detail.id)?.global
        ? t`全局世界书：每张卡的对话都用，不用挂到卡上。`
        : card
        ? state.mounted.has(detail.id)
          ? t`挂在「${card.name}」上。挂着这本的每张卡都会用到这里的修改。`
          : t`没挂在「${card.name}」上：在下面「用到它的卡」里勾上，才对这张卡生效。`
        : users.length
          ? t`${users.length} 张卡在用，它们的对话都会用到这里的修改。`
          : t`还没有卡用它：在下面「用到它的卡」里勾上才生效。`
    return [
      el('header', { class: 'preset-head' }, [
        el('h3', { class: 'preset-title', text: own ? t`卡里自带的世界书` : detail.name }),
        el('div', { class: 'preset-meta', text: [countText(countEntries(detail.entries)), where].join(t`。`) }),
        el('div', { class: 'preset-actions' }, own ? [
          talkButton(),
          el('button', { class: 'btn small', type: 'button', text: t`导出`, title: t`存成 SillyTavern 的世界书 JSON：可以在 SillyTavern 里导入，也可以搬到另一台设备`, onclick: guard(exportOwn) }),
          el('button', { class: 'btn small', type: 'button', text: t`抽出为单独的世界书`, title: t`复制成一本单独的世界书，可以挂到别的卡上，或者设成全局；这张卡还用它自带的这份`, onclick: guard(extractOwn) }),
        ] : [
          talkButton(),
          el('button', { class: 'btn small', type: 'button', text: t`导出`, title: t`存成 SillyTavern 的世界书 JSON：可以在 SillyTavern 里导入，也可以搬到另一台设备`, onclick: guard(exportBook) }),
          el('button', { class: 'btn small', type: 'button', text: t`复制一份`, title: t`复制出一本一样的，改它不影响原来这本；新的一本先不挂到卡上`, onclick: guard(copyBook) }),
          el('button', { class: 'btn small danger', type: 'button', text: t`删除`, onclick: guard(removeBook) }),
        ]),
      ]),
      staleInChat(detail.id) ? el('div', { class: 'preset-apply' }, [
        el('span', { text: t`当前对话的固定前缀还是改动前的版本。应用后，下一轮会重新写入一次缓存。` }),
        el('button', { class: 'btn small primary', type: 'button', disabled: isGenerating(), text: t`应用到当前对话`, onclick: guard(applyToChat) }),
      ]) : null,
    ]
  }

  function renderHead() {
    $('book-headwrap')?.replaceChildren(...headParts().filter(Boolean))
  }

  // ─── 从小说抽取 ─────────────────────────────────────────────────────────
  // A novel, or any long text, read a stretch at a time into entries (server/forge/novel.mjs). Nothing is sent till
  // 开始抽取; it goes on in the background, is stopped and taken up again, and ends as a list to pick a new book from.
  async function openNovel() {
    state.novelOpen = true
    state.selected = null
    state.detail = null
    state.novel = await api('/api/novel').catch(() => null)
    // The models it can be read with (换模型接着读), the 辅助模型, the default and the one picked last.
    state.readPick = await readModelContext(api)
    state.novelPicked = null
    state.novelSeen = null
    state.novelName = undefined
    // The ticks come back all on: the tier that picked them does too.
    state.novelTier = 'full'
    renderNav()
    renderMain()
    dialog.querySelector('.preset-layout').classList.add('show-main')
    pollNovel()
  }

  function pollNovel() {
    clearTimeout(state.novelPoll)
    if (!state.novelOpen || !state.novel?.novel?.job || !dialog.open) return
    state.novelPoll = setTimeout(async () => {
      const data = await api('/api/novel').catch(() => null)
      if (data && state.novelOpen) {
        state.novel = data
        renderMain()
      }
      pollNovel()
    }, 2000)
  }

  const novelCall = (path, options) => guard(async () => {
    state.novel = await api(`/api/novel${path}`, options)
    renderMain()
    pollNovel()
  })()

  async function pickNovel(file) {
    if (!file) return
    state.novelPicked = null
    state.novelSeen = null
    state.novelName = undefined
    state.novelTier = 'full'
    await novelCall('', { method: 'POST', body: await novelFile(file) })
  }

  function renderNovel() {
    const novel = state.novel?.novel
    const head = el('header', { class: 'preset-head' }, [el('div', { class: 'preset-title' }, [el('h3', { text: t`从小说抽取世界书` })])])
    if (!state.novel) {
      $('book-main').replaceChildren(head, el('div', { class: 'preset-empty' }, [el('p', { text: t`这个功能要重启一次 CicaTavern 才能用。` })]))
      return
    }
    if (!novel) {
      $('book-main').replaceChildren(head, el('div', { class: 'book-novel' }, [
        el('p', { text: t`把一部小说、一份很长的设定整本读完，抽成一本世界书：人物、地点、势力、物品、设定和发生过的大事，一样一条，对话里提到名字时才发给模型。` }),
        el('p', { class: 'hint', text: t`选一个文本文件（txt、md，UTF-8 和 GBK 都认，最多 1000 万字）。选了只是切好段、估出用量，点「开始抽取」才发送。Word 和 PDF 先另存成 txt。` }),
        readModelPicker(el, state.readPick, state.readPick?.last, ref => {
          rememberReadModel(api, state.readPick, ref)
          renderMain()
        }, { fallback: state.readPick?.main, note: t`读书的请求多，挑个便宜快的就行。选了文件后照它估用量，读的时候也能换。` }),
        novelPick(el, guard, pickNovel),
      ]))
      return
    }
    const { job, stage } = novel
    const busy = Boolean(job)
    const top = novelTop(el, novel, {
      limit: n => novelCall('', { method: 'PUT', body: { limit: n } }),
      parallel: n => novelCall('', { method: 'PUT', body: { parallel: n } }),
      model: ref => {
        rememberReadModel(api, state.readPick, ref)
        return novelCall('', { method: 'PUT', body: { model: ref } })
      },
      auto: on => novelCall('', { method: 'PUT', body: { auto: on } }),
      run: () => novelCall('/run', { method: 'POST' }),
      redo: list => novelCall('/run', { method: 'POST', body: { redo: list } }),
      runAll: guard(async () => {
        await api('/api/novel', { method: 'PUT', body: { limit: 0 } })
        await novelCall('/run', { method: 'POST' })
      }),
      stop: guard(async () => {
        await api('/api/novel/stop', { method: 'POST' })
        state.novel = await api('/api/novel')
        renderMain()
        pollNovel()
      }),
      drop: () => novelCall('', { method: 'DELETE' }),
    }, { pick: state.readPick })
    // 梗概: written on asking, and then an entry of the book that is always there.
    const digest = novelDigest(el, novel, {
      write: () => novelCall('/digest', { method: 'POST' }),
      keep: value => novelCall('', { method: 'PUT', body: { digest: value } }),
    }, t`写成世界书时放在最前面，作为一条常驻条目，让模型一直知道全书的大概。不想要就留空`)
    if (!novel.entries.length) {
      $('book-main').replaceChildren(head, top)
      return
    }
    // What was noted, a kind at a time: all of it picked till the user unpicks.
    state.novelPicked = state.novelPicked ?? (new Set(novel.entries.map(entry => entry.name)))
    for (const entry of novel.entries) if (!state.novelSeen?.has(entry.name)) state.novelPicked.add(entry.name)
    state.novelSeen = new Set(novel.entries.map(entry => entry.name))
    const picked = state.novelPicked
    // 带多少: 详细 (all, whole) till another is picked; picking one picks its entries over again.
    const tier = state.novelTier ?? 'full'
    const tiers = novelTiers(el, novel, tier, {
      tier: each => {
        state.novelTier = each
        const names = novel.tiers?.[each]?.names
        state.novelPicked = new Set(names ?? novel.entries.map(entry => entry.name))
        renderMain()
      },
      shorter: each => novelCall('', { method: 'PUT', body: { shorten: each } }),
    })
    const name = el('input', { type: 'text', maxlength: 100, 'aria-label': t`世界书的名字`, placeholder: t`世界书的名字`, oninput: () => { state.novelName = name.value } })
    name.value = state.novelName ?? novel.name
    const save = el('button', { type: 'button', class: 'btn primary small', disabled: busy, text: t`把勾上的 ${[...picked].filter(item => state.novelSeen.has(item)).length} 条写成一本世界书`, onclick: guard(async () => {
      const book = await api('/api/novel/save', { method: 'POST', body: { name: name.value, picked: [...picked], tier } })
      await refreshBooks()
      onChanged?.()
      toast(t`已写成世界书「${book.name}」${book.entries} 条。小说和笔记还留着，不用了点「不要了」。` + (book.off ? t`其中 ${book.off} 条的名字只有一个字，先关着：一个字的关键词到处都会触发。要用就给它加个长一点的关键词再打开。` : ''), book.off ? 10000 : undefined)
      await select(book.id)
    }) })
    const groups = Object.keys(NOVEL_TYPES).flatMap(type => {
      const list = novel.entries.filter(entry => entry.type === type)
      if (!list.length) return []
      return [el('details', { class: 'book-novel-group', open: type === Object.keys(NOVEL_TYPES)[0] }, [
        el('summary', { text: t`${NOVEL_TYPES[type]} · ${list.length}` }),
        el('ul', { class: 'book-novel-list' }, list.map(entry => el('li', {}, [
          el('label', { class: 'check-row' }, [
            el('input', { type: 'checkbox', checked: picked.has(entry.name), onchange: event => { if (event.target.checked) picked.add(entry.name); else picked.delete(entry.name); save.textContent = t`把勾上的 ${[...picked].filter(item => state.novelSeen.has(item)).length} 条写成一本世界书` } }),
            el('b', { text: entry.name }),
            entry.aliases.length ? el('span', { class: 'hint', text: entry.aliases.join(t`、`) }) : null,
            entry.parts > 1 ? el('span', { class: 'hint', text: stage === 'ready' ? t`${entry.parts} 处合成` : t`${entry.parts} 处，还没合并` }) : null,
          ]),
          el('p', { class: 'book-novel-text', text: entry.content }),
        ]))),
      ])]
    })
    $('book-main').replaceChildren(...[head, top, digest, el('div', { class: 'book-novel' }, [
      stage === 'ready'
        ? el('p', { class: 'hint', text: t`读完了。不要的条目去掉勾，写成世界书后每一条还能再改；它是一本单独的世界书，挂到卡上才生效。` })
        : el('p', { class: 'hint', text: t`还没读完，下面是到现在记下的。现在就写成世界书也可以，同名的几段笔记会原样接在一起。` }),
      tiers,
      el('div', { class: 'row book-novel-save' }, [name, save]),
      ...groups,
    ])].filter(Boolean))
  }

  function renderMain() {
    if (state.mode === 'relationship') return renderRelationship()
    if (state.novelOpen) return renderNovel()
    const detail = state.detail
    if (!detail) {
      $('book-main').replaceChildren(el('div', { class: 'preset-empty' }, [
        el('p', { text: t`还没有导入的世界书。` }),
        el('p', { class: 'small', text: t`点左上角「导入」选 SillyTavern 的世界书 JSON（也可以直接拖进窗口），或者「新建」一本空的。` }),
      ]))
      return
    }
    const own = navOf(detail.id)?.own
    const search = el('input', { type: 'search', placeholder: t`搜索条目名称、关键词或内容`, value: state.query })
    search.addEventListener('input', () => { state.query = search.value.trim(); filterRows() })
    $('book-main').replaceChildren(...[
      el('div', { id: 'book-headwrap' }, headParts().filter(Boolean)),
      own ? null : el('div', { class: 'book-panels' }, [settingsPanel(), cardsPanel()]),
      el('div', { class: 'preset-tools' }, [
        search,
        detail.entries.length ? el('button', { type: 'button', class: `btn small${state.picking ? ' primary' : ''}`, text: state.picking ? t`完成` : t`多选`, title: t`勾选几条，一起启用、停用、复制、移动或删除`, onclick: togglePicking }) : null,
        el('button', { type: 'button', class: 'btn small', text: t`＋ 新增条目`, onclick: guard(addEntry) }),
      ]),
      state.picking ? bulkBar() : null,
      detail.entries.length
        ? sortable(el('ul', { class: `prompt-list book-entries${state.picking ? ' picking' : ''}`, id: 'book-entries' }, detail.entries.map(entryRow)))
        : el('div', { class: 'preset-empty' }, [
            el('p', { text: t`这本世界书还没有条目。` }),
            el('p', { class: 'small', text: t`可以一条条新增，也可以说说这本书写什么，让向导写出来。` }),
            el('button', { type: 'button', class: 'btn small primary', text: t`用对话来写`, onclick: () => talkAbout() }),
          ]),
    ].filter(Boolean))
    filterRows()
  }

  /** A section above the entries that stays open or closed as the player left it. */
  function panel(key, summary, body) {
    const box = el('details', { class: 'book-panel', 'data-panel': key }, [el('summary', {}, summary), el('div', { class: 'book-panel-body' }, body)])
    box.open = state.panels.has(key)
    box.addEventListener('toggle', () => (box.open ? state.panels.add(key) : state.panels.delete(key)))
    return box
  }

  /** What 书的设置 says when closed. */
  function settingsSummary() {
    const d = state.detail
    return [
      navOf(d.id)?.global ? t`全局` : '',
      d.scanDepth ? t`扫描最近 ${d.scanDepth} 条` : t`扫描深度跟随设置（${getScanDepth()} 条）`,
      d.description.trim() ? t`有备注` : '',
    ].filter(Boolean).join(' · ')
  }

  /** Name, note, scan depth, and the keyword matching of every entry at once. */
  function settingsPanel() {
    const d = state.detail
    const name = el('input', { value: d.name, maxlength: '100', 'aria-label': t`名称` })
    name.addEventListener('change', guard(async () => {
      if (!name.value.trim()) {
        name.value = d.name
        throw new Error(t`名字不能空着`)
      }
      if (name.value.trim() !== d.name) await saveInfo({ name: name.value }, t`已改名`)
      name.value = d.name
    }))
    const depth = el('input', { type: 'number', min: '1', max: '100', step: '1', value: d.scanDepth ?? '', placeholder: t`跟随设置（${getScanDepth()}）`, 'aria-label': t`扫描深度` })
    depth.addEventListener('change', guard(async () => {
      await saveInfo({ scanDepth: depth.value === '' ? null : Number(depth.value) }, t`已保存，下一轮生效`)
      depth.value = d.scanDepth ?? ''
    }))
    const note = el('textarea', { rows: '3', maxlength: '4000', placeholder: t`只给自己看，不发给模型`, 'aria-label': t`备注` })
    note.value = d.description
    note.addEventListener('change', guard(async () => {
      if (note.value !== d.description) await saveInfo({ description: note.value }, t`已保存`)
    }))
    const global = el('input', { type: 'checkbox', class: 'switch', checked: Boolean(navOf(d.id)?.global) })
    global.addEventListener('change', guard(async () => {
      try {
        await saveGlobal(global.checked)
      } catch (error) {
        global.checked = !global.checked
        throw error
      }
    }))
    return panel('settings', [el('span', { text: t`书的设置` }), el('span', { class: 'book-panel-sub', id: 'book-settings-sub', text: settingsSummary() })], [
      el('label', { class: 'check-row book-check book-global' }, [global, el('span', { text: t`全局：所有对话都用` })]),
      el('p', { class: 'prompt-note', text: t`打开后，每张卡的对话都用这本，不用一张张挂；和挂在卡上的同时开着也只算一次。常驻条目写在对话开局时的固定前缀里，进行中的对话要「应用到当前对话」才会用上。` }),
      el('div', { class: 'prompt-fields book-fields' }, [
        field(t`名称`, name),
        field(t`扫描深度`, depth),
      ]),
      el('p', { class: 'prompt-note', text: t`扫描深度：在最近几条消息里找这本书的关键词，空着跟随「设置 → 世界书与状态 → 扫描与状态」。只影响这本的关键词条目，下一轮就生效。` }),
      field(t`备注`, note, 'wide'),
      el('div', { class: 'book-match' }, [
        el('span', { class: 'book-match-label', text: t`整本的关键词` }),
        matchAll('caseSensitive', t`区分大小写`),
        matchAll('wholeWords', t`整词匹配`),
      ]),
      el('p', { class: 'prompt-note', text: t`勾上或取消，就套用到这本的每个条目；单个条目在它的编辑里改。整词匹配只对英文这类用空格分词的关键词起作用。` }),
    ])
  }

  /** A box for one matching rule over the whole book: ticked when all have it, half when some do. */
  function matchAll(key, label) {
    const entries = state.detail.entries
    const on = entries.filter(e => e[key]).length
    const box = el('input', { type: 'checkbox', checked: entries.length > 0 && on === entries.length, disabled: !entries.length })
    box.indeterminate = on > 0 && on < entries.length
    box.addEventListener('change', guard(async () => {
      const value = box.checked
      await save({ entries: entries.map(e => ({ uid: e.uid, [key]: value })) }, { quiet: true })
      toast(value ? t`这本的 ${entries.length} 个条目都开了「${label}」` : t`这本的 ${entries.length} 个条目都关了「${label}」`)
      redraw()
    }))
    return el('label', { class: 'check-row book-check' }, [box, el('span', { text: label }), el('span', { class: 'book-panel-sub', text: `${on}/${entries.length}` })])
  }

  /** Every card, ticked when it uses this book; a tick saves at once. */
  function cardsPanel() {
    const id = state.detail.id
    const cards = getCards()
    const using = new Set(usedBy(id).map(c => c.id))
    const list = el('div', { class: 'book-cards' }, cards.map(c => {
      const box = el('input', { type: 'checkbox', value: c.id, checked: using.has(c.id) })
      box.addEventListener('change', guard(async () => {
        try {
          await saveCards(list, c, box.checked)
        } catch (error) {
          box.checked = !box.checked
          throw error
        }
      }))
      return el('label', { class: 'check-row book-check' }, [
        box,
        el('span', { class: 'book-card-name', text: c.name }),
        c.group ? el('span', { class: 'book-panel-sub', text: c.group }) : null,
        c.archived ? el('span', { class: 'book-panel-sub', text: t`已归档` }) : null,
      ])
    }))
    const global = navOf(id)?.global
    return panel('cards', [el('span', { text: t`用到它的卡` }), el('span', { class: 'book-panel-sub', text: global ? t`全局：每张卡都用` : using.size ? t`${using.size} 张` : t`还没有` })], [
      global ? el('p', { class: 'book-global-note', text: t`这本是全局的，每张卡的对话都用，不用在这里勾。这里勾上的卡在取消全局后照旧挂着。` }) : null,
      cards.length ? list : el('p', { class: 'prompt-note', text: t`还没有角色卡。` }),
      el('p', { class: 'prompt-note', text: t`勾上的卡，它的每个对话都用这本：关键词条目下一轮就生效；常驻条目写在对话开局时的固定前缀里，进行中的对话要「应用到当前对话」或重建前缀。` }),
    ])
  }

  /** 全局 on or off: every chat takes the book on or lets it go, the open one's prefix included. */
  async function saveGlobal(on) {
    const id = state.detail.id
    const { prefix } = await api(`/api/worldbooks/${id}/global`, { method: 'PUT', body: { global: on } })
    const nav = navOf(id)
    if (nav) nav.global = on
    if (prefix && getChat()) {
      state.stale.add(id)
      state.remounted.add(id)
    }
    await onChanged?.({ globals: true })
    renderNav()
    redraw()
    toast(on ? t`已设为全局：每张卡的对话都用这本` : t`不再是全局：只有挂着它的卡用`)
  }

  async function saveCards(list, card, ticked) {
    const id = state.detail.id
    const ids = [...list.querySelectorAll('input:checked')].map(box => box.value)
    const { changed } = await api(`/api/worldbooks/${id}/cards`, { method: 'PUT', body: { ids } })
    // The settings page's tick for its card follows.
    if (state.card?.id === card.id && changed.includes(card.id)) {
      if (ticked) state.mounted.add(id)
      else state.mounted.delete(id)
    }
    // The open chat's card took it on or let it go: its prefix is behind if the book has constant entries.
    const chat = getChat()
    if (chat && changed.includes(chat.cardId) && state.detail.entries.some(inPrefix)) {
      state.stale.add(id)
      state.remounted.add(id)
    }
    await onChanged?.({ mounts: [id] })
    renderNav()
    redraw()
    toast(ticked ? t`「${card.name}」挂上了这本` : t`「${card.name}」不再挂这本`)
  }

  /** The cards whose own book ticked entries can go into (one without a book gets one): the window's card first. */
  function ownTargets(from) {
    const here = state.card?.id
    const cards = getCards().filter(c => `card-${c.id}` !== from && (!c.archived || c.id === here))
    return [...cards.filter(c => c.id === here), ...cards.filter(c => c.id !== here)]
  }

  /** The bar over the entries in 多选. */
  function bulkBar() {
    const d = state.detail
    const n = state.picked.size
    const others = state.books.filter(b => !b.own && b.id !== d.id)
    const cards = ownTargets(d.id)
    const target = el('select', { 'aria-label': t`复制或移动到` }, [
      ...others.map(b => el('option', { value: b.id, text: b.name, selected: b.id === state.target })),
      el('option', { value: '', text: t`新建一本…`, selected: state.target === '' }),
      cards.length ? el('optgroup', { label: t`卡里自带的世界书` }, cards.map(c => el('option', { value: `card-${c.id}`, text: t`${c.name}（卡里自带）`, selected: `card-${c.id}` === state.target }))) : null,
    ])
    target.addEventListener('change', () => (state.target = target.value))
    const none = !n
    return el('div', { class: 'book-bulk', id: 'book-bulk' }, [
      el('span', { class: 'book-bulk-count', text: t`已选 ${n} 条` }),
      el('button', { type: 'button', class: 'btn small ghost', text: t`全选`, title: t`选中搜索出来的全部条目`, onclick: pickAll }),
      el('button', { type: 'button', class: 'btn small ghost', text: t`全不选`, disabled: none, onclick: () => { state.picked.clear(); redraw() } }),
      el('span', { class: 'book-bulk-gap' }),
      el('button', { type: 'button', class: 'btn small', text: t`启用`, disabled: none, onclick: guard(() => switchPicked(true)) }),
      el('button', { type: 'button', class: 'btn small', text: t`停用`, disabled: none, onclick: guard(() => switchPicked(false)) }),
      el('span', { class: 'book-bulk-to' }, [
        target,
        el('button', { type: 'button', class: 'btn small', text: t`复制`, disabled: none, onclick: guard(() => transfer(target.value, false)) }),
        el('button', { type: 'button', class: 'btn small', text: t`移动`, disabled: none, onclick: guard(() => transfer(target.value, true)) }),
      ]),
      el('button', { type: 'button', class: 'btn small danger', text: t`删除`, disabled: none, onclick: guard(removePicked) }),
    ])
  }

  function togglePicking() {
    state.picking = !state.picking
    state.picked.clear()
    redraw()
  }

  function pickAll() {
    for (const row of document.querySelectorAll('#book-entries .prow')) if (!row.hidden) state.picked.add(row.dataset.uid)
    redraw()
  }

  function entryRow(e) {
    const more = el('div', { class: 'prow-more' }, el('div'))
    const row = el('li', { class: `prow${e.enabled ? '' : ' off'}${state.open.has(e.uid) ? ' open' : ''}${state.picked.has(e.uid) ? ' picked' : ''}`, 'data-uid': e.uid }, [line(), more])
    if (state.open.has(e.uid)) fillEditor(more, e, row)

    /** Switch, name, keys, tag and size: built again after each save. */
    function line() {
      const pick = el('input', { type: 'checkbox', class: 'book-pick', checked: state.picked.has(e.uid), 'aria-label': t`选中「${titleOf(e)}」` })
      pick.addEventListener('change', () => setPicked(pick.checked))
      const toggle = el('input', { type: 'checkbox', class: 'switch', checked: e.enabled, 'aria-label': t`启用「${titleOf(e)}」` })
      toggle.addEventListener('change', guard(async () => {
        const enabled = toggle.checked
        row.classList.toggle('off', !enabled)
        try {
          await save({ entries: [{ uid: e.uid, enabled }] }, { quiet: true })
        } catch (error) {
          toggle.checked = !enabled
          row.classList.toggle('off', enabled)
          throw error
        }
      }))
      const [label, cls, tip] = kindOf(e)
      const opened = state.open.has(e.uid)
      const name = el('button', { type: 'button', class: 'prow-name', text: titleOf(e), title: state.picking ? t`选中或取消` : t`展开编辑`, 'aria-expanded': String(opened), onclick: expand })
      // In 多选 the whole line ticks the entry, apart from its own controls.
      const tick = event => {
        if (state.picking && !event.target.closest('input, button')) setPicked(!state.picked.has(e.uid))
      }
      return el('div', { class: 'prow-line', onclick: tick }, [
        el('span', { class: 'drag-handle', title: t`拖动调整在列表里的位置（发给模型的先后看「顺序」）`, 'aria-hidden': 'true', text: '⋮⋮' }),
        pick,
        toggle,
        name,
        e.keys.length ? el('span', { class: 'book-keys', title: e.keys.join(', '), text: e.keys.join(t`、`) }) : null,
        el('span', { class: `strategy ${cls}`, title: tip, text: label }),
        // 聊天中（按深度）, as the preset's list shows its own.
        e.depth != null && !e.initvar ? el('span', { class: 'badge role', title: t`聊天中，深度 ${e.depth}`, text: `@${e.depth}` }) : null,
        el('span', { class: 'prow-size', text: t`${e.content.length.toLocaleString()} 字` }),
        el('button', { type: 'button', class: 'prow-edit', title: t`编辑名称、关键词、位置和内容`, 'aria-label': t`编辑「${titleOf(e)}」`, text: '✎', onclick: () => expand(true) }),
      ])
    }
    /** In 多选 a click on the name ticks the entry; the pen still opens it. */
    function expand(edit = false) {
      if (state.picking && edit !== true) {
        setPicked(!state.picked.has(e.uid))
        return
      }
      const opening = !row.classList.contains('open')
      if (opening) {
        fillEditor(more, e, row)
        state.open.add(e.uid)
        // Next frame, so the grid-row transition runs from 0fr.
        requestAnimationFrame(() => row.classList.add('open'))
      } else {
        state.open.delete(e.uid)
        row.classList.remove('open')
      }
      row.querySelector('.prow-name')?.setAttribute('aria-expanded', String(opening))
    }
    function setPicked(on) {
      if (on) state.picked.add(e.uid)
      else state.picked.delete(e.uid)
      row.classList.toggle('picked', on)
      const box = row.querySelector('.book-pick')
      if (box) box.checked = on
      $('book-bulk')?.replaceWith(bulkBar())
    }
    row.refresh = () => {
      row.querySelector('.prow-line').replaceWith(line())
      row.classList.toggle('off', !e.enabled)
      const note = row.querySelector('.prompt-note')
      if (note) note.textContent = noteOf(e)
    }
    return row
  }

  // 拖动调整顺序 (web/sort-rows.js): where an entry sits in the list; its 顺序 number decides where it goes in the prompt.
  function sortable(list) {
    import('/sort-rows.js')
      .then(({ sortRows }) => sortRows(list, {
        rows: '.prow[data-uid]',
        handle: '.drag-handle',
        key: 'uid',
        onMove: guard(async uids => {
          try {
            await save({ arrange: uids }, { quiet: true })
          } catch (error) {
            renderMain()
            throw error
          }
        }),
      }))
      .catch(() => {})
    return list
  }

  /** Name, trigger, position, order, keys, matching and the text; each saves when it changes. */
  function fillEditor(more, e, row) {
    const holder = more.firstChild
    if (holder.firstChild) return
    const name = el('input', { value: e.comment, maxlength: '200', placeholder: t`没有名称`, 'aria-label': t`名称` })
    const kind = el('select', { 'aria-label': t`触发方式` }, [
      el('option', { value: 'constant', text: t`常驻`, selected: e.constant }),
      el('option', { value: 'keyword', text: t`关键词`, selected: !e.constant }),
    ])
    // 位置, by the trigger: its choices are drawn again when that changes. 聊天中（按深度） shows the depth beside it.
    const position = el('select', { 'aria-label': t`位置`, title: t`随这一轮：和你这一轮的话一起发，留在历史里，之后几轮提到也不重复发（省钱，缓存稳）。聊天中（按深度）：和酒馆的「@深度」一样，每轮都插在聊天记录里指定的位置。` })
    const fillPosition = () => {
      const choices = e.constant ? POSITIONS : KEYWORD_POSITIONS
      const now = e.depth != null ? AT_DEPTH : e.constant ? e.position : 'turn'
      // A keyword entry before or after the character data goes with the turn's message all the same.
      const known = choices.some(([value]) => value === now) || (!e.constant && e.position <= 1)
      position.replaceChildren(...[
        ...choices.map(([value, text]) => el('option', { value: String(value), text, selected: value === now })),
        // Positions this app treats like one of the above keep their SillyTavern number until changed.
        known ? null : el('option', { value: String(e.position), text: t`保持原样（SillyTavern 位置 ${e.position}）`, selected: true }),
      ].filter(Boolean))
    }
    fillPosition()
    const depth = el('input', { type: 'number', min: '0', max: '9999', step: '1', value: String(e.depth ?? 4), 'aria-label': t`深度`, title: DEPTH_TIP })
    const depthField = field(t`深度`, depth)
    const showDepth = () => (depthField.hidden = e.depth == null)
    showDepth()
    const order = el('input', { type: 'number', step: '1', value: String(e.order), 'aria-label': t`顺序` })
    const keys = el('input', { value: e.keys.join(', '), placeholder: t`用逗号分开，例如：雪, 小雪`, spellcheck: 'false', 'aria-label': t`关键词` })
    const secondary = e.secondaryKeys?.length ? el('input', { value: e.secondaryKeys.join(', '), spellcheck: 'false', 'aria-label': t`次要关键词` }) : null
    const area = el('textarea', { spellcheck: 'false', 'aria-label': t`内容` })
    area.value = e.content

    const edit = (control, change, after) => control.addEventListener('change', guard(async () => {
      await save({ entries: [{ uid: e.uid, ...change() }] })
      row.refresh()
      after?.()
    }))
    name.addEventListener('change', guard(async () => {
      if (name.value.trim() === e.comment) return
      await save({ entries: [{ uid: e.uid, comment: name.value }] })
      row.refresh()
    }))
    edit(kind, () => ({ constant: kind.value === 'constant' }), () => {
      fillPosition()
      showDepth()
      fillRecursion()
    })
    // 随这一轮 is where a keyword entry before or after the character data goes: 0, as SillyTavern's own default.
    edit(position, () => ({ position: position.value === 'turn' ? 0 : Number(position.value) }), () => {
      showDepth()
      depth.value = String(e.depth ?? 4)
    })
    edit(depth, () => ({ position: AT_DEPTH, depth: Math.max(0, Math.min(9999, Math.trunc(Number(depth.value) || 0))) }), () => (depth.value = String(e.depth ?? 0)))
    edit(order, () => ({ order: Number(order.value) }))
    // Keys come back cleaned, written the way the field shows them.
    edit(keys, () => ({ keys: splitKeys(keys.value) }), () => (keys.value = e.keys.join(', ')))
    if (secondary) edit(secondary, () => ({ secondaryKeys: splitKeys(secondary.value) }), () => (secondary.value = e.secondaryKeys.join(', ')))
    area.addEventListener('change', guard(async () => {
      if (area.value === e.content) return
      await save({ entries: [{ uid: e.uid, content: area.value }] })
      row.refresh()
    }))
    const match = (key, label, tip) => {
      const box = el('input', { type: 'checkbox', checked: e[key] })
      box.addEventListener('change', guard(async () => {
        try {
          await save({ entries: [{ uid: e.uid, [key]: box.checked }] })
        } catch (error) {
          box.checked = !box.checked
          throw error
        }
      }))
      return el('label', { class: 'check-row book-check', title: tip }, [box, el('span', { text: label })])
    }
    // 递归 (server/worldbook.mjs recursionFlags): SillyTavern's three switches, kept in the entry's extra.
    const recursion = (key, label, tip) => {
      const box = el('input', { type: 'checkbox', checked: Boolean(e.extra?.[key]) })
      box.addEventListener('change', guard(async () => {
        try {
          await save({ entries: [{ uid: e.uid, [key]: box.checked }] })
        } catch (error) {
          box.checked = !box.checked
          throw error
        }
      }))
      return el('label', { class: 'check-row book-check', title: tip }, [box, el('span', { text: label })])
    }

    // 递归 (drawn for the trigger, again when it changes): a constant entry goes every turn whatever names it, so only
    // whether it brings others along is its to say; a variables entry is not sent at all.
    const keywordOnly = [
      recursion('excludeRecursion', t`不被别的条目触发`, t`只有对话里提到关键词才发；别的条目内容里提到不算`),
      recursion('delayUntilRecursion', t`只能被别的条目触发`, t`对话里直接提到关键词不发；要先触发一条内容里提到它的条目，才一起发`),
    ]
    const prevent = recursion('preventRecursion', t`不触发别的条目`, '')
    const recursionRow = el('div', { class: 'prompt-field wide book-match book-recursion', hidden: e.initvar }, [
      el('span', { class: 'book-recursion-label', text: t`递归` }),
      keywordOnly[0],
      prevent,
      keywordOnly[1],
    ])
    const fillRecursion = () => {
      for (const box of keywordOnly) box.hidden = e.constant
      prevent.title = e.constant
        ? t`这一条的内容里提到别的条目的关键词，不会每轮把它们带出来。设置里「世界书递归触发」选「开，常驻条目也算」时才用得上`
        : t`这一条的内容里提到别的条目的关键词，不会把它们带出来`
    }
    fillRecursion()
    holder.append(el('div', { class: 'prompt-editor' }, [
      el('div', { class: 'prompt-fields' }, [
        field(t`名称`, name),
        field(t`触发方式`, kind),
        field(t`位置`, position),
        depthField,
        field(t`顺序`, order),
        field(t`关键词`, keys, 'wide'),
        secondary ? field(t`次要关键词`, secondary, 'wide') : null,
        el('div', { class: 'prompt-field wide book-match' }, [
          match('caseSensitive', t`区分大小写`, t`关键词的大小写要和对话里一致才算提到`),
          match('wholeWords', t`整词匹配`, t`英文关键词要作为完整的词出现，lamp 不算提到 lamps`),
        ]),
        recursionRow,
      ]),
      el('p', { class: 'prompt-note', text: noteOf(e) }),
      area,
      el('div', { class: 'prompt-actions' }, [
        el('button', { type: 'button', class: 'btn small ghost', text: t`按意见改`, title: t`在「对话修改」里说说这一条想怎么改`, onclick: () => talkAbout({ id: `entry:${e.uid}`, label: titleOf(e) }) }),
        el('button', { type: 'button', class: 'btn small danger', text: t`删除条目`, onclick: guard(() => removeEntry(e)) }),
      ]),
    ]))
  }

  function field(label, control, extra = '') {
    return el('label', { class: `prompt-field${extra ? ` ${extra}` : ''}` }, [el('span', { text: label }), control])
  }

  function filterRows() {
    const terms = searchTerms(state.query)
    for (const row of document.querySelectorAll('#book-entries .prow')) {
      const e = state.detail.entries.find(x => x.uid === row.dataset.uid)
      row.hidden = terms.length > 0 && !(e && matchesTerms(entryText(e), terms))
    }
  }

  /** The book's entries arrived again (a save, a move): kept objects stay bound to open editors. */
  function takeEntries(entries) {
    const byUid = new Map(state.detail.entries.map(e => [e.uid, e]))
    state.detail.entries = entries.map(fresh => {
      const kept = byUid.get(fresh.uid) ?? {}
      // A switch turned off can take the last of the entry's extra with it.
      if (!('extra' in fresh)) delete kept.extra
      return Object.assign(kept, fresh)
    })
    const nav = navOf(state.detail.id)
    if (nav) nav.counts = countEntries(state.detail.entries)
    const kept = new Set(entries.map(e => e.uid))
    for (const uid of [...state.picked]) if (!kept.has(uid)) state.picked.delete(uid)
  }

  /** What a save that reached the prefix says. */
  function prefixNote(id) {
    return chatUses(getChat(), id) ? t`已保存。当前对话还在用改动前的固定前缀，点「应用到当前对话」后生效。` : t`已保存。常驻条目写在对话开局时的固定前缀里：新对话直接用新的，进行中的对话要在「设置 → 更多」里重建前缀。`
  }

  /**
   * Save a patch (server/worldbook.mjs editBook). Entries keep their objects,
   * so open editors stay bound to them. A switch flipped says nothing unless
   * it reached the prefix.
   */
  async function save(patch, { quiet = false } = {}) {
    const id = state.selected
    const result = await api(urlOf(id), { method: 'PUT', body: patch })
    takeEntries(result.entries)
    if (result.prefix) state.stale.add(id)
    renderNav()
    renderHead()
    onChanged?.()
    if (result.prefix) toast(prefixNote(id), 6000)
    else if (!quiet) toast(t`已保存，下一轮生效`)
    return result
  }

  /** The book's own fields (server/worldbook.mjs editBookInfo); none of them is in a prefix. */
  async function saveInfo(change, said) {
    const result = await api(urlOf(state.selected), { method: 'PUT', body: change })
    Object.assign(state.detail, { name: result.name, description: result.description, scanDepth: result.scanDepth })
    const nav = navOf(state.selected)
    if (nav) nav.name = result.name
    renderNav()
    renderHead()
    const sub = $('book-settings-sub')
    if (sub) sub.textContent = settingsSummary()
    onChanged?.()
    toast(said)
  }

  /** The entries drawn again where they were (the window scrolls as one page). */
  function redraw() {
    const main = $('book-main')
    const scroll = main.scrollTop
    renderMain()
    main.scrollTop = scroll
  }

  /** A save that adds or removes rows: the list is drawn again where it was. */
  async function restructure(patch) {
    const result = await save(patch, { quiet: true })
    redraw()
    return result
  }

  async function addEntry() {
    const { added } = await restructure({ add: { comment: t`新条目` } })
    if (!added) return
    state.open.add(added)
    redraw()
    const row = document.querySelector(`#book-entries .prow[data-uid="${CSS.escape(added)}"]`)
    row?.classList.add('open')
    row?.scrollIntoView({ block: 'center' })
    row?.querySelector('.prompt-field input')?.select()
  }

  async function removeEntry(e) {
    if (!confirm(t`删除条目「${titleOf(e)}」？`)) return
    state.open.delete(e.uid)
    await restructure({ remove: [e.uid] })
    toast(t`已删除「${titleOf(e)}」`)
  }

  // ─── Many entries at once ─────────────────────────────────────────────
  async function switchPicked(enabled) {
    const uids = [...state.picked]
    const { prefix } = await save({ entries: uids.map(uid => ({ uid, enabled })) }, { quiet: true })
    redraw()
    // One that reached the prefix has said so already.
    if (!prefix) toast(enabled ? t`已启用 ${uids.length} 条` : t`已停用 ${uids.length} 条`)
  }

  async function removePicked() {
    const uids = [...state.picked]
    if (!confirm(t`删除选中的 ${uids.length} 个条目？`)) return
    for (const uid of uids) state.open.delete(uid)
    await restructure({ remove: uids })
    toast(t`已删除 ${uids.length} 条`)
  }

  /** Copies (or moves) the ticked entries to another imported book, a card's own (card-<id>), or a new one (`to` empty). */
  async function transfer(to, move) {
    const uids = [...state.picked]
    let name = ''
    if (!to) {
      const own = navOf(state.selected)?.own
      name = prompt(t`新世界书的名字`, t`${own ? state.card?.name ?? '' : state.detail.name}（摘录）`)?.trim() ?? ''
      if (!name) return
    }
    const from = state.selected
    const result = await api('/api/worldbooks/transfer', { method: 'POST', body: { from, to, uids, move, name } })
    if (move) {
      takeEntries(result.from.entries)
      for (const uid of uids) state.open.delete(uid)
      if (result.from.prefix) state.stale.add(from)
    }
    if (result.to.prefix) state.stale.add(result.to.id)
    const owner = result.to.card
    if (owner) {
      const nav = navOf(result.to.id)
      if (nav) nav.counts = { entries: result.to.entries, enabled: result.to.enabled, constant: result.to.constant }
      // The window's card may have had no book till now: it is listed from here on.
      if (state.card?.id === owner.id) state.card = { ...state.card, bookEntries: owner.bookEntries, bookEnabled: owner.bookEnabled, bookConstant: owner.bookConstant }
    }
    const into = owner ? t`卡里自带（${owner.name}）` : result.to.name
    // A new book is where the next ones go too.
    state.target = result.to.id
    state.picked.clear()
    await refreshBooks()
    redraw()
    await onChanged?.()
    const said = move ? t`已把 ${uids.length} 条移到「${into}」` : t`已把 ${uids.length} 条复制到「${into}」`
    // Constant entries left or arrived in a book the open chat uses.
    const behind = (move && result.from.prefix && chatUses(getChat(), from)) || (result.to.prefix && chatUses(getChat(), result.to.id))
    toast(behind ? [said, t`当前对话的固定前缀还是改动前的版本，要「应用到当前对话」才会跟着变。`].join(t`。`) : said, behind ? 6000 : 3000)
  }

  // ─── 对话修改 (talk-dialog.js) ─────────────────────────────────────────
  function talkButton() {
    return el('button', { class: 'btn small', type: 'button', text: t`对话修改`, title: t`说说想怎么改，向导把要改的条目整条写出来，勾上的才会改进书里`, onclick: () => talkAbout() })
  }

  /** The talk on the book shown; `aim` keeps the first request to one entry. */
  function talkAbout(aim = null) {
    const id = state.selected
    const own = navOf(id)?.own
    const empty = () => !state.detail?.entries.length
    openTalk?.({
      url: `/api/talk/book/${id}`,
      title: t`对话修改世界书`,
      name: own ? t`「${state.card?.name ?? ''}」卡里自带` : state.detail.name,
      aim,
      intro: () => (empty()
        ? t`说说这本世界书写什么：世界的规则、人物、地点、组织……向导一条条写出来，勾上的才会写进书里，写完还能接着说怎么改。`
        : t`说说想怎么改这本世界书：向导把要改的条目整条写出来，改前改后对照着给你看，勾上的才会改进书里。也可以只是问问，比如哪些设定互相矛盾。`),
      ideas: () => (empty()
        ? [t`修仙世界：三个宗门、两座城，灵气正在枯竭`, t`现代都市：深夜才营业的花店和它的常客`]
        : [t`给人物条目补全关键词`, t`查查有没有互相矛盾的设定`, t`太长的条目拆成几条`]),
      placeholder: target => (target ? t`「${target.label}」想怎么改，比如：写短一点，加上她的口头禅` : empty() ? t`说说这本书写什么，比如：一座雨夜才开门的旧城` : t`说说想怎么改，比如：给每个人物补上外号当关键词`),
      busy: job => (job.step === 'pick' ? t`书比较长，先看目录挑要读的条目…` : job.chars ? t`正在写，已经写了 ${job.chars.toLocaleString()} 字…` : t`正在读这本世界书…`),
      changeTitle: change => {
        if (change.kind === 'bookInfo') return t`书名和简介`
        if (change.kind === 'newEntry') return t`新条目 · ${change.name}`
        if (change.kind === 'removeEntry') return t`删除条目 · ${change.title || t`未命名条目`}`
        return t`条目 · ${change.title || t`未命名条目`}`
      },
      changeWhere: change => {
        if (change.kind === 'bookInfo') return [t`不发给模型`, 'off', t`给玩家看的`]
        if (change.enabled === false) return [t`停用`, 'off', t`不再发给模型`]
        const constant = change.mode ? change.mode === 'constant' : change.constant
        return constant ? [t`常驻`, 'on', t`写进对话开局时的固定前缀`] : [t`关键词`, 'key', t`最近的对话提到关键词时随消息发送`]
      },
      changeNotes: change => {
        const notes = []
        if (change.kind === 'bookInfo' && change.name) notes.push(t`书名：${change.beforeName} → ${change.name}`)
        if (change.kind === 'entry' && change.name) notes.push(t`名称：${change.title || t`未命名条目`} → ${change.name}`)
        if (change.kind === 'newEntry' || change.keys) notes.push(t`关键词：${(change.keys ?? []).join(t`、`) || t`（无）`}`)
        if (change.mode) notes.push(change.mode === 'constant' ? t`改成常驻：写进对话开局时的固定前缀` : t`改成关键词触发`)
        if (change.kind === 'newEntry' && change.constant) notes.push(t`常驻：写进对话开局时的固定前缀`)
        if (change.enabled !== undefined) notes.push(change.enabled ? t`启用` : t`停用`)
        return notes
      },
      targetLabel: target => (target === 'book' ? t`书名和简介` : t`条目 ${target.slice(6)}`),
      onApplied: result => talked(id, result, t`已改进书里：${result.applied} 处`),
      onUndone: result => talked(id, result, t`已撤销这次修改`),
    })
  }

  /** What the talk applied or undid: the book drawn again, the prefix bar if it reached it. */
  async function talked(id, result, said) {
    if (result.prefix) state.stale.add(id)
    if (state.selected === id) {
      state.detail = { ...state.detail, ...result.book, entries: state.detail.entries }
      takeEntries(result.book.entries)
      redraw()
    }
    await refreshBooks()
    await onChanged?.()
    // Constant entries changed in a book the open chat uses.
    const behind = result.prefix && chatUses(getChat(), id)
    toast(behind ? [said, t`当前对话的固定前缀还是改动前的版本，要「应用到当前对话」才会跟着变。`].join(t`。`) : said, behind ? 6000 : 3000)
  }

  // ─── Whole books ──────────────────────────────────────────────────────
  async function exportBook() {
    const file = await api(`/api/worldbooks/${state.selected}/export`)
    saveFile(t`世界书-${file.name}.json`, JSON.stringify(file, null, 2), state.detail.complete
      ? t`可以在 SillyTavern 的「世界信息」里导入，也可以导入另一台设备的 CicaTavern。`
      : t`这本导入得早，没留下 SillyTavern 里另外的字段（深度、分组等），导出的是这里记得的部分。可以在 SillyTavern 的「世界信息」里导入。`)
  }

  /** The card's own book as SillyTavern's world file, with the fields its card file has (server/worldbook.mjs standaloneBook). */
  async function exportOwn() {
    const file = await api(`/api/cards/${state.selected.slice(5)}/book/export`)
    saveFile(t`世界书-${file.name}.json`, JSON.stringify(file, null, 2), t`可以在 SillyTavern 的「世界信息」里导入，也可以导入另一台设备的 CicaTavern。`)
  }

  /** The card's own book copied out as a book of its own, shown with its settings open (全局 is there). */
  async function extractOwn() {
    const cardName = state.card?.name ?? ''
    const name = prompt(t`新世界书的名字`, state.detail.name)?.trim()
    if (!name) return
    const book = await api(`/api/cards/${state.selected.slice(5)}/book/extract`, { method: 'POST', body: { name } })
    await refreshBooks()
    state.panels.add('settings')
    await select(book.id)
    onChanged?.()
    toast(t`已抽出为「${book.name}」。要每张卡都用，在「书的设置」里勾上「全局」；要给别的卡用，在「用到它的卡」里勾上。「${cardName}」还用它自带的那份，设成全局后它的对话里会有两份。`, 9000)
  }

  async function copyBook() {
    const copy = await api(`/api/worldbooks/${state.selected}/copy`, { method: 'POST', body: {} })
    await refreshBooks()
    await select(copy.id)
    onChanged?.()
    toast(t`已复制为「${copy.name}」`)
  }

  async function removeBook() {
    const { id, name } = state.detail
    const users = usedBy(id)
    const question = users.length
      ? t`删除世界书「${name}」？\n\n挂着它的 ${users.length} 张卡会一起摘下：${users.map(c => c.name).join(t`、`)}。进行中的对话里，它的常驻条目要重建前缀后才去掉。`
      : t`删除世界书「${name}」？`
    if (!confirm(question)) return
    const { detached } = await api(`/api/worldbooks/${id}`, { method: 'DELETE' })
    state.mounted.delete(id)
    await onChanged?.({ mounts: [id] })
    await refreshBooks()
    await select(state.books[0]?.id ?? null)
    toast(detached.length ? t`已删除「${name}」，并从 ${detached.length} 张卡上摘下` : t`已删除「${name}」`)
  }

  async function newBook() {
    const book = await api('/api/worldbooks', { method: 'POST', body: {} })
    await refreshBooks()
    state.panels.add('settings')
    await select(book.id)
    dialog.querySelector('.preset-layout').classList.add('show-main')
    onChanged?.()
    dialog.querySelector('.book-panel[data-panel="settings"] input')?.select()
  }

  async function applyToChat() {
    const chat = getChat()
    if (!chat) return
    const view = await api(`/api/chats/${chat.id}/preset`, { method: 'POST', body: {} })
    for (const id of [...state.stale]) {
      if (!chatUses(view, id) && !state.remounted.has(id)) continue
      state.stale.delete(id)
      state.remounted.delete(id)
    }
    onChatChanged(view)
    renderHead()
    toast(t`已重建固定前缀，下一轮生效`)
  }

  $('book-new').addEventListener('click', guard(newBook))
  // A page from before this button (the server not restarted, the page cached) has none.
  $('book-novel')?.addEventListener('click', guard(openNovel))
  $('book-import').addEventListener('change', guard(async event => {
    const files = [...event.target.files]
    event.target.value = ''
    let last = null
    for (const file of files) {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
      })
      last = await api('/api/worldbooks/import', { method: 'POST', body: { filename: file.name, data } })
    }
    if (!last) return
    await refreshBooks()
    await select(last.id)
    dialog.querySelector('.preset-layout').classList.add('show-main')
    onChanged?.()
    toast(t`已导入世界书「${last.name}」${last.entries} 条`)
  }))

  return { open: guard(open) }
}
