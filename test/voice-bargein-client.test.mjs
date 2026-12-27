// Real-client offline verification for web/voice-conversation.js -> createRealtimeTurns -> bindRealtimeBranch -> store.
// Never hand-injects `heardText`; verifies actual client receipts, safe discard on mid-response barge-in,
// persistence across disk reopen, and branch/duplicate protection.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const RUNNER_SOURCE = `
import vm from 'node:vm'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [root, storeDir, scenario] = process.argv.slice(1)
const modUrl = rel => pathToFileURL(path.join(root, rel)).href
const { createStore } = await import(modUrl('server/store.mjs'))
const { normalizeCard } = await import(modUrl('server/cards.mjs'))
const { activePath, createChat, rollbackTo } = await import(modUrl('server/chats.mjs'))
const { realtimeBranchScope } = await import(modUrl('server/voice/realtime-context.mjs'))
const { bindRealtimeBranch, createRealtimeTurns } = await import(modUrl('server/voice/realtime-turns.mjs'))
const source = await fs.readFile(path.join(root, 'web/voice-conversation.js'), 'utf8')

const store = createStore(storeDir)
await store.init()
const card = normalizeCard({ spec: 'chara_card_v2', data: { name: '林雪', description: '茶铺店员。', first_mes: '雨落下来了。' } })
await store.saveCard(card)
const chat = await createChat(store, card.id)
const tipId = activePath(chat).at(-1).id

const notifications = []
const receipts = []
const frames = []
const errors = []
let socket = null
const noop = () => {}

const branch = await bindRealtimeBranch({
  store,
  chatId: chat.id,
  node: tipId,
  tip: tipId,
  scopeOf: realtimeBranchScope,
  session: 'sess-' + scenario,
  model: 'virtual-realtime',
  notify: event => notifications.push(event),
})

let turnErr = null
const turns = createRealtimeTurns({
  save: branch.save,
  onError: err => { turnErr = err },
})

class FakeSocket {
  static OPEN = 1
  constructor() { socket = this; this.readyState = 1; this.events = {} }
  addEventListener(ev, fn) { this.events[ev] = fn }
  message(msg) { this.events.message({ data: JSON.stringify(msg) }) }
  send(raw) {
    const ev = JSON.parse(raw)
    receipts.push(ev)
    if (['tavern.played', 'tavern.unplayed', 'tavern.narrated'].includes(ev.type)) turns.playback(ev)
  }
}
class FakeAudioContext {
  constructor() { this.currentTime = 0; this.audioWorklet = { addModule: async () => {} }; this.destination = {} }
  async resume() {}
  createBuffer(ch, len, rate) { return { duration: len / rate, copyToChannel: noop } }
  createBufferSource() { const src = { start: noop, connect: noop, stop() { this.stopped = true } }; frames.push(src); return src }
  createGain() { return { gain: {} } }
  createMediaStreamSource() { return { connect: node => node } }
}
class FakeCapture { constructor() { this.port = {} } addEventListener() {} connect() { return { connect: noop } } }

const ctx = vm.createContext({
  atob, btoa,
  document: { addEventListener: noop },
  window: { addEventListener: noop },
  navigator: { mediaDevices: { getUserMedia: noop } },
  location: { protocol: 'http:', host: '127.0.0.1' },
  AudioContext: FakeAudioContext,
  AudioWorkletNode: FakeCapture,
  WebSocket: FakeSocket,
  URLSearchParams,
})
const mod = new vm.SourceTextModule(source, { context: ctx })
await mod.link(async name => {
  if (name === '/dictation.js') return new vm.SourceTextModule('export const openMicrophone = async () => ({ getAudioTracks: () => [] }), transcribe = null, wavBlob = null', { context: ctx })
  if (name === '/i18n.js') return new vm.SourceTextModule("export const t = (parts, ...args) => parts.reduce((a, p, i) => a + p + (args[i] ?? ''), '')", { context: ctx })
  throw new Error('Unexpected import ' + name)
})
await mod.evaluate()

const vc = mod.namespace.createVoiceConversation({
  button: { setAttribute: noop, addEventListener: noop },
  status: { dataset: {} },
  settings: () => ({ voiceConversationMode: 'realtime', realtimeProvider: 'virtual' }),
  getScope: () => chat.id + ':' + tipId,
  getChatId: () => chat.id,
  getTipId: () => tipId,
  toast: msg => errors.push(msg),
  onActive: noop,
  beforeStart: noop,
})
await vc.toggle()
const emit = msg => { turns.incoming(msg); socket.message(msg) }
socket.message({ type: 'tavern.ready' })

const first = '晚饭吃拉面。', second = '然后去旧书店。'
const pcmChunk = Buffer.alloc(4800).toString('base64')

emit({ type: 'input_audio_buffer.speech_started', item_id: 'u1' })
emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'u1' })
emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: '晚上怎么安排？' })
emit({ type: 'response.created', response: { id: 'r1' } })

