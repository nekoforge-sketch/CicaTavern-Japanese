// Stage 4 contract tests: verify the six fixed roleplay scenarios (A-F) at the prompt-assembly,
// branch-state, knower-isolation, reply-pace, conditional-choice, and voice-interruption layers.
// Offline assembly & state verification only; live model prose quality remains explicitly unverified.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createChat, memoryView, rollbackTo } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { learningLanguageInstruction } from '../server/learning-preferences.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { replyPaceRule } from '../server/reply-pace.mjs'
import { createStore } from '../server/store.mjs'
import { turnInstruction } from '../server/turn-memory.mjs'
import { buildRealtimeContext, realtimeBranchScope } from '../server/voice/realtime-context.mjs'
import { bindRealtimeBranch, createRealtimeTurns } from '../server/voice/realtime-turns.mjs'
import { createSceneChannel } from '../server/voice/scene-channel.mjs'

const textOf = content => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''))
const lastText = req => textOf(req.messages.at(-1).content)
const allText = req => [req.system ?? '', ...req.messages.map(m => textOf(m.content))].join('\n')

async function setup(t, { roster = [{ name: '小禾' }, { name: '小远' }] } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'tavern-s4-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const requests = []
  let replyText = '小禾轻轻嗯了一声。'
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const obj = JSON.parse(body)
    requests.push(obj)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: replyText }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections?.()
    server.close()
  })

  const store = createStore(root)
  await store.init()
  const provider = normalizeProvider({
    name: 'LocalFixture',
    api: 'openai-completions',
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'not-a-real-key',
    models: [{ id: 'default' }],
  })
  await store.saveProviders([provider])
  await store.saveSettings({
    model: `${provider.id}/default`,
    subscription: 'off',
    memory: { enabled: true, tidy: { enabled: false, every: 10, model: 'helper' }, budget: 1500 },
    defaultReplyPace: { mode: 'smart', scene: 'everyday', length: 150 },
  })
  const card = normalizeCard({
    spec: 'chara_card_v2',
    data: { name: '小禾', description: '小禾平时安静克制，熟悉后会放松些。', first_mes: '窗外下着细雨。' },
  })
  card.media = { ...(card.media ?? {}), roster }
  await store.saveCard(card)
  const engine = createEngine(store, { proxy: null })
  const start = async () => (await createChat(store, card.id)).id
  const leaf = async id => activePath(await store.getChat(id)).at(-1).id
  const step = async (id, input, answer = '小禾停了一下，看着你。') => {
    replyText = answer
    const { nodeId } = await engine.runTurn(id, { input, parentId: await leaf(id) }, () => {})
    const req = requests.at(-1)
    return { nodeId, prompt: lastText(req), full: allText(req) }
  }
  return { store, engine, requests, start, leaf, step, setReply: s => { replyText = s } }
}

test('S4 Scenarios A & B (follow-up question & refusal): scene guidance, conditional choices, and per-chat pace override including regenerate', async t => {
  const { store, engine, requests, start, step, setReply } = await setup(t)
  const id = await start()

  // Scenario A: follow-up question in casual Chinese chat.
  const a = await step(id, '小禾，你刚才为什么不告诉我？', '小禾垂下眼，沉默了一秒：「我还没想好怎么开口。」')
  assert.match(a.prompt, /追问.*留出空间/, 'A: sceneRule gives room for follow-up')
  assert.match(a.prompt, /闲聊省略 <choices>/, 'A: conditional choices omits forced 4-choice block in casual chat')
  assert.match(a.prompt, /不要代替玩家行动/, 'A: player agency preserved')

  // Scenario B: refusal to go out + switching per-chat replyPace override to short and regenerating.
  await step(id, '小禾，今天真的不想去。', '小禾顿了顿：「行，那今天就在屋里待着。」')
  const userNode = activePath(await store.getChat(id)).at(-2)
  const chat = await store.getChat(id)
  chat.replyPace = { mode: 'short', scene: 'auto', length: 150 }
  await store.saveChat(chat)

  setReply('小禾点点头：「好，那就先歇着。」')
  await engine.runTurn(id, { userNodeId: userNode.id }, () => {})
  const regenPrompt = lastText(requests.at(-1))
  assert.match(regenPrompt, /用一到三句正文回应/, 'B: per-chat short pace override takes effect on regenerate')
  assert.match(regenPrompt, /不要代替玩家行动/, 'B: refusal respects player agency')
  assert.match(replyPaceRule({ mode: 'fixed', length: 240 }), /约 240 字/, 'fixed pace rule preserved')
})

