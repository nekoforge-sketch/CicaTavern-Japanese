import './assets/kuromoji/kuromoji.js'
import { deinflect } from './deinflect.js'

const assets = new URL('./assets/', import.meta.url)
let tokenizerJob
const indexes = new Map()

const hira = text => text.normalize('NFKC').replace(/[ァ-ヶ]/g, char => String.fromCharCode(char.charCodeAt(0) - 0x60))
const hasKanji = text => /\p{Script=Han}/u.test(text)

function tokenizer() {
  tokenizerJob = tokenizerJob ?? new Promise((resolve, reject) => {
    self.kuromoji.builder({ dicPath: new URL('kuromoji/dict/', assets).pathname }).build((error, result) => {
      if (error) reject(error)
      else resolve(result)
    })
  }).catch(error => { tokenizerJob = null; throw error })
  return tokenizerJob
}

function makeIndex(words, forms) {
  const index = new Map()
  for (const word of words) {
    for (const form of new Set(forms(word).filter(Boolean).map(hira))) {
      const items = index.get(form) ?? []
      items.push(word)
      index.set(form, items)
    }
  }
  return index
}

function dictionary({ id, revision }) {
  const cached = indexes.get(id)
  if (cached?.revision === revision) return cached.job
  const job = fetch('/api/learning/dictionaries/' + id + '/index').then(async response => {
    if (response.status === 404) return null
    if (!response.ok) throw new Error('Japanese dictionary load failed')
    const data = await response.json()
    if (id === 'wiktionary') return { index: makeIndex(data, word => [word.term, word.reading, ...word.aliases]) }
    return { index: makeIndex(data.words, word => [...(word.k ?? []), ...word.r]), tags: data.tags }
  }).catch(error => {
    if (indexes.get(id)?.job === job) indexes.delete(id)
    throw error
  })
  indexes.set(id, { revision, job })
  return job
}

function chineseEntries(index, forms, seen, limit, fallbackReading = '') {
  const rows = []
  for (const form of new Set(forms.filter(Boolean).map(hira))) {
    const entries = index?.get(form) ?? []
    const exact = entries.filter(entry => hira(entry.term) === form)
    for (const entry of exact.length ? exact : entries) {
      if (seen.has(entry)) continue
      seen.add(entry)
      rows.push({
        headword: entry.term, reading: entry.reading || fallbackReading,
        meanings: entry.meanings.slice(0, 6), pos: entry.pos && entry.pos !== 'unknown' ? [entry.pos] : [],
        language: 'zh', sourceUrl: entry.sourceUrl,
      })
      if (rows.length >= limit) return rows
    }
  }
  return rows
}

function readings(parser, text) {
  let cursor = 0
  const spans = []
  for (const token of parser.tokenize(text)) {
    const word = token.surface_form
    const at = text.indexOf(word, cursor)
    if (at < 0) continue
    cursor = at + word.length
    if (!hasKanji(word) || !token.reading || token.reading === '*') continue
    const reading = hira(token.reading)
    const prefix = word.match(/^[\p{Script=Hiragana}\p{Script=Katakana}ー]+/u)?.[0] ?? ''
    const suffix = word.match(/[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u)?.[0] ?? ''
    const cut = reading.startsWith(hira(prefix)) && reading.endsWith(hira(suffix)) && reading.length > prefix.length + suffix.length
    spans.push(cut
      ? { start: at + prefix.length, end: cursor - suffix.length, reading: reading.slice(prefix.length, reading.length - suffix.length) }
      : { start: at, end: cursor, reading })
  }
  return spans
}

function bestEntries(index, tags, forms, seen, limit) {
  const rows = []
  for (const form of new Set(forms.filter(Boolean).map(hira))) {
    const items = [...(index.get(form) ?? [])].sort((a, b) => Number(Boolean(b.c)) - Number(Boolean(a.c)))
    for (const word of items) {
      if (seen.has(word)) continue
      seen.add(word)
      const meanings = [...new Set(word.s.flatMap(sense => sense.g ?? []))].slice(0, 6)
      if (!meanings.length) continue
      const headword = word.k?.find(k => hira(k) === form) ?? word.k?.[0] ?? word.r[0]
      const pos = [...new Set(word.s.flatMap(sense => sense.p ?? []))].slice(0, 3)
      rows.push({ headword, reading: word.r.slice(0, 2).join(' / '), meanings, pos: pos.map(code => tags[code] ?? code), language: 'en' })
      if (rows.length >= limit) return rows
    }
  }
  return rows
}

async function lookup({ query, sources }) {
  const ordered = sources.filter(({ id }) => id === 'wiktionary' || id === 'jmdict')
  if (!ordered.length) return []
  const parser = await tokenizer()
  const term = query.trim().replace(/^[「『“"'（(]+|[」』”"'）。！？!?、,]+$/gu, '')
  if (!term) return []
  const seen = new Set()
  const tokens = parser.tokenize(term).filter(token => !['助詞', '助動詞', '記号'].includes(token.pos))
  const whole = [term, ...deinflect(term).map(candidate => candidate.word)]
  const find = async (forms, limit, reading = '', useReading = false) => {
    let failure
    let searched = false
    for (const source of ordered) {
      try {
        const data = await dictionary(source)
        searched = true
        if (!data) continue
        const rows = source.id === 'wiktionary'
          ? chineseEntries(data.index, forms, seen, limit, reading)
          : bestEntries(data.index, data.tags, useReading ? [...forms, reading] : forms, seen, limit)
        if (rows.length) return rows
      } catch (error) {
        failure = error
      }
    }
    if (failure && !searched) throw failure
    return []
  }
  const wholeWord = await find(whole, 3, tokens.length === 1 && tokens[0].reading ? hira(tokens[0].reading) : '')
  if (wholeWord.length) return wholeWord
  const rows = []
  for (const token of tokens.slice(0, 4)) {
    const forms = [token.basic_form !== '*' && token.basic_form, token.surface_form]
    rows.push(...await find(forms, 2, token.reading ? hira(token.reading) : '', true))
  }
  return rows
}

self.onmessage = async ({ data: { id, kind, value } }) => {
  if (kind === 'dictionary-catalog') {
    for (const [source, cached] of indexes) if (value[source] !== cached.revision) indexes.delete(source)
    return
  }
  try {
    const result = kind === 'lookup'
      ? await lookup(value)
      : await tokenizer().then(parser => value.map(text => readings(parser, text)))
    self.postMessage({ id, result })
  } catch {
    self.postMessage({ id, failed: true })
  }
}
