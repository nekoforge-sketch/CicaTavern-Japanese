import { promisify } from 'node:util'
import { gzip, inflateRaw } from 'node:zlib'
import { zipData, zipEntries } from '../web/shared/zip.js'

const inflate = promisify(inflateRaw)
const compress = promisify(gzip)
const wiktionaryRelease = 'de7ed9cd558acce3423ccf6e17dc690f8a839bf2'
const wiktionarySource = 'https://huggingface.co/datasets/daxida/wty-release'
const wiktionaryFolder = '/latest/dict/ja/zh'
const jmdictTag = encodeURIComponent('3.6.2+20260427133054')
const jmdictSource = 'https://github.com/scriptin/jmdict-simplified/releases'
const license = { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' }

export const japaneseDictionaries = [
  {
    id: 'wiktionary', from: 'ja', to: 'zh', version: '2026.10.22', license,
    sourceUrl: wiktionarySource + '/tree/' + wiktionaryRelease + wiktionaryFolder,
    legacySourceUrl: 'https://kaikki.org/zhwiktionary/rawdata.html',
    archive: {
      url: wiktionarySource + '/resolve/' + wiktionaryRelease + wiktionaryFolder + '/wty-ja-zh.zip',
      bytes: 6948437, sha256: '0aada48c9c25d5db860cb7acf56ec38bdcaae69628103b7ac1fcbd5ac83cb8c2',
    },
    legacy: 'wiktionary-ja-zh.json.gz', legacyVersion: '2026.10.26',
    legacyHash: '52978fdde23b9c16799fef776cc2b29046ab132bab75e5372be989e0274cfcff',
  },
  {
    id: 'jmdict', from: 'ja', to: 'en', version: '2026.04.27',
    sourceUrl: jmdictSource + '/tag/' + jmdictTag,
    license: { ...license, url: 'https://www.edrdg.org/edrdg/licence.html' },
    archive: {
      url: jmdictSource + '/download/' + jmdictTag + '/jmdict-eng-common-' + jmdictTag + '.json.zip',
      bytes: 1420541, sha256: 'a69f57cc92f796347ae7773645193f163492ceea2c7bdf18c6f0a0558b7a2d8a',
    },
    legacy: 'jmdict.json', legacyVersion: '2026.04.27',
    legacyHash: '2c2391814b2ed04e7323cf1e76c0a49bb74aaaf42b02379150ad1b0516398db7',
  },
]

async function readEntry(bytes, entry, maxBytes) {
  if (!entry || entry.size > maxBytes) throw new Error('Unexpected dictionary archive entry')
  const data = await zipData(bytes, entry, input => inflate(input, { maxOutputLength: maxBytes }))
  if (data.byteLength !== entry.size) throw new Error('Incomplete dictionary archive entry')
  return JSON.parse(Buffer.from(data).toString('utf8'))
}

async function compactJMdict(bytes, entries) {
  const raw = await readEntry(bytes, entries.find(entry => entry.name === 'jmdict-eng-common-3.6.2.json'), 24 * 1024 * 1024)
  if (raw.dictDate !== '2026-04-27' || raw.version !== '3.6.2') throw new Error('Unexpected JMdict version')
  const words = []
  for (const word of raw.words) {
    const r = word.kana.map(form => form.text)
    const k = word.kanji.map(form => form.text)
    const s = []
    for (const sense of word.sense.slice(0, 5)) {
      const g = sense.gloss.filter(gloss => gloss.lang === 'eng').slice(0, 5).map(gloss => gloss.text)
      if (!g.length) continue
      s.push({ p: sense.partOfSpeech, g, ...(sense.misc.length && { m: sense.misc }),
        ...(sense.info.length && { i: sense.info }), ...(sense.field.length && { f: sense.field }) })
    }
    if (!r.length || !s.length) continue
    const common = word.kana.some(form => form.common) || word.kanji.some(form => form.common)
    words.push({ r, s, ...(k.length && { k }), ...(common && { c: true }) })
  }
  return { v: 1, date: raw.dictDate, src: 'jmdict-simplified ' + raw.version, tags: raw.tags, words }
}

function plainText(node) {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(plainText).join('')
  if (!node?.content || node.tag === 'details' || node.data?.content === 'tags') return ''
  return plainText(node.content)
}

function collectGlosses(node, meanings) {
  if (Array.isArray(node)) {
    for (const child of node) collectGlosses(child, meanings)
  } else if (node?.data?.content === 'glosses') {
    for (const item of node.content) {
      const text = plainText(item).replace(/\s+/g, ' ').trim()
      if (text) meanings.add(text.slice(0, 3000))
    }
  } else if (node?.content) collectGlosses(node.content, meanings)
}

async function compactWiktionary(bytes, entries, spec) {
  const index = await readEntry(bytes, entries.find(entry => entry.name === 'index.json'), 16 * 1024)
  if (index.format !== 3 || index.title !== 'wty-ja-zh' || index.revision !== spec.version
      || index.sourceLanguage !== 'ja' || index.targetLanguage !== 'zh') throw new Error('Unexpected Wiktionary version')
  const words = new Map()
  const redirects = []
  for (const bank of entries.filter(entry => /^term_bank_\d+\.json$/.test(entry.name))) {
    const rows = await readEntry(bytes, bank, 24 * 1024 * 1024)
    for (const [term, reading, tags, , , definitions] of rows) {
      if (!term || term.length > 150) continue
      if (tags === 'non-lemma') {
        for (const definition of definitions) if (Array.isArray(definition) && typeof definition[0] === 'string') {
          redirects.push([term, definition[0]])
        }
        continue
      }
      const meanings = new Set()
      collectGlosses(definitions, meanings)
      if (!meanings.size) continue
      const readings = words.get(term) ?? new Map()
      const row = readings.get(reading)
      if (row) row.meanings = [...new Set([...row.meanings, ...meanings])].slice(0, 80)
      else readings.set(reading, {
        term, reading, aliases: [...new Set([term, reading].filter(Boolean))],
        meanings: [...meanings].slice(0, 80), pos: tags.split(' ')[0],
        sourceUrl: 'https://zh.wiktionary.org/wiki/' + encodeURIComponent(term) + '#Japanese',
      })
      words.set(term, readings)
    }
  }
  for (const [form, base] of redirects) {
    for (const row of words.get(base)?.values() ?? []) row.aliases.push(form)
  }
  if (words.size < 100_000) throw new Error('Wiktionary download has too few Japanese entries')
  return [...words.values()].flatMap(readings => [...readings.values()].map(row => ({
    ...row, aliases: [...new Set(row.aliases)],
  })))
}

export async function buildJapaneseIndex(spec, archive) {
  const entries = zipEntries(archive)
  if (spec.id === 'jmdict') return Buffer.from(JSON.stringify(await compactJMdict(archive, entries)))
  const words = await compactWiktionary(archive, entries, spec)
  return compress(JSON.stringify(words), { level: 6 })
}
