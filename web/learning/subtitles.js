import { lang } from '/i18n.js'
import { subtitleSentences, textMap } from './selection.js'

const l = (zh, en) => lang === 'en' ? en : zh
const batchSize = 2400
const linesPerBatch = 16
const vnWindow = 8

function batchesOf(blocks) {
  const batches = []
  let batch = [], length = 0
  for (const block of blocks) {
    for (const passage of block.text.match(/[^\n]{1,1000}/gu) ?? []) {
      const trimmed = passage.trim()
      if (!trimmed) continue
      if (length + trimmed.length > batchSize || batch.length === linesPerBatch) {
        batches.push(batch)
        batch = []
        length = 0
      }
      batch.push({ ...block, text: trimmed })
      length += trimmed.length
    }
  }
  if (batch.length) batches.push(batch)
  return batches
}

function clearSlot(slot) {
  slot.hidden = true
  slot.replaceChildren()
  slot.removeAttribute('lang')
}

function insertTranslation({ node, group, start }, end, slot) {
  const offset = end - start
  let anchor = node.parentElement.closest('ruby') ?? node
  const split = anchor === node && offset < node.length && node.data.slice(offset).trim() !== ''
  if (split) {
    node.splitText(offset)
  } else {
    while (!anchor.nextSibling && anchor.parentElement !== group) anchor = anchor.parentElement
    if (anchor.nextSibling?.nodeName === 'BR') anchor = anchor.nextSibling
  }
  anchor.after(slot)
  return split
}

function renderChatTranslations(el, body, target, translations, onProseSplit) {
  const byProse = new Map()
  for (const { anchor, text } of translations) {
    const { prose, end } = anchor
    if (!byProse.has(prose)) byProse.set(prose, new Map())
    const rows = byProse.get(prose)
    rows.set(end, rows.has(end) ? rows.get(end) + '\n' + text : text)
  }
  const slots = []
  for (const [prose, rows] of byProse) {
    if (!body.contains(prose)) continue
    // Ruby may have been added while the translation was in flight. Map the current text,
    // then insert from the end so splitting a text node keeps earlier offsets valid.
    const { parts } = textMap(prose, true)
    let at = parts.length - 1
    let split = false
    for (const [end, text] of [...rows].reverse()) {
      while (at >= 0 && parts[at].start >= end) at--
      const part = parts[at]
      if (!part || end > part.start + part.node.length) continue
      const slot = el('span', { class: 'learning-chat-translation', 'data-learning-ignore': '', lang: target, text })
      if (insertTranslation(part, end, slot)) split = true
      slots.push(slot)
    }
    if (split) onProseSplit(prose)
  }
  return slots
}

