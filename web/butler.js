// Global AI Butler Drawer ("全局 AI 管家"): right-side slide-over assistant for system Q&A,
// live workspace diagnostics, and interactive Action Proposal Preview Cards (`butler-action`).
import { markdownHtml } from '/render.js'
import { t } from '/i18n.js'

const STORAGE_KEY = 'cicatavern:butlerHistory'

/** Parse ```butler-action ... ``` blocks out of assistant markdown text. */
function splitButlerReply(rawText, fallbackActions = []) {
  const source = String(rawText ?? '')
  const actions = []
  const cleanText = source.replace(/```butler-action\s*([\s\S]*?)```/gi, (_, jsonBlock) => {
    try {
      const parsed = JSON.parse(jsonBlock.trim())
      if (parsed && typeof parsed === 'object' && parsed.type) actions.push(parsed)
    } catch {}
    return ''
  }).trim()
  if (!actions.length && Array.isArray(fallbackActions) && fallbackActions.length) {
    for (const item of fallbackActions) {
      if (item && typeof item === 'object' && item.type) actions.push(item)
    }
  }
  return { cleanText, actions }
}

/** Build human-readable diff rows for a butler-action card. */
function describeActionDiff(action) {
  const rows = []
  if (action.before && action.after && typeof action.before === 'object' && typeof action.after === 'object') {
    const keys = [...new Set([...Object.keys(action.before), ...Object.keys(action.after)])]
    for (const key of keys.slice(0, 6)) {
      const b = action.before[key]
      const a = action.after[key]
      rows.push({
        label: key,
        before: b === undefined || b === null || b === '' ? '—' : String(b),
        after: a === undefined || a === null || a === '' ? '—' : String(a),
      })
    }
    return rows
  }
  if (action.changes && typeof action.changes === 'object') {
    for (const [k, v] of Object.entries(action.changes).slice(0, 6)) {
      rows.push({ label: k, before: '', after: typeof v === 'object' ? JSON.stringify(v) : String(v) })
    }
  } else if (action.actor && typeof action.actor === 'object') {
    const a = action.actor
    if (a.name) rows.push({ label: t`姓名`, before: '', after: String(a.name) })
    if (a.kind || a.role) rows.push({ label: t`定位`, before: '', after: (a.kind || a.role) === 'pc' ? t`我的角色` : 'NPC' })
    if (a.group) rows.push({ label: t`分组`, before: '', after: String(a.group) })
    if (a.summary) rows.push({ label: t`概述`, before: '', after: String(a.summary) })
  } else if (action.entry && typeof action.entry === 'object') {
    const e = action.entry
    if (e.comment) rows.push({ label: t`词条名`, before: '', after: String(e.comment) })
    if (Array.isArray(e.keys) && e.keys.length) rows.push({ label: t`触发词`, before: '', after: e.keys.join(', ') })
    if (e.content) rows.push({ label: t`内容`, before: '', after: String(e.content).slice(0, 80) })
  } else if (action.patch && typeof action.patch === 'object') {
    for (const [k, v] of Object.entries(action.patch).slice(0, 5)) {
      rows.push({ label: k, before: '', after: typeof v === 'object' ? JSON.stringify(v) : String(v) })
    }
  } else if (action.type === 'batch_group_actors') {
    if (action.fromGroup) {
      rows.push({ label: t`分组变更`, before: String(action.fromGroup), after: String(action.toGroup || t`未分组`) })
    } else {
      rows.push({ label: t`目标分组`, before: t`当前选中人物`, after: String(action.group || t`未分组`) })
    }
  }
  return rows
}

