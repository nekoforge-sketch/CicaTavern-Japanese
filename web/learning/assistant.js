import { lang } from '/i18n.js'
import { sourceRevision } from './selection.js'
import { learningLevelName } from './hub.js'

const bookIcon = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M10 5.5C8.8 4.5 7.5 4 6 4H3v11h3c1.5 0 2.8.5 4 1.5 1.2-1 2.5-1.5 4-1.5h3V4h-3c-1.5 0-2.8.5-4 1.5Zm0 0v11"/></svg>'

export function initLearningAssistant({ api, stream, el, getChat, input, toast, beforeOpen, getPreferences, askTutor, pickPassage }) {
  const l = (zh, en) => lang === 'en' ? en : zh
  const label = l('学习助手', 'Study assistant')
  const button = (text, onclick, attrs = {}) => el('button', { type: 'button', class: 'btn small', text, onclick, ...attrs })
  const bookButton = (onclick, attrs) => el('button', {
    type: 'button', html: bookIcon, 'aria-label': label, 'aria-haspopup': 'dialog', title: label, onclick, ...attrs,
  })
  const expression = button(l('检查表达', 'Check expression'), () => check('expression'), { class: 'btn small primary' })
  const dictation = button(l('修正听写', 'Correct dictation'), () => check('dictation'), { title: l('检查错词并修复', 'Check and fix misheard words') })
  const explanation = button('', explain, { class: 'btn small primary', hidden: true })
  const sourceLabel = el('p', { class: 'learning-assistant-context' })
  const original = el('pre', { class: 'learning-assistant-original' })
  const status = el('p', { class: 'learning-status', role: 'status' })
  const levels = el('p', { class: 'learning-assistant-context' })
  const results = el('div', { class: 'learning-assistant-results' })
  const use = button('', useResult, { class: 'btn small primary', hidden: true })
  const ask = button(l('问学习伙伴', 'Ask study partner'), () => {
    const quote = original.textContent
    dialog.close()
    askTutor(quote)
  }, { class: 'btn small ghost' })
  const actions = el('div', { class: 'learning-assistant-actions' }, [expression, dictation, explanation])
  const dialog = el('dialog', { class: 'learning-notes learning-assistant', 'aria-labelledby': 'learning-assistant-heading' }, [
    el('header', {}, [
      el('h2', { id: 'learning-assistant-heading', text: label }),
      button('×', () => dialog.close(), { 'aria-label': l('关闭学习助手', 'Close study assistant') }),
    ]),
    el('div', { class: 'learning-assistant-body' }, [sourceLabel, original, actions, levels, status, results]),
    el('footer', { class: 'learning-assistant-footer' }, [ask, use, button(l('关闭', 'Close'), () => dialog.close())]),
  ])
  document.body.append(dialog)
  const entry = bookButton(openDraft, { class: 'quick-btn learning-compose', hidden: true })
  input.after(entry)

  let source, request, review, transcript, selected
  const explainedParts = new Map()
  input.addEventListener('input', () => {
    trackDraft()
  })
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    request?.abort()
    request = null
    source = null
  })

  function setTranscript({ value, text, start }) {
    transcript = { chatId: getChat()?.id, value, text, start }
  }

  function trackDraft() {
    if (!transcript || transcript.value === input.value) return
    const at = input.value.indexOf(transcript.text)
    // Keep the recognized span after an unrelated edit only when its new position is clear.
    if (at >= 0 && input.value.indexOf(transcript.text, at + 1) < 0) {
      transcript = { ...transcript, value: input.value, start: at }
    } else transcript = null
  }

  function sync() {
    const chat = getChat()
    entry.hidden = !chat
    entry.disabled = input.disabled
    if (transcript?.chatId !== chat?.id) transcript = null
    trackDraft()
    if (dialog.open && source && !isCurrent(source)) {
      request?.abort()
      dialog.close()
    }
  }

  function isCurrent(picked) {
    const chat = getChat()
    if (!chat || chat.id !== picked.chatId) return false
    if (!picked.nodeId) return input.value === picked.value
    const node = chat.path.find(item => item.id === picked.nodeId)
    return Boolean(node) && (node.raw ?? node.text) === picked.raw
  }

  function open(picked, display, context) {
    beforeOpen()
    request?.abort()
    request = null
    source = picked
    review = null
    selected = null
    sourceLabel.textContent = context
    original.textContent = display || (picked.explaining ? '' : l('草稿还没有文字。', 'The draft is empty.'))
    original.hidden = Boolean(picked.explaining && !display)
    ask.disabled = !display.trim()
    const preferences = getPreferences()
    const express = learningLevelName(preferences?.expression ?? 'medium')
    const speech = learningLevelName(preferences?.dictation ?? 'low')
    levels.textContent = l('表达 ', 'Expression ') + express + (picked.transcript ? l(' · 听写 ', ' · Dictation ') + speech : '')
    expression.textContent = l('检查表达', 'Check expression')
    expression.classList.add('primary')
    expression.hidden = Boolean(picked.explaining)
    dictation.hidden = !picked.transcript
    explanation.hidden = true
    levels.hidden = Boolean(picked.explaining)
    status.textContent = ''
    results.replaceChildren()
    explainedParts.clear()
    use.hidden = true
    refreshButtons()
    dialog.showModal()
  }

  function openDraft() {
    const chat = getChat()
    if (!chat || input.disabled || dialog.open) return
    trackDraft()
    const value = input.value
    const recognized = transcript?.chatId === chat.id && transcript.value === value ? transcript : null
    open({ chatId: chat.id, value, transcript: recognized }, value, l('当前草稿', 'Current draft'))
  }

  const canStudy = node => node?.text && !node.auto && !node.compaction && node.id && node.id !== 'pending-user'

  async function openMessage(chat, node, { event, line, passage } = {}) {
    if (!canStudy(node) || getChat()?.id !== chat.id || !chat.path.some(item => item.id === node.id) || dialog.open) return
    const raw = node.raw ?? node.text
    const picked = { chatId: chat.id, nodeId: node.id, raw }
    if (node.role === 'assistant') {
      picked.explaining = true
      picked.passage = passage ?? (line ? pickPassage(chat, node, event, line) : null)
      const heading = picked.passage?.speaker || l('角色回复', 'Character reply')
      const action = passage ? l('讲解选中内容', 'Selected text') : line
        ? l('当前对白讲解', 'Current dialogue') : l('整条回复讲解', 'Full reply')
      open(picked, picked.passage?.quote ?? '', heading + ' · ' + action)
      await explain()
      return
    }
    open(picked, node.text, l('你的已发消息', 'Your sent message'))
    const controller = begin(l('正在读取检查记录…', 'Loading the review…'))
    try {
      picked.revision = await sourceRevision(raw)
      const query = new URLSearchParams({ chatId: picked.chatId, nodeId: picked.nodeId, revision: picked.revision })
      const data = await api('/api/learning/feedback?' + query, { signal: controller.signal })
      if (!ready(picked, controller)) return
      original.textContent = data.text
      if (data.review) draw(data.review, 'expression')
      else status.textContent = ''
    } catch (error) {
      if (ready(picked, controller)) status.textContent = error.message
    } finally {
      end(controller)
    }
  }

  function messageButton(chat, node, { iconOnly = false, ...attrs } = {}) {
    if (!canStudy(node)) return null
    const explaining = node.role === 'assistant'
    const open = () => openMessage(chat, node)
    const hint = explaining ? l('讲解整条回复', 'Explain the full reply') : l('检查自己的表达', 'Check your expression')
    const options = {
      'aria-haspopup': 'dialog',
      title: iconOnly ? label + ' · ' + hint : hint,
      ...attrs,
    }
    return iconOnly ? bookButton(open, options) : button(label, open, options)
  }

  function refreshButtons() {
    expression.disabled = Boolean(request) || !source || (!source.nodeId && !source.value.trim()) || Boolean(source.nodeId && !source.revision)
    dictation.disabled = Boolean(request)
    explanation.disabled = Boolean(request)
  }

  function begin(message) {
    request = new AbortController()
    status.textContent = message
    refreshButtons()
    return request
  }

  function ready(picked, controller) {
    return dialog.open && request === controller && source === picked && isCurrent(picked)
  }

  function end(controller) {
    if (request !== controller) return
    request = null
    refreshButtons()
  }

  async function check(kind) {
    const picked = source
    if (!picked || request || !isCurrent(picked)) return
    const text = kind === 'dictation' ? picked.transcript?.text : picked.value
    if (!picked.nodeId && !text?.trim()) return
    if (!picked.nodeId) original.textContent = text
    review = null
    results.replaceChildren()
    use.hidden = true
    const controller = begin(kind === 'dictation' ? l('正在检查疑似听错的词…', 'Checking for misheard words…')
      : l('正在检查表达…', 'Checking expression…'))
    try {
      const body = picked.nodeId
        ? { chatId: picked.chatId, kind, nodeId: picked.nodeId, revision: picked.revision, ...(picked.checked ? { refresh: true } : {}) }
        : { chatId: picked.chatId, kind, text }
      const data = await api('/api/learning/feedback', { method: 'POST', body, signal: controller.signal })
      if (ready(picked, controller)) draw(data, kind)
    } catch (error) {
      if (ready(picked, controller)) status.textContent = error.message
    } finally {
      end(controller)
    }
  }

  function explanationDetails(data, kind) {
    const section = (title, children) => el('section', { class: 'learning-review-block' }, [el('h3', { text: title }), ...children])
    return [
      section(l('原文的意思', 'Meaning'), [el('p', { text: data.meaning })]),
      ...(data.grammar.length ? [section(l('语法与语气', 'Grammar and tone'), [
        el('ul', {}, data.grammar.map(item => el('li', {}, [el('strong', { text: item.pattern }), '　', item.reason]))),
      ])] : []),
      section(kind === 'narration' ? l('这段旁白的作用', 'Role in the story') : l('为什么这么说', 'Why it is said here'),
        [el('p', { text: data.context })]),
    ]
  }

  function drawExplanationParts(parts, picked) {
    original.textContent = picked.passage?.quote ?? parts.map(({ speaker, quote }) => speaker ? speaker + '：' + quote : quote).join('\n\n')
    original.hidden = !picked.passage || parts.length > 1
    ask.disabled = false
    for (const { id, kind, speaker, quote } of parts) {
      if (explainedParts.has(id)) continue
      const content = el('div', { class: 'learning-explanation-content' }, [
        el('p', { class: 'learning-assistant-context', text: l('待讲解', 'Waiting for explanation') }),
      ])
      explainedParts.set(id, { content, kind, complete: false })
      if (!original.hidden) {
        results.append(content)
        continue
      }
      const title = speaker || (kind === 'narration' ? l('旁白', 'Narration') : l('原文', 'Original'))
      results.append(el('article', { class: 'learning-explanation-part' }, [
        el('h3', { text: title }),
        el('blockquote', { class: 'learning-assistant-original', text: quote }),
        content,
      ]))
    }
  }

  async function explain() {
    const picked = source
    if (!picked?.explaining || request || !isCurrent(picked)) return
    const missing = Array.from(explainedParts).filter(([, part]) => !part.complete).map(([id]) => id)
    if (!missing.length) {
      explainedParts.clear()
      results.replaceChildren()
    }
    explanation.hidden = true
    const controller = begin(l('正在结合上文讲解…', 'Explaining with the preceding context…'))
    const count = () => Array.from(explainedParts.values()).filter(part => part.complete).length
    const progressText = () => l(
      '已讲解 ' + count() + ' / ' + explainedParts.size + ' 段',
      count() + ' of ' + explainedParts.size + ' passages explained',
    )
    let done = false
    try {
      const revision = await sourceRevision(picked.raw)
      if (!ready(picked, controller)) return
      const body = {
        chatId: picked.chatId, nodeId: picked.nodeId, revision,
        ...(picked.passage ? { passage: picked.passage } : {}),
        ...(missing.length ? { segmentIds: missing } : {}),
      }
      await stream('/api/learning/explain', body, event => {
        if (!ready(picked, controller)) return
        if (event.type === 'start') {
          drawExplanationParts(event.segments, picked)
        } else if (event.type === 'segments') {
          for (const result of event.segments) {
            const part = explainedParts.get(result.id)
            if (!part) continue
            part.content.replaceChildren(...explanationDetails(result, part.kind))
            part.complete = true
          }
          if (original.hidden) status.textContent = progressText()
        } else if (event.type === 'done') {
          done = true
        } else if (event.type === 'error') {
          throw new Error(event.error)
        }
      }, { signal: controller.signal })
      if (!ready(picked, controller)) return
      if (!done) throw new Error(l('讲解连接中断，请重试。', 'The explanation was interrupted. Try again.'))
      status.textContent = original.hidden || count() !== explainedParts.size ? progressText() : ''
    } catch (error) {
      if (ready(picked, controller)) status.textContent = explainedParts.size ? progressText() + ' · ' + error.message : error.message
    } finally {
      if (ready(picked, controller)) {
        for (const part of explainedParts.values()) {
          if (!part.complete) part.content.firstElementChild.textContent = l('尚未完成', 'Explanation incomplete')
        }
        explanation.textContent = explainedParts.size && count() !== explainedParts.size
          ? l('重试未完成段落', 'Retry unfinished passages') : l('重新讲解', 'Explain again')
        explanation.hidden = false
      }
      end(controller)
    }
  }

  function draw(data, kind) {
    review = { ...data, kind }
    selected = new Set(data.issues)
    original.textContent = data.text
    expression.textContent = source.nodeId ? l('重新检查', 'Check again') : l('检查表达', 'Check expression')
    if (source.nodeId) {
      source.checked = true
      expression.classList.remove('primary')
    }
    if (source.nodeId) {
      const heading = l('表达检查结果', 'Expression review')
      const context = sourceLabel.textContent.split(' · ')[0]
      sourceLabel.textContent = context + ' · ' + heading
    }
    const shownLevel = learningLevelName(data.level)
    levels.textContent = shownLevel
      ? (kind === 'dictation' ? l('听写 ', 'Dictation ') : l('表达 ', 'Expression ')) + shownLevel
      : l('此前的检查结果', 'Previous review')
    status.textContent = data.issues.length
      ? l('勾选你想采纳的建议。', 'Choose the suggestions you want to use.')
      : kind === 'dictation'
        ? l('未发现明确的听写错词。', 'No clear transcription mistakes found.')
        : l('未发现明显的表达问题。', 'No clear expression issues found.')
    const sections = []
    if (data.summary) sections.push(el('p', { class: 'learning-review-summary', text: data.summary }))
    if (data.strengths?.length) sections.push(el('section', { class: 'learning-review-block' }, [
      el('h3', { text: l('表达亮点', 'What works') }),
      el('ul', {}, data.strengths.map(item => el('li', {}, [el('strong', { text: item.quote }), '　', item.reason]))),
    ]))
    const categories = {
      grammar: l('语法', 'Grammar'), particle: l('助词', 'Particle'), conjugation: l('词形', 'Conjugation'),
      word_choice: l('用词', 'Word choice'), naturalness: l('自然度', 'Naturalness'), register: l('语气', 'Register'),
      spelling: l('书写', 'Spelling'), context: l('语境', 'Context'), recognition: l('识别', 'Recognition'),
    }
    sections.push(...data.issues.map(issue => {
      const toggle = el('input', { type: 'checkbox', checked: true, onchange: () => {
        if (toggle.checked) selected.add(issue)
        else selected.delete(issue)
        use.disabled = selected.size === 0
      } })
      return el('label', { class: 'learning-assistant-issue' }, [
        toggle, el('span', {}, [
          issue.category && categories[issue.category] ? el('small', { class: 'learning-review-category', text: categories[issue.category] }) : null,
          el('span', { class: 'learning-assistant-change' }, [
            el('del', { text: issue.original }), el('span', { 'aria-hidden': 'true', text: '→' }),
            el('ins', { text: issue.replacement || l('（删除）', '(remove)') }),
          ]),
          el('span', { class: 'learning-assistant-reason', text: issue.reason }),
          issue.alternatives?.length ? el('span', { class: 'learning-assistant-alternatives', text: l('也可以说 ', 'Alternatives ') + issue.alternatives.join(' / ') }) : null,
        ]),
      ])
    }))
    if (data.revisedText && data.revisedText !== data.text) {
      sections.push(el('details', { class: 'learning-review-block' }, [
        el('summary', { text: l('查看整段修改稿', 'View full revision') }),
        el('pre', { class: 'learning-assistant-original', text: data.revisedText }),
      ]))
    }
    results.replaceChildren(...sections)
    use.textContent = source.nodeId ? l('复制修改稿', 'Copy revised text') : l('应用到草稿', 'Apply to draft')
    use.hidden = data.issues.length === 0
    use.disabled = selected.size === 0
  }

  async function useResult() {
    const picked = source
    if (!picked || !review || !selected.size || !isCurrent(picked)) {
      status.textContent = l('原文已变化，请重新检查。', 'The source changed. Check again.')
      return
    }
    let revised = review.text
    for (const issue of [...selected].sort((a, b) => b.start - a.start)) {
      revised = revised.slice(0, issue.start) + issue.replacement + revised.slice(issue.start + issue.original.length)
    }
    if (picked.nodeId) {
      try {
        await navigator.clipboard.writeText(revised)
        if (dialog.open && source === picked) status.textContent = l('已复制修改稿。', 'Revised text copied.')
      } catch {
        if (!dialog.open || source !== picked) return
        const copy = el('textarea', { readonly: true, rows: 4, 'aria-label': l('修改稿', 'Revised text'), class: 'learning-assistant-copy' })
        copy.value = revised
        results.querySelector('.learning-assistant-copy')?.remove()
        results.append(copy)
        copy.select()
        status.textContent = l('请复制已选中的修改稿。', 'Copy the selected revision.')
      }
      return
    }
    const heard = review.kind === 'dictation' ? picked.transcript : null
    input.setRangeText(revised, heard?.start ?? 0, heard ? heard.start + heard.text.length : picked.value.length, 'end')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    dialog.close()
    input.focus({ preventScroll: true })
    toast(l('修改已填回草稿。', 'Changes applied to the draft.'))
  }

  return { messageButton, openMessage, setTranscript, sync, isOpen: () => dialog.open }
}