export function initSubtitles({ api, el, getChat, updateTranscript, onProseSplit }) {
  const transcript = document.getElementById('transcript')
  const vn = document.getElementById('vn')
  const rows = new Map()
  const visible = new Set()
  const batches = new Map()
  let chatId, target, stageLine, currentLine, active = 0, frame = 0

  const watch = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const job = rows.get(entry.target)
      if (!job) continue
      if (entry.isIntersecting) visible.add(job)
      else visible.delete(job)
    }
    pump()
  }, { root: transcript })

  function clearRows() {
    if (!rows.size) return
    watch.disconnect()
    visible.clear()
    updateTranscript(() => {
      for (const job of rows.values()) removeChatTranslations(job)
    })
    rows.clear()
  }

  function removeChatTranslations(job) {
    job.slot?.remove()
    for (const slot of job.translations ?? []) slot.remove()
  }

  function sync(language) {
    const owner = getChat()?.id
    const next = language?.subtitles ? language.translation : undefined
    const size = language ? `${language.translationSize ?? 100}%` : ''
    const color = language?.translationColor ?? ''
    if (transcript.style.getPropertyValue('--learning-translation-size') !== size
      || transcript.style.getPropertyValue('--learning-translation-color') !== color) {
      updateTranscript(() => {
        transcript.style.setProperty('--learning-translation-size', size)
        transcript.style.setProperty('--learning-translation-color', color)
      })
    }
    if (owner !== chatId || next !== target) {
      clearRows()
      if (currentLine) clearSlot(currentLine.slot)
      currentLine = null
      chatId = owner
      target = next
    }
    if (!vn.hidden && rows.size) clearRows()
    scan()
    refreshLine()
  }

  function scan(replacedArticle) {
    if (replacedArticle) forget(replacedArticle)
    if (frame || !target || !vn.hidden) return
    frame = requestAnimationFrame(() => {
      frame = 0
      const chat = getChat()
      if (!target || !vn.hidden || chat?.id !== chatId) return
      for (const [article, job] of rows) {
        if (transcript.contains(article) && article.contains(job.body) && (!job.slot || article.contains(job.slot))) continue
        forget(article)
      }
      const nodes = new Map(chat.path.map(node => [node.id, node]))
      for (const article of transcript.querySelectorAll(':scope > .msg[data-id]')) {
        if (rows.has(article)) continue
        const node = nodes.get(article.dataset.id)
        const body = article.querySelector(':scope > .msg-body')
        if (!node || node.auto || node.id === 'pending-user' || !body) continue
        rows.set(article, { article, body, node, chatId, target })
        watch.observe(article)
      }
    })
  }

  function forget(article) {
    const job = rows.get(article)
    if (!job) return
    watch.unobserve(article)
    removeChatTranslations(job)
    rows.delete(article)
    visible.delete(job)
  }

  function line(slot, source) {
    stageLine = source ? { slot, ...source } : null
    refreshLine()
  }

  function refreshLine() {
    const source = target && !vn.hidden && stageLine?.chatId === chatId ? stageLine : null
    const key = source ? JSON.stringify([source.node.id, source.node.edited?.count, source.index, source.text, target]) : undefined
    if (currentLine?.key === key) return
    if (currentLine) clearSlot(currentLine.slot)
    currentLine = source ? { ...source, key, target } : null
    pump()
  }

  function current(job) {
    if (job.chatId !== getChat()?.id || job.target !== target) return false
    if (!job.article) return vn.hidden === false && currentLine === job
    return vn.hidden && rows.get(job.article) === job && transcript.contains(job.article) && job.article.contains(job.body)
  }

  function paint(job, render) {
    if (!current(job)) return
    if (!job.article) {
      render(job.slot)
      return
    }
    updateTranscript(() => {
      if (!job.slot) {
        job.slot = el('div', { class: 'learning-subtitle' })
        job.body.after(job.slot)
      }
      render(job.slot)
    })
  }

  function translate(job, batch) {
    const body = {
      chatId: job.chatId, nodeId: job.node.id, edit: job.node.edited?.count ?? 0, target: job.target,
      passages: batch.map(passage => passage.text),
    }
    const key = JSON.stringify(body)
    if (batches.has(key)) return batches.get(key)
    const asked = api('/api/learning/translation', { method: 'POST', body })
      .then(data => data.translations)
      .catch(error => { batches.delete(key); throw error })
    batches.set(key, asked)
    if (batches.size > 120) batches.delete(batches.keys().next().value)
    return asked
  }

  function sourceBatches(job) {
    if (!job.article) {
      const start = Math.floor(job.index / vnWindow) * vnWindow
      return batchesOf(job.passages(start, vnWindow)).filter(batch => batch.some(passage => passage.index === job.index))
    }
    const blocks = [...job.body.querySelectorAll(':scope > .story:not(.muted)')].flatMap(prose =>
      subtitleSentences(textMap(prose, true).text).map(({ end, text }) => ({ anchor: { prose, end }, text })))
    return batchesOf(blocks)
  }

  async function load(job) {
    job.state = 'loading'
    try {
      const source = sourceBatches(job)
      if (!source.length) {
        job.state = 'done'
        return
      }
      paint(job, slot => {
        slot.removeAttribute('lang')
        slot.textContent = l('正在翻译…', 'Translating…')
        slot.hidden = false
      })
      const translated = []
      for (const batch of source) {
        if (!current(job) || (job.article && !visible.has(job))) {
          paint(job, clearSlot)
          return
        }
        const results = await translate(job, batch)
        results.forEach((text, index) => {
          if (text && (job.article || batch[index].index === job.index)) translated.push({ anchor: batch[index].anchor, text })
        })
      }
      job.state = 'done'
      paint(job, slot => {
        if (job.article) {
          clearSlot(slot)
          job.translations = renderChatTranslations(el, job.body, job.target, translated, onProseSplit)
          return
        }
        slot.lang = job.target
        slot.textContent = translated.map(item => item.text).join('\n')
        slot.hidden = !translated.length
      })
    } catch (error) {
      job.state = 'failed'
      paint(job, slot => {
        slot.replaceChildren(l('字幕暂不可用', 'Subtitles unavailable'), el('button', {
          type: 'button', class: 'btn small ghost', text: l('重试', 'Retry'), title: error.message,
          onclick: () => { job.state = ''; pump() },
          onkeydown: event => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation() },
        }))
        slot.hidden = false
      })
    } finally {
      if (job.state === 'loading') job.state = ''
    }
  }

  function pump() {
    if (!target || chatId !== getChat()?.id) return
    const jobs = vn.hidden ? visible : [currentLine]
    for (const job of jobs) {
      if (active >= 2) break
      if (!job || job.state || !current(job)) continue
      active++
      load(job).finally(() => { active--; pump() })
    }
  }

  return { sync, scan, line }
}