test('S4 Scenario C (relationship arc & rollback to first meeting): nickname, rift, reconciliation, anti-recitation guard, and clean rollback', async t => {
  const { store, start, leaf, step } = await setup(t, { roster: [{ name: '小禾' }] })
  const id = await start()

  // C1: first meeting (only surname).
  await step(id, '初次见面，我姓林。', '小禾礼貌地点头：「你好，林先生。」')
  const firstMeetingId = await leaf(id)

  // C2: familiar -> agreed nickname.
  const evNick = { people: ['小禾'], basis: '亲历', kind: '偏好', state: '持续', note: '你让小禾以后直接叫你「阿明」。', quote: '以后叫我阿明吧', keys: ['称呼', '昵称', '阿明'] }
  await step(id, '以后叫我阿明吧。', `小禾抿唇笑了笑：「好，阿明。」<turn_memory>${JSON.stringify([evNick])}</turn_memory>`)

  // C3: rift (闹别扭).
  const evRift = { people: ['小禾'], basis: '亲历', kind: '关系', state: '持续', note: '两人因为爽约闹了别扭，小禾心里还有点介意。', quote: '算了，今天不想聊这个', keys: ['别扭', '生气'] }
  await step(id, '抱歉昨天没赶上。', `小禾转过头：「算了，今天不想聊这个。」<turn_memory>${JSON.stringify([evRift])}</turn_memory>`)
  const riftId = memoryView(await store.getChat(id)).experiences.find(e => e.note.includes('闹了别扭')).id

  // C4: reconciliation (和好) supersedes rift.
  const evMakeUp = { people: ['小禾'], basis: '亲历', kind: '关系', state: '持续', note: '两人已经说开和好，恢复亲近。', quote: '刚才语气重了，和好吧', keys: ['和好'], replaces: riftId }
  await step(id, '刚才语气重了，和好吧。', `小禾松了口气：「嗯，和好吧，阿明。」<turn_memory>${JSON.stringify([evMakeUp])}</turn_memory>`)

  // Casual dinner chat after C4: carries nickname + reconciliation, suppresses rift, includes anti-old-promise-spam guidance.
  const dinner = await step(id, '今晚想吃什么？')
  assert.equal(dinner.prompt.includes('阿明'), true, 'C4 carries agreed nickname')
  assert.equal(dinner.prompt.includes('说开和好'), true, 'C4 carries reconciliation state')
  assert.equal(dinner.prompt.includes('闹了别扭'), false, 'C4 suppresses superseded rift')
  assert.match(dinner.prompt, /无关的旧约定不要硬翻/, 'C4 guards against reciting unrelated old promises during casual chat')

  // Roll back to first meeting: no premature intimacy/nickname.
  const rolled = await store.getChat(id)
  rollbackTo(rolled, firstMeetingId)
  await store.saveChat(rolled)
  const early = await step(id, '今天雨下得不小。')
  assert.equal(early.prompt.includes('阿明'), false, 'rollback to first meeting removes later nickname')
  assert.equal(early.prompt.includes('说开和好'), false, 'rollback to first meeting removes later relationship state')
})