if (scenario === 'full') {
  emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: first })
  emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: pcmChunk })
  emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: second })
  emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: pcmChunk })
  emit({ type: 'response.output_audio_transcript.done', response_id: 'r1', transcript: first + second })
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } })
  frames[0].onended()
  frames[1].onended()
  // Duplicate late receipt must not duplicate stored turns
  turns.playback({ type: 'tavern.played', responseId: 'r1' })
} else if (scenario === 'interrupted_early_transcript') {
  // Realistic unaligned protocol: ALL transcript deltas arrive before chunk 0 finishes playing
  emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: first })
  emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: second })
  emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: pcmChunk })
  emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: pcmChunk })
  emit({ type: 'response.output_audio_transcript.done', response_id: 'r1', transcript: first + second })
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } })
  frames[0].onended()
  emit({ type: 'input_audio_buffer.speech_started', item_id: 'u2' })
  frames[1].onended()
  emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', transcript: '' })
} else if (scenario === 'interrupted_multichunk_single_sentence') {
  // One sentence split across 4 audio chunks with 1 transcript delta
  emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: first + second })
  for (let i = 0; i < 4; i++) emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: pcmChunk })
  emit({ type: 'response.output_audio_transcript.done', response_id: 'r1', transcript: first + second })
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } })
  frames[0].onended()
  frames[1].onended()
  emit({ type: 'input_audio_buffer.speech_started', item_id: 'u2' })
  frames[2].onended()
  frames[3].onended()
  emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u2', transcript: '' })
} else if (scenario === 'stale_branch_rejected') {
  emit({ type: 'response.output_audio_transcript.delta', response_id: 'r1', delta: first })
  emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: pcmChunk })
  emit({ type: 'response.output_audio_transcript.done', response_id: 'r1', transcript: first })
  emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } })
  // Mutate chat tip externally before playback finishes
  const saved = await store.getChat(chat.id)
  saved.nodes.ext_u = { id: 'ext_u', role: 'user', parent: tipId, text: '外部文字回合', sel: 'ext_a', createdAt: new Date().toISOString() }
  saved.nodes.ext_a = { id: 'ext_a', role: 'assistant', parent: 'ext_u', text: '外部回复', display: '外部回复', state: {}, sel: null, createdAt: new Date().toISOString() }
  saved.nodes[tipId].sel = 'ext_u'
  await store.saveChat(saved)
  frames[0].onended()
}

let finishErr = null
try { await turns.finish(500) } catch (err) { finishErr = { message: err.message, branchChanged: Boolean(err.branchChanged) } }

// Reopen store cleanly from disk to verify persistence
const reopened = createStore(storeDir)
const reloadedChat = await reopened.getChat(chat.id)
const pathNodes = activePath(reloadedChat)
const rtNodes = pathNodes.filter(n => n.source === 'native-realtime')
console.log(JSON.stringify({
  scenario,
  errors,
  receipts,
  framesCount: frames.length,
  stoppedFlags: frames.map(f => Boolean(f.stopped)),
  notificationsCount: notifications.length,
  rtNodesCount: rtNodes.length,
  rtReplies: rtNodes.filter(n => n.role === 'assistant').map(n => ({ text: n.text, voiceDelivery: n.voiceDelivery })),
  turnErr: turnErr ? { message: turnErr.message, branchChanged: Boolean(turnErr.branchChanged) } : null,
  finishErr,
}))
`

async function runScenario(t, scenario) {
  const storeDir = await mkdtemp(path.join(tmpdir(), `tavern-vc-${scenario}-`))
  t.after(() => rm(storeDir, { recursive: true, force: true, maxRetries: 3 }))
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--experimental-vm-modules', '--input-type=module', '-e', RUNNER_SOURCE, '--', ROOT, storeDir, scenario],
    { env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1' }, timeout: 15000 },
  )
  return JSON.parse(stdout.trim().split('\n').at(-1))
}

test('real client voice-conversation.js full playback persists one native-realtime turn across reopen and ignores duplicate played receipt', async t => {
  const res = await runScenario(t, 'full')
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.receipts, [{ type: 'tavern.played', responseId: 'r1' }])
  assert.equal(res.rtNodesCount, 2, 'exactly 1 user + 1 assistant node persisted and survived disk reopen')
  assert.equal(res.rtReplies[0].text, '「晚饭吃拉面。然后去旧书店。」')
  assert.equal(res.rtReplies[0].voiceDelivery.truncated, false)
  assert.equal(res.rtReplies[0].voiceDelivery.savedChars, '晚饭吃拉面。然后去旧书店。'.length)
  assert.equal(res.turnErr, null)
  assert.equal(res.finishErr, null)
})

test('real client mid-response barge-in with early-arriving transcript emits tavern.unplayed only and persists zero unheard text', async t => {
  const res = await runScenario(t, 'interrupted_early_transcript')
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.receipts, [{ type: 'tavern.unplayed', responseId: 'r1' }], 'stopped chunk onended must not emit a stray tavern.played')
  assert.deepEqual(res.stoppedFlags, [false, true], 'unplayed chunk 1 was stopped on barge-in')
  assert.equal(res.rtNodesCount, 0, 'zero unheard words written to store on unaligned barge-in')
  assert.equal(res.turnErr, null)
  assert.equal(res.finishErr, null)
})

test('real client mid-response barge-in across multi-chunk single sentence safely discards without fabricating partial text', async t => {
  const res = await runScenario(t, 'interrupted_multichunk_single_sentence')
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.receipts, [{ type: 'tavern.unplayed', responseId: 'r1' }])
  assert.equal(res.framesCount, 4)
  assert.deepEqual(res.stoppedFlags, [false, false, true, true])
  assert.equal(res.rtNodesCount, 0, 'multi-chunk interrupted turn writes zero guessed fragments')
})

test('real client late playback receipt after external branch change is rejected with branchChanged and writes nothing', async t => {
  const res = await runScenario(t, 'stale_branch_rejected')
  assert.deepEqual(res.receipts, [{ type: 'tavern.played', responseId: 'r1' }])
  assert.equal(res.rtNodesCount, 0, 'stale realtime branch never writes over moved chat tip')
  assert.equal(res.turnErr?.branchChanged, true)
})