export function initButler({ api, el, toast, guard, getContextSnapshot, onInvalidated, onOpenUi, isRightOpen, setRightOpen }) {
  const rightPaneEl = document.getElementById('right')
  const stateTabBtn = document.getElementById('right-tab-state')
  const butlerTabBtn = document.getElementById('right-tab-butler')
  const statePaneEl = document.getElementById('right-state-pane')
  const drawerEl = document.getElementById('butler-drawer')
  const openBtn = document.getElementById('butler-open')
  const resetBtn = document.getElementById('butler-reset')
  const statusPillEl = document.getElementById('butler-status-pill')
  const quickBarEl = document.getElementById('butler-quick')
  const messagesEl = document.getElementById('butler-messages')
  const formEl = document.getElementById('butler-form')
  const inputEl = document.getElementById('butler-input')
  const sendBtn = document.getElementById('butler-send')

  const state = {
    tab: 'state',
    busy: false,
    messages: [],
  }

  function defaultWelcomeMessage() {
    return {
      role: 'assistant',
      content: t`你好！我是 **CicaTavern 全局 AI 管家**。我可以随时解答系统玩法（人物与故事配合、私聊/群聊、世界书、冒险结算、CoC7 与原生 RPG），也能帮你诊断当前工作区配置，或生成**修改预览卡片**代你调整字数、整理人物分组、创建角色和补充世界书。`,
      actions: [],
    }
  }

  function loadHistory() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
      if (Array.isArray(saved) && saved.length) {
        state.messages = saved.slice(-24)
        return
      }
    } catch {}
    state.messages = [defaultWelcomeMessage()]
  }

  function saveHistory() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.messages.slice(-24)))
    } catch {}
  }

  function renderActionCard(action, msgIndex, actionIndex) {
    const status = action._status || 'pending'
    const badgeText = status === 'applied' ? t`已应用 ✓` : status === 'ignored' ? t`已忽略` : t`待确认修改`
    const diffRows = describeActionDiff(action)

    const diffEl = diffRows.length
      ? el('div', { class: 'butler-action-diff' }, diffRows.map(row =>
          el('div', { class: 'butler-diff-row' }, [
            el('span', { class: 'butler-diff-key', text: row.label }),
            row.before
              ? el('span', { class: 'butler-diff-val' }, [
                  el('del', { text: row.before }),
                  el('span', { class: 'butler-diff-arrow', text: ' → ' }),
                  el('ins', { text: row.after }),
                ])
              : el('span', { class: 'butler-diff-val' }, [
                  el('ins', { text: row.after }),
                ]),
          ]),
        ))
      : null

    const applyBtn = el('button', {
      type: 'button',
      class: 'btn primary small butler-apply-btn',
      disabled: status !== 'pending' || state.busy,
      text: status === 'applied' ? t`已应用 ✓` : t`确认应用`,
      onclick: guard(async () => {
        if (action._status === 'applied') return
        applyBtn.disabled = true
        const res = await api('/api/butler/apply', { method: 'POST', body: { action } })
        action._status = 'applied'
        saveHistory()
        renderMessages()
        if (action.type === 'open_ui' && res?.result?.target) {
          onOpenUi?.(res.result.target)
        }
        if (Array.isArray(res?.invalidated) && res.invalidated.length) {
          await onInvalidated?.(res.invalidated, res.result)
        }
        toast(t`已应用管家修改`)
      }),
    })

    const ignoreBtn = status === 'pending'
      ? el('button', {
          type: 'button',
          class: 'btn ghost small butler-ignore-btn',
          text: t`忽略`,
          onclick: () => {
            action._status = 'ignored'
            saveHistory()
            renderMessages()
          },
        })
      : null

    return el('div', {
      class: `butler-action-card is-${status}`,
      'data-msg-index': String(msgIndex),
      'data-action-index': String(actionIndex),
    }, [
      el('div', { class: 'butler-action-head' }, [
        el('span', { class: `butler-action-badge is-${status}`, text: badgeText }),
        el('strong', { class: 'butler-action-title', text: action.title || t`管家修改建议` }),
      ]),
      action.summary ? el('p', { class: 'butler-action-summary', text: action.summary }) : null,
      diffEl,
      el('div', { class: 'butler-action-foot' }, [applyBtn, ignoreBtn]),
    ])
  }

  function renderMessages() {
    if (!messagesEl) return
    const items = state.messages.map((m, idx) => {
      const isUser = m.role === 'user'
      if (isUser) {
        return el('div', { class: 'butler-msg user' }, [
          el('div', { class: 'butler-bubble user-bubble', text: m.content }),
        ])
      }
      const { cleanText, actions } = splitButlerReply(m.content, m.actions)
      if (!m.actions || !m.actions.length) m.actions = actions
      const bodyEl = el('div', { class: 'butler-markdown direct-text' })
      bodyEl.innerHTML = markdownHtml(cleanText || m.content)
      const actionCards = (m.actions ?? []).map((act, aIdx) => renderActionCard(act, idx, aIdx))
      return el('div', { class: 'butler-msg assistant' }, [
        el('div', { class: 'butler-bubble assistant-bubble' }, [
          bodyEl,
          ...(actionCards.length ? [el('div', { class: 'butler-action-list' }, actionCards)] : []),
        ]),
      ])
    })
    if (state.busy) {
      items.push(el('div', { class: 'butler-msg assistant' }, [
        el('div', { class: 'butler-bubble assistant-bubble muted', text: t`管家正在思考与检索配置…` }),
      ]))
    }
    messagesEl.replaceChildren(...items)
    messagesEl.scrollTop = messagesEl.scrollHeight
  }

  async function refreshStatus() {
    if (!statusPillEl) return
    try {
      const data = await api('/api/butler/status')
      const count = data?.live?.settings?.providerCount ?? 0
      statusPillEl.textContent = count > 0 ? t`AI 已连接` : t`智能离线向导`
      statusPillEl.classList.toggle('online', count > 0)
    } catch {
      statusPillEl.textContent = t`在线就绪`
    }
  }

  const sendPrompt = guard(async text => {
    const prompt = String(text ?? '').trim()
    if (!prompt || state.busy) return
    state.messages.push({ role: 'user', content: prompt })
    if (inputEl && inputEl.value.trim() === prompt) inputEl.value = ''
    state.busy = true
    if (sendBtn) sendBtn.disabled = true
    renderMessages()

    try {
      const contextSnapshot = getContextSnapshot?.() ?? {}
      const payloadMessages = state.messages
        .filter(m => m.role === 'user' || m.role === 'assistant')
        .slice(-12)
        .map(m => ({ role: m.role, content: m.content }))
      const res = await api('/api/butler/ask', {
        method: 'POST',
        body: { messages: payloadMessages, contextSnapshot },
      })
      const parsed = splitButlerReply(res.reply, res.actions)
      state.messages.push({
        role: 'assistant',
        content: parsed.cleanText || res.reply,
        actions: parsed.actions,
      })
      saveHistory()
    } finally {
      state.busy = false
      if (sendBtn) sendBtn.disabled = false
      renderMessages()
    }
  })

  function syncEntry() {
    const active = Boolean(isRightOpen?.()) && state.tab === 'butler'
    openBtn?.classList.toggle('is-active', active)
    openBtn?.setAttribute('aria-expanded', String(active))
    return active
  }

  function setTab(tab, { focus = false } = {}) {
    state.tab = tab === 'butler' ? 'butler' : 'state'
    const isButler = state.tab === 'butler'
    stateTabBtn?.classList.toggle('active', !isButler)
    stateTabBtn?.setAttribute('aria-selected', String(!isButler))
    butlerTabBtn?.classList.toggle('active', isButler)
    butlerTabBtn?.setAttribute('aria-selected', String(isButler))
    if (statePaneEl) statePaneEl.hidden = isButler
    if (drawerEl) drawerEl.hidden = !isButler
    rightPaneEl?.classList.toggle('is-butler-mode', isButler)
    syncEntry()
    if (isButler) {
      refreshStatus()
      renderMessages()
      if (focus) inputEl?.focus()
    }
  }

  function toggle(forceOpen) {
    if (!drawerEl) return
    const rightOpen = Boolean(isRightOpen?.())
    const currentlyButlerOpen = rightOpen && state.tab === 'butler'
    const wantOpen = typeof forceOpen === 'boolean' ? forceOpen : !currentlyButlerOpen
    if (wantOpen) {
      if (!rightOpen) setRightOpen?.(true)
      setTab('butler', { focus: true })
    } else if (currentlyButlerOpen) {
      setRightOpen?.(false)
      syncEntry()
    }
  }

  setTab('state')
  loadHistory()
  stateTabBtn?.addEventListener('click', () => setTab('state'))
  butlerTabBtn?.addEventListener('click', () => setTab('butler', { focus: true }))
  openBtn?.addEventListener('click', () => toggle())
  resetBtn?.addEventListener('click', () => {
    state.messages = [defaultWelcomeMessage()]
    saveHistory()
    renderMessages()
  })
  quickBarEl?.addEventListener('click', e => {
    const chip = e.target.closest('[data-prompt]')
    if (!chip) return
    sendPrompt(chip.dataset.prompt)
  })
  formEl?.addEventListener('submit', e => {
    e.preventDefault()
    sendPrompt(inputEl?.value ?? '')
  })
  inputEl?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      sendPrompt(inputEl.value)
    }
  })

  return {
    open: () => toggle(true),
    close: () => toggle(false),
    toggle,
    setTab,
    sync: () => {
      const active = syncEntry()
      if (active) {
        refreshStatus()
        renderMessages()
      }
    },
    isOpen: () => Boolean(isRightOpen?.()) && state.tab === 'butler',
    ask: prompt => {
      toggle(true)
      return sendPrompt(prompt)
    },
  }
}
