import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

test('without ICU the server still starts, reads Japanese and keeps offsets for a dictionary choice', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'cica-no-icu-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  // Simulate the phone build only during module initialization in this test process.
  const previous = { Intl: globalThis.Intl, RegExp: globalThis.RegExp }
  let readings, speech, cloud, memory
  try {
    globalThis.Intl = undefined
    globalThis.RegExp = new Proxy(previous.RegExp, {
      construct(target, args) {
        if (String(args[0]).includes('\\p{')) throw new SyntaxError('No Unicode properties')
        return Reflect.construct(target, args)
      },
    })
    await import('../server/http.mjs')
    readings = await import('../server/learning-readings.mjs')
    speech = await import('../web/shared/speech.js')
    cloud = await import('../server/voice/cloud.mjs')
    memory = await import('../server/turn-memory.mjs')
  } finally {
    Object.assign(globalThis, previous)
  }
  assert.equal(cloud.minimaxJapaneseNormalization('speech-2.8-hd', 'ja', '今日は'), true)
  assert.equal(cloud.minimaxJapaneseNormalization('speech-2.8-hd', 'zh', '今天'), false)
  assert.equal(memory.normalizeActor('「春、风！」'), '春风')
  assert.equal(speech.speechChunks('……！？').length, 0)
  for (const word of ['你好', 'おはよう', 'Hello', '123']) assert.ok(speech.speechChunks(word).length)
  const chat = { id: 'sample', nodes: { root: { id: 'root', text: '今日は晴れ。明日も。' } } }
  const words = [{ k: ['今日'], r: ['こんにち', 'きょう'], s: [{ g: ['today'] }] }]
  let queries = 0
  const get = readings.createStoryReadings({
    store: { dirs: { root }, getChat: async () => chat },
    preferences: { load: async () => ({ dictionaries: { enabled: [] }, language: { dialogue: 'ja', writing: 'ja' } }) },
    installedJapanese: async () => [{ id: 'sample', revision: '1', read: async () => JSON.stringify({ words }) }],
    askHelper: async () => { queries++; return JSON.stringify({ choices: [1] }) },
  })
  const request = { chatId: 'sample', nodeId: 'root', edit: 0 }
  const result = await get(request)
  assert.deepEqual(result.words, [{ start: 0, word: '今日', reading: 'きょう' }])
  assert.equal(result.text.slice(0, 2), '今日')
  assert.deepEqual((await get(request)).words, result.words)
  assert.equal(queries, 1)
})
