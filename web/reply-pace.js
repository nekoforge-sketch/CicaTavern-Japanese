import { t } from '/i18n.js'

export function createReplyPaceControl({ api, el, guard, toast, getChat, getDefaultPace, onChange, button, label, panel }) {
  const modes = { short: t`简短`, smart: t`智能`, fixed: t`固定字数` }
  const scenes = { auto: t`自动`, everyday: t`日常生活`, adventure: t`冒险`, mystery: t`悬疑调查`, practice: t`对话练习` }
  const activePace = chat => chat?.replyPace ?? getDefaultPace()
  const describe = pace => {
    if (pace?.mode === 'smart') return `${modes.smart} · ${scenes[pace.scene] ?? scenes.auto}`
    if (pace?.mode === 'fixed') return `${modes.fixed} · ${t`约 ${pace.length} 字`}`
    return modes[pace?.mode] ?? t`沿用现有字数`
  }
  const status = chat => [chat?.replyPace ? t`本局覆盖` : t`跟随全局`, describe(activePace(chat))].join(' · ')
  let openFor, working = false

  function close(focus = false) {
    openFor = null
    panel.hidden = true
    button.setAttribute('aria-expanded', 'false')
    if (focus) button.focus()
  }

  function update() {
    const chat = getChat()
    if (openFor && openFor !== chat?.id) close()
    const pace = activePace(chat)
    button.hidden = !chat
    button.disabled = working
    label.textContent = pace?.mode === 'fixed' ? t`约 ${pace.length} 字` : pace ? describe(pace) : t`回复节奏`
    const activeStatus = status(chat)
    button.title = t`回复节奏 · ${activeStatus}`
    button.setAttribute('aria-label', button.title)
    const effective = panel.querySelector('.reply-pace-effective')
    if (effective) effective.textContent = activeStatus
  }

  function show(mode) {
    const chat = getChat()
    if (!chat) return
    const saved = activePace(chat)
    if (mode == null) mode = saved?.mode
    const draft = { mode, scene: saved?.scene || 'auto', length: saved?.length || 150 }
    openFor = chat.id
    panel.hidden = false
    button.setAttribute('aria-expanded', 'true')

    const save = guard(async (pace, keepOpen = false) => {
      if (working || getChat()?.id !== chat.id) return
      let restoreFocus
      working = true
      panel.inert = true
      update()
      try {
        const result = await api('/api/chats/' + chat.id + '/reply-pace', { method: 'PUT', body: { pace } })
        if (getChat()?.id !== chat.id) return
        onChange(result.replyPace)
        if (openFor === chat.id) {
          if (keepOpen) {
            show(pace.mode)
            restoreFocus = panel.querySelector('select')
          } else {
            close()
            restoreFocus = button
          }
        }
        toast(t`回复节奏已保存，下一轮生效`)
      } finally {
        working = false
        panel.inert = false
        update()
        restoreFocus?.focus()
      }
    })

    const choices = Object.entries(modes).map(([value, text]) => el('button', {
      type: 'button', class: 'btn small', text, 'aria-pressed': String(mode === value),
      onclick: () => {
        if (value === 'fixed') {
          show('fixed')
          panel.querySelector('input')?.focus()
        } else save({ ...draft, mode: value }, value === 'smart')
      },
    }))
    const fields = []
    if (mode === 'smart') {
      const scene = el('select', { 'aria-label': t`场景偏好` }, Object.entries(scenes).map(([value, text]) =>
        el('option', { value, text, selected: value === draft.scene })))
      scene.onchange = () => save({ ...draft, scene: scene.value }, true)
      fields.push(el('label', {}, [t`场景偏好`, scene]))
    } else if (mode === 'fixed') {
      const count = el('input', { type: 'number', min: 1, max: 8000, step: 1, value: draft.length, required: true, inputmode: 'numeric' })
      const apply = () => {
        if (count.reportValidity()) save({ ...draft, length: count.valueAsNumber })
      }
      count.onkeydown = event => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault()
          apply()
        }
      }
      fields.push(el('div', { class: 'reply-pace-fields' }, [
        el('label', {}, [t`每轮目标字数`, count]),
        el('button', { type: 'button', class: 'btn small primary', text: t`保存`, onclick: apply }),
      ]))
    }
    panel.replaceChildren(
      el('div', { class: 'reply-pace-title' }, [
        el('strong', { text: t`本局回复节奏` }),
        el('button', { type: 'button', class: 'btn small ghost', text: t`跟随全局`, onclick: () => save(null) }),
      ]),
      el('p', { class: 'hint reply-pace-effective', 'aria-live': 'polite', text: status(chat) }),
      el('div', { class: 'reply-pace-choices' }, choices),
      ...fields,
    )
  }

  button.addEventListener('click', () => panel.hidden ? show() : close())
  document.addEventListener('pointerdown', event => {
    if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) close()
  })
  document.addEventListener('keydown', event => {
    if (panel.hidden || event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    close(true)
  })
  return { update }
}
