const ignore = 'rt, rp, pre, code, button, textarea, details.fold, .choice, [data-learning-ignore]'
const block = 'p, li, blockquote, h1, h2, h3, h4, h5, h6'
const japanese = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u
const sentences = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'sentence' }) : null

export function isEnglishQuery(text) {
  const normalized = text.normalize('NFKC')
  return /[a-z]/i.test(normalized) && !japanese.test(normalized)
}

/** Keep offsets in the prose, independent of ruby and native card controls. */
export function textMap(root, lineBreaks = false) {
  const parts = []
  let text = ''
  let previous
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | (lineBreaks ? NodeFilter.SHOW_ELEMENT : 0), {
    acceptNode: node => {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.closest(ignore)) return NodeFilter.FILTER_REJECT
        return node.matches('br, hr') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      }
      return node.length && !node.parentElement.closest(ignore) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    },
  })
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (!text.endsWith('\n')) text += '\n'
      continue
    }
    const group = node.parentElement.closest(block) ?? root
    if (previous && group !== previous && !text.endsWith('\n')) text += '\n'
    parts.push({ node, group, start: text.length })
    text += node.data
    previous = group
  }
  return { text, parts }
}

/** Subtitle boundaries within each original line, including lines with multiple sentences. */
export function subtitleSentences(text) {
  const spans = []
  for (const line of text.matchAll(/[^\n]+/g)) {
    const value = line[0]
    const segments = sentences?.segment(value)
      ?? Array.from(value.matchAll(/[^。！？!?]+[。！？!?]*[」』”’]*|[。！？!?]+/g), match => ({ index: match.index, segment: match[0] }))
    let end = 0
    for (const segment of segments) {
      const start = end
      end = segment.index + segment.segment.length
      // Some segmenters attach the next sentence's opening quote to the preceding one.
      if (end < value.length) end -= value.slice(start, end).match(/[「『“‘（《〈]+\s*$/)?.[0].length ?? 0
      const source = value.slice(start, end)
      const original = source.trim()
      if (!/\p{L}/u.test(original)) continue
      const from = line.index + start + source.indexOf(original)
      spans.push({ start: from, end: from + original.length, text: original })
    }
  }
  return spans
}

export function proseRange(map, start, end) {
  const first = map.parts.find(part => start >= part.start && start < part.start + part.node.length)
  const last = map.parts.find(part => end > part.start && end <= part.start + part.node.length)
  if (!first || !last) return null
  const range = document.createRange()
  range.setStart(first.node, start - first.start)
  range.setEnd(last.node, end - last.start)
  return range
}

function selectedSpan(map, range) {
  const covered = map.parts.filter(part => range.intersectsNode(part.node))
  if (!covered.length) return null
  const first = covered[0], last = covered.at(-1)
  const a = first.start + (first.node === range.startContainer ? range.startOffset : 0)
  const b = last.start + (last.node === range.endContainer ? range.endOffset : last.node.length)
  const raw = map.text.slice(a, b)
  const term = raw.trim()
  if (!term) return null
  const start = a + raw.indexOf(term)
  const part = covered.find(item => start < item.start + item.node.length)
  return { term, start, element: part?.node.parentElement }
}

export function readSelection(root, range, allowEnglish = false) {
  const map = textMap(root)
  const picked = selectedSpan(map, range)
  if (!picked || picked.term.length > 100) return null
  if (allowEnglish && isEnglishQuery(picked.term)) {
    const sentence = sentenceOf(map.text, picked)
    return { term: picked.term, ...sentence, termOffset: picked.start - sentence.start, voiceQuote: '' }
  }
  if (!japanese.test(picked.term)) return null
  const { term, start: selectedStart } = picked
  const selectedEnd = selectedStart + term.length
  const boundary = [...map.text.slice(0, selectedStart).matchAll(/[。！？!?\n]+[」』”’]*/gu)].at(-1)
  const from = boundary ? boundary.index + boundary[0].length : 0
  const stop = /[。！？!?]+[」』”’]*|\n/u.exec(map.text.slice(selectedEnd))
  const to = stop ? selectedEnd + stop.index + (stop[0] === '\n' ? 0 : stop[0].length) : map.text.length
  const source = map.text.slice(from, to)
  const quote = source.trim()
  const start = quote.length <= 1400 ? from + source.indexOf(quote) : selectedStart
  const q = picked.element?.closest('.q')
  return {
    term, start, termOffset: selectedStart - start, quote: quote.length <= 1400 ? quote : term,
    voiceQuote: q && root.contains(q) ? textMap(q).text.trim() : '',
  }
}

function sentenceOf(text, { term, start }) {
  if (!term.includes('\n')) {
    const lineStart = start > 0 ? text.lastIndexOf('\n', start - 1) + 1 : 0
    const lineEnd = text.indexOf('\n', start)
    const line = text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
    const sentence = sentences?.segment(line).containing(start - lineStart)
    if (sentence && start + term.length <= lineStart + sentence.index + sentence.segment.length) {
      const quote = sentence.segment.trim()
      if (quote.length <= 1400) return { quote, start: lineStart + sentence.index + sentence.segment.indexOf(quote) }
    }
  }
  return { quote: term, start }
}

export function readPassage(root, range) {
  const map = textMap(root, true)
  const picked = range
    ? selectedSpan(map, range)
    : { term: map.text.trim(), start: 0, element: map.parts[0]?.node.parentElement }
  if (!picked?.term) return null
  const { term: quote, start } = picked
  const label = picked.element?.closest('.q')?.previousElementSibling
  return {
    quote, start,
    before: map.text.slice(Math.max(0, start - 1200), start).trim(),
    speaker: root.dataset.learningSpeaker || (label?.matches('.speaker[data-name]') ? label.dataset.name : ''),
  }
}

export function locateQuote(root, note) {
  const map = textMap(root)
  let start = note.start
  if (map.text.slice(start, start + note.quote.length) !== note.quote) {
    start = map.text.indexOf(note.quote)
    if (start < 0 || start !== map.text.lastIndexOf(note.quote)) return null
  }
  return proseRange(map, start, start + note.quote.length)
}

export async function sourceRevision(text) {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Use the original rendered text for speech, copy and exports. */
export function withoutReadings(element) {
  const extras = [...element.querySelectorAll('.learning-ruby rt, .learning-chat-translation')]
  if (!extras.length) return element.innerText
  const hidden = extras.map(item => item.hidden)
  extras.forEach(item => { item.hidden = true })
  try { return element.innerText }
  finally { extras.forEach((item, index) => { item.hidden = hidden[index] }) }
}