test('S4 Scenarios D & E (Japanese ellipsis, non-classroom framing, hesitation & barge-in back to Chinese)', async t => {
  const { store, start, leaf, step } = await setup(t, { roster: [{ name: '小禾' }] })
  const id = await start()
  const ev = { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: '小禾约你在柳堤北口会合。', quote: '周六在柳堤北口见', keys: ['旧书店', '古本屋'] }
  await step(id, '小禾，周六去旧书店吗？', `小禾说：「周六在柳堤北口见。」<turn_memory>${JSON.stringify([ev])}</turn_memory>`)
  for (let i = 2; i <= 14; i++) await step(id, `闲聊第${i}轮`)

  // Scenario D: Japanese voice reconnect with elliptical question readiness; no classroom/lecture injection.
  const jaCtx = await buildRealtimeContext(store, id, await leaf(id), new URLSearchParams('dialogueLanguage=ja'))
  assert.equal(jaCtx.includes('柳堤北口'), true, 'D: JA reconnect carries CN-originated promise')
  assert.equal(jaCtx.includes('人物对白语言：ja'), true, 'D: sets JA dialogue language')
  assert.equal(/语法讲解|课堂|翻译成中文/.test(jaCtx), false, 'D: does not turn RP into a classroom lecture')
  const langInst = learningLanguageInstruction({ dialogue: 'ja', narration: 'zh' })
  assert.match(langInst, /保留角色身份、剧情约束/, 'D: text language instruction preserves RP persona')

  // Scenario E: hesitation / slow-repeat instruction + scene cue interrupted cleanly on speech_started + partial barge-in + switch back to Chinese.
  assert.match(jaCtx, /もう一度ゆっくり言って/, 'E: slow-repeat cue preserved')
  const cues = []
  const scene = createSceneChannel({ initialMode: 'smart', instructions: jaCtx, sendUpstream: () => {}, notify: e => cues.push(e) })
  scene.incoming({ type: 'response.created', response: { id: 'r1' } })
  scene.incoming({ type: 'response.function_call_arguments.done', response_id: 'r1', call_id: 'c1', name: 'record_scene_cue', arguments: JSON.stringify({ text: '她把雨伞递过来。' }) })
  // User starts speaking (barge-in): interrupts pending cue so narration does not talk over the player.
  scene.incoming({ type: 'input_audio_buffer.speech_started', item_id: 'u-barge' })
  scene.incoming({ type: 'response.done', response: { id: 'r1', status: 'completed', output: [] } })
  assert.equal(cues.length, 0, 'E: interrupted cue is dropped instead of talking over the user')

  // Switch back to Chinese text after partial realtime turn.
  const branch = await bindRealtimeBranch({ store, chatId: id, node: await leaf(id), tip: await leaf(id), session: 's4-e', model: 'local-rt', notify: () => {}, scopeOf: realtimeBranchScope })
  const rtTurns = createRealtimeTurns({ save: branch.save, onError: err => { throw err } })
  rtTurns.incoming({ type: 'input_audio_buffer.speech_started', item_id: 'u-e1' })
  rtTurns.incoming({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u-e1', transcript: '明日、どこだっけ？' })
  rtTurns.incoming({ type: 'response.created', response: { id: 'r-e1' } })
  rtTurns.incoming({ type: 'response.output_audio_transcript.done', response_id: 'r-e1', transcript: '北口だよ。ついでに秘密の倉庫にも寄ろう。' })
  rtTurns.incoming({ type: 'response.done', response: { id: 'r-e1', status: 'completed' } })
  rtTurns.playback({ type: 'tavern.played', responseId: 'r-e1', heardText: '北口だよ。' })
  await rtTurns.finish()

  const backToCn = await step(id, '好，那我们切回中文继续聊，刚才说到北口。')
  assert.equal(backToCn.full.includes('北口だよ'), true, 'E: heard Japanese reply carries back to Chinese chat')
  assert.equal(backToCn.full.includes('秘密の倉庫'), false, 'E: unheard second half never becomes shared story')
})

test('S4 Scenario F (secrecy & revision + rollback): knower gets revised North Gate, unknowing character gets zero leak, rollback restores South Gate', async t => {
  const { store, start, leaf, step } = await setup(t, { roster: [{ name: '小禾' }, { name: '小远' }] })
  const id = await start()

  const evSouth = { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: '小禾约你在枫桥南口会合。', quote: '周六在枫桥南口见', keys: ['旧书店', '南口'] }
  await step(id, '小禾，周六去旧书店吗？', `小禾说：「周六在枫桥南口见。」<turn_memory>${JSON.stringify([evSouth])}</turn_memory>`)
  const beforeRevisionId = await leaf(id)
  const southId = memoryView(await store.getChat(id)).experiences[0].id

  const evNorth = { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: '小禾改约在柳堤北口会合。', quote: '改成柳堤北口见', keys: ['旧书店', '北口'], replaces: southId }
  await step(id, '小禾，改个地方吧。', `小禾点头：「好，改成柳堤北口见。」<turn_memory>${JSON.stringify([evNorth])}</turn_memory>`)

  const revisedPath = activePath(await store.getChat(id))
  const toXiaohe = turnInstruction({ path: revisedPath, input: '小禾，明天旧书店在哪里？', roster: ['小禾', '小远'], memory: true })
  const toXiaoyuan = turnInstruction({ path: revisedPath, input: '小远，明天旧书店在哪里？', roster: ['小禾', '小远'], memory: true })
  assert.equal(toXiaohe.includes('柳堤北口'), true, 'F: knower 小禾 sees revised North Gate')
  assert.equal(toXiaohe.includes('枫桥南口'), false, 'F: knower 小禾 does not see superseded South Gate')
  assert.equal(toXiaoyuan.includes('柳堤北口'), false, 'F: unknowing 小远 has ZERO North Gate leak')
  assert.equal(toXiaoyuan.includes('枫桥南口'), false, 'F: unknowing 小远 has ZERO South Gate leak')

  // Roll back before revision: 小禾 returns to South Gate, no North Gate.
  const rolled = await store.getChat(id)
  rollbackTo(rolled, beforeRevisionId)
  await store.saveChat(rolled)
  const prePath = activePath(await store.getChat(id))
  const preXiaohe = turnInstruction({ path: prePath, input: '小禾，明天旧书店在哪里？', roster: ['小禾', '小远'], memory: true })
  assert.equal(preXiaohe.includes('枫桥南口'), true, 'F: rollback restores South Gate')
  assert.equal(preXiaohe.includes('柳堤北口'), false, 'F: rollback clears future North Gate')
})
