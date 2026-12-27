import { msg } from './i18n.mjs'
import { httpError } from './store.mjs'
import { downloadDictionaryPack } from './learning-dictionary-download.mjs'

const repository = 'https://github.com/skywind3000/ECDICT'
const revision = '9c46923fb81a2eb6c264a3a1689562ea7bc56b6a'
const raw = 'https://raw.githubusercontent.com/skywind3000/ECDICT/' + revision
const edition = repository + '/blob/' + revision
const dataset = {
  url: raw + '/ecdict.csv', bytes: 66009548, sha256: 'd1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc',
}
const licensePack = {
  url: raw + '/LICENSE', bytes: 1063, sha256: 'f8552dd246f61a4e064569eae6194a01c6b3d63b03bf27c6ca863593c549ed0f',
}
export const englishDictionary = {
  id: 'ecdict-en-zh', from: 'en', to: 'zh', version: '2026.10.20',
  license: { name: 'MIT', url: edition + '/LICENSE' }, sourceUrl: edition + '/README.md',
  downloadBytes: dataset.bytes + licensePack.bytes,
}

let sqliteJob
export function dictionaryDatabase() {
  sqliteJob ??= import('node:sqlite').then(module => module.DatabaseSync).catch(() => {
    throw httpError(503, msg`当前运行环境缺少 SQLite，无法使用英中词典。`)
  })
  return sqliteJob
}

export function englishKey(value) {
  return value.normalize('NFKC').replace(/[’‘]/g, "'").trim().replace(/\s+/g, ' ')
    .replace(/^[「『“"']+|[」』”"'.!?,;:]+$/g, '').toLowerCase()
}

export async function downloadEnglishSource(signal) {
  const [csv, notice] = await Promise.all([downloadDictionaryPack(dataset, signal), downloadDictionaryPack(licensePack, signal)])
  return { csv: csv.toString('utf8'), notice: notice.toString('utf8') }
}

// The pinned release uses UTF-8 CSV with escaped newlines in definitions.
function* csvRows(csv) {
  const fields = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n|$)/gy
  while (fields.lastIndex < csv.length) {
    const row = []
    let field
    do {
      field = fields.exec(csv)
      if (!field || !field[0]) throw new Error('Invalid ECDICT CSV')
      row.push(field[1]?.replaceAll('""', '"') ?? field[2])
    } while (field[3] === ',')
    yield row
  }
}

export function writeEnglishIndex(db, { csv, notice }, installId) {
  const { id, version, sourceUrl } = englishDictionary
  db.exec(`
    CREATE TABLE resource (id TEXT, version TEXT, installation TEXT, source TEXT, license TEXT);
    CREATE TABLE terms (key TEXT NOT NULL, word TEXT, reading TEXT, meanings TEXT, lemma TEXT);
    BEGIN;
  `)
  db.prepare('INSERT INTO resource VALUES (?, ?, ?, ?, ?)').run(id, version, installId, sourceUrl, notice)
  const insert = db.prepare('INSERT INTO terms VALUES (?, ?, ?, ?, ?)')
  const rows = csvRows(csv)
  const header = rows.next().value
  if (header?.join(',') !== 'word,phonetic,definition,translation,pos,collins,oxford,tag,bnc,frq,exchange,detail,audio') {
    throw new Error('Unexpected ECDICT columns')
  }
  let count = 0
  for (const row of rows) {
    if (row.length !== header.length) throw new Error('Invalid ECDICT row')
    const [word, reading, , translation, , , , , , , exchange] = row
    const key = englishKey(word)
    const meanings = translation.trim()
    const lemma = exchange.split('/').find(part => part.startsWith('0:'))?.slice(2) ?? ''
    if (!key || (!meanings && !lemma)) continue
    insert.run(key, word, reading, meanings, englishKey(lemma))
    count++
  }
  if (!count) throw new Error('Empty ECDICT index')
  db.exec('CREATE INDEX term_key ON terms (key); COMMIT;')
}

export function lookupEnglish(db, query) {
  const key = englishKey(query)
  const find = db.prepare('SELECT word, reading, meanings, lemma FROM terms WHERE key = ? LIMIT 5')
  const exact = find.all(key)
  const additional = [...new Set(exact.map(row => row.lemma).filter(lemma => lemma && lemma !== key))]
    .flatMap(lemma => find.all(lemma))
  return [...exact, ...additional].filter(row => row.meanings).slice(0, 5).map(row => ({
    headword: row.word, reading: row.reading,
    meanings: row.meanings.split(/\\n|\r?\n/).map(meaning => meaning.trim().slice(0, 600)).filter(Boolean).slice(0, 6),
    pos: [], language: 'zh', sourceLanguage: 'en', sourceUrl: englishDictionary.sourceUrl, sourceName: 'ECDICT',
  }))
}
