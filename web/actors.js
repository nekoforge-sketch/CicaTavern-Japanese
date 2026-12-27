// Standalone Actors UI: sidebar roster (active PC pinning + NPC list), Game-Sheet Actor Workbench
// (View/Edit modes, strict PC/NPC separation, coexisting rule packs, right-side AI Collaborator with diffs),
// Story Cast Picker, Cross-story 1v1 Chat, and Adventure Settlement.
import { t } from '/i18n.js'
import { comboBox } from '/menu.js'

const historyScopeLabel = scope => scope === 'public' ? t`其他故事的所有主角（仅共享经历）`
  : scope === 'player' ? t`同一主角的其他故事` : t`仅当前分支`

const ACTIVE_PC_KEY = 'cicatavern:activePcId'
const COLLAPSED_GROUPS_KEY = 'cicatavern:collapsedActorGroups'
const UNGROUPED_KEY = '__ungrouped__'
const parseList = raw => String(raw ?? '').split(/[\n,，、]+/).map(s => s.trim()).filter(Boolean)

export function initActors({ api, el, toast, guard, popMenu = null, setChat, refreshChats, getChat, getBooks, getVoiceSources, createVoicePicker, openVoiceSettings, onChatChanged, onActorChatStarted, openCardEdit, onCardUpdated = null, openCard = null, openChat = null, openBookManager = null, onBooksChanged = null, saveDownload = null, pickDraw = null }) {
  const state = {
    actors: [],
    roleFilter: 'all', // all | npc | pc
    searchQuery: '',
    organizing: false,
    renamingGroup: null,
    selectedIds: new Set(),
    tab: 'stories', // stories | actors
  }

  let editorDialog = null
  let castDialog = null
  let settleDialog = null
  let consoleDialog = null
  let savePcDialog = null
  let saveNpcsDialog = null

  const listEl = document.getElementById('actor-list')
  const panelEl = document.getElementById('actor-panel')
  const cardListEl = document.getElementById('card-list')
  const tabStoriesBtn = document.getElementById('tab-stories')
  const tabActorsBtn = document.getElementById('tab-actors')
  const organizeBtn = document.getElementById('actor-organize-btn')
  const groupChatBtn = document.getElementById('group-chat-btn')
  const newActorBtn = document.getElementById('new-actor-btn')
  const importActorBtn = document.getElementById('actor-import-btn')
  const importActorFile = document.getElementById('actor-import-file')
  const roleFilterRow = document.getElementById('actor-role-filters')
  const filterBarEl = document.getElementById('actor-filter-bar')
  const searchInputEl = document.getElementById('actor-search')
  const batchBarEl = document.getElementById('actor-batch-bar')
  const batchCountEl = document.getElementById('actor-batch-count')
  const batchGroupInputEl = document.getElementById('actor-batch-group-input')
  const batchApplyBtn = document.getElementById('actor-batch-apply-btn')
  const batchClearBtn = document.getElementById('actor-batch-clear-btn')
  const batchDoneBtn = document.getElementById('actor-batch-done-btn')

  if (batchGroupInputEl && !batchGroupInputEl.closest('.combo')) {
    const parent = batchGroupInputEl.parentNode
    const next = batchGroupInputEl.nextSibling
    const { box } = comboBox(el, {
      input: batchGroupInputEl,
      options: () => getGroupNames(),
      empty: t`还没有分组，输入名称新建`,
    })
    if (parent) parent.insertBefore(box, next)
  }

  function getActivePcId() {
    const pcs = state.actors.filter(a => a.kind === 'pc')
    if (!pcs.length) return ''
    let saved = ''
    try { saved = localStorage.getItem(ACTIVE_PC_KEY) || '' } catch {}
    return pcs.some(p => p.id === saved) ? saved : pcs[0].id
  }

  function setActivePcId(id) {
    try {
      if (id) localStorage.setItem(ACTIVE_PC_KEY, id)
      else localStorage.removeItem(ACTIVE_PC_KEY)
    } catch {}
    renderList()
  }

  function getGroupNames() {
    const names = new Set()
    for (const a of state.actors) {
      const g = String(a.group ?? '').trim()
      if (g) names.add(g)
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
  }

  function getCollapsedGroups() {
    try {
      const raw = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) || '[]')
      return new Set(Array.isArray(raw) ? raw : [])
    } catch {
      return new Set()
    }
  }

  function saveCollapsedGroups(set) {
    try {
      localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...set]))
    } catch {}
  }

  function toggleGroupCollapsed(key) {
    const set = getCollapsedGroups()
    if (set.has(key)) set.delete(key)
    else set.add(key)
    saveCollapsedGroups(set)
    renderList()
  }

  function syncGroupControls() {
    if (filterBarEl) filterBarEl.hidden = !state.actors.length && !state.searchQuery && !state.organizing
    syncBatchBar()
  }

  function syncBatchBar() {
    if (organizeBtn) organizeBtn.classList.toggle('active', state.organizing)
    if (batchBarEl) batchBarEl.hidden = !state.organizing
    if (batchCountEl) batchCountEl.textContent = t`已选 ${state.selectedIds.size} 位`
  }

  async function refresh() {
    const data = await api('/api/actors')
    state.actors = Array.isArray(data?.actors) ? data.actors : []
    const validIds = new Set(state.actors.map(a => a.id))
    for (const id of [...state.selectedIds]) {
      if (!validIds.has(id)) state.selectedIds.delete(id)
    }
    if (state.renamingGroup && !state.actors.some(a => (a.group || '') === state.renamingGroup)) {
      state.renamingGroup = null
    }
    syncGroupControls()
    renderList()
    return state.actors
  }

  function setTab(tab) {
    state.tab = tab
    const isActors = tab === 'actors'
    tabStoriesBtn?.classList.toggle('active', !isActors)
    tabActorsBtn?.classList.toggle('active', isActors)
    const cardSearchRow = document.querySelector('.card-search-row')
    if (cardSearchRow) cardSearchRow.hidden = isActors
    if (cardListEl) cardListEl.hidden = isActors
    if (panelEl) panelEl.hidden = !isActors
    if (isActors) refresh().catch(() => {})
  }

  function filteredActors() {
    const q = state.searchQuery.trim().toLowerCase()
    const list = state.actors.filter(a => {
      if (state.roleFilter === 'pc' && a.kind !== 'pc') return false
      if (state.roleFilter === 'npc' && a.kind === 'pc') return false
      const g = String(a.group ?? '').trim()
      if (q) {
        const hay = [a.name, ...(a.aliases ?? []), a.summary, g].filter(Boolean).join('\n').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    const activeId = getActivePcId()
    return [...list].sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'pc' ? -1 : 1
      if (a.kind === 'pc') return (b.id === activeId ? 1 : 0) - (a.id === activeId ? 1 : 0)
      return 0
    })
  }

  function avatarNode(actor, cls = 'actor-avatar') {
    if (actor.avatar) {
      return el('img', {
        class: cls,
        src: `/api/actors/${encodeURIComponent(actor.id)}/files/${encodeURIComponent(actor.avatar)}?v=${encodeURIComponent(actor.updatedAt ?? '')}`,
        alt: '',
      })
    }
    return el('span', { class: `${cls} placeholder`, text: (actor.name || '?').slice(0, 1) })
  }

  function buildActorRow(actor, activePcId) {
    const isPc = actor.kind === 'pc'
    const isDefaultPc = isPc && actor.id === activePcId
    const selected = state.selectedIds.has(actor.id)
    const tags = [
      el('span', { class: `actor-tag ${isPc ? 'pc' : 'npc'}`, text: isPc ? t`我的角色` : 'NPC' }),
      actor.sheets?.coc7 ? el('span', { class: 'actor-tag coc7', text: 'CoC7' }) : null,
      actor.sheets?.native ? el('span', { class: 'actor-tag native', text: 'RPG' }) : null,
    ].filter(Boolean)

    const selectBox = state.organizing ? el('input', {
      type: 'checkbox',
      class: 'actor-select-box',
      checked: selected,
      'aria-label': t`选择 ${actor.name}`,
      onclick: e => {
        e.stopPropagation()
        if (selectBox.checked) state.selectedIds.add(actor.id)
        else state.selectedIds.delete(actor.id)
        row.classList.toggle('is-selected', selectBox.checked)
        syncBatchBar()
      },
    }) : null

    const actionBtn = state.organizing
      ? null
      : (isPc
          ? el('button', {
              type: 'button',
              class: `btn small ghost actor-pin-pc${isDefaultPc ? ' active' : ''}`,
              text: isDefaultPc ? t`★ 默认` : t`设为默认`,
              title: isDefaultPc ? t`当前默认出战主角（开新故事或私聊自动带入）` : t`设为当前默认主角`,
              onclick: e => {
                e.stopPropagation()
                setActivePcId(actor.id)
                toast(t`已将「${actor.name}」设为默认主角`)
              },
            })
          : el('button', {
              type: 'button',
              class: 'btn small ghost actor-chat-btn',
              text: t`私聊`,
              title: t`跨故事直接和这位人物 1v1 聊天`,
              onclick: guard(async e => {
                e.stopPropagation()
                await startActorChat(actor.id)
              }),
            }))

    const row = el('li', {
      class: `actor-item${isDefaultPc ? ' is-default-pc' : ''}${state.organizing && selected ? ' is-selected' : ''}`,
    }, [
      selectBox,
      avatarNode(actor),
      el('div', { class: 'actor-meta' }, [
        el('div', { class: 'actor-name-row' }, [el('span', { class: 'actor-name', text: actor.name }), ...tags]),
        el('div', { class: 'actor-sub', text: actor.summary || (actor.chronicle?.length ? t`${actor.chronicle.length} 条冒险经历` : t`点击查看人设、记忆与规则面板`) }),
      ]),
      actionBtn,
    ].filter(Boolean))

    row.onclick = () => {
      if (state.organizing) {
        const next = !state.selectedIds.has(actor.id)
        if (next) state.selectedIds.add(actor.id)
        else state.selectedIds.delete(actor.id)
        if (selectBox) selectBox.checked = next
        row.classList.toggle('is-selected', next)
        syncBatchBar()
        return
      }
      openEditor(actor)
    }
    return row
  }

  function renderList() {
    if (!listEl) return
    const items = filteredActors()
    if (!items.length) {
      listEl.replaceChildren(el('li', {
        class: 'actor-empty',
        text: state.actors.length ? t`当前筛选下没有人物` : t`还没有独立人物，点上方「+ 新建」创建 NPC 或你的玩家卡`,
      }))
      return
    }
    const activePcId = getActivePcId()
    const hasAnyGroup = state.actors.some(a => Boolean(String(a.group ?? '').trim()))
    if (!hasAnyGroup) {
      listEl.replaceChildren(...items.map(actor => buildActorRow(actor, activePcId)))
      return
    }

    const buckets = new Map()
    for (const actor of items) {
      const key = String(actor.group ?? '').trim()
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(actor)
    }
    const keys = [...buckets.keys()].sort((a, b) => {
      if (!a && b) return 1
      if (a && !b) return -1
      return a.localeCompare(b, 'zh-Hans-CN')
    })
    const collapsedSet = getCollapsedGroups()
    const forceExpand = Boolean(state.searchQuery.trim())

    const openGroupMenu = (groupName, groupActors, anchor) => {
      const startRename = () => {
        state.renamingGroup = groupName
        renderList()
        listEl.querySelector('.actor-group-rename-input')?.focus()
      }
      const dissolveGroup = guard(async () => {
        await api('/api/actors/batch-group', { method: 'POST', body: { fromGroup: groupName, toGroup: '' } })
        await refresh()
        toast(t`已解散分组「${groupName}」`)
      })
      if (popMenu) {
        popMenu(anchor, [
          { label: t`重命名…`, onClick: startRename },
          { label: t`解散分组`, hint: t`分组去掉，${groupActors.length} 位人物回到未分组`, onClick: dissolveGroup },
        ])
      } else {
        startRename()
      }
    }

    const sections = keys.map(groupName => {
      const groupActors = buckets.get(groupName)
      const storageKey = groupName || UNGROUPED_KEY
      const isCollapsed = !forceExpand && collapsedSet.has(storageKey)
      const label = groupName || t`未分组`

      let headNode
      if (groupName && state.renamingGroup === groupName) {
        const renameInput = el('input', {
          class: 'actor-group-rename-input',
          value: groupName,
          placeholder: t`留空则解散分组`,
          onclick: e => e.stopPropagation(),
        })
        const commitRename = guard(async () => {
          const nextName = renameInput.value.trim()
          state.renamingGroup = null
          if (nextName === groupName) { renderList(); return }
          await api('/api/actors/batch-group', { method: 'POST', body: { fromGroup: groupName, toGroup: nextName } })
          await refresh()
          toast(nextName ? t`已将「${groupName}」改名为「${nextName}」` : t`已解散分组「${groupName}」`)
        })
        renameInput.onkeydown = e => {
          if (e.key === 'Enter') { e.preventDefault(); commitRename() }
          if (e.key === 'Escape') { e.preventDefault(); state.renamingGroup = null; renderList() }
        }
        headNode = el('div', { class: 'actor-group-head is-renaming' }, [
          renameInput,
          el('button', { type: 'button', class: 'btn small primary', text: t`保存`, onclick: commitRename }),
          el('button', { type: 'button', class: 'btn small ghost', text: t`取消`, onclick: () => { state.renamingGroup = null; renderList() } }),
        ])
      } else {
        const allSelected = groupActors.every(a => state.selectedIds.has(a.id))
        const countNode = el('span', { class: 'group-count', text: String(groupActors.length) })
        const hasMenu = !state.organizing && Boolean(groupName)
        const tailNode = state.organizing
          ? [
              countNode,
              el('button', {
                type: 'button',
                class: 'btn small ghost actor-group-action',
                text: allSelected ? t`取消全选` : t`全选`,
                onclick: e => {
                  e.stopPropagation()
                  for (const a of groupActors) {
                    if (allSelected) state.selectedIds.delete(a.id)
                    else state.selectedIds.add(a.id)
                  }
                  syncBatchBar()
                  renderList()
                },
              }),
            ]
          : [
              el('span', { class: 'group-tail' }, [
                countNode,
                hasMenu
                  ? el('button', {
                      type: 'button',
                      class: 'item-del item-edit item-more',
                      text: '⋯',
                      title: t`重命名或解散分组`,
                      'aria-label': t`分组「${groupName}」操作`,
                      onclick: e => {
                        e.stopPropagation()
                        openGroupMenu(groupName, groupActors, e.currentTarget)
                      },
                    })
                  : null,
              ].filter(Boolean)),
            ]

        headNode = el('div', {
          class: `actor-group-head group-head${state.organizing ? ' is-organizing' : ''}${hasMenu ? ' has-menu' : ''}`,
          role: 'button',
          tabindex: '0',
          'aria-expanded': String(!isCollapsed),
          title: isCollapsed ? t`展开` : t`收起`,
          onclick: () => toggleGroupCollapsed(storageKey),
          onkeydown: e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              toggleGroupCollapsed(storageKey)
            }
          },
        }, [
          el('span', { class: 'group-chevron', 'aria-hidden': 'true', text: '▸' }),
          el('span', { class: 'group-name', text: label }),
          ...tailNode,
        ])
      }

      return el('li', { class: `actor-group-section${isCollapsed ? ' collapsed' : ''}` }, [
        headNode,
        isCollapsed ? null : el('ul', { class: 'actor-group-items' }, groupActors.map(actor => buildActorRow(actor, activePcId))),
      ].filter(Boolean))
    })

    listEl.replaceChildren(...sections)
  }

  async function startActorChat(actorId) {
    const pcId = getActivePcId()
    const chat = await api(`/api/actors/${encodeURIComponent(actorId)}/chat`, {
      method: 'POST',
      body: { playerActorId: pcId },
    })
    if (onActorChatStarted) await onActorChatStarted(chat)
    else {
      await refreshChats?.()
      setChat?.(chat)
    }
    toast(t`已开启跨故事私聊`)
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const res = String(reader.result ?? '')
        const i = res.indexOf(',')
        resolve({ data: i >= 0 ? res.slice(i + 1) : res, type: file.type || 'image/png' })
      }
      reader.onerror = () => reject(reader.error || new Error(t`读取图片失败`))
      reader.readAsDataURL(file)
    })
  }

  function showActorActionDialog(title, attrs, body, actions) {
    const dialog = el('dialog', { class: 'dialog', 'aria-label': title, ...attrs }, [
      el('div', { class: 'dialog-head' }, [el('h2', { text: title })]),
      el('div', { class: 'dialog-body' }, body),
      el('div', { class: 'dialog-foot' }, actions),
    ])
    document.body.append(dialog)
    dialog.addEventListener('close', () => dialog.remove(), { once: true })
    dialog.showModal()
    return dialog
  }

  async function finishActorImport(result) {
    if (!result?.actor) return
    toast(t`已导入人物「${result.actor.name}」`)
    await refresh()
  }

  function showActorImportConflict(actorPackage) {
    const skipButton = el('button', {
      type: 'button',
      class: 'btn ghost',
      'data-actor-import-skip': '',
      text: t`跳过`,
      onclick: () => conflict.close(),
    })
    const copyButton = el('button', {
      type: 'button',
      class: 'btn primary',
      'data-actor-import-copy': '',
      text: t`另存为副本`,
      onclick: guard(async () => {
        copyButton.disabled = true
        skipButton.disabled = true
        try {
          const result = await api('/api/actors/import', { method: 'POST', body: { package: actorPackage, onConflict: 'copy' } })
          conflict.close()
          await finishActorImport(result)
        } finally {
          copyButton.disabled = false
          skipButton.disabled = false
        }
      }),
    })
    const conflict = showActorActionDialog(t`人物卡导入冲突`, { 'data-actor-import-conflict': '' }, [
      el('p', { text: t`人物库已有同名或同 ID 的人物。请选择跳过或另存为副本。` }),
    ], [skipButton, copyButton])
  }

  async function importActorFromFile() {
    const file = importActorFile.files?.[0]
    importActorFile.value = ''
    if (!file) return
    importActorBtn.disabled = true
    try {
      let actorPackage
      try {
        actorPackage = JSON.parse(await file.text())
      } catch {
        throw new Error(t`无法读取人物卡文件。`)
      }
      let result
      try {
        result = await api('/api/actors/import', { method: 'POST', body: { package: actorPackage } })
      } catch (error) {
        if (error.status !== 409 || error.code !== 'ACTOR_IMPORT_CONFLICT') throw error
        showActorImportConflict(actorPackage)
        return
      }
      await finishActorImport(result)
    } finally {
      importActorBtn.disabled = false
    }
  }

  function openEditor(actor = null, { onSaved, onSubmitDraft } = {}) {
    const isNew = !actor?.id
    const isStagedDraft = isNew && typeof onSubmitDraft === 'function'
    const current = {
      kind: 'npc',
      memoryMode: 'balanced',
      group: '',
      name: '',
      aliases: [],
      summary: '',
      personality: '',
      appearance: '',
      background: '',
      speechStyle: '',
      voice: '',
      sprites: [],
      sheets: {},
      relations: {},
      chronicle: [],
      ...(actor ? structuredClone(actor) : {}),
    }

    const dialog = (editorDialog = editorDialog ?? document.body.appendChild(el('dialog', { class: 'dialog actor-dialog', 'aria-label': t`人物档案工作台` })))
    if (dialog.open) dialog.close()

    // Workbench UI state: existing actors open in clean View Mode; new actors start in Edit + AI guide.
    let editing = isNew
    let aiOpen = isNew
    let mainTab = 'profile' // profile | rules | memory
    let activeRuleTab = current.sheets?.coc7 ? 'coc7' : current.sheets?.native ? 'native' : 'coc7'
    let editingChronicleId = null

    const option = (value, text, selected) => el('option', { value, text, selected: value === selected })

    // ─── Form Inputs (bound once, shared by View & Edit & Dirty Check) ───
    let kindVal = current.kind === 'pc' ? 'pc' : 'npc'
    const nameInput = el('input', { value: current.name, placeholder: t`例如：艾琳 / 沈墨` })
    const aliasesInput = el('input', { value: (current.aliases ?? []).join('、'), placeholder: t`可选，多个用逗号或顿号隔开` }) // i18n-ignore: list separator
    const groupInput = el('input', { value: current.group ?? '', placeholder: t`例如：无职转生 / 克苏鲁调查组（留空为未分组）` })
    const groupCombo = comboBox(el, {
      input: groupInput,
      options: () => getGroupNames(),
      empty: t`还没有分组，输入名称新建`,
    })
    const summaryInput = el('input', { value: current.summary ?? '', placeholder: t`一句话定位，如：冷静的克苏鲁古物学者` })

    let voiceVal = current.voice ?? ''
    const voiceSelect = el('select', {}, [option('', t`默认（跟随故事/对白音色）`, voiceVal)])
    for (const src of getVoiceSources?.() ?? []) {
      if (!src.configured || !src.voices?.length) continue
      const group = el('optgroup', { label: src.label })
      for (const v of src.voices) group.append(option(v.ref, v.label, voiceVal))
      voiceSelect.append(group)
    }
    const browserZh = (window.speechSynthesis?.getVoices?.() ?? []).filter(v => /^zh/i.test(v.lang))
    if (browserZh.length) {
      const group = el('optgroup', { label: t`浏览器自带音色` })
      for (const v of browserZh) group.append(option(`browser:${v.name}`, v.name.replace(/^Microsoft /, ''), voiceVal))
      voiceSelect.append(group)
    }
    if (voiceVal && ![...voiceSelect.options].some(o => o.value === voiceVal)) {
      voiceSelect.append(option(voiceVal, voiceVal, voiceVal))
    }

    const voiceMount = el('div', { class: 'actor-voice-mount' }, [voiceSelect])
    const onVoicePicked = guard(async nextVal => {
      voiceVal = String(nextVal ?? '')
      if (!editing && current.id && kindVal !== 'pc') {
        const res = await api(`/api/actors/${encodeURIComponent(current.id)}`, { method: 'PUT', body: { voice: voiceVal } })
        Object.assign(current, res.actor)
        savedSnapshot = JSON.stringify(collectPayload())
        await refresh()
        toast(t`音色已保存`)
      }
    })
    voiceSelect.addEventListener('change', () => onVoicePicked(voiceSelect.value))

    async function loadVoicePicker() {
      if (!createVoicePicker) return
      const picker = await createVoicePicker({
        value: voiceVal,
        empty: t`默认（跟随故事音色）`,
        onChange: next => onVoicePicked(next),
      }).catch(() => null)
      if (picker && dialog.isConnected) voiceMount.replaceChildren(picker)
    }
    loadVoicePicker()
    const onMediaChanged = () => { if (dialog.open) loadVoicePicker() }
    document.addEventListener('cicatavern:media-settings', onMediaChanged)
    dialog.addEventListener('close', () => document.removeEventListener('cicatavern:media-settings', onMediaChanged), { once: true })

    function bindAutoGrow(ta) {
      ta.classList.add('actor-autogrow')
      const fit = () => {
        ta.style.height = 'auto'
        ta.style.height = `${Math.max(42, ta.scrollHeight + 2)}px`
      }
      ta.addEventListener('input', fit)
      ta._fitHeight = fit
      return ta
    }

    const appearanceInput = bindAutoGrow(el('textarea', { rows: 2, placeholder: t`外貌、衣着、标志性特征…`, text: current.appearance ?? '' }))
    const personalityInput = bindAutoGrow(el('textarea', { rows: 2, placeholder: t`性格、习惯、行事原则…`, text: current.personality ?? '' }))
    const speechInput = el('input', { value: current.speechStyle ?? '', placeholder: t`可选：口癖、敬语/粗口、语速…` })
    const backgroundInput = bindAutoGrow(el('textarea', { rows: 2, placeholder: t`人物背景故事与重要羁绊…`, text: current.background ?? '' }))

    // Rule sheets (CoC7 & Native RPG coexist independently)
    const coc = structuredClone(current.sheets?.coc7 ?? {
      profile: 'investigator',
      attributes: { str: 50, con: 50, dex: 50, app: 50, pow: 60, int: 65, siz: 55, edu: 65 },
      hp: 10, mp: 12, san: 60, luck: 55,
      skills: { '侦查': 55, '图书馆使用': 50, '心理学': 45, '话术': 40, '闪避': 35 }, // i18n-ignore: CoC7 default skill keys
      items: [],
    })
    const nat = structuredClone(current.sheets?.native ?? {
      rank: '', attributes: '', skills: [], equipment: [], items: [], statuses: [],
    })

    const cocEnabledCheck = el('input', { type: 'checkbox', checked: Boolean(current.sheets?.coc7) })
    const natEnabledCheck = el('input', { type: 'checkbox', checked: Boolean(current.sheets?.native) })

    const cocAttrInputs = {}
    for (const [k] of [['str', 'STR'], ['con', 'CON'], ['dex', 'DEX'], ['app', 'APP'], ['pow', 'POW'], ['int', 'INT'], ['siz', 'SIZ'], ['edu', 'EDU']]) { // i18n-ignore: attribute keys
      cocAttrInputs[k] = el('input', { type: 'number', min: '0', max: '99', value: String(coc.attributes?.[k] ?? 50) })
    }
    const cocHp = el('input', { type: 'number', min: '0', max: '99', value: String(coc.hp ?? 10) })
    const cocMp = el('input', { type: 'number', min: '0', max: '99', value: String(coc.mp ?? 10) })
    const cocSan = el('input', { type: 'number', min: '0', max: '99', value: String(coc.san ?? 50) })
    const cocLuck = el('input', { type: 'number', min: '0', max: '99', value: String(coc.luck ?? 55) })
    const cocSkillsInput = bindAutoGrow(el('textarea', {
      rows: 2,
      placeholder: t`每行或逗号分隔，如：侦查:55, 图书馆使用:50, 手枪:45`,
      text: Object.entries(coc.skills ?? {}).map(([k, v]) => `${k}:${v}`).join(', '),
    }))
    const cocItemsInput = bindAutoGrow(el('textarea', {
      rows: 1,
      placeholder: t`随身物品（逗号或换行分隔）`,
      text: (coc.items ?? []).join('\n'),
    }))

    const natRank = el('input', { value: nat.rank ?? '', placeholder: t`例如：筑基期 / Lv.12 / 资深调查员` })
    const natAttrs = el('input', { value: nat.attributes ?? '', placeholder: t`例如：攻 42 · 防 28 · 敏 35` })
    const natSkills = bindAutoGrow(el('textarea', { rows: 2, placeholder: t`支持“技能名：效果说明”，每行或逗号分隔`, text: (nat.skills ?? []).join('\n') }))
    const natEquip = bindAutoGrow(el('textarea', { rows: 2, placeholder: t`支持“装备名：属性/效果”`, text: (nat.equipment ?? []).join('\n') }))
    const natItems = bindAutoGrow(el('textarea', { rows: 1, placeholder: t`背包物品（支持“物品名：效果”）`, text: (nat.items ?? []).join('\n') }))
    const natStatuses = bindAutoGrow(el('textarea', { rows: 1, placeholder: t`当前状态/Buff（如：海雾祝福：夜视+1）`, text: (nat.statuses ?? []).join('\n') }))

    const cocDerivedEl = el('div', { class: 'actor-effects-preview' })
    function cocDerivedData() {
      const str = Number(cocAttrInputs.str.value) || 50
      const siz = Number(cocAttrInputs.siz.value) || 55
      const dex = Number(cocAttrInputs.dex.value) || 50
      const san = Number(cocSan.value) || 50
      const sum = str + siz
      const [db, build] = sum <= 64 ? ['-2', '-2'] : sum <= 84 ? ['-1', '-1'] : sum <= 124 ? ['0', '0'] : sum <= 164 ? ['+1d4', '+1'] : ['+1d6', '+2']
      const mov = str < siz && dex < siz ? 7 : str >= siz && dex >= siz ? 9 : 8
      const sanState = san >= 50 ? t`理智稳定` : san >= 30 ? t`精神动摇` : t`濒临崩溃`
      const skills = []
      for (const part of cocSkillsInput.value.split(/[\n,，]+/)) {
        const [k, v] = part.split(/[:：]/).map(s => s.trim())
        const n = Number(v)
        if (k && Number.isFinite(n) && n > 0) skills.push({ name: k, val: n })
      }
      return { db, build, mov, sanState, skills }
    }
    function renderCocDerived() {
      const { db, build, mov, sanState, skills } = cocDerivedData()
      cocDerivedEl.replaceChildren(
        el('div', { class: 'actor-derived-row', text: t`衍生效果：伤害加值 DB ${db} · 体格 ${build} · 移动力 MOV ${mov} · 状态：${sanState}` }),
        skills.length
          ? el('div', { class: 'actor-effect-chips' }, skills.map(s => el('span', { class: 'actor-effect-chip', text: t`${s.name} ${s.val}% (${Math.floor(s.val / 2)}/${Math.floor(s.val / 5)})` })))
          : null,
      )
    }
    for (const inp of [...Object.values(cocAttrInputs), cocSan, cocSkillsInput]) inp.addEventListener('input', renderCocDerived)
    renderCocDerived()

    for (const inp of [...Object.values(cocAttrInputs), cocHp, cocMp, cocSan, cocLuck, cocSkillsInput, cocItemsInput]) {
      inp.addEventListener('input', () => { cocEnabledCheck.checked = true })
    }
    for (const inp of [natRank, natAttrs, natSkills, natEquip, natItems, natStatuses]) {
      inp.addEventListener('input', () => { natEnabledCheck.checked = true })
    }

    // Memory & relation controls
    const memoryModeSelect = el('select', {}, [
      el('option', { value: 'minimal', text: t`极简（仅底色与关系印象，最省 Token）` }),
      el('option', { value: 'balanced', text: t`均衡（默认：印象 + 最近2条 + 关键词召回2条）` }),
      el('option', { value: 'rich', text: t`丰满（印象 + 最近5条 + 关键词召回3条）` }),
    ])
    memoryModeSelect.value = current.memoryMode || 'balanced'

    const relDraft = structuredClone(current.relations ?? {})
    const activePc = getActivePcId()
    let selectedRelKey = (activePc && relDraft[activePc] ? activePc : '') || Object.keys(relDraft)[0] || activePc || 'player'
    const relTargetLabel = key => {
      if (key === 'player') return t`默认主角 / 玩家`
      const target = state.actors.find(a => a.id === key)
      if (target) return target.kind === 'pc' ? t`主角 · ${target.name}` : t`同伴 · ${target.name}`
      return relDraft[key]?.label || key
    }
    const relBondInput = el('input', { value: relDraft[selectedRelKey]?.bond ?? '', placeholder: t`如：患难搭档 / 警惕的盟友` })
    const relAttitudeInput = el('input', { value: relDraft[selectedRelKey]?.attitude ?? '', placeholder: t`如：高度信任 / 半信半疑` })
    const relImpressionInput = bindAutoGrow(el('textarea', { rows: 2, text: relDraft[selectedRelKey]?.impression ?? '', placeholder: t`对该角色或主角的印象摘要，≤120字` }))
    const relLockedCheck = el('input', { type: 'checkbox', checked: Boolean(relDraft[selectedRelKey]?.locked) })

    function commitCurrentRel(target = relDraft) {
      if (kindVal === 'pc' || !selectedRelKey) return
      const bond = relBondInput.value.trim()
      const attitude = relAttitudeInput.value.trim()
      const impression = relImpressionInput.value.trim()
      const locked = relLockedCheck.checked
      if (bond || attitude || impression || locked) {
        const actorObj = state.actors.find(a => a.id === selectedRelKey)
        target[selectedRelKey] = {
          ...(target[selectedRelKey] ?? {}),
          ...(actorObj?.name ? { label: actorObj.name } : {}),
          bond,
          attitude,
          impression,
          locked,
        }
      } else {
        delete target[selectedRelKey]
      }
    }

    function switchRelTarget(nextKey) {
      commitCurrentRel(relDraft)
      selectedRelKey = nextKey || 'player'
      const rel = relDraft[selectedRelKey] ?? {}
      relBondInput.value = rel.bond ?? ''
      relAttitudeInput.value = rel.attitude ?? ''
      relImpressionInput.value = rel.impression ?? ''
      relLockedCheck.checked = Boolean(rel.locked)
    }

    function collectPayload() {
      const sheets = {}
      if (cocEnabledCheck.checked) {
        const skills = {}
        for (const part of cocSkillsInput.value.split(/[\n,，]+/)) {
          const [k, v] = part.split(/[:：]/).map(s => s.trim())
          if (k) skills[k] = Number(v) || 0
        }
        sheets.coc7 = {
          profile: coc.profile || 'investigator',
          attributes: Object.fromEntries(Object.entries(cocAttrInputs).map(([k, inp]) => [k, Number(inp.value) || 50])),
          hp: Number(cocHp.value) || 10,
          mp: Number(cocMp.value) || 10,
          san: Number(cocSan.value) || 50,
          luck: Number(cocLuck.value) || 55,
          skills,
          items: parseList(cocItemsInput.value),
        }
      }
      if (natEnabledCheck.checked) {
        sheets.native = {
          rank: natRank.value,
          attributes: natAttrs.value,
          skills: parseList(natSkills.value),
          equipment: parseList(natEquip.value),
          items: parseList(natItems.value),
          statuses: parseList(natStatuses.value),
        }
      }
      const nextRelations = structuredClone(relDraft)
      if (kindVal !== 'pc') commitCurrentRel(nextRelations)
      return {
        kind: kindVal,
        memoryMode: memoryModeSelect.value,
        group: groupInput.value.trim(),
        name: nameInput.value.trim(),
        aliases: aliasesInput.value,
        summary: summaryInput.value,
        appearance: appearanceInput.value,
        personality: personalityInput.value,
        speechStyle: speechInput.value,
        background: backgroundInput.value,
        voice: voiceVal,
        sheets,
        relations: nextRelations,
        chronicle: current.chronicle ?? [],
      }
    }

    let savedSnapshot = JSON.stringify(collectPayload())
    let pendingAvatar = null
    const isDirty = () => Boolean(pendingAvatar) || JSON.stringify(collectPayload()) !== savedSnapshot

    async function saveCurrent() {
      const payload = collectPayload()
      if (!payload.name) throw new Error(t`请填写人物名称`)
      if (isStagedDraft) {
        savedSnapshot = JSON.stringify(payload)
        await onSubmitDraft(payload)
        return payload
      }
      const res = current.id
        ? await api(`/api/actors/${encodeURIComponent(current.id)}`, { method: 'PUT', body: payload })
        : await api('/api/actors', { method: 'POST', body: payload })
      Object.assign(current, res.actor)
      if (pendingAvatar) await saveAvatar(pendingAvatar)
      if (current.kind === 'pc' && isNew) setActivePcId(current.id)
      savedSnapshot = JSON.stringify(collectPayload())
      await refresh()
      await onSaved?.(current)
      return current
    }

    function openGroupPicker() {
      const input = el('input', {
        value: current.group ?? '',
        placeholder: t`输入或选择分组名`,
        'data-actor-group-value': '',
      })
      const picker = comboBox(el, {
        input,
        options: () => getGroupNames(),
        empty: t`还没有分组，输入名称新建`,
      })
      const save = el('button', {
        type: 'button',
        class: 'btn primary',
        text: t`保存分组`,
        'data-actor-group-save': '',
        onclick: guard(async () => {
          save.disabled = true
          try {
            const { actor: saved } = await api(`/api/actors/${encodeURIComponent(current.id)}`, {
              method: 'PUT',
              body: { group: input.value.trim() },
            })
            current.group = saved.group ?? ''
            groupInput.value = current.group
            const snapshot = JSON.parse(savedSnapshot)
            snapshot.group = current.group
            savedSnapshot = JSON.stringify(snapshot)
            groupDialog.close()
            if (dialog.open) renderWorkbench()
            toast(t`人物分组已保存`)
            await refresh()
          } finally {
            save.disabled = false
          }
        }),
      })
      const groupDialog = showActorActionDialog(t`修改人物分组`, { 'data-actor-group-dialog': '' }, [
        el('label', {}, [t`目标分组名`, picker.box]),
      ], [
        el('button', {
          type: 'button',
          class: 'btn ghost',
          text: t`移回未分组`,
          'data-actor-group-clear': '',
          onclick: () => { input.value = ''; input.focus() },
        }),
        el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => groupDialog.close() }),
        save,
      ])
    }

    function openActorExport() {
      const history = el('input', { type: 'checkbox', 'data-actor-export-history': '' })
      const exportDialog = showActorActionDialog(t`导出人物卡`, { 'data-actor-export-dialog': '' }, [
        el('label', { class: 'cast-check' }, [history, el('span', { text: t`包含冒险经历和人物关系` })]),
      ], [
        el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => exportDialog.close() }),
        el('button', {
          type: 'button',
          class: 'btn primary',
          text: t`下载人物卡`,
          'data-actor-export-download': '',
          onclick: () => {
            const path = `/api/actors/${encodeURIComponent(current.id)}/export${history.checked ? '?includeHistory=1' : ''}`
            const name = `${current.name}.tavernactor`
            if (saveDownload) saveDownload(path, name, 'application/octet-stream')
            else {
              const link = el('a', { href: path, download: name, hidden: true })
              document.body.append(link)
              link.click()
              link.remove()
            }
            exportDialog.close()
          },
        }),
      ])
    }

    function requestClose() {
      if (isDirty() && !confirm(t`人物卡有未保存的修改，确定直接关闭吗？`)) return
      dialog.close()
    }

    // Uploads
    const avatarUpload = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true })
    const spriteUpload = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true })

    async function saveAvatar({ data, type }) {
      const { actor: updated } = await api(`/api/actors/${encodeURIComponent(current.id)}/avatar`, { method: 'POST', body: { data, type } })
      Object.assign(current, updated)
      pendingAvatar = null
    }

    avatarUpload.onchange = guard(async () => {
      const file = avatarUpload.files?.[0]
      if (!file) return
      if (isStagedDraft) throw new Error(t`请先完成本局设定「保存并生效」生成人物卡后再上传头像`)
      if (!current.id) await saveCurrent()
      await saveAvatar(await fileToBase64(file))
      await refresh()
      renderWorkbench()
      toast(t`头像已更新`)
    })

    let avatarDescription = ''
    const drawAvatarButton = !pickDraw || isStagedDraft ? null : el('button', {
      type: 'button', class: 'btn small', text: t`生成头像`,
      onclick: guard(async () => {
        if (drawAvatarButton.disabled) return
        drawAvatarButton.disabled = true
        try {
          const picked = await pickDraw({
            title: t`生成头像`, action: t`生成头像`, description: avatarDescription,
            note: t`参考当前人设生成方形头像。可以补充画风、表情或构图。`,
          })
          if (!picked || !dialog.open || !drawAvatarButton.isConnected) return
          avatarDescription = picked.body.description
          drawAvatarButton.textContent = t`正在生成头像…`
          const profile = { name: nameInput.value, appearance: appearanceInput.value, summary: summaryInput.value, personality: personalityInput.value, background: backgroundInput.value }
          const { image, note } = await api('/api/actors/avatar/draw', { method: 'POST', body: { ...picked.body, profile } })
          if (!dialog.open || !drawAvatarButton.isConnected) return
          const asset = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(image)
          if (!asset) throw new Error(t`生成的头像格式无法读取`)
          const cancel = el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => preview.close() })
          const use = el('button', {
            type: 'button', class: 'btn primary', text: t`使用这张头像`,
            onclick: guard(async () => {
              use.disabled = cancel.disabled = true
              try {
                const avatar = { image, type: asset[1], data: asset[2] }
                if (current.id) {
                  await saveAvatar(avatar)
                  toast(t`头像已更新`)
                } else {
                  pendingAvatar = avatar
                }
                preview.close()
                renderWorkbench()
                if (current.id) await refresh()
              } finally {
                use.disabled = cancel.disabled = false
              }
            }),
          })
          const preview = showActorActionDialog(t`头像预览`, { 'data-actor-avatar-preview': '' }, [
            el('img', { class: 'actor-avatar-preview', src: image, alt: t`头像预览` }),
            note ? el('p', { class: 'hint', text: note }) : null,
          ].filter(Boolean), [cancel, use])
          preview.addEventListener('cancel', event => { if (use.disabled) event.preventDefault() })
        } finally {
          drawAvatarButton.disabled = false
          drawAvatarButton.textContent = t`生成头像`
        }
      }),
    })

    spriteUpload.onchange = guard(async () => {
      const file = spriteUpload.files?.[0]
      if (!file) return
      if (isStagedDraft) throw new Error(t`请先完成本局设定「保存并生效」生成人物卡后再上传立绘`)
      if (!current.id) await saveCurrent()
      const { data, type } = await fileToBase64(file)
      const res = await api(`/api/actors/${encodeURIComponent(current.id)}/sprites`, { method: 'POST', body: { name: file.name, data, type } })
      Object.assign(current, res.actor)
      await refresh()
      renderWorkbench()
      toast(t`立绘已上传`)
    })

    // ─── AI Collaborator with Diff Preview ───
    const aiMessages = []
    const aiInput = el('textarea', {
      rows: 2,
      'aria-label': t`给 AI 助手的消息`,
      placeholder: isNew
        ? t`描述你想创建的人物…`
        : t`说说你想调整哪些设定…`,
    })
    const aiSendBtn = el('button', { type: 'button', class: 'btn small primary', text: t`发送` })
    const aiLogEl = el('div', { class: 'actor-ai-drawer-log' })
    const aiDrawer = el('aside', { class: 'actor-ai-drawer', id: 'actor-ai-panel', 'aria-label': t`AI 人物协作者` }, [
      aiLogEl,
      el('div', { class: 'actor-ai-compose' }, [aiInput, aiSendBtn]),
    ])
    const aiRail = el('div', { class: 'actor-ai-rail' }, [aiDrawer])
    const aiToggle = el('button', {
      type: 'button', class: 'btn small actor-ai-toggle', 'aria-controls': 'actor-ai-panel',
      onclick: () => {
        aiOpen = !aiOpen
        syncAiDrawer()
      },
    }, [
      el('span', { class: 'actor-ai-mark', 'aria-hidden': 'true', text: '✦' }),
      el('span', { text: t`AI 助手` }),
      el('span', { class: 'actor-ai-chevron', 'aria-hidden': 'true' }),
    ])

    function syncAiDrawer() {
      dialog.classList.toggle('with-ai', aiOpen)
      aiToggle.setAttribute('aria-expanded', String(aiOpen))
      aiRail.inert = !aiOpen
    }

    function summarizePatchDiff(patch) {
      if (!patch || typeof patch !== 'object') return []
      const diffs = []
      if (patch.kind && patch.kind !== kindVal) diffs.push(t`类型 → ${patch.kind === 'pc' ? t`我的角色` : 'NPC'}`)
      if (patch.name && patch.name !== nameInput.value.trim()) diffs.push(t`姓名 → ${patch.name}`)
      if (patch.summary && patch.summary !== summaryInput.value) diffs.push(t`定位更新`)
      if (patch.appearance && patch.appearance !== appearanceInput.value) diffs.push(t`外貌更新`)
      if (patch.personality && patch.personality !== personalityInput.value) diffs.push(t`性格更新`)
      if (patch.speechStyle && patch.speechStyle !== speechInput.value) diffs.push(t`说话风格更新`)
      if (patch.background && patch.background !== backgroundInput.value) diffs.push(t`背景更新`)
      if (patch.sheets?.coc7) {
        const c = patch.sheets.coc7
        const bits = []
        if (c.san !== undefined && Number(c.san) !== Number(cocSan.value)) bits.push(`SAN ${cocSan.value}→${c.san}`)
        if (c.hp !== undefined && Number(c.hp) !== Number(cocHp.value)) bits.push(`HP ${cocHp.value}→${c.hp}`)
        const skCount = c.skills ? Object.keys(c.skills).length : 0
        if (skCount) bits.push(t`${skCount}项技能`)
        diffs.push(bits.length ? `CoC7 (${bits.join(', ')})` : t`CoC7 属性更新`)
      }
      if (patch.sheets?.native) {
        const n = patch.sheets.native
        diffs.push(n.rank ? t`原生 RPG (${n.rank})` : t`原生 RPG 更新`)
      }
      return diffs
    }

    function applyPatch(patch) {
      if (!patch || typeof patch !== 'object') return
      if (patch.kind === 'npc' || patch.kind === 'pc') kindVal = patch.kind
      if (typeof patch.name === 'string' && patch.name.trim()) nameInput.value = patch.name.trim()
      if (Array.isArray(patch.aliases)) aliasesInput.value = patch.aliases.join('、') // i18n-ignore: list separator
      else if (typeof patch.aliases === 'string') aliasesInput.value = patch.aliases
      if (typeof patch.summary === 'string') summaryInput.value = patch.summary
      if (typeof patch.appearance === 'string') appearanceInput.value = patch.appearance
      if (typeof patch.personality === 'string') personalityInput.value = patch.personality
      if (typeof patch.speechStyle === 'string') speechInput.value = patch.speechStyle
      if (typeof patch.background === 'string') backgroundInput.value = patch.background
      if (patch.sheets?.coc7) {
        const c = patch.sheets.coc7
        cocEnabledCheck.checked = true
        activeRuleTab = 'coc7'
        for (const [k, inp] of Object.entries(cocAttrInputs)) {
          if (c.attributes?.[k] !== undefined) inp.value = String(c.attributes[k])
        }
        if (c.hp !== undefined) cocHp.value = String(c.hp)
        if (c.mp !== undefined) cocMp.value = String(c.mp)
        if (c.san !== undefined) cocSan.value = String(c.san)
        if (c.luck !== undefined) cocLuck.value = String(c.luck)
        if (c.skills && typeof c.skills === 'object') {
          cocSkillsInput.value = Object.entries(c.skills).map(([k, v]) => `${k}:${v}`).join(', ')
        }
        if (Array.isArray(c.items)) cocItemsInput.value = c.items.join('\n')
        renderCocDerived()
      }
      if (patch.sheets?.native) {
        const n = patch.sheets.native
        natEnabledCheck.checked = true
        if (!patch.sheets?.coc7) activeRuleTab = 'native'
        if (typeof n.rank === 'string') natRank.value = n.rank
        if (typeof n.attributes === 'string') natAttrs.value = n.attributes
        if (Array.isArray(n.skills)) natSkills.value = n.skills.join('\n')
        if (Array.isArray(n.equipment)) natEquip.value = n.equipment.join('\n')
        if (Array.isArray(n.items)) natItems.value = n.items.join('\n')
        if (Array.isArray(n.statuses)) natStatuses.value = n.statuses.join('\n')
      }
      renderWorkbench()
    }

    const STARTER_PROMPTS = [
      [t`阿卡姆法医`, t`帮我设一个 1920s 阿卡姆女法医 NPC，冷静毒舌，配好 CoC7 属性与医学技能`],
      [t`剑修同伴`, t`帮我建一个剑修/游侠同伴 NPC，高傲但护短，配上原生 RPG 技能和装备`],
      [t`调查员主角`, t`帮我新建一张通用调查员玩家卡（PC），性格谨慎敏锐，带 CoC7 与 RPG 双面板`],
    ]

    function renderAiDrawerLog() {
      if (!aiMessages.length) {
        aiLogEl.replaceChildren(
          el('p', { class: 'hint', text: isNew ? t`描述你想创建的人物，或选个例子开始。` : t`说说你想改什么，确认提案后可应用到档案。` }),
          el('div', { class: 'actor-ai-starters' }, STARTER_PROMPTS.map(([label, prompt]) => el('button', {
            type: 'button',
            title: prompt,
            text: label,
            onclick: () => {
              aiInput.value = prompt
              aiInput.focus()
            },
          }))),
        )
        return
      }
      aiLogEl.replaceChildren(...aiMessages.map(m => {
        const diffs = m.patch ? summarizePatchDiff(m.patch) : []
        return el('div', { class: `actor-ai-msg ${m.role}` }, [
          el('div', { class: 'actor-ai-text', text: m.content }),
          diffs.length ? el('div', { class: 'actor-ai-diffs' }, diffs.map(d => el('span', { class: 'actor-ai-diff-chip', text: d }))) : null,
          m.patch ? el('button', {
            type: 'button',
            class: 'btn small primary',
            text: m.applied ? t`✓ 已应用到左侧` : t`应用此轮提案`,
            onclick: () => {
              applyPatch(m.patch)
              m.applied = true
              renderAiDrawerLog()
              toast(t`已应用到当前档案（记得点右下角保存）`)
            },
          }) : null,
        ].filter(Boolean))
      }))
      aiLogEl.scrollTop = aiLogEl.scrollHeight
    }

    const sendAiPrompt = guard(async () => {
      const text = aiInput.value.trim()
      if (!text || aiSendBtn.disabled) return
      aiInput.value = ''
      aiMessages.push({ role: 'user', content: text })
      renderAiDrawerLog()
      aiSendBtn.disabled = true
      try {
        const res = await api('/api/actors/assistant', {
          method: 'POST',
          body: {
            draft: collectPayload(),
            activeSheet: mainTab === 'rules' ? activeRuleTab : 'none',
            messages: aiMessages.map(({ role, content }) => ({ role, content })),
          },
        })
        aiMessages.push({ role: 'assistant', content: res.reply, patch: res.patch, applied: false })
        renderAiDrawerLog()
      } finally {
        aiSendBtn.disabled = false
      }
    })
    aiSendBtn.onclick = sendAiPrompt
    aiInput.onkeydown = e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        sendAiPrompt()
      }
    }

    // ─── View / Edit Content Builders ───
    let usageData = null
    let usageLoaded = false
    if (current.id) {
      api(`/api/actors/${encodeURIComponent(current.id)}/usage`).then(res => {
        usageData = res
        usageLoaded = true
        if (editorDialog?.open && mainTab === 'profile' && !editing) renderWorkbench()
      }).catch(() => { usageLoaded = true })
    }

    function renderProfileTab() {
      const isPc = kindVal === 'pc'
      if (!editing) {
        const aliases = parseList(aliasesInput.value)
        const fieldCard = (label, text, emptyHint) => el('div', {
          class: 'actor-view-card',
          title: t`点击编辑`,
          onclick: () => { editing = true; renderWorkbench() },
        }, [
          el('div', { class: 'actor-view-label', text: label }),
          el('div', { class: text ? 'actor-view-text' : 'actor-view-empty', text: text || emptyHint }),
        ])
        const usedCards = usageData?.cards ?? []
        const usedChats = usageData?.chats ?? []
        const usageCard = current.id ? el('div', { class: 'actor-view-card', style: 'grid-column:1/-1' }, [
          el('div', { class: 'actor-view-label', text: t`参演剧本与历史会话` }),
          !usageLoaded
            ? el('div', { class: 'actor-view-empty', text: t`正在检索参演记录…` })
            : (!usedCards.length && !usedChats.length
              ? el('div', { class: 'actor-view-empty', text: t`尚未绑定到剧本默认班底或对话中。` })
              : el('div', { class: 'row', style: 'flex-wrap:wrap;gap:6px;margin-top:4px' }, [
                  ...usedCards.map(c => el('button', {
                    type: 'button',
                    class: 'chip on',
                    text: t`剧本：${c.name}`,
                    onclick: async () => {
                      dialog.close()
                      await openCard?.(c.id)
                    },
                  })),
                  ...usedChats.map(ch => el('button', {
                    type: 'button',
                    class: 'chip',
                    text: t`会话：${ch.title}`,
                    onclick: async () => {
                      dialog.close()
                      await openChat?.(ch.id)
                    },
                  })),
                ])),
        ]) : null
        return el('div', { class: 'actor-tab-pane' }, [
          el('div', { class: 'actor-hero-card' }, [
            el('div', { class: 'actor-hero-top' }, [
              el('h3', { class: 'actor-hero-name', text: nameInput.value.trim() || t`未命名人物` }),
              groupInput.value.trim() ? el('span', { class: 'actor-tag group', text: groupInput.value.trim() }) : null,
              ...aliases.map(a => el('span', { class: 'actor-alias-chip', text: a })),
            ].filter(Boolean)),
            el('p', { class: summaryInput.value.trim() ? 'actor-hero-summary' : 'actor-view-empty', text: summaryInput.value.trim() || t`暂无一句话定位（点右上角「编辑档案」补充）` }),
          ]),
          el('div', { class: 'actor-view-grid' }, [
            fieldCard(t`外貌与特征`, appearanceInput.value.trim(), t`未填写外貌描摹`),
            fieldCard(t`性格倾向`, personalityInput.value.trim(), t`未填写性格描述`),
            !isPc ? fieldCard(t`说话风格 / 口癖`, speechInput.value.trim(), t`未设置口癖或语气`) : null,
            fieldCard(t`背景故事`, backgroundInput.value.trim(), t`未填写背景故事`),
            usageCard,
          ].filter(Boolean)),
        ])
      }
      return el('div', { class: 'actor-tab-pane actor-edit-form' }, [
        el('div', { class: 'grid' }, [
          el('label', {}, [t`姓名`, nameInput]),
          el('label', {}, [t`别称`, aliasesInput]),
        ]),
        el('div', { class: 'grid' }, [
          el('label', {}, [t`分组（可选）`, groupCombo.box]),
          el('label', {}, [t`一句话定位`, summaryInput]),
        ]),
        el('div', { class: 'grid' }, [
          el('label', {}, [t`外貌与特征`, appearanceInput]),
          el('label', {}, [t`性格倾向`, personalityInput]),
        ]),
        !isPc ? el('label', {}, [t`说话风格 / 口癖`, speechInput]) : null,
        el('label', {}, [t`背景故事`, backgroundInput]),
      ].filter(Boolean))
    }

    function meterBar(label, value, max, tone) {
      const pct = Math.max(0, Math.min(100, Math.round((value / (max || 1)) * 100)))
      return el('div', { class: 'actor-meter' }, [
        el('div', { class: 'actor-meter-head' }, [el('span', { text: label }), el('strong', { text: `${value}` })]),
        el('div', { class: 'actor-meter-track' }, el('i', { class: `tone-${tone}`, style: `width:${pct}%` })),
      ])
    }

    function renderRulesTab() {
      const hasCoc = cocEnabledCheck.checked
      const hasNat = natEnabledCheck.checked
      const ruleSubTabs = el('div', { class: 'actor-sheet-tabs' }, [
        el('button', {
          type: 'button',
          class: `btn small ghost${activeRuleTab === 'coc7' ? ' active' : ''}`,
          text: hasCoc ? t`CoC 7版 ✓` : t`CoC 7版`,
          onclick: () => { activeRuleTab = 'coc7'; renderWorkbench() },
        }),
        el('button', {
          type: 'button',
          class: `btn small ghost${activeRuleTab === 'native' ? ' active' : ''}`,
          text: hasNat ? t`原生 RPG ✓` : t`原生 RPG`,
          onclick: () => { activeRuleTab = 'native'; renderWorkbench() },
        }),
        el('button', {
          type: 'button',
          class: `btn small ghost${activeRuleTab === 'dnd5e' ? ' active' : ''}`,
          text: t`DND 5e（预留）`,
          onclick: () => { activeRuleTab = 'dnd5e'; renderWorkbench() },
        }),
      ])

      let body
      if (activeRuleTab === 'dnd5e') {
        body = el('div', { class: 'actor-sheet-body' }, [
          el('p', { class: 'hint', text: t`DND 5e 规则扩展槽已预留（未来接入六维属性、职业等级、AC 与法术位时直接挂载，人物本体与记忆完全复用）。` }),
        ])
      } else if (!editing) {
        if (activeRuleTab === 'coc7') {
          if (!hasCoc) {
            body = el('div', { class: 'actor-empty-pack' }, [
              el('p', { class: 'hint', text: t`尚未挂载 CoC 7版调查员属性（玩纯剧情或原生 RPG 时无需挂载）。` }),
              el('button', {
                type: 'button',
                class: 'btn small primary',
                text: t`+ 启用 CoC 7版附加属性`,
                onclick: () => { cocEnabledCheck.checked = true; editing = true; renderWorkbench() },
              }),
            ])
          } else {
            const san = Number(cocSan.value) || 0
            const hp = Number(cocHp.value) || 0
            const mp = Number(cocMp.value) || 0
            const sanTone = san >= 50 ? 'ok' : san >= 30 ? 'warn' : 'danger'
            const { db, build, mov, sanState, skills } = cocDerivedData()
            const items = parseList(cocItemsInput.value)
            body = el('div', { class: 'actor-sheet-body' }, [
              el('div', { class: 'actor-meters' }, [
                meterBar('HP', hp, 20, hp > 6 ? 'ok' : 'danger'),
                meterBar('MP', mp, 20, 'accent'),
                meterBar('SAN', san, 99, sanTone),
                meterBar(t`幸运`, Number(cocLuck.value) || 0, 99, 'accent'),
              ]),
              el('div', { class: 'actor-stat-pills' }, Object.entries(cocAttrInputs).map(([k, inp]) =>
                el('span', { class: 'actor-stat-pill' }, [el('small', { text: k.toUpperCase() }), el('b', { text: inp.value || '50' })]),
              )),
              el('div', { class: 'actor-derived-row', text: t`衍生：DB ${db} · 体格 ${build} · MOV ${mov} · ${sanState}` }),
              skills.length ? el('div', { class: 'actor-effect-chips' }, skills.map(s => el('span', { class: 'actor-effect-chip', text: `${s.name} ${s.val}%` }))) : null,
              items.length ? el('div', { class: 'actor-items-row' }, [el('small', { class: 'hint', text: t`随身物品：` }), ...items.map(i => el('span', { class: 'actor-alias-chip', text: i }))]) : null,
            ].filter(Boolean))
          }
        } else {
          if (!hasNat) {
            body = el('div', { class: 'actor-empty-pack' }, [
              el('p', { class: 'hint', text: t`尚未挂载 原生 RPG 附加属性（可与 CoC7 共存，互不覆盖）。` }),
              el('button', {
                type: 'button',
                class: 'btn small primary',
                text: t`+ 启用 原生 RPG 附加属性`,
                onclick: () => { natEnabledCheck.checked = true; editing = true; renderWorkbench() },
              }),
            ])
          } else {
            const chipBlock = (title, raw) => {
              const arr = parseList(raw)
              if (!arr.length) return null
              return el('div', { class: 'actor-pack-block' }, [
                el('small', { class: 'actor-view-label', text: title }),
                el('div', { class: 'actor-effect-chips' }, arr.map(v => el('span', { class: 'actor-effect-chip', text: v }))),
              ])
            }
            body = el('div', { class: 'actor-sheet-body' }, [
              el('div', { class: 'actor-hero-top' }, [
                natRank.value.trim() ? el('span', { class: 'actor-tag native', text: natRank.value.trim() }) : null,
                natAttrs.value.trim() ? el('span', { class: 'actor-view-text', text: natAttrs.value.trim() }) : null,
              ].filter(Boolean)),
              chipBlock(t`技能效果`, natSkills.value),
              chipBlock(t`装备词条`, natEquip.value),
              chipBlock(t`背包物品`, natItems.value),
              chipBlock(t`状态 / Buff`, natStatuses.value),
            ].filter(Boolean))
          }
        }
      } else if (activeRuleTab === 'coc7') {
        body = el('div', { class: 'actor-sheet-body' }, [
          el('label', { class: 'actor-check-row' }, [cocEnabledCheck, el('span', { text: t`启用 CoC 7版 附加属性（仅在 CoC 故事中生效，可与原生 RPG 并存）` })]),
          el('div', { class: 'actor-coc-grid' }, [
            ...Object.entries(cocAttrInputs).map(([k, inp]) => el('label', {}, [k.toUpperCase(), inp])),
            el('label', {}, ['HP', cocHp]),
            el('label', {}, ['MP', cocMp]),
            el('label', {}, ['SAN', cocSan]),
            el('label', {}, [t`幸运`, cocLuck]),
          ]),
          el('label', {}, [t`CoC7 技能（名称:数值）`, cocSkillsInput]),
          el('label', {}, [t`随身物品`, cocItemsInput]),
          cocDerivedEl,
        ])
      } else {
        body = el('div', { class: 'actor-sheet-body' }, [
          el('label', { class: 'actor-check-row' }, [natEnabledCheck, el('span', { text: t`启用 原生 RPG 附加属性（仅在原生 RPG 故事中生效，可与 CoC7 并存）` })]),
          el('div', { class: 'actor-grid-12' }, [
            el('label', {}, [t`境界 / 等级`, natRank]),
            el('label', {}, [t`基础属性`, natAttrs]),
          ]),
          el('label', {}, [t`技能（名称：效果）`, natSkills]),
          el('label', {}, [t`装备（名称：效果）`, natEquip]),
          el('label', {}, [t`背包物品`, natItems]),
          el('label', {}, [t`当前状态 / Buff`, natStatuses]),
        ])
      }

      return el('div', { class: 'actor-tab-pane' }, [
        el('p', { class: 'hint', text: t`核心人设、音色与经历在纯剧情等所有模式通用；下方各规则包按故事类型自动激活、互不覆盖。` }),
        ruleSubTabs,
        body,
      ])
    }

    function renderMemoryTab() {
      const isPc = kindVal === 'pc'
      const targetKeys = ['player', ...state.actors.filter(a => a.id !== current.id).map(a => a.id), ...Object.keys(relDraft)]
      const uniqueTargetKeys = [...new Set(targetKeys)]
      const relSelect = el('select', {
        onchange: () => {
          switchRelTarget(relSelect.value)
          renderWorkbench()
        },
      }, uniqueTargetKeys.map(k => el('option', { value: k, text: relTargetLabel(k), selected: k === selectedRelKey })))
      relSelect.value = selectedRelKey

      const shownRels = Object.entries(relDraft).filter(([, r]) => r && (r.bond || r.attitude || r.impression || r.locked))
      const relationCard = isPc ? null : (!editing
        ? el('div', { class: 'actor-rel-card' }, [
            el('div', { class: 'actor-rel-head' }, [
              el('span', { class: 'actor-view-label', text: t`关系印象与人际网` }),
            ]),
            shownRels.length
              ? el('div', { class: 'story-console-list' }, shownRels.map(([k, r]) => el('div', { class: 'actor-rel-body' }, [
                  el('div', { class: 'actor-rel-head' }, [
                    el('div', { class: 'actor-rel-badges' }, [
                      el('span', { class: 'actor-tag', text: relTargetLabel(k) }),
                      r.bond ? el('span', { class: 'actor-tag pc', text: r.bond }) : null,
                      r.attitude ? el('span', { class: 'actor-tag', text: r.attitude }) : null,
                    ].filter(Boolean)),
                    el('button', {
                      type: 'button',
                      class: `btn small ghost${r.locked ? ' primary' : ''}`,
                      text: r.locked ? t`🔒 已锁定` : t`🔓 自动演进`,
                      onclick: guard(async () => {
                        if (k === selectedRelKey) relLockedCheck.checked = !relLockedCheck.checked
                        else relDraft[k] = { ...r, locked: !r.locked }
                        if (current.id) {
                          await saveCurrent()
                          toast(!r.locked ? t`已锁定当前关系印象` : t`已解除关系锁定`)
                        }
                        renderWorkbench()
                      }),
                    }),
                  ]),
                  r.impression ? el('p', { class: 'actor-view-text', text: r.impression }) : null,
                ].filter(Boolean))))
              : el('p', { class: 'actor-view-empty', text: t`暂未形成对主角或同伴的关系印象（点右上角编辑，或冒险结算后自动写入）` }),
          ])
        : el('div', { class: 'actor-sheet-body' }, [
            el('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' }, [
              el('strong', { text: t`人际关系与印象` }),
              el('label', { class: 'cast-check' }, [relLockedCheck, el('span', { text: t`锁定（防结算覆盖）` })]),
            ]),
            el('label', {}, [t`关系对象（可切换主角或同伴 NPC）`, relSelect]),
            el('div', { class: 'grid' }, [
              el('label', {}, [t`关系定位`, relBondInput]),
              el('label', {}, [t`当前态度`, relAttitudeInput]),
            ]),
            el('label', {}, [t`印象摘要`, relImpressionInput]),
          ]))

      const budgetRow = isPc ? null : el('label', { class: 'actor-budget-row' }, [t`记忆注入预算`, memoryModeSelect])

      const chronicleList = !current.chronicle?.length
        ? el('p', { class: 'hint', text: t`还没有冒险经历记录。在故事中点击「冒险结算」即可把成长与回忆写回这张卡。` })
        : el('div', { class: 'actor-chronicle' }, current.chronicle.map(item => {
            if (editingChronicleId === item.id) {
              const sumEdit = el('textarea', { rows: 2, text: item.summary ?? '' })
              const chgEdit = el('input', { value: item.changes ?? '', placeholder: t`变化摘要` })
              const kwEdit = el('input', { value: (item.keywords ?? []).join('、'), placeholder: t`触发关键词（逗号隔开）` }) // i18n-ignore: list separator
              return el('div', { class: 'actor-chronicle-item editing' }, [
                el('label', {}, [t`经历摘要`, sumEdit]),
                el('div', { class: 'grid' }, [el('label', {}, [t`变化`, chgEdit]), el('label', {}, [t`关键词`, kwEdit])]),
                el('div', { class: 'row', style: 'margin-top:6px' }, [
                  el('button', {
                    type: 'button',
                    class: 'btn small primary',
                    text: t`完成`,
                    onclick: guard(async () => {
                      item.summary = sumEdit.value.trim()
                      item.changes = chgEdit.value.trim()
                      item.keywords = parseList(kwEdit.value)
                      editingChronicleId = null
                      if (current.id) await saveCurrent()
                      renderWorkbench()
                    }),
                  }),
                  el('button', { type: 'button', class: 'btn small ghost', text: t`取消`, onclick: () => { editingChronicleId = null; renderWorkbench() } }),
                ]),
              ])
            }
            return el('div', { class: `actor-chronicle-item${item.pinned ? ' is-pinned' : ''}` }, [
              el('div', { class: 'actor-chronicle-head' }, [
                el('strong', { text: `${item.at || ''} · ${item.storyTitle || t`未知故事`}` }),
                el('span', { class: 'row' }, [
                  el('button', {
                    type: 'button',
                    class: `btn small ghost${item.pinned ? ' primary' : ''}`,
                    text: item.pinned ? t`📌 已置顶` : t`置顶`,
                    onclick: guard(async () => {
                      item.pinned = !item.pinned
                      if (current.id) await saveCurrent()
                      renderWorkbench()
                    }),
                  }),
                  el('button', { type: 'button', class: 'btn small ghost', text: t`改`, onclick: () => { editingChronicleId = item.id; renderWorkbench() } }),
                  el('button', {
                    type: 'button',
                    class: 'btn small ghost danger',
                    text: '×',
                    onclick: guard(async () => {
                      current.chronicle = current.chronicle.filter(c => c.id !== item.id)
                      if (current.id) await saveCurrent()
                      renderWorkbench()
                    }),
                  }),
                ]),
              ]),
              item.sourcePlayer ? el('small', { class: 'hint', text: historyScopeLabel(item.share) }) : null,
              el('p', { text: item.summary }),
              item.changes ? el('small', { class: 'hint', text: t`变化：${item.changes}` }) : null,
              item.keywords?.length ? el('div', { class: 'actor-effect-chips', style: 'margin-top:4px' }, item.keywords.map(k => el('span', { class: 'actor-alias-chip', text: k }))) : null,
            ].filter(Boolean))
          }))

      return el('div', { class: 'actor-tab-pane' }, [
        relationCard,
        budgetRow,
        el('div', { class: 'actor-view-label', text: isPc ? t`个人冒险履历` : t`跨故事记忆时间线` }),
        chronicleList,
      ].filter(Boolean))
    }

    function renderLeftColumn() {
      const isPc = kindVal === 'pc'
      const isDefault = isPc && current.id && current.id === getActivePcId()
      const spriteGrid = isPc ? null : el('div', { class: 'actor-left-section' }, [
        el('div', { class: 'actor-left-head' }, [
          el('span', { class: 'actor-view-label', text: t`舞台立绘` }),
          el('button', { type: 'button', class: 'btn small ghost', text: t`+ 上传`, onclick: () => spriteUpload.click() }),
        ]),
        current.sprites?.length
          ? el('div', { class: 'actor-sprites' }, current.sprites.map(file => el('span', { class: 'actor-sprite-chip' }, [
              el('img', { src: `/api/actors/${encodeURIComponent(current.id)}/files/sprites/${encodeURIComponent(file)}`, alt: '' }),
              el('span', { text: file.replace(/_[0-9a-f]{6}\.[^.]+$/, '') }),
              el('button', {
                type: 'button',
                class: 'btn small ghost',
                text: '×',
                onclick: guard(async () => {
                  const res = await api(`/api/actors/${encodeURIComponent(current.id)}/sprites/${encodeURIComponent(file)}`, { method: 'DELETE' })
                  current.sprites = res.actor?.sprites ?? []
                  await refresh()
                  renderWorkbench()
                }),
              }),
            ])))
          : el('small', { class: 'hint', text: t`暂无立绘（视觉小说出场用）` }),
      ])

      const voiceSection = isPc ? null : el('div', { class: 'actor-left-section' }, [
        el('div', { class: 'actor-left-head' }, [
          el('span', { class: 'actor-view-label', text: t`绑定音色` }),
          openVoiceSettings
            ? el('button', { type: 'button', class: 'btn small ghost', text: t`音色来源`, onclick: () => openVoiceSettings() })
            : null,
        ].filter(Boolean)),
        voiceMount,
      ])

      const quickAction = !current.id ? null : isPc
        ? el('button', {
            type: 'button',
            class: `btn small${isDefault ? ' primary' : ''}`,
            text: isDefault ? t`★ 当前默认化身` : t`★ 设为默认化身`,
            onclick: () => {
              setActivePcId(current.id)
              renderWorkbench()
              toast(t`已将「${current.name}」设为默认主角`)
            },
          })
        : el('button', {
            type: 'button',
            class: 'btn small primary',
            text: t`💬 和 TA 私聊`,
            onclick: guard(async () => {
              if (isDirty()) await saveCurrent()
              dialog.close()
              await startActorChat(current.id)
            }),
          })

      return el('aside', { class: 'actor-left-col' }, [
        el('div', { class: 'actor-portrait-box' }, [
          pendingAvatar ? el('img', { class: 'actor-portrait', src: pendingAvatar.image, alt: '' }) : avatarNode(current, 'actor-portrait'),
          el('div', { class: 'actor-avatar-actions' }, [
            el('button', { type: 'button', class: 'btn small', text: t`更换头像`, onclick: () => avatarUpload.click() }),
            drawAvatarButton,
          ].filter(Boolean)),
          pendingAvatar ? el('small', { class: 'hint', text: t`创建人物卡时保存头像` }) : null,
          avatarUpload,
          spriteUpload,
        ].filter(Boolean)),
        isPc ? el('p', { class: 'hint', style: 'text-align:center', text: t`玩家化身卡：自动省略口癖、舞台立绘与对己印象` }) : null,
        voiceSection,
        spriteGrid,
        quickAction ? el('div', { class: 'actor-left-actions' }, [quickAction]) : null,
      ].filter(Boolean))
    }

    function renderWorkbench() {
      syncAiDrawer()
      const isPc = kindVal === 'pc'
      const kindSwitch = el('div', { class: 'actor-kind-pills' }, [
        el('button', {
          type: 'button',
          class: `actor-kind-pill${!isPc ? ' active' : ''}`,
          text: 'NPC',
          onclick: () => { kindVal = 'npc'; renderWorkbench() },
        }),
        el('button', {
          type: 'button',
          class: `actor-kind-pill${isPc ? ' active' : ''}`,
          text: t`我的角色 (PC)`,
          onclick: () => { commitCurrentRel(relDraft); kindVal = 'pc'; renderWorkbench() },
        }),
      ])

      const header = el('div', { class: 'dialog-head actor-wb-head' }, [
        el('div', { class: 'actor-wb-title' }, [
          el('h2', { text: isNew ? t`新建独立人物` : (nameInput.value.trim() || current.name) }),
          kindSwitch,
          current.id ? el('button', {
            type: 'button',
            class: 'btn small ghost',
            'data-actor-group-control': '',
            text: t`分组（${current.group || t`未分组`}）`,
            title: t`修改人物分组`,
            onclick: openGroupPicker,
          }) : null,
        ].filter(Boolean)),
        el('div', { class: 'actor-wb-tools' }, [
          current.id ? el('button', {
            type: 'button',
            class: 'btn small ghost',
            'data-actor-export': '',
            text: t`导出人物卡`,
            onclick: openActorExport,
          }) : null,
          !isNew ? el('button', {
            type: 'button',
            class: `btn small${editing ? ' primary' : ''}`,
            text: editing ? t`👁️ 预览档案` : t`✏️ 编辑档案`,
            onclick: () => { editing = !editing; renderWorkbench() },
          }) : null,
          aiToggle,
          el('button', { type: 'button', class: 'btn small ghost', text: '×', onclick: requestClose }),
        ].filter(Boolean)),
      ])

      const tabs = [
        ['profile', t`人设档案`],
        ['rules', t`规则属性`],
        ['memory', isPc ? t`冒险履历` : t`记忆与关系`],
      ]
      const tabBar = el('div', { class: 'actor-main-tabs' }, tabs.map(([id, label]) => el('button', {
        type: 'button',
        class: `actor-main-tab${mainTab === id ? ' active' : ''}`,
        text: label,
        onclick: () => { mainTab = id; renderWorkbench() },
      })))

      const tabContent = mainTab === 'profile' ? renderProfileTab() : mainTab === 'rules' ? renderRulesTab() : renderMemoryTab()
      const mainCol = el('div', { class: 'actor-main-col' }, [tabBar, tabContent])

      renderAiDrawerLog()

      const delBtn = isNew ? null : el('button', {
        type: 'button',
        class: 'btn ghost danger',
        text: t`删除`,
        onclick: guard(async () => {
          if (!confirm(t`确定删除人物「${current.name}」吗？`)) return
          await api(`/api/actors/${encodeURIComponent(current.id)}`, { method: 'DELETE' })
          dialog.close()
          await refresh()
          toast(t`已删除人物`)
        }),
      })

      const saveBtn = el('button', {
        type: 'button',
        class: 'btn primary',
        text: isStagedDraft ? t`暂存并加入（随设定保存）` : (isNew ? t`创建人物卡` : t`保存改动`),
        onclick: guard(async () => {
          saveBtn.disabled = true
          try {
            await saveCurrent()
            dialog.close()
            toast(isStagedDraft ? t`已暂存人物卡，点击本局设定「保存并生效」后写入` : t`人物卡已保存`)
          } finally {
            saveBtn.disabled = false
          }
        }),
      })

      dialog.replaceChildren(
        header,
        el('div', { class: 'actor-workbench' }, [
          renderLeftColumn(),
          mainCol,
          aiRail,
        ]),
        el('div', { class: 'dialog-foot' }, [
          delBtn,
          el('span', { style: 'flex:1' }),
          el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: requestClose }),
          saveBtn,
        ].filter(Boolean)),
      )
      requestAnimationFrame(() => {
        for (const ta of dialog.querySelectorAll('textarea.actor-autogrow')) ta._fitHeight?.()
      })
    }

    dialog.oncancel = e => {
      if (isDirty()) {
        e.preventDefault()
        requestClose()
      }
    }
    renderWorkbench()
    dialog.showModal()
  }

  function buildCastPicker({ defaultPcId = '', defaultActorIds = [], includeAllActorsAsCast = false } = {}) {
    const books = getBooks?.() ?? []
    const pcs = state.actors.filter(a => a.kind === 'pc')
    const npcs = state.actors.filter(a => a.kind !== 'pc')
    const defaultPcActor = defaultPcId ? state.actors.find(a => a.id === defaultPcId) : null
    const validDefaultPc = defaultPcActor ? defaultPcActor.id : ''
    const defaultActorSet = new Set(Array.isArray(defaultActorIds) ? defaultActorIds : [])
    const hasDefaultCast = Boolean(validDefaultPc || state.actors.some(a => defaultActorSet.has(a.id)))
    const sheetTags = a => [a.sheets?.coc7 ? '[CoC7]' : '', a.sheets?.native ? '[RPG]' : ''].filter(Boolean).join('')

    const pcChoices = defaultPcActor && defaultPcActor.kind !== 'pc' ? [defaultPcActor, ...pcs] : pcs
    const pcSelect = el('select', {}, [
      el('option', { value: '', text: t`不用玩家卡（按默认角色设定）` }),
      ...pcChoices.map(pc => el('option', {
        value: pc.id,
        text: `${pc.kind !== 'pc' ? t`${pc.name}（默认主角）` : pc.name}${sheetTags(pc) ? ` ${sheetTags(pc)}` : ''}`,
      })),
    ])
    const preferredPc = getActivePcId()
    const activePc = validDefaultPc || (includeAllActorsAsCast || !defaultActorSet.has(preferredPc) ? preferredPc : '')
    if (activePc) pcSelect.value = activePc

    const castPool = [...npcs, ...pcs.filter(actor => includeAllActorsAsCast || defaultActorSet.has(actor.id))]
    const groupRefreshers = []
    const actorChecks = castPool.map(actor => {
      const box = el('input', {
        type: 'checkbox',
        value: actor.id,
        checked: defaultActorSet.has(actor.id),
        onchange: () => groupRefreshers.forEach(fn => fn()),
      })
      const roleTag = includeAllActorsAsCast && actor.kind === 'pc' ? `[${t`我的角色`}]` : ''
      const tags = [roleTag, sheetTags(actor)].filter(Boolean).join('')
      const row = el('label', { class: 'cast-check' }, [
        box,
        el('span', { text: `${actor.name}${tags ? ` ${tags}` : ''}${actor.summary ? ` — ${actor.summary}` : ''}` }),
      ])
      return { box, row, id: actor.id, group: String(actor.group ?? '').trim() }
    })

    const syncPlayerConflict = () => {
      for (const item of actorChecks) {
        const same = Boolean(pcSelect.value && item.id === pcSelect.value)
        item.box.disabled = same
        if (same) item.box.checked = false
        item.row.hidden = same
      }
      groupRefreshers.forEach(fn => fn())
    }
    pcSelect.onchange = syncPlayerConflict

    const renderCastNodes = () => {
      if (!actorChecks.some(x => x.group)) {
        syncPlayerConflict()
        return actorChecks.map(x => x.row)
      }
      const buckets = new Map()
      for (const item of actorChecks) {
        if (!buckets.has(item.group)) buckets.set(item.group, [])
        buckets.get(item.group).push(item)
      }
      const keys = [...buckets.keys()].sort((a, b) => {
        if (!a && b) return 1
        if (a && !b) return -1
        return a.localeCompare(b, 'zh-Hans-CN')
      })
      // Every group in the cast picker opens collapsed by default (including Ungrouped).
      const collapsedGroups = new Set(keys)
      const nodes = keys.map(groupName => {
        const items = buckets.get(groupName)
        const caretSpan = el('span', { class: 'cast-subgroup-caret', 'aria-hidden': 'true' })
        const titleSpan = el('span', { class: 'cast-subgroup-title', text: groupName || t`未分组` })
        const countSpan = el('span', { class: 'cast-subgroup-count' })
        const collapseBtn = el('button', {
          type: 'button',
          class: 'cast-subgroup-collapse',
          'aria-expanded': 'false',
        }, [caretSpan, titleSpan, countSpan])
        const toggleBtn = el('button', {
          type: 'button',
          class: 'btn small ghost cast-subgroup-toggle',
          text: t`全选`,
        })
        const rowsWrap = el('div', { class: 'cast-subgroup-rows' }, items.map(x => x.row))
        const subgroupEl = el('div', { class: 'cast-subgroup is-collapsed', 'data-group': groupName || '__ungrouped__' }, [
          el('div', { class: 'cast-subgroup-head' }, [
            collapseBtn,
            toggleBtn,
          ]),
          rowsWrap,
        ])

        const syncGroup = () => {
          const visible = items.filter(x => !x.row.hidden)
          const enabled = visible.filter(x => !x.box.disabled)
          const selectedCount = visible.filter(x => x.box.checked).length
          const isCollapsed = collapsedGroups.has(groupName)
          const allChecked = enabled.length > 0 && enabled.every(x => x.box.checked)
          subgroupEl.hidden = visible.length === 0
          subgroupEl.classList.toggle('is-collapsed', isCollapsed)
          rowsWrap.hidden = isCollapsed
          collapseBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true')
          caretSpan.textContent = isCollapsed ? '▸' : '▾'
          countSpan.textContent = `· ${t`已选 ${selectedCount}/${visible.length}`}`
          toggleBtn.textContent = allChecked ? t`取消全选` : t`全选`
          toggleBtn.disabled = enabled.length === 0
        }

        collapseBtn.onclick = () => {
          if (collapsedGroups.has(groupName)) collapsedGroups.delete(groupName)
          else collapsedGroups.add(groupName)
          syncGroup()
        }
        toggleBtn.onclick = event => {
          event.stopPropagation()
          const enabled = items.filter(x => !x.row.hidden && !x.box.disabled)
          const allChecked = enabled.length > 0 && enabled.every(x => x.box.checked)
          for (const item of enabled) item.box.checked = !allChecked
          syncGroup()
        }

        groupRefreshers.push(syncGroup)
        syncGroup()
        return subgroupEl
      })
      syncPlayerConflict()
      return nodes
    }

    const bookChecks = books.map(b => {
      const box = el('input', { type: 'checkbox', value: b.id })
      const row = el('label', { class: 'cast-check' }, [box, el('span', { text: b.name })])
      return { box, row }
    })

    const getSelection = () => ({
      playerActorId: pcSelect.value,
      actorIds: actorChecks.filter(x => !x.box.disabled && x.box.checked).map(x => x.box.value),
      extraBookIds: bookChecks.filter(x => x.box.checked).map(x => x.box.value),
    })

    const clearActors = () => {
      for (const { box } of actorChecks) box.checked = false
      groupRefreshers.forEach(refreshGroup => refreshGroup())
    }

    return { pcs, npcs, castPool, books, hasDefaultCast, pcSelect, actorChecks, castNodes: renderCastNodes(), bookChecks, getSelection, clearActors }
  }

  /** Pre-game Cast & Extra Lorebook Picker dialog shown before starting a story chat. */
  async function pickCast({ cardName = '', defaultCast = null } = {}) {
    await refresh().catch(() => {})
    const books = getBooks?.() ?? []
    if (!state.actors.length && !books.length) return { actorIds: [], playerActorId: '', extraBookIds: [] }
    const dialog = (castDialog = castDialog ?? document.body.appendChild(el('dialog', { class: 'dialog cast-dialog' })))
    dialog.classList.remove('group-chat-dialog')
    if (dialog.open) dialog.close()
    dialog.setAttribute('aria-label', t`开局设置`)

    const picker = buildCastPicker({
      defaultPcId: defaultCast?.playerActorId ?? '',
      defaultActorIds: defaultCast?.actorIds ?? [],
    })

    return new Promise(resolve => {
      const finish = val => {
        dialog.close()
        resolve(val)
      }
      dialog.replaceChildren(
        el('div', { class: 'dialog-head' }, [
          el('h2', { text: t`开局设置` }),
          el('button', { type: 'button', class: 'btn small ghost', text: '×', onclick: () => finish(null) }),
        ]),
        el('div', { class: 'dialog-body cast-body' }, [
          cardName ? el('p', { class: 'hint', text: cardName }) : null,
          picker.hasDefaultCast ? el('p', { class: 'hint', text: t`已自动预选上次/创作时绑定的原班人马，可按需调整。` }) : null,
          picker.pcs.length || picker.npcs.length ? el('label', {}, [t`我的玩家卡（PC）`, picker.pcSelect]) : null,
          picker.castPool.length
            ? el('div', { class: 'cast-group' }, [
                el('div', { class: 'row', style: 'justify-content:space-between' }, [
                  el('span', { class: 'label', text: t`参演 NPC 人物（可多选，带入各自跨故事经历）` }),
                  el('button', { type: 'button', class: 'btn small ghost', text: t`清空 NPC`, onclick: picker.clearActors }),
                ]),
                ...picker.castNodes,
              ])
            : (picker.pcs.length ? el('p', { class: 'hint', text: t`暂无 NPC 人物卡` }) : null),
          picker.books.length
            ? el('div', { class: 'cast-group' }, [el('span', { class: 'label', text: t`额外挂载世界书（可选）` }), ...picker.bookChecks.map(x => x.row)])
            : null,
        ].filter(Boolean)),
        el('div', { class: 'dialog-foot' }, [
          el('span', { style: 'flex:1' }),
          el('button', {
            type: 'button',
            class: 'btn primary',
            text: t`开始故事`,
            onclick: () => finish(picker.getSelection()),
          }),
        ]),
      )
      dialog.showModal()
    })
  }

  /** Cross-story Free Group Chat modal: invite multiple actors + mount worldbooks directly without a story card. */
  const openGroupChat = guard(async (preselectActorIds = []) => {
    await refresh().catch(() => {})
    const dialog = (castDialog = castDialog ?? document.body.appendChild(el('dialog', { class: 'dialog cast-dialog group-chat-dialog', 'aria-label': t`拉人开群聊` })))
    dialog.classList.add('group-chat-dialog')
    if (dialog.open) dialog.close()
    dialog.setAttribute('aria-label', t`拉人开群聊`)

    if (!state.actors.length) {
      dialog.replaceChildren(
        el('div', { class: 'dialog-head' }, [
          el('h2', { text: t`拉人开群聊` }),
          el('button', { type: 'button', class: 'btn small ghost', text: '×', onclick: () => dialog.close() }),
        ]),
        el('div', { class: 'dialog-body cast-body' }, [
          el('p', { class: 'hint', text: t`人物库里还没有人物卡。先创建几张人物卡，就能把他们拉进同一个房间并挂载世界书自由群聊。` }),
        ]),
        el('div', { class: 'dialog-foot' }, [
          el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => dialog.close() }),
          el('span', { style: 'flex:1' }),
          el('button', {
            type: 'button',
            class: 'btn primary',
            text: t`+ 新建人物卡`,
            onclick: () => {
              dialog.close()
              openEditor(null)
            },
          }),
        ]),
      )
      dialog.showModal()
      return
    }

    const defaultIds = Array.isArray(preselectActorIds) ? preselectActorIds : []
    const picker = buildCastPicker({ includeAllActorsAsCast: true, defaultActorIds: defaultIds })
    const scenarioInput = el('input', { placeholder: t`可选：如 深夜雾钟旅舍客厅闲聊 / 雨夜档案馆对质` })
    const titleInput = el('input', { placeholder: t`可选：留空则自动按在场人物命名` })

    dialog.replaceChildren(
      el('div', { class: 'dialog-head' }, [
        el('h2', { text: t`跨故事自由群聊` }),
        el('button', { type: 'button', class: 'btn small ghost', text: '×', onclick: () => dialog.close() }),
      ]),
      el('div', { class: 'dialog-body cast-body' }, [
        el('p', { class: 'hint', text: t`不用建剧本卡：自由挑选在场人物与世界书直接开聊，局内随时可加减人、冒险结算写回人物卡。` }),
        picker.pcs.length ? el('label', {}, [t`我扮演谁（PC，可选）`, picker.pcSelect]) : null,
        el('div', { class: 'cast-group' }, [
          el('span', { class: 'label', text: t`邀请在场人物（可多选）` }),
          ...picker.castNodes,
        ]),
        picker.books.length
          ? el('div', { class: 'cast-group' }, [
              el('span', { class: 'label', text: t`挂载世界书（可选，可多选）` }),
              ...picker.bookChecks.map(x => x.row),
            ])
          : el('p', { class: 'hint', text: t`暂无独立世界书（可在「世界书」库导入或新建后再挂载）。` }),
        el('label', {}, [t`开场情景 / 聊点什么`, scenarioInput]),
        el('label', {}, [t`对话标题`, titleInput]),
      ].filter(Boolean)),
      el('div', { class: 'dialog-foot' }, [
        el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => dialog.close() }),
        el('span', { style: 'flex:1' }),
        el('button', {
          type: 'button',
          class: 'btn primary',
          text: t`开始群聊`,
          onclick: guard(async () => {
            const picked = picker.getSelection()
            if (!picked.actorIds.length) {
              toast(t`请至少勾选 1 位在场人物`)
              return
            }
            const chat = await api('/api/actors/group-chat', {
              method: 'POST',
              body: {
                ...picked,
                scenario: scenarioInput.value.trim(),
                title: titleInput.value.trim(),
              },
            })
            dialog.close()
            await onActorChatStarted?.(chat)
            toast(picked.actorIds.length > 1 ? t`已拉起 ${picked.actorIds.length} 人的自由群聊` : t`已开启自由对话`)
          }),
        }),
      ]),
    )
    dialog.showModal()
  })

  /** Adventure Settlement Dialog: summarize chat & write chronicle + stat changes back to actors. */
  const openSettle = guard(async (explicitChatId = null) => {
    const targetChatId = typeof explicitChatId === 'string' && explicitChatId ? explicitChatId : getChat?.()?.id
    if (!targetChatId) return
    const dialog = (settleDialog = settleDialog ?? document.body.appendChild(el('dialog', { class: 'dialog settle-dialog', 'aria-label': t`冒险结算` })))
    if (dialog.open) dialog.close()

    toast(t`正在生成本局冒险结算摘要…`, 3000)
    const data = await api(`/api/chats/${encodeURIComponent(targetChatId)}/settle`, { method: 'POST', body: {} })
    const results = Array.isArray(data?.items) ? data.items : (Array.isArray(data?.results) ? data.results : [])
    const worldEventsInit = Array.isArray(data?.worldEvents) ? data.worldEvents : []
    const worldbooks = Array.isArray(data?.worldbooks) ? data.worldbooks : (getBooks?.() ?? [])
    if (!results.length && !data?.hasCardBook && !worldEventsInit.length) {
      toast(t`本对话没有关联独立人物卡或可沉淀的世界事纪`)
      return
    }

    const editors = results.map(item => {
      const check = el('input', { type: 'checkbox', checked: true })
      const pinned = el('input', { type: 'checkbox', checked: Boolean(item.pinned) })
      const share = el('select', { class: 'settle-share' }, ['branch', 'player', 'public'].map(value =>
        el('option', { value, text: historyScopeLabel(value) })))
      const summary = el('textarea', { rows: 2, text: item.summary ?? '' })
      const changes = el('input', { value: item.changes ?? '', placeholder: t`如：SAN -4，获得线索「古铜钥匙」` })
      const keywords = el('input', { value: (item.keywords ?? []).join('、'), placeholder: t`触发关键词（用于后续远期记忆召回，逗号隔开）` }) // i18n-ignore: list separator
      const relBond = el('input', { value: item.relation?.bond ?? '', placeholder: t`关系定位` })
      const relAttitude = el('input', { value: item.relation?.attitude ?? '', placeholder: t`态度` })
      const relImpression = el('textarea', { rows: 2, text: item.relation?.impression ?? '', placeholder: t`合并后的最新印象（<=120字）` })
      const sanDelta = el('input', { type: 'number', value: String(item.sanDelta ?? 0), style: 'width:70px' })
      const hpDelta = el('input', { type: 'number', value: String(item.hpDelta ?? 0), style: 'width:70px' })
      const luckDelta = el('input', { type: 'number', value: String(item.luckDelta ?? 0), style: 'width:70px' })
      const addItems = el('input', { value: (item.addItems ?? []).join('、'), placeholder: t`新增物品（逗号隔开）` }) // i18n-ignore: list separator
      const newRank = el('input', { value: item.newRank ?? '', placeholder: t`新阶位/境界（留空不变）` })
      const addSkills = el('input', { value: (item.addSkills ?? []).join('、'), placeholder: t`新习得技能（逗号隔开）` }) // i18n-ignore: list separator
      const addEquipment = el('input', { value: (item.addEquipment ?? []).join('、'), placeholder: t`新增装备（逗号隔开）` }) // i18n-ignore: list separator
      const addStatuses = el('input', { value: (item.addStatuses ?? []).join('、'), placeholder: t`新增持久状态（逗号隔开）` }) // i18n-ignore: list separator

      const node = el('div', { class: 'settle-card' }, [
        el('div', { class: 'row', style: 'justify-content:space-between' }, [
          el('label', { class: 'cast-check' }, [check, el('strong', { text: t`${item.name}（${item.kind === 'pc' ? t`我的角色` : 'NPC'}）` })]),
          el('label', { class: 'cast-check' }, [pinned, el('span', { text: t`置顶常驻` })]),
        ]),
        el('label', {}, [t`经历摘要`, summary]),
        el('label', {}, [t`人物记忆沿用范围`, share]),
        el('div', { class: 'grid' }, [
          el('label', {}, [t`文字备注`, changes]),
          el('label', {}, [t`触发关键词（用于远期按需召回）`, keywords]),
        ]),
        item.kind !== 'pc' ? el('div', { class: 'settle-rel-box' }, [
          el('div', { class: 'grid' }, [
            el('label', {}, [t`关系定位（覆写）`, relBond]),
            el('label', {}, [t`态度（覆写）`, relAttitude]),
          ]),
          el('label', {}, [t`对${data.playerName || t`玩家`}的最新印象`, relImpression]),
        ]) : null,
        item.hasCoc7 ? el('div', { class: 'row' }, [
          el('label', {}, ['SAN ±', sanDelta]),
          el('label', {}, ['HP ±', hpDelta]),
          el('label', {}, [t`幸运 ±`, luckDelta]),
          !item.hasNative ? el('label', { style: 'flex:1' }, [t`新增物品`, addItems]) : null,
        ].filter(Boolean)) : null,
        item.hasNative ? el('div', { class: 'settle-rel-box' }, [
          el('div', { class: 'grid' }, [
            el('label', {}, [t`阶位 / 境界变迁`, newRank]),
            el('label', {}, [t`新习得技能`, addSkills]),
          ]),
          el('div', { class: 'grid' }, [
            el('label', {}, [t`新增物品`, addItems]),
            el('label', {}, [t`新增装备`, addEquipment]),
          ]),
          el('label', {}, [t`新增状态 / 伤势`, addStatuses]),
        ]) : null,
      ].filter(Boolean))

      return {
        read: () => check.checked ? {
          actorId: item.actorId,
          summary: summary.value,
          changes: changes.value,
          keywords: parseList(keywords.value),
          importance: item.importance ?? 2,
          pinned: pinned.checked,
          share: share.value,
          relation: item.kind !== 'pc' ? {
            bond: relBond.value.trim(),
            attitude: relAttitude.value.trim(),
            impression: relImpression.value.trim(),
          } : null,
          sanDelta: item.hasCoc7 ? (Number(sanDelta.value) || 0) : 0,
          hpDelta: item.hasCoc7 ? (Number(hpDelta.value) || 0) : 0,
          luckDelta: item.hasCoc7 ? (Number(luckDelta.value) || 0) : 0,
          addItems: (item.hasCoc7 || item.hasNative) ? parseList(addItems.value) : [],
          newRank: item.hasNative ? newRank.value.trim() : '',
          addSkills: item.hasNative ? parseList(addSkills.value) : [],
          addEquipment: item.hasNative ? parseList(addEquipment.value) : [],
          addStatuses: item.hasNative ? parseList(addStatuses.value) : [],
        } : null,
        node,
      }
    })

    const worldEditors = []
    const worldListEl = el('div', { class: 'story-console-list' })
    const makeWorldRow = (ev = {}) => {
      const checked = el('input', { type: 'checkbox', checked: true })
      const titleInput = el('input', { value: ev.comment ?? '', placeholder: t`词条标题（如：雾钟旅舍暗门已毁）` })
      const keysInput = el('input', { value: (ev.keys ?? []).join('、'), placeholder: t`触发关键词（逗号隔开）` }) // i18n-ignore: list separator
      const contentInput = el('textarea', { rows: 2, text: ev.content ?? '', placeholder: t`写回世界书的持久事实/设定变更` })
      const box = el('div', { class: 'settle-card' }, [
        el('div', { class: 'grid' }, [
          el('label', { class: 'cast-check' }, [checked, el('span', { text: t`写回本条事纪` })]),
          el('label', {}, [t`关键词`, keysInput]),
        ]),
        el('label', {}, [t`词条标题`, titleInput]),
        el('label', {}, [t`设定 / 事实内容`, contentInput]),
      ])
      const entry = {
        read: () => (checked.checked && contentInput.value.trim()) ? {
          comment: titleInput.value.trim(),
          keys: parseList(keysInput.value),
          content: contentInput.value.trim(),
        } : null,
      }
      worldEditors.push(entry)
      worldListEl.appendChild(box)
    }
    for (const ev of worldEventsInit) makeWorldRow(ev)

    const targetSelect = el('select', {}, [
      ...worldbooks.map(b => el('option', { value: b.id, text: `${b.name} (${b.entryCount ?? b.entriesCount ?? 0})` })),
      data?.hasCardBook ? el('option', { value: 'card', text: t`当前剧本内嵌世界书` }) : null,
      el('option', { value: '__new__', text: t`+ 新建独立世界书` }),
    ].filter(Boolean))
    targetSelect.value = data?.defaultBookId || (worldbooks[0]?.id ?? '__new__')
    const newBookNameInput = el('input', { value: t`${data?.storyTitle || t`冒险`} · 纪事`, placeholder: t`新世界书名称` })
    const newBookRow = el('label', { hidden: targetSelect.value !== '__new__' }, [t`新世界书名称`, newBookNameInput])
    targetSelect.onchange = () => { newBookRow.hidden = targetSelect.value !== '__new__' }

    const worldSection = el('div', { class: 'settle-card' }, [
      el('div', { class: 'row', style: 'justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap' }, [
        el('strong', { text: t`世界书事件写回（沉淀持久设定与大事件）` }),
        el('button', {
          type: 'button',
          class: 'btn small',
          text: t`+ 补充一条世界事纪`,
          onclick: () => makeWorldRow({ comment: '', keys: [], content: '' }),
        }),
      ]),
      el('div', { class: 'grid' }, [
        el('label', {}, [t`写入目标世界书`, targetSelect]),
        newBookRow,
      ]),
      worldListEl,
      !worldEventsInit.length ? el('p', { class: 'hint', text: t`AI 未自动提炼出世界事纪，如需保留重要剧情改变可点右上角「+ 补充一条世界事纪」。` }) : null,
    ].filter(Boolean))

    dialog.replaceChildren(
      el('div', { class: 'dialog-head' }, [
        el('h2', { text: t`冒险结算 · 写回人物卡与世界书` }),
        el('button', { type: 'button', class: 'btn small ghost', text: '×', onclick: () => dialog.close() }),
      ]),
      el('div', { class: 'dialog-body' }, [
        ...editors.map(e => e.node),
        worldSection,
      ]),
      el('div', { class: 'dialog-foot' }, [
        el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => dialog.close() }),
        el('button', {
          type: 'button',
          class: 'btn primary',
          text: t`确认写回`,
          onclick: guard(async () => {
            const items = editors.map(e => e.read()).filter(Boolean)
            const worldEvents = worldEditors.map(e => e.read()).filter(Boolean)
            if (!items.length && !worldEvents.length) {
              toast(t`请至少勾选一位人物或一条世界事纪`)
              return
            }
            const res = await api(`/api/chats/${encodeURIComponent(targetChatId)}/settle/apply`, {
              method: 'POST',
              body: {
                sourceNodeId: data.sourceNodeId,
                sourceRevision: data.sourceRevision,
                storyTitle: data.storyTitle,
                playerKey: data.playerKey,
                playerName: data.playerName,
                items,
                worldEvents,
                worldTarget: targetSelect.value,
                newBookName: newBookNameInput.value.trim(),
              },
            })
            dialog.close()
            await refresh()
            if (worldEvents.length) await onBooksChanged?.()
            const parts = []
            if (res?.count) parts.push(t`${res.count} 张人物卡`)
            if (res?.worldCount) parts.push(t`${res.worldCount} 条世界书事纪`)
            toast(parts.length ? t`已写回 ${parts.join(t`、`)}` : res?.duplicate ? t`本轮已写回，不会重复添加` : t`结算完成`)
          }),
        }),
      ]),
    )
    dialog.showModal()
  })

  const openSavePcDialog = guard(async (targetChatId, { onSaved } = {}) => {
    const dialog = (savePcDialog = savePcDialog ?? document.body.appendChild(el('dialog', { class: 'dialog cast-save-dialog', 'aria-label': t`保存本局主角` })))
    if (dialog.open) dialog.close()

    let saving = false
    async function loadAndRender(nodeId = null) {
      toast(t`正在整理本局主角信息…`, 2500)
      const preview = await api(`/api/chats/${encodeURIComponent(targetChatId)}/cast/save-pc/preview`, {
        method: 'POST',
        body: nodeId ? { nodeId } : {},
      })
      const cand = preview.candidate ?? {}
      const compat = preview.compatibleRuleSystem
      let mode = preview.defaultMode || (preview.boundActor ? 'update' : 'create')
      let targetActorId = preview.boundActor?.id || ''
      let dupChoice = '' // '' | 'link' | 'create'
      let updateProfile = true
      let overwriteFields = false
      let copySheet = compat === 'coc7' || compat === 'native'
      let addChronicle = true
      let bindToChat = false

      const branchSel = el('select', {
        class: 'cast-save-branch-sel',
        onchange: guard(() => loadAndRender(branchSel.value)),
      }, (preview.branchChoices ?? []).map(ch => el('option', {
        value: ch.id,
        text: `${ch.label}${ch.preview ? ` · ${ch.preview}` : ''}`,
        selected: ch.id === preview.sourceNodeId,
      })))

      const nameInput = el('input', { value: cand.name ?? '', placeholder: t`请输入主角人物卡名称` })
      const summaryInput = el('input', { value: cand.summary ?? '', placeholder: t`一句话简介（可选）` })
      const personalityInput = el('textarea', { rows: 2, text: cand.personality ?? '', placeholder: t`性格特征（可选）` })
      const appearanceInput = el('textarea', { rows: 2, text: cand.appearance ?? '', placeholder: t`外貌与穿搭（可选）` })
      const backgroundInput = el('textarea', { rows: 3, text: cand.background ?? '', placeholder: t`身份背景、开局问卷与来历（可选）` })
      const speechInput = el('input', { value: cand.speechStyle ?? '', placeholder: t`说话口吻（可选）` })

      const sheetItemsText = compat === 'coc7'
        ? (cand.sheets?.coc7?.items ?? []).join('、') // i18n-ignore: list separator
        : compat === 'native'
          ? (cand.sheets?.native?.items ?? []).join('、') // i18n-ignore: list separator
          : ''
      const sheetItemsInput = el('input', { value: sheetItemsText, placeholder: t`随身物品（顿号或逗号分隔，可选）` }) // i18n-ignore: list separator

      const chronicleSummaryInput = el('textarea', { rows: 2, text: cand.chronicle?.summary ?? '', placeholder: t`本局经历摘要` })
      const chronicleChangesInput = el('input', { value: cand.chronicle?.changes ?? '', placeholder: t`关键变化（状态/获得，可选）` })
      const chronicleKeywordsInput = el('input', { value: (cand.chronicle?.keywords ?? []).join('、'), placeholder: t`关键词（顿号或逗号分隔，可选）` }) // i18n-ignore: list separator

      const modeWrap = el('div', { class: 'cast-save-mode-wrap' })
      const dupWrap = el('div', { class: 'cast-save-dup-wrap' })
      const allKnownActors = preview.existingActors?.length
        ? preview.existingActors
        : state.actors.filter(a => !preview.boundActor || a.id !== preview.boundActor.id)

      function findMatches() {
        const key = nameInput.value.trim().toLowerCase()
        if (!key) return []
        const excludeId = mode === 'update' ? (preview.boundActor?.id || '') : ''
        return allKnownActors.filter(a => a.id !== excludeId && String(a.name ?? '').trim().toLowerCase() === key)
      }

      function renderDynamic() {
        if (preview.boundActor) {
          const rUpdate = el('input', {
            type: 'radio',
            name: 'pc-save-mode',
            checked: mode === 'update',
            onchange: () => { mode = 'update'; targetActorId = preview.boundActor.id; dupChoice = ''; renderDynamic() },
          })
          const rCreate = el('input', {
            type: 'radio',
            name: 'pc-save-mode',
            checked: mode === 'create',
            onchange: () => { mode = 'create'; targetActorId = ''; dupChoice = ''; renderDynamic() },
          })
          modeWrap.replaceChildren(
            el('div', { class: 'cast-save-bound-box' }, [
              el('div', { class: 'row', style: 'justify-content:space-between;align-items:center' }, [
                el('span', { text: t`当前已绑定主角卡：${preview.boundActor.name}` }),
                el('button', {
                  type: 'button',
                  class: 'btn small ghost',
                  text: t`冒险结算`,
                  onclick: () => { dialog.close(); openSettle(targetChatId) },
                }),
              ]),
              el('div', { class: 'cast-save-radios' }, [
                el('label', { class: 'cast-check' }, [rUpdate, el('span', { text: t`更新已有主角卡「${preview.boundActor.name}」` })]),
                el('label', { class: 'cast-check' }, [rCreate, el('span', { text: t`另存为新主角卡` })]),
              ]),
            ]),
          )
        } else {
          modeWrap.replaceChildren()
        }

        const matches = mode === 'create' ? findMatches() : []
        if (!matches.length) {
          dupChoice = ''
          dupWrap.replaceChildren()
          return
        }
        if (!targetActorId || !matches.some(m => m.id === targetActorId)) targetActorId = matches[0].id
        const rLink = el('input', {
          type: 'radio',
          name: 'pc-dup-resolution',
          value: 'link',
          checked: dupChoice === 'link',
          onchange: () => { dupChoice = 'link'; renderDynamic() },
        })
        const rNew = el('input', {
          type: 'radio',
          name: 'pc-dup-resolution',
          value: 'create',
          checked: dupChoice === 'create',
          onchange: () => { dupChoice = 'create'; renderDynamic() },
        })
        const targetSel = matches.length > 1
          ? el('select', { onchange: () => { targetActorId = targetSel.value } }, matches.map(m => el('option', {
              value: m.id,
              text: `${m.name} (${m.kind === 'pc' ? t`主角` : 'NPC'}${m.summary ? ` · ${m.summary.slice(0, 24)}` : ''})`,
              selected: m.id === targetActorId,
            })))
          : null
        const cbUpdateProfile = el('input', {
          type: 'checkbox',
          checked: updateProfile,
          onchange: () => { updateProfile = cbUpdateProfile.checked; renderDynamic() },
        })
        const cbOverwrite = el('input', {
          type: 'checkbox',
          checked: overwriteFields,
          onchange: () => { overwriteFields = cbOverwrite.checked },
        })
        dupWrap.replaceChildren(el('div', { class: 'cast-save-conflict' }, [
          el('strong', { text: t`检测到人物库已存在同名人物「${nameInput.value.trim()}」，请选择处理方式：` }),
          el('div', { class: 'cast-save-radios' }, [
            el('label', { class: 'cast-check' }, [rLink, el('span', { text: t`关联并更新已有「${matches[0].name}」` })]),
            el('label', { class: 'cast-check' }, [rNew, el('span', { text: t`仍要另建同名新卡` })]),
          ]),
          targetSel,
          dupChoice === 'link' ? el('div', { class: 'cast-save-link-opts' }, [
            el('label', { class: 'cast-check' }, [cbUpdateProfile, el('span', { text: t`同时补充基础设定` })]),
            updateProfile ? el('label', { class: 'cast-check' }, [cbOverwrite, el('span', { text: t`覆盖原卡已填写的同名字段` })]) : null,
          ].filter(Boolean)) : null,
        ].filter(Boolean)))
      }

      nameInput.addEventListener('input', () => renderDynamic())
      renderDynamic()

      const cbCopySheet = el('input', {
        type: 'checkbox',
        checked: copySheet,
        onchange: () => { copySheet = cbCopySheet.checked },
      })
      const sheetSection = compat === 'coc7'
        ? el('div', { class: 'cast-save-box' }, [
            el('label', { class: 'cast-check' }, [
              cbCopySheet,
              el('span', { text: t`复制本局 CoC7 规则面板（HP ${cand.sheets?.coc7?.hp ?? 10} · MP ${cand.sheets?.coc7?.mp ?? 10} · SAN ${cand.sheets?.coc7?.san ?? 50} · 幸运 ${cand.sheets?.coc7?.luck ?? 55}）` }),
            ]),
            el('label', {}, [t`面板物品/装备`, sheetItemsInput]),
          ])
        : compat === 'native'
          ? el('div', { class: 'cast-save-box' }, [
              el('label', { class: 'cast-check' }, [
                cbCopySheet,
                el('span', { text: t`复制本局原生规则面板（阶位 ${cand.sheets?.native?.rank || t`未定`} · ${cand.sheets?.native?.attributes || ''}）` }),
              ]),
              el('label', {}, [t`面板物品/装备`, sheetItemsInput]),
            ])
          : null

      const cbAddChronicle = el('input', {
        type: 'checkbox',
        checked: addChronicle,
        onchange: () => { addChronicle = cbAddChronicle.checked },
      })
      const cbBindToChat = el('input', {
        type: 'checkbox',
        checked: bindToChat,
        onchange: () => { bindToChat = cbBindToChat.checked },
      })

      const ev = preview.sourceEvidence ?? {}
      const evidenceHints = [
        ev.storyIdentity ? t`故事身份：${ev.storyIdentity}` : '',
        ev.creationLines?.length ? t`问卷：${ev.creationLines.join('；')}` : '', // i18n-ignore: list separator
        ev.stateItems?.length ? t`状态物品：${ev.stateItems.join('、')}` : '', // i18n-ignore: list separator
      ].filter(Boolean)

      const submitBtn = el('button', {
        type: 'button',
        class: 'btn primary',
        text: t`确认保存主角`,
        onclick: guard(async () => {
          if (saving) return
          const cleanName = nameInput.value.trim()
          if (!cleanName) {
            toast(t`请填写人物卡名称`)
            nameInput.focus()
            return
          }
          const matches = mode === 'create' ? findMatches() : []
          if (mode === 'create' && matches.length && !dupChoice) {
            toast(t`人物库存在同名人物，请先在上方选择关联已有或另建同名卡`)
            return
          }
          const finalMode = mode === 'update' ? 'update' : (dupChoice === 'link' ? 'link' : 'create')
          const parsedItems = parseList(sheetItemsInput.value)
          const sheetsPayload = {}
          if (copySheet && compat === 'coc7' && cand.sheets?.coc7) {
            sheetsPayload.coc7 = { ...cand.sheets.coc7, items: parsedItems }
          } else if (copySheet && compat === 'native' && cand.sheets?.native) {
            sheetsPayload.native = { ...cand.sheets.native, items: parsedItems }
          }
          saving = true
          submitBtn.disabled = true
          try {
            const res = await api(`/api/chats/${encodeURIComponent(targetChatId)}/cast/save-pc`, {
              method: 'POST',
              body: {
                operationId: preview.operationId,
                sourceNodeId: preview.sourceNodeId,
                expectedTipId: preview.branchTipId,
                mode: finalMode,
                targetActorId: finalMode === 'update' ? preview.boundActor?.id : (finalMode === 'link' ? targetActorId : ''),
                confirmDuplicate: finalMode === 'create' && dupChoice === 'create',
                updateProfile: finalMode === 'link' ? updateProfile : true,
                overwriteFields,
                bindToChat,
                copySheet,
                sheets: sheetsPayload,
                addChronicle,
                chronicle: addChronicle ? {
                  storyTitle: preview.chatTitle || preview.cardName,
                  summary: chronicleSummaryInput.value.trim(),
                  changes: chronicleChangesInput.value.trim(),
                  keywords: parseList(chronicleKeywordsInput.value),
                } : null,
                profile: {
                  name: cleanName,
                  summary: summaryInput.value.trim(),
                  personality: personalityInput.value.trim(),
                  appearance: appearanceInput.value.trim(),
                  background: backgroundInput.value.trim(),
                  speechStyle: speechInput.value.trim(),
                },
              },
            })
            dialog.close()
            await refresh()
            await onSaved?.(res)
            toast(res?.bindingConflictMessage
              ? res.bindingConflictMessage
              : res?.reused
                ? t`已复用先前保存的主角卡「${res.actor?.name || cleanName}」`
                : t`已保存主角卡「${res?.actor?.name || cleanName}」`)
          } finally {
            saving = false
            submitBtn.disabled = false
          }
        }),
      })

      dialog.replaceChildren(
        el('div', { class: 'dialog-head' }, [
          el('h2', { text: t`保存本局主角` }),
          el('button', { type: 'button', class: 'btn small ghost', text: '×', onclick: () => dialog.close() }),
        ]),
        el('div', { class: 'dialog-body cast-save-body' }, [
          el('div', { class: 'cast-save-source' }, [
            el('div', { class: 'row', style: 'justify-content:space-between;flex-wrap:wrap;gap:6px' }, [
              el('strong', { text: t`来源对话：${preview.chatTitle || preview.cardName || preview.chatId}` }),
              el('span', { class: 'hint', text: preview.turnLabel || '' }),
            ]),
            el('label', { class: 'cast-save-branch-row' }, [t`提取截止位置（当前分支）：`, branchSel]),
            evidenceHints.length ? el('p', { class: 'hint', text: evidenceHints.join(' ｜ ') }) : null, // i18n-ignore: list separator
          ].filter(Boolean)),
          preview.needsNamePrompt ? el('div', { class: 'cast-save-notice' }, [
            el('span', { text: t`当前对话使用通用称呼「${preview.rawPlayerName || t`你`}」，请为要存入人物库的主角填写正式名称。` }),
          ]) : null,
          modeWrap,
          el('div', { class: 'grid' }, [
            el('label', {}, [t`人物名称 *`, nameInput]),
            el('label', {}, [t`一句话简介`, summaryInput]),
          ]),
          dupWrap,
          el('label', {}, [t`身份背景与来历`, backgroundInput]),
          el('div', { class: 'grid' }, [
            el('label', {}, [t`性格特征`, personalityInput]),
            el('label', {}, [t`外貌与穿搭`, appearanceInput]),
          ]),
          el('label', {}, [t`说话风格`, speechInput]),
          sheetSection,
          el('div', { class: 'cast-save-box' }, [
            el('label', { class: 'cast-check' }, [cbAddChronicle, el('span', { text: t`写入本局冒险经历（人物经历日志）` })]),
            el('label', {}, [t`经历摘要`, chronicleSummaryInput]),
            el('div', { class: 'grid' }, [
              el('label', {}, [t`关键变化`, chronicleChangesInput]),
              el('label', {}, [t`关键词`, chronicleKeywordsInput]),
            ]),
          ]),
          el('label', { class: 'cast-check' }, [cbBindToChat, el('span', { text: t`保存后同时将此主角卡设为本局 PC（默认不改变原绑定）` })]),
        ].filter(Boolean)),
        el('div', { class: 'dialog-foot' }, [
          el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => dialog.close() }),
          submitBtn,
        ]),
      )
      if (!dialog.open) dialog.showModal()
      if (preview.needsNamePrompt && !nameInput.value.trim()) nameInput.focus()
    }

    await loadAndRender(null)
  })

  const openSaveNpcsDialog = guard(async (targetChatId, { onSaved } = {}) => {
    const dialog = (saveNpcsDialog = saveNpcsDialog ?? document.body.appendChild(el('dialog', { class: 'dialog cast-save-dialog', 'aria-label': t`保存剧中人物` })))
    if (dialog.open) dialog.close()

    let saving = false
    async function loadAndRender(nodeId = null, focusName = '') {
      toast(t`正在从当前分支提取剧中人物…`, 2500)
      const preview = await api(`/api/chats/${encodeURIComponent(targetChatId)}/cast/save-npcs/preview`, {
        method: 'POST',
        body: { ...(nodeId ? { nodeId } : {}), ...(focusName ? { focusName } : {}) },
      })

      const branchSel = el('select', {
        class: 'cast-save-branch-sel',
        onchange: guard(() => loadAndRender(branchSel.value, focusInput.value.trim())),
      }, (preview.branchChoices ?? []).map(ch => el('option', {
        value: ch.id,
        text: `${ch.label}${ch.preview ? ` · ${ch.preview}` : ''}`,
        selected: ch.id === preview.sourceNodeId,
      })))
      const focusInput = el('input', { value: preview.focusName ?? focusName, placeholder: t`输入指定人物姓名（可从所选消息定位）` })
      let bindToChat = false

      const rows = (preview.candidates ?? []).map((cand, idx) => makeCandidateRow(cand, idx))
      const listWrap = el('div', { class: 'cast-save-npc-list' })

      function renderRows() {
        if (!rows.length) {
          listWrap.replaceChildren(el('p', { class: 'hint', text: t`当前分支至所选消息未识别出新的未绑定 NPC，可输入人物姓名点击「重新提取」或点「+ 手动补充人物」。` }))
          return
        }
        listWrap.replaceChildren(...rows.map(r => r.node))
      }

      function makeCandidateRow(cand, idx) {
        let selected = Boolean(cand._manual)
        let addChronicle = true
        let dupResolution = '' // '' | 'link' | 'create'
        let targetActorId = cand.nameMatches?.[0]?.id || ''
        let updateProfile = false
        let overwriteFields = false

        const cbSel = el('input', { type: 'checkbox', checked: selected, onchange: () => { selected = cbSel.checked } })
        const nameInput = el('input', { value: cand.name ?? '', placeholder: t`人物姓名 *` })
        const roleInput = el('input', { value: cand.role ?? '', placeholder: t`身份定位（可选）` })
        const summaryInput = el('input', { value: cand.summary ?? '', placeholder: t`一句话简介（可选）` })
        const personalityInput = el('input', { value: cand.personality ?? '', placeholder: t`性格（可选）` })
        const appearanceInput = el('input', { value: cand.appearance ?? '', placeholder: t`外貌（可选）` })
        const backgroundInput = el('textarea', { rows: 2, text: cand.background ?? '', placeholder: t`背景来历（可选）` })
        const cbChronicle = el('input', { type: 'checkbox', checked: addChronicle, onchange: () => { addChronicle = cbChronicle.checked } })
        const chronSummaryInput = el('input', { value: cand.chronicle?.summary ?? '', placeholder: t`出场经历摘要（可选）` })
        const dupBox = el('div', { class: 'cast-save-dup-wrap' })

        function findMatches() {
          const key = nameInput.value.trim().toLowerCase()
          if (!key) return []
          return state.actors.filter(a => String(a.name ?? '').trim().toLowerCase() === key || (a.aliases ?? []).some(al => String(al ?? '').trim().toLowerCase() === key))
        }

        function renderDup() {
          const matches = findMatches()
          if (!matches.length) {
            dupResolution = ''
            dupBox.replaceChildren()
            return
          }
          if (!targetActorId || !matches.some(m => m.id === targetActorId)) targetActorId = matches[0].id
          const radioName = `npc-dup-${idx}-${cand.candidateId}`
          const rLink = el('input', {
            type: 'radio',
            name: radioName,
            value: 'link',
            checked: dupResolution === 'link',
            onchange: () => { dupResolution = 'link'; renderDup() },
          })
          const rCreate = el('input', {
            type: 'radio',
            name: radioName,
            value: 'create',
            checked: dupResolution === 'create',
            onchange: () => { dupResolution = 'create'; renderDup() },
          })
          const targetSel = matches.length > 1
            ? el('select', { onchange: () => { targetActorId = targetSel.value } }, matches.map(m => el('option', {
                value: m.id,
                text: `${m.name} (${m.kind === 'pc' ? t`主角` : 'NPC'})`,
                selected: m.id === targetActorId,
              })))
            : null
          const cbUpd = el('input', {
            type: 'checkbox',
            checked: updateProfile,
            onchange: () => { updateProfile = cbUpd.checked; renderDup() },
          })
          const cbOvr = el('input', {
            type: 'checkbox',
            checked: overwriteFields,
            onchange: () => { overwriteFields = cbOvr.checked },
          })
          dupBox.replaceChildren(el('div', { class: 'cast-save-conflict' }, [
            el('strong', { text: t`人物库已有同名人物「${nameInput.value.trim()}」，请确认处理：` }),
            el('div', { class: 'cast-save-radios' }, [
              el('label', { class: 'cast-check' }, [rLink, el('span', { text: t`关联现有「${matches[0].name}」` })]),
              el('label', { class: 'cast-check' }, [rCreate, el('span', { text: t`另建同名新 NPC 卡` })]),
            ]),
            targetSel,
            dupResolution === 'link' ? el('div', { class: 'cast-save-link-opts' }, [
              el('label', { class: 'cast-check' }, [cbUpd, el('span', { text: t`补充更新基础设定` })]),
              updateProfile ? el('label', { class: 'cast-check' }, [cbOvr, el('span', { text: t`覆写原卡已有非空字段` })]) : null,
            ].filter(Boolean)) : null,
          ].filter(Boolean)))
        }

        nameInput.addEventListener('input', () => renderDup())
        renderDup()

        const node = el('div', { class: 'cast-save-npc-card' }, [
          el('div', { class: 'cast-save-npc-head' }, [
            el('label', { class: 'cast-check' }, [cbSel, el('strong', { text: cand.name || t`手动补充人物` })]),
            el('span', { class: 'hint', text: t`来源：${cand.turnLabel || preview.turnLabel}` }),
          ]),
          cand.snippet ? el('blockquote', { class: 'cast-save-snippet', text: cand.snippet }) : null,
          el('div', { class: 'grid' }, [
            el('label', {}, [t`姓名 *`, nameInput]),
            el('label', {}, [t`身份`, roleInput]),
          ]),
          dupBox,
          el('div', { class: 'grid' }, [
            el('label', {}, [t`简介`, summaryInput]),
            el('label', {}, [t`性格`, personalityInput]),
          ]),
          el('div', { class: 'grid' }, [
            el('label', {}, [t`外貌`, appearanceInput]),
            el('label', {}, [t`来历`, backgroundInput]),
          ]),
          el('div', { class: 'cast-save-chron-row' }, [
            el('label', { class: 'cast-check' }, [cbChronicle, el('span', { text: t`写入本次出场经历` })]),
            chronSummaryInput,
          ]),
        ].filter(Boolean))

        return {
          node,
          validateAndRead: () => {
            if (!selected) return null
            const cleanName = nameInput.value.trim()
            if (!cleanName) throw new Error(t`已勾选的人物姓名不能为空`)
            const matches = findMatches()
            if (matches.length && !dupResolution) {
              throw new Error(t`「${cleanName}」存在同名人物，请先确认关联已有或另建同名卡`)
            }
            const resolution = matches.length ? dupResolution : 'create'
            return {
              selected: true,
              candidateId: cand.candidateId,
              sourceNodeId: cand.sourceNodeId || preview.sourceNodeId,
              originalName: cand.name ?? '',
              snippet: cand.snippet ?? '',
              name: cleanName,
              role: roleInput.value.trim(),
              summary: summaryInput.value.trim(),
              personality: personalityInput.value.trim(),
              appearance: appearanceInput.value.trim(),
              background: backgroundInput.value.trim(),
              resolution,
              targetActorId: resolution === 'link' ? targetActorId : '',
              confirmDuplicate: resolution === 'create' && matches.length > 0,
              updateProfile: resolution === 'link' ? updateProfile : true,
              overwriteFields: resolution === 'link' ? overwriteFields : false,
              addChronicle,
              chronicle: addChronicle ? {
                storyTitle: preview.chatTitle || preview.cardName,
                summary: chronSummaryInput.value.trim() || cand.snippet || t`于「${preview.chatTitle || preview.cardName}」出场`,
                changes: roleInput.value.trim() ? t`身份：${roleInput.value.trim()}` : '',
                keywords: [cleanName],
              } : null,
            }
          },
        }
      }

      renderRows()

      const cbBind = el('input', {
        type: 'checkbox',
        checked: bindToChat,
        onchange: () => { bindToChat = cbBind.checked },
      })

      const submitBtn = el('button', {
        type: 'button',
        class: 'btn primary',
        text: t`确认保存所选人物`,
        onclick: guard(async () => {
          if (saving) return
          let items
          try {
            items = rows.map(r => r.validateAndRead()).filter(Boolean)
          } catch (err) {
            toast(err.message)
            return
          }
          if (!items.length) {
            toast(t`请至少勾选一位要保存的剧中人物`)
            return
          }
          saving = true
          submitBtn.disabled = true
          try {
            const res = await api(`/api/chats/${encodeURIComponent(targetChatId)}/cast/save-npcs`, {
              method: 'POST',
              body: {
                operationId: preview.operationId,
                sourceNodeId: preview.sourceNodeId,
                expectedTipId: preview.branchTipId,
                bindToChat,
                items,
              },
            })
            dialog.close()
            await refresh()
            await onSaved?.(res)
            const count = res?.saved?.length ?? items.length
            toast(res?.bindingConflictMessage
              ? res.bindingConflictMessage
              : res?.reused
                ? t`已复用先前保存结果（${count} 名人物）`
                : t`已保存 ${count} 名剧中人物`)
          } finally {
            saving = false
            submitBtn.disabled = false
          }
        }),
      })

      dialog.replaceChildren(
        el('div', { class: 'dialog-head' }, [
          el('h2', { text: t`保存剧中人物` }),
          el('button', { type: 'button', class: 'btn small ghost', text: '×', onclick: () => dialog.close() }),
        ]),
        el('div', { class: 'dialog-body cast-save-body' }, [
          el('div', { class: 'cast-save-source' }, [
            el('div', { class: 'row', style: 'justify-content:space-between;flex-wrap:wrap;gap:6px' }, [
              el('strong', { text: t`来源对话：${preview.chatTitle || preview.cardName || preview.chatId}` }),
              el('span', { class: 'hint', text: preview.turnLabel || '' }),
            ]),
            el('label', { class: 'cast-save-branch-row' }, [t`仅读取当前分支至此消息：`, branchSel]),
            el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap;margin-top:6px' }, [
              focusInput,
              el('button', {
                type: 'button',
                class: 'btn small',
                text: t`重新提取`,
                onclick: guard(() => loadAndRender(branchSel.value, focusInput.value.trim())),
              }),
              el('button', {
                type: 'button',
                class: 'btn small ghost',
                text: t`+ 手动补充人物`,
                onclick: () => {
                  const chosenOpt = preview.branchChoices?.find(c => c.id === branchSel.value)
                  rows.push(makeCandidateRow({
                    _manual: true,
                    candidateId: `manual_${Date.now()}`,
                    name: focusInput.value.trim(),
                    role: '',
                    summary: '',
                    snippet: chosenOpt?.preview || '',
                    sourceNodeId: branchSel.value || preview.sourceNodeId,
                    turnLabel: chosenOpt?.label || preview.turnLabel,
                    nameMatches: [],
                    chronicle: { summary: '' },
                  }, rows.length))
                  renderRows()
                },
              }),
            ]),
          ]),
          listWrap,
          el('label', { class: 'cast-check' }, [cbBind, el('span', { text: t`保存后顺便加入本局出场名单（默认不改变原阵容）` })]),
        ]),
        el('div', { class: 'dialog-foot' }, [
          el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => dialog.close() }),
          submitBtn,
        ]),
      )
      if (!dialog.open) dialog.showModal()
    }

    await loadAndRender(null, '')
  })

  const openStoryConsole = guard(async chatId => {
    const id = chatId || getChat()?.id
    if (!id) throw new Error(t`请先打开一个故事`)
    await refresh()
    const data = await api(`/api/chats/${encodeURIComponent(id)}/console`)
    const dialog = (consoleDialog = consoleDialog ?? document.body.appendChild(el('dialog', { class: 'dialog story-console-dialog', 'aria-label': t`本局设定与人物` })))
    if (dialog.open) dialog.close()

    let tab = 'cast' // cast | world | progress
    const initialPcId = data.chat.playerActorId || ''
    const initialActorIds = new Set(data.chat.actorIds || [])
    let playerActorId = initialPcId
    const actorIds = new Set(initialActorIds)
    const extraBookIds = new Set(data.chat.extraBookIds || [])
    const card = data.card || null
    const books = getBooks?.() ?? []
    const transitionReasons = new Map()
    const stagedParticipation = new Map()
    const expandedPoolGroups = new Set()
    const stagedRosterConverts = new Map() // normName -> { name, summary, appearance }
    const stagedNewActors = new Map() // tempKey -> payload
    let stagedSeq = 0
    let consoleSaving = false
    let pcMode = 'bind' // 'bind' | 'switch'
    let pcReason = ''

    function shortText(s, max = 140) {
      const text = String(s ?? '').trim()
      return text.length > max ? `${text.slice(0, max)}…` : text
    }

    function reasonInputRow({ labelText, value, placeholder, onInput, actionBtn = null, participationReason = false }) {
      const input = el('input', {
        type: 'text',
        class: 'story-console-reason-input',
        'aria-label': labelText,
        ...(participationReason ? { 'data-npc-participation-reason': '' } : {}),
        value: value ?? '',
        placeholder: placeholder || t`留空，交给 AI 按当前场景安排`,
        oninput: () => onInput(input.value),
      })
      return el('div', { class: 'story-console-transition-bar' }, [
        el('span', { class: 'story-console-reason-label muted', text: labelText }),
        input,
        actionBtn,
      ].filter(Boolean))
    }

    function renderCastPane() {
      const pcs = state.actors.filter(a => a.kind === 'pc')
      const npcs = state.actors.filter(a => a.kind === 'npc' && a.id !== playerActorId)
      const currentPcActor = playerActorId ? state.actors.find(a => a.id === playerActorId) : null
      const pcChoices = currentPcActor && currentPcActor.kind !== 'pc' ? [currentPcActor, ...pcs] : pcs
      const boundNpcs = state.actors.filter(a => a.id !== playerActorId && actorIds.has(a.id))
      const removedNpcs = state.actors.filter(a => a.id !== playerActorId && initialActorIds.has(a.id) && !actorIds.has(a.id))
      const availNpcs = npcs.filter(a => !actorIds.has(a.id) && !initialActorIds.has(a.id))
      const participants = Array.isArray(data.npcParticipants) ? data.npcParticipants : []
      const roster = Array.isArray(card?.roster) ? card.roster : []
      const actorNames = new Set(state.actors.map(a => String(a.name ?? '').trim()).filter(Boolean))
      const unlinkedRoster = roster.filter(r => r?.name && !actorNames.has(String(r.name).trim()))
      const pcChanged = playerActorId !== initialPcId

      const pcSelect = el('select', {
        onchange: () => {
          playerActorId = pcSelect.value
          if (playerActorId) actorIds.delete(playerActorId)
          if (playerActorId && initialPcId && playerActorId !== initialPcId) pcMode = 'switch'
          else pcMode = 'bind'
          render()
        },
      }, [
        el('option', { value: '', text: t`（无独立主角卡 · 使用默认身份 ${data.chat.names?.user || t`玩家`}）` }),
        ...pcChoices.map(pc => el('option', {
          value: pc.id,
          text: pc.kind !== 'pc' ? t`${pc.name}（默认主角）` : pc.name,
          selected: pc.id === playerActorId,
        })),
      ])

      const pcTransitionControls = pcChanged ? el('div', { class: 'story-console-pc-transition' }, [
        el('div', { class: 'story-console-pc-modes' }, [
          el('label', { class: 'cast-check' }, [
            el('input', {
              type: 'radio',
              name: 'story-console-pc-mode',
              checked: pcMode === 'bind',
              onchange: () => { pcMode = 'bind' },
            }),
            el('span', { text: playerActorId ? t`绑定到当前正在扮演的主角（沿用当前身份）` : t`解绑人物卡（沿用当前主角身份）` }),
          ]),
          playerActorId ? el('label', { class: 'cast-check' }, [
            el('input', {
              type: 'radio',
              name: 'story-console-pc-mode',
              checked: pcMode === 'switch',
              onchange: () => { pcMode = 'switch' },
            }),
            el('span', { text: t`切换到另一个人（切换玩家视角，保留前情）` }),
          ]) : null,
        ].filter(Boolean)),
        reasonInputRow({
          labelText: t`视角/身份变动说明（选填）`,
          value: pcReason,
          placeholder: t`留空，交给 AI 按当前场景安排`,
          onInput: v => { pcReason = v },
        }),
      ]) : null

      const pcBox = el('div', { class: 'story-console-section' }, [
        el('div', { class: 'story-console-head' }, [
          el('strong', { text: t`主角身份（PC）` }),
          el('div', { class: 'row' }, [
            el('button', {
              type: 'button',
              class: 'btn small',
              text: t`保存本局主角`,
              onclick: () => openSavePcDialog(id, {
                onSaved: res => {
                  if (res?.actor?.id && res.boundToChat) {
                    playerActorId = res.actor.id
                    actorIds.delete(playerActorId)
                  }
                  render()
                },
              }),
            }),
            playerActorId ? el('button', {
              type: 'button',
              class: 'btn small ghost',
              text: t`编辑主角卡`,
              onclick: () => {
                const pc = state.actors.find(p => p.id === playerActorId)
                if (pc) openEditor(pc, { onSaved: () => render() })
              },
            }) : null,
            el('button', {
              type: 'button',
              class: 'btn small ghost',
              text: t`+ 新建主角`,
              onclick: () => openEditor({ kind: 'pc' }, {
                onSaved: saved => {
                  if (saved?.id) playerActorId = saved.id
                  render()
                },
              }),
            }),
          ].filter(Boolean)),
        ]),
        pcSelect,
        pcTransitionControls,
      ].filter(Boolean))

      const boundSection = el('div', { class: 'story-console-section' }, [
        el('div', { class: 'story-console-head' }, [
          el('strong', { text: t`本局已带入 NPC 人物卡（${boundNpcs.length}）` }),
          el('div', { class: 'row' }, [
            el('button', {
              type: 'button',
              class: 'btn small',
              text: t`保存剧中人物`,
              onclick: () => openSaveNpcsDialog(id, {
                onSaved: res => {
                  if (res?.boundToChat) {
                    for (const aid of res.actorIds ?? []) {
                      if (aid && aid !== playerActorId) actorIds.add(aid)
                    }
                  }
                  render()
                },
              }),
            }),
            el('button', {
              type: 'button',
              class: 'btn small',
              text: t`+ 现场新建人物并加入`,
              onclick: () => openEditor({ kind: 'npc' }, {
                onSubmitDraft: async draft => {
                  const tempKey = `draft_${++stagedSeq}`
                  stagedNewActors.set(tempKey, draft)
                  render()
                },
              }),
            }),
          ]),
        ]),
        (boundNpcs.length || removedNpcs.length || stagedRosterConverts.size || stagedNewActors.size)
          ? el('div', { class: 'story-console-list' }, [
            ...boundNpcs.map(a => {
              const isNewlyAdded = !initialActorIds.has(a.id)
              return el('div', { class: 'story-console-item' }, [
                el('div', { class: 'story-console-row' }, [
                  el('div', { class: 'story-console-info' }, [
                    el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap;align-items:center' }, [
                      el('strong', { text: a.name }),
                      isNewlyAdded ? el('span', { class: 'tag', text: t`待加入 · 下一轮入场` }) : null,
                    ].filter(Boolean)),
                    el('span', { class: 'muted', text: shortText(a.summary || a.personality || a.appearance || t`暂无简介`, 72) }),
                  ]),
                  el('div', { class: 'row' }, [
                    el('button', {
                      type: 'button',
                      class: 'btn small ghost',
                      text: t`编辑`,
                      onclick: () => openEditor(a, { onSaved: () => render() }),
                    }),
                    el('button', {
                      type: 'button',
                      class: 'btn small danger',
                      text: isNewlyAdded ? t`撤回加入` : t`解除卡片绑定`,
                      onclick: () => {
                        actorIds.delete(a.id)
                        transitionReasons.delete(`join:${a.id}`)
                        render()
                      },
                    }),
                  ]),
                ]),
                isNewlyAdded ? reasonInputRow({
                  labelText: t`进场理由（选填）`,
                  value: transitionReasons.get(`join:${a.id}`) ?? '',
                  placeholder: t`留空，交给 AI 按当前场景安排`,
                  onInput: v => transitionReasons.set(`join:${a.id}`, v),
                }) : null,
              ].filter(Boolean))
            }),
            ...[...stagedRosterConverts.entries()].map(([rKey, item]) => el('div', { class: 'story-console-item' }, [
              el('div', { class: 'story-console-row' }, [
                el('div', { class: 'story-console-info' }, [
                  el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap;align-items:center' }, [
                    el('strong', { text: item.name }),
                    el('span', { class: 'tag', text: t`待建独立人物卡并绑定（保存生效）` }),
                  ]),
                  el('span', { class: 'muted', text: shortText(item.summary || item.appearance || t`点击「保存并生效」后才创建独立人物卡并加入本局`, 72) }),
                ]),
                el('button', {
                  type: 'button',
                  class: 'btn small ghost',
                  text: t`撤销`,
                  onclick: () => {
                    stagedRosterConverts.delete(rKey)
                    render()
                  },
                }),
              ]),
            ])),
            ...[...stagedNewActors.entries()].map(([tempKey, draft]) => el('div', { class: 'story-console-item' }, [
              el('div', { class: 'story-console-row' }, [
                el('div', { class: 'story-console-info' }, [
                  el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap;align-items:center' }, [
                    el('strong', { text: draft.name }),
                    el('span', { class: 'tag', text: t`待新建人物卡并绑定（保存生效）` }),
                  ]),
                  el('span', { class: 'muted', text: shortText(draft.summary || draft.appearance || t`点击「保存并生效」后才写入人物库并加入本局`, 72) }),
                ]),
                el('button', {
                  type: 'button',
                  class: 'btn small ghost',
                  text: t`撤销`,
                  onclick: () => {
                    stagedNewActors.delete(tempKey)
                    render()
                  },
                }),
              ]),
            ])),
            ...removedNpcs.map(a => el('div', { class: 'story-console-item' }, [
              el('div', { class: 'story-console-row' }, [
                el('div', { class: 'story-console-info' }, [
                  el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap;align-items:center' }, [
                    el('strong', { text: a.name }),
                    el('span', { class: 'tag', text: t`待解除卡片绑定` }),
                  ]),
                  el('span', { class: 'muted', text: shortText(a.summary || t`暂无简介`, 72) }),
                ]),
                el('button', {
                  type: 'button',
                  class: 'btn small ghost',
                  text: t`撤销解绑`,
                  onclick: () => {
                    actorIds.add(a.id)
                    render()
                  },
                }),
              ]),
            ])),
          ])
          : el('p', { class: 'muted', text: t`当前还没有带入独立 NPC 人物卡。` }),
      ])

      const participantSection = el('div', { class: 'story-console-section', 'data-console-section': 'appearing', 'data-npc-participants': '' }, [
        el('div', { class: 'story-console-head' }, [
          el('strong', { text: t`本局 NPC` }),
          el('span', { class: 'muted', text: t`参演状态与人物卡绑定分别管理。` }),
        ]),
        participants.length
          ? el('div', { class: 'story-console-list' }, participants.map(participant => {
            const staged = stagedParticipation.get(participant.id)
            return el('div', {
              class: `story-console-item${staged?.active === false ? ' is-staged-leave' : ''}`,
              'data-npc-participant-id': participant.id,
            }, [
              el('div', { class: 'story-console-row story-console-present-row' }, [
                el('div', { class: 'story-console-info' }, [
                  el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap;align-items:center' }, [
                    el('strong', { text: participant.name }),
                    el('span', {
                      class: 'tag',
                      'data-npc-participation-status': participant.active ? 'active' : 'inactive',
                      text: participant.active ? t`参演中` : t`已移出`,
                    }),
                    staged ? el('span', { class: 'tag', text: staged.active ? t`待重新加入` : t`待移出` }) : null,
                    el('span', {
                      class: 'tag',
                      text: participant.boundToChat ? t`已带入人物卡` : participant.actorId ? t`人物库已有` : participant.isBuiltIn ? t`剧本原生人物` : t`剧情角色`,
                    }),
                  ].filter(Boolean)),
                  el('span', {
                    class: 'muted',
                    text: shortText([participant.turnLabel, participant.snippet || participant.role || participant.summary].filter(Boolean).join(' · '), 88),
                  }),
                  participant.reason ? el('span', { class: 'muted', title: participant.reason, text: shortText(t`变动理由（${participant.reason}）`, 88) }) : null,
                ].filter(Boolean)),
                el('button', {
                  type: 'button',
                  class: staged ? 'btn small ghost' : participant.active ? 'btn small danger' : 'btn small',
                  'data-npc-participation-action': staged ? 'cancel' : participant.active ? 'remove' : 'rejoin',
                  text: staged ? t`撤销` : participant.active ? t`移出本局` : t`重新加入本局`,
                  onclick: () => {
                    if (consoleSaving) return
                    if (staged) stagedParticipation.delete(participant.id)
                    else stagedParticipation.set(participant.id, { active: !participant.active, reason: '' })
                    render()
                    const row = dialog.querySelector(`[data-npc-participant-id="${CSS.escape(participant.id)}"]`)
                    row?.querySelector(staged ? '[data-npc-participation-action]' : '[data-npc-participation-reason]')?.focus()
                  },
                }),
              ]),
              staged ? reasonInputRow({
                labelText: staged.active ? t`重新加入理由（选填）` : t`移出理由（选填）`,
                value: staged.reason,
                participationReason: true,
                onInput: value => { if (!consoleSaving) staged.reason = value },
              }) : null,
            ].filter(Boolean))
          }))
          : el('p', { class: 'muted', text: t`本局暂无 NPC。` }),
      ])

      const poolGroups = new Map()
      for (const actor of availNpcs) {
        const group = String(actor.group ?? '').trim()
        if (!poolGroups.has(group)) poolGroups.set(group, [])
        poolGroups.get(group).push(actor)
      }
      const poolGroupNames = [...poolGroups.keys()].sort((a, b) => {
        if (!a && b) return 1
        if (a && !b) return -1
        return a.localeCompare(b, 'zh-Hans-CN')
      })
      const poolSection = el('div', { class: 'story-console-section', 'data-console-section': 'library-pool' }, [
        el('div', { class: 'story-console-head' }, [
          el('strong', { text: t`从人物库拉入本局（${availNpcs.length}）` }),
        ]),
        availNpcs.length
          ? el('div', { class: 'story-console-list' }, poolGroupNames.map(group => {
            const members = poolGroups.get(group)
            const expanded = expandedPoolGroups.has(group)
            const caret = el('span', { class: 'cast-subgroup-caret', 'aria-hidden': 'true', text: expanded ? '▾' : '▸' })
            const toggle = el('button', {
              type: 'button',
              class: 'cast-subgroup-collapse',
              'aria-expanded': String(expanded),
            }, [
              caret,
              el('span', { class: 'cast-subgroup-title', text: group || t`未分组` }),
              el('span', { class: 'cast-subgroup-count', text: `(${members.length})` }),
            ])
            const rows = el('div', { class: 'cast-subgroup-rows', hidden: !expanded }, members.map(a =>
              el('div', { class: 'story-console-row' }, [
                el('div', { class: 'story-console-info' }, [
                  el('strong', { text: a.name }),
                  el('span', { class: 'muted', text: shortText(a.summary || a.personality || a.appearance || t`暂无简介`, 72) }),
                ]),
                el('button', {
                  type: 'button',
                  class: 'btn small',
                  text: t`+ 加入本局`,
                  onclick: () => {
                    actorIds.add(a.id)
                    const scrollTop = dialog.querySelector('.story-console-body').scrollTop
                    render()
                    dialog.querySelector('.story-console-body').scrollTop = scrollTop
                  },
                }),
              ]),
            ))
            toggle.onclick = () => {
              const show = rows.hidden
              if (show) expandedPoolGroups.add(group)
              else expandedPoolGroups.delete(group)
              rows.hidden = !show
              toggle.setAttribute('aria-expanded', String(show))
              caret.textContent = show ? '▾' : '▸'
            }
            return el('div', { class: 'cast-subgroup', 'data-group': group || '__ungrouped__' }, [
              el('div', { class: 'cast-subgroup-head' }, [toggle]),
              rows,
            ])
          }))
          : el('p', { class: 'muted', text: t`人物库里的其他 NPC 都已在本局中。` }),
      ])

      const rosterSection = roster.length ? el('div', { class: 'story-console-section' }, [
        el('div', { class: 'story-console-head' }, [
          el('strong', { text: t`剧本内置角色名录（${roster.length}）` }),
          el('span', { class: 'muted', text: t`来自故事卡本身的随书角色` }),
        ]),
        el('div', { class: 'story-console-list' }, roster.map(r => {
          const rNorm = String(r?.name ?? '').trim().toLowerCase()
          const isStagedConvert = Boolean(rNorm && stagedRosterConverts.has(rNorm))
          const isUnlinked = unlinkedRoster.includes(r) && !isStagedConvert
          return el('div', { class: 'story-console-row' }, [
            el('div', { class: 'story-console-info' }, [
              el('strong', { text: r.name || t`未命名` }),
              el('span', { class: 'muted', text: shortText([r.role, r.appearance].filter(Boolean).join(' · '), 72) || t`随书人物` }),
            ]),
            isStagedConvert
              ? el('div', { class: 'row', style: 'gap:6px;align-items:center' }, [
                el('span', { class: 'tag', text: t`待建卡并绑定` }),
                el('button', {
                  type: 'button',
                  class: 'btn small ghost',
                  text: t`撤销`,
                  onclick: () => {
                    stagedRosterConverts.delete(rNorm)
                    render()
                  },
                }),
              ])
              : isUnlinked
                ? el('button', {
                  type: 'button',
                  class: 'btn small ghost',
                  text: t`转为独立人物卡并绑定`,
                  onclick: () => {
                    stagedRosterConverts.set(rNorm, {
                      name: r.name,
                      summary: r.role || '',
                      appearance: r.appearance || '',
                    })
                    render()
                  },
                })
                : el('span', { class: 'muted', text: t`已有同名人物卡` }),
          ])
        })),
      ]) : null

      return el('div', { class: 'cast-body' }, [pcBox, participantSection, boundSection, poolSection, rosterSection].filter(Boolean))
    }

    const renderEntryPreviewList = entries => el('div', { class: 'story-console-list', style: 'margin-top:6px' }, entries.map(entry => el('div', { class: 'story-console-row' }, [
      el('span', { text: entry.title }),
      el('span', { class: 'muted', style: 'font-size:12px', text: !entry.enabled ? t`已关闭` : entry.constant ? t`常驻` : entry.keys?.length ? t`关键词：${entry.keys.join(t`、`)}` : t`被动` }),
    ])))

    function renderWorldPane() {
      const cardBookIds = new Set(card?.worldbookIds || [])
      const entriesPreview = Array.isArray(card?.bookEntriesPreview) ? card.bookEntriesPreview : []
      const mountedPreviews = Array.isArray(data.mountedBookPreviews) ? data.mountedBookPreviews : []
      return el('div', { class: 'cast-body' }, [
        card ? el('div', { class: 'story-console-section' }, [
          el('div', { class: 'story-console-head' }, [
            el('strong', { text: t`剧本设定：${card.name}` }),
            el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' }, [
              openBookManager && card.id ? el('button', {
                type: 'button',
                class: 'btn small',
                text: t`查看内嵌世界书`,
                onclick: () => {
                  dialog.close()
                  openBookManager(`card-${card.id}`)
                },
              }) : null,
              openCardEdit && card.id ? el('button', {
                type: 'button',
                class: 'btn small',
                text: t`编辑剧本卡 / 专属世界书`,
                onclick: () => {
                  dialog.close()
                  openCardEdit(card.id)
                },
              }) : null,
            ].filter(Boolean)),
          ]),
          card.creatorNotes ? el('p', { class: 'story-console-note', text: shortText(card.creatorNotes, 220) }) : null,
          card.scenario ? el('p', { class: 'story-console-note', text: `${t`当前情境：`} ${shortText(card.scenario, 260)}` }) : null,
          !card.scenario && card.description ? el('p', { class: 'story-console-note', text: shortText(card.description, 260) }) : null,
          entriesPreview.length ? el('details', { style: 'margin-top:6px' }, [
            el('summary', { class: 'muted', style: 'cursor:pointer;font-size:12px', text: t`剧本内嵌词条预览（共 ${card.bookEntriesCount ?? entriesPreview.length} 条）` }),
            renderEntryPreviewList(entriesPreview),
          ]) : null,
        ].filter(Boolean)) : null,
        mountedPreviews.length ? el('div', { class: 'story-console-section' }, [
          el('div', { class: 'story-console-head' }, [
            el('strong', { text: t`已生效独立世界书词条` }),
          ]),
          ...mountedPreviews.map(mb => el('details', { style: 'margin-top:6px' }, [
            el('summary', { class: 'row', style: 'justify-content:space-between;align-items:center;cursor:pointer;font-size:12px' }, [
              el('span', { text: t`${mb.name}（${mb.source === 'card' ? t`剧本自带` : t`本局外挂`} · ${t`共 ${mb.entryCount} 条`}）` }),
              openBookManager ? el('button', {
                type: 'button',
                class: 'btn small ghost',
                text: t`打开编辑`,
                onclick: e => {
                  e.preventDefault()
                  e.stopPropagation()
                  dialog.close()
                  openBookManager(mb.id)
                },
              }) : null,
            ].filter(Boolean)),
            mb.entriesPreview?.length ? renderEntryPreviewList(mb.entriesPreview) : el('p', { class: 'muted', text: t`暂无词条` }),
          ])),
        ]) : null,
        el('div', { class: 'story-console-section' }, [
          el('div', { class: 'story-console-head' }, [
            el('strong', { text: t`本局外挂世界书` }),
            el('div', { class: 'row', style: 'gap:6px;align-items:center' }, [
              el('span', { class: 'muted', text: t`保存后将立即重建本局系统提示词` }),
              openBookManager ? el('button', {
                type: 'button',
                class: 'btn small',
                text: t`去世界书库`,
                onclick: () => {
                  dialog.close()
                  openBookManager()
                },
              }) : null,
            ].filter(Boolean)),
          ]),
          books.length
            ? el('div', { class: 'cast-group' }, books.map(b => {
              const lockedByCard = cardBookIds.has(b.id)
              const box = el('input', {
                type: 'checkbox',
                checked: lockedByCard || extraBookIds.has(b.id),
                disabled: lockedByCard,
                onchange: () => {
                  if (box.checked) extraBookIds.add(b.id)
                  else extraBookIds.delete(b.id)
                },
              })
              return el('label', { class: 'cast-check' }, [
                box,
                el('span', { text: lockedByCard ? t`${b.name}（剧本自带）` : b.name }),
              ])
            }))
            : el('p', { class: 'muted', text: t`暂无可用的全局世界书。` }),
        ]),
      ].filter(Boolean))
    }

    function renderProgressPane() {
      const tip = data.tipState
      const coc = data.cocState
      const game = data.gameState
      return el('div', { class: 'cast-body' }, [
        el('div', { class: 'story-console-stats' }, [
          el('div', { class: 'story-console-stat' }, [
            el('span', { class: 'muted', text: t`当前对话轮次` }),
            el('strong', { text: `${data.turns ?? 0} ${t`轮`}` }),
          ]),
          el('div', { class: 'story-console-stat' }, [
            el('span', { class: 'muted', text: t`在场独立人物` }),
            el('strong', { text: `${actorIds.size} ${t`人`}` }),
          ]),
          el('div', { class: 'story-console-stat' }, [
            el('span', { class: 'muted', text: t`故事记忆条数` }),
            el('strong', { text: `${data.memoryCount ?? 0} ${t`条`}` }),
          ]),
        ]),
        coc ? el('div', { class: 'story-console-section' }, [
          el('div', { class: 'story-console-head' }, [
            el('strong', { text: t`CoC 7 规则状态` }),
          ]),
          el('p', {
            class: 'story-console-note',
            text: `HP ${coc.hp}/${coc.hpMax} · MP ${coc.mp}/${coc.mpMax} · SAN ${coc.san}/${coc.sanMax} · ${t`幸运`} ${coc.luck}`,
          }),
        ]) : null,
        game ? el('div', { class: 'story-console-section' }, [
          el('div', { class: 'story-console-head' }, [
            el('strong', { text: t`原生 RPG 规则状态` }),
          ]),
          el('p', {
            class: 'story-console-note',
            text: [
              game.rank ? `${t`阶位`} ${game.rank}` : `${t`等级`} ${game.level}`,
              `${t`生命`} ${game.life}/${game.maxLife}`,
              `${game.energyName || t`气力`} ${game.energy}/${game.maxEnergy}`,
              game.conditions?.length ? t`${t`状态`}：${game.conditions.join(t`、`)}` : '',
            ].filter(Boolean).join(' · '),
          }),
          game.skills?.length ? el('p', { class: 'story-console-note', text: `${t`技能：`} ${game.skills.join(t`、`)}` }) : null,
          game.things?.length ? el('p', { class: 'story-console-note', text: `${t`行囊：`} ${game.things.map(item => `${item.name}×${item.count}`).join(t`、`)}` }) : null,
        ].filter(Boolean)) : null,
        tip ? el('div', { class: 'story-console-section' }, [
          el('div', { class: 'story-console-head' }, [
            el('strong', { text: t`数值变量快照（MVU）` }),
          ]),
          el('pre', { class: 'story-console-pre', text: JSON.stringify(tip, null, 2).slice(0, 800) }),
        ]) : null,
        el('div', { class: 'story-console-section' }, [
          el('div', { class: 'story-console-head' }, [
            el('strong', { text: t`最近长期记忆摘要` }),
            el('button', {
              type: 'button',
              class: 'btn small',
              text: t`冒险结算（写回人物卡）`,
              onclick: () => {
                dialog.close()
                openSettle(id)
              },
            }),
          ]),
          data.memoryPreview?.length
            ? el('div', { class: 'story-console-list' }, data.memoryPreview.map(m => el('div', { class: 'story-console-note', text: m })))
            : el('p', { class: 'muted', text: t`暂无长期记忆摘要，继续推进剧情后会自动归纳。` }),
        ]),
      ].filter(Boolean))
    }

    let syncDefaults = false
    const saveDefaultsCheck = !card?.direct && card?.id
      ? el('input', {
          type: 'checkbox',
          checked: false,
          onchange: e => { syncDefaults = Boolean(e.target.checked) },
        })
      : null

    function render() {
      const tabBar = el('div', { class: 'actor-sheet-tabs' }, [
        ['cast', t`本局 NPC`],
        ['world', t`剧本设定与世界书`],
        ['progress', t`进行情况与记忆`],
      ].map(([k, label]) => el('button', {
        type: 'button',
        class: `btn small${tab === k ? ' active' : ''}`,
        text: label,
        onclick: () => {
          tab = k
          render()
        },
      })))

      const body = tab === 'cast'
        ? renderCastPane()
        : tab === 'world'
          ? renderWorldPane()
          : renderProgressPane()

      dialog.replaceChildren(
        el('div', { class: 'dialog-head' }, [
          el('div', { style: 'display:grid;gap:2px' }, [
            el('h2', { text: data.chat.title || t`本局设定与人物` }),
            el('span', { class: 'muted', text: `${card?.name || t`未知剧本`} · ${data.turns ?? 0} ${t`轮`}` }),
          ]),
          el('button', { type: 'button', class: 'btn small ghost', text: '×', onclick: () => dialog.close() }),
        ]),
        el('div', { class: 'dialog-body story-console-body' }, [tabBar, body]),
        el('div', { class: 'dialog-foot' }, [
          saveDefaultsCheck
            ? el('label', { class: 'cast-check', style: 'margin-right:auto;font-size:12px' }, [saveDefaultsCheck, el('span', { text: t`同时存为该剧本卡默认班底` })])
            : el('span', { class: 'muted', style: 'margin-right:auto;font-size:12px', text: t`保存后，参演名单与世界书变动从下一轮生效` }),
          el('button', { type: 'button', class: 'btn ghost', text: t`取消`, onclick: () => dialog.close() }),
          (() => {
            const saveConsoleBtn = el('button', {
              type: 'button',
              class: 'btn primary',
              text: t`保存并生效`,
            })
            saveConsoleBtn.disabled = consoleSaving
            saveConsoleBtn.onclick = guard(async () => {
              if (consoleSaving) return
              consoleSaving = true
              saveConsoleBtn.disabled = true
              const createdActors = []
              const saveAsDefault = Boolean(syncDefaults && card?.id && !card.direct)
              let chatSaved = false
              try {
                if (stagedRosterConverts.size) {
                  for (const [, item] of stagedRosterConverts.entries()) {
                    const res = await api('/api/actors', {
                      method: 'POST',
                      body: {
                        kind: 'npc',
                        name: item.name,
                        summary: item.summary || '',
                        appearance: item.appearance || '',
                      },
                    })
                    if (res?.actor?.id) {
                      createdActors.push(res.actor.id)
                      actorIds.add(res.actor.id)
                    }
                  }
                }
                if (stagedNewActors.size) {
                  for (const [, draft] of stagedNewActors.entries()) {
                    const res = await api('/api/actors', { method: 'POST', body: draft })
                    if (res?.actor?.id) {
                      createdActors.push(res.actor.id)
                      actorIds.add(res.actor.id)
                    }
                  }
                }
                const reasonsObj = Object.fromEntries(
                  [...transitionReasons.entries()].filter(([, v]) => String(v ?? '').trim()),
                )
                const npcParticipationChanges = [...stagedParticipation].map(([id, change]) => ({
                  id,
                  active: change.active,
                  reason: change.reason.trim(),
                }))
                const pcChangedOnSave = playerActorId !== initialPcId
                const cast = { actorIds: [...actorIds], playerActorId }
                const updated = await api(`/api/chats/${encodeURIComponent(id)}`, {
                  method: 'PUT',
                  body: {
                    ...cast,
                    extraBookIds: [...extraBookIds],
                    ...(Object.keys(reasonsObj).length ? { transitionReasons: reasonsObj } : {}),
                    preserveNpcParticipation: true,
                    ...(npcParticipationChanges.length ? { npcParticipationChanges } : {}),
                    ...(pcChangedOnSave ? { pcTransition: { mode: pcMode, reason: pcReason.trim() } } : {}),
                  },
                })
                chatSaved = true
                stagedRosterConverts.clear()
                stagedNewActors.clear()
                if (createdActors.length) await refresh()
                let syncError = null
                if (saveAsDefault) {
                  try {
                    await api(`/api/cards/${encodeURIComponent(card.id)}/defaults`, {
                      method: 'PUT',
                      body: { defaultCast: cast },
                    })
                  } catch (error) {
                    syncError = error
                  }
                  if (!syncError) await onCardUpdated?.(card.id)
                }
                dialog.close()
                await onChatChanged?.(updated)
                if (syncError) {
                  toast(t`本局已保存，故事默认阵容同步失败：${syncError.message}`, 6000, { log: true })
                } else {
                  toast(saveAsDefault ? t`本局设定已更新，并已同步为剧本默认班底` : t`本局设定已更新，下一轮对话起生效`)
                }
              } catch (err) {
                if (!chatSaved) {
                  for (const cid of [...createdActors].reverse()) {
                    actorIds.delete(cid)
                    await api(`/api/actors/${encodeURIComponent(cid)}`, { method: 'DELETE' }).catch(() => {})
                  }
                  if (createdActors.length) await refresh().catch(() => {})
                }
                throw err
              } finally {
                consoleSaving = false
                saveConsoleBtn.disabled = false
              }
            })
            return saveConsoleBtn
          })(),
        ]),
      )
    }

    render()
    dialog.showModal()
  })

  const applyBatchGroup = guard(async targetGroup => {
    if (!state.selectedIds.size) {
      toast(t`请先勾选至少 1 位人物`)
      return
    }
    const cleanTarget = String(targetGroup ?? '').trim()
    const res = await api('/api/actors/batch-group', {
      method: 'POST',
      body: { ids: [...state.selectedIds], group: cleanTarget },
    })
    state.selectedIds.clear()
    await refresh()
    toast(cleanTarget ? t`已将 ${res.updated} 位人物移入「${cleanTarget}」` : t`已将 ${res.updated} 位人物移出分组`)
  })

  tabStoriesBtn?.addEventListener('click', () => setTab('stories'))
  tabActorsBtn?.addEventListener('click', () => setTab('actors'))
  organizeBtn?.addEventListener('click', () => {
    state.organizing = !state.organizing
    state.renamingGroup = null
    if (!state.organizing) state.selectedIds.clear()
    syncBatchBar()
    renderList()
  })
  batchDoneBtn?.addEventListener('click', () => {
    state.organizing = false
    state.selectedIds.clear()
    syncBatchBar()
    renderList()
  })
  batchApplyBtn?.addEventListener('click', () => {
    const target = batchGroupInputEl?.value.trim() ?? ''
    if (!target) {
      toast(t`请先输入目标分组名（若要移出请点「移出分组」）`)
      batchGroupInputEl?.focus()
      return
    }
    applyBatchGroup(target)
  })
  batchClearBtn?.addEventListener('click', () => applyBatchGroup(''))
  batchGroupInputEl?.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault()
      batchApplyBtn?.click()
    }
  })
  searchInputEl?.addEventListener('input', () => {
    state.searchQuery = searchInputEl.value
    renderList()
  })
  groupChatBtn?.addEventListener('click', () => openGroupChat())
  newActorBtn?.addEventListener('click', () => openEditor(null))
  importActorBtn?.addEventListener('click', () => importActorFile.click())
  importActorFile?.addEventListener('change', guard(importActorFromFile))
  roleFilterRow?.addEventListener('click', e => {
    const btn = e.target.closest('[data-role]')
    if (!btn) return
    state.roleFilter = btn.dataset.role
    for (const b of roleFilterRow.querySelectorAll('[data-role]')) b.classList.toggle('active', b === btn)
    renderList()
  })

  async function openById(actorId, options = {}) {
    const clean = String(actorId ?? '').trim()
    if (!clean) return false
    let actor = state.actors.find(a => a.id === clean)
    if (!actor) {
      await refresh().catch(() => {})
      actor = state.actors.find(a => a.id === clean)
    }
    if (!actor) {
      toast(t`这张人物卡已不存在或已被删除`)
      return false
    }
    openEditor(actor, options)
    return true
  }

  return {
    refresh,
    getActors: () => state.actors,
    getActivePcId,
    openEditor,
    openById,
    pickCast,
    openGroupChat,
    openSettle,
    openStoryConsole,
    setTab,
  }
}
