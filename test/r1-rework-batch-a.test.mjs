import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createChat, rollbackTo } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { memoryOf, recallEntries } from '../server/memory.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { createStore } from '../server/store.mjs'
import { branchExperiences, turnInstruction } from '../server/turn-memory.mjs'
import { buildRealtimeContext } from '../server/voice/realtime-context.mjs'

const textOf = content => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''))
const fullRequest = request => request.messages.map(message => textOf(message.content)).join('\n')
const lastMessage = request => textOf(request.messages.at(-1).content)

async function setup(t, { cardName = '阿青', roster = null, responder }) {
  const root = await mkdtemp(path.join(tmpdir(), 'tavern-r1-a-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const store = createStore(root)
  await store.init()
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const request = JSON.parse(body)
    requests.push(request)
    const reply = responder(request)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: 'stop' }] })}\n\n`)
    res.end('data: [DONE]\n\n')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const provider = normalizeProvider({
    name: 'FakeR1A',
    api: 'openai-completions',
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: 'not-a-real-key',
    models: [{ id: 'main' }, { id: 'helper' }],
  })
  await store.saveProviders([provider])
  await store.saveSettings({
    model: `${provider.id}/main`,
    subscription: 'off',
    memory: { enabled: true, tidy: { enabled: true, every: 10, model: 'helper' }, budget: 1500 },
    media: { helperModel: `${provider.id}/helper` },
  })
  const card = normalizeCard({
    spec: 'chara_card_v2',
    data: { name: cardName, description: `${cardName}在古镇书屋工作。`, first_mes: '雨后石板路微微反光。' },
  })
  if (roster) card.media = { ...(card.media ?? {}), roster }
  await store.saveCard(card)
  const engine = createEngine(store, { proxy: null })
  const chat = await createChat(store, card.id)
  const leafId = async () => activePath(await store.getChat(chat.id)).at(-1).id
  const runTurn = async (input) => {
    const parentId = await leafId()
    const res = await engine.runTurn(chat.id, { input, parentId }, () => {})
    return { ...res, prompt: lastMessage(requests.at(-1)), full: fullRequest(requests.at(-1)) }
  }
  const realtime = async (lang = 'ja') => buildRealtimeContext(store, chat.id, await leafId(), new URLSearchParams(`dialogueLanguage=${lang}`))
  return { store, engine, chat, card, requests, leafId, runTurn, realtime }
}

test('A1: multi-actor private promise never leaks on elliptical cue or topic keyword to unknowing actor, even when book text omits actor name', async t => {
  const SECRET_PLACE = '城西钟楼二层'
  const PUBLIC_FACT = '老渡口每天五点收船'
  const ARCHIVE = `<剧情存档>\n${'这几天大家各自在镇上忙日常琐事，天气温和。'.repeat(10)}\n</剧情存档>`
  // Deliberately omit actor name '阿青' inside the promise book entry text to test provenance/experience knower resolution.
  const BOOK_NOTES = `<记忆条目>
[约定与伏笔] 钟楼会合 | 钟楼, 旧书展
约在${SECRET_PLACE}碰面。
[物品与地点] 老渡口时刻 | 老渡口, 渡船
${PUBLIC_FACT}。
</记忆条目>`
  let currentReply = '日常无事。'
  const env = await setup(t, {
    cardName: '阿青',
    roster: [{ name: '阿青' }, { name: '周明' }],
    responder: req => {
      const tail = lastMessage(req)
      if (tail.includes('【暂停扮演：剧情存档】')) return `${ARCHIVE}\n${BOOK_NOTES}`
      if (tail.includes('【暂停扮演：整理记忆】') || fullRequest(req).includes('<原文>')) return BOOK_NOTES
      return currentReply
    },
  })

  // Turn 1: private promise with 阿青 only; mention public ferry fact separately.
  currentReply = `阿青压低声音说：「周六去旧书展，就在${SECRET_PLACE}碰面吧。」另外听说${PUBLIC_FACT}。<turn_memory>${JSON.stringify([
    { people: ['阿青'], basis: '亲历', kind: '约定', state: '待办', note: `阿青约你在${SECRET_PLACE}碰面`, quote: `就在${SECRET_PLACE}碰面吧`, keys: ['钟楼', '旧书展'] },
  ])}</turn_memory>`
  await env.runTurn('阿青，周六的旧书展我们在哪儿碰面？')

  currentReply = '街头风很轻。'
  for (let i = 2; i <= 10; i++) await env.runTurn(`第${i}天路过河边。`)
  assert.equal(await env.engine.tidyMemory(env.chat.id, await env.leafId()), true)
  for (let i = 11; i <= 15; i++) await env.runTurn(`第${i}天在街上散步。`)
  await env.engine.compactChat(env.chat.id)
  const compactedTip = await env.leafId()

  // Branch 1: unknowing actor 周明 asks elliptical JA cue -> MUST NOT leak in text or voice.
  currentReply = '周明愣了一下，摇了摇头。'
  const otherCue = await env.runTurn('周明，明日の待ち合わせはどこ？')
  const otherCueVoice = await env.realtime('ja')
  assert.equal(otherCue.full.includes(SECRET_PLACE), false, 'other_cue text must not leak private promise to 周明')
  assert.equal(otherCueVoice.includes(SECRET_PLACE), false, 'other_cue realtime voice must not leak private promise to 周明')

  // Public world fact is still accessible to 周明 when explicitly mentioned.
  currentReply = '周明点头说知道渡口。'
  const publicHit = await env.runTurn('周明，老渡口几点收船？')
  assert.equal(publicHit.prompt.includes(PUBLIC_FACT), true, 'public non-promise book fact stays recallable for other actors')

  // Switch back to compacted tip -> Branch 2: unknowing actor 周明 explicitly mentions topic keyword '旧书展'
  {
    const saved = await env.store.getChat(env.chat.id)
    rollbackTo(saved, compactedTip)
    await env.store.saveChat(saved)
  }
  currentReply = '周明说没听说过。'
  const otherKeyword = await env.runTurn('周明，旧书展约在什么地方？')
  const otherKeywordVoice = await env.realtime('zh-CN')
  assert.equal(otherKeyword.full.includes(SECRET_PLACE), false, 'topic keyword from unknowing actor must not leak private promise')
  assert.equal(otherKeywordVoice.includes(SECRET_PLACE), false, 'voice reconnect after unknowing actor keyword must not leak')

  // Switch back to compacted tip -> Branch 3: unknown focus (no actor named, neutral last reply) asks elliptical cue
  {
    const saved = await env.store.getChat(env.chat.id)
    rollbackTo(saved, compactedTip)
    await env.store.saveChat(saved)
  }
  currentReply = '走廊里静悄悄的。'
  const unknownCue = await env.runTurn('明日の待ち合わせはどこ？')
  const unknownVoice = await env.realtime('ja')
  assert.equal(unknownCue.full.includes(SECRET_PLACE), false, 'unknown speaker in multi-actor story must not auto-leak private promise')
  assert.equal(unknownVoice.includes(SECRET_PLACE), false, 'voice with unknown speaker in multi-actor story must not auto-leak')

  // Switch back to compacted tip -> Branch 4: knowing actor 阿青 asks elliptical JA cue -> MUST recall in text & voice!
  {
    const saved = await env.store.getChat(env.chat.id)
    rollbackTo(saved, compactedTip)
    await env.store.saveChat(saved)
  }
  currentReply = '阿青笑了笑。'
  const knownCue = await env.runTurn('阿青，明日の待ち合わせはどこ？')
  const knownVoice = await env.realtime('ja')
  assert.equal(knownCue.full.includes(SECRET_PLACE), true, 'knowing actor 阿青 must still recall promise in text')
  assert.equal(knownVoice.includes(SECRET_PLACE), true, 'knowing actor 阿青 must still recall promise in realtime voice')
})

test('A1: single-actor card without roster still recalls promise on elliptical Japanese cue', async t => {
  const PLACE = '白桦亭西侧'
  const ARCHIVE = `<剧情存档>\n${'两人聊了好多关于烘培和天气的日常。'.repeat(16)}\n</剧情存档>`
  const BOOK_NOTES = `<记忆条目>
[约定与伏笔] 观星之约 | 观星, 望远镜
约在${PLACE}见面看流星。
</记忆条目>`
  let currentReply = '日常聊天。'
  const env = await setup(t, {
    cardName: '星野',
    roster: null,
    responder: req => {
      const tail = lastMessage(req)
      if (tail.includes('【暂停扮演：剧情存档】')) return `${ARCHIVE}\n${BOOK_NOTES}`
      if (tail.includes('【暂停扮演：整理记忆】') || fullRequest(req).includes('<原文>')) return BOOK_NOTES
      return currentReply
    },
  })

  currentReply = `星野点头：「那就${PLACE}见。」`
  await env.runTurn('明天晚上去观星吧？')
  currentReply = '今天烤了饼干。'
  for (let i = 2; i <= 11; i++) await env.runTurn(`第${i}天聊天。`)
  await env.engine.compactChat(env.chat.id)

  currentReply = '星野抬头看你。'
  const res = await env.runTurn('明日、どこで会うんだっけ？')
  const voice = await env.realtime('ja')
  assert.equal(res.prompt.includes(PLACE), true, 'single-actor elliptical cue must recall in text')
  assert.equal(voice.includes(PLACE), true, 'single-actor elliptical cue must recall in voice')
})

test('A2: cancelled or completed promise before next tidy does not resurrect in voice or recall, preserves sibling promise, and restores on rollback', async t => {
  const PLACE_A = '茶馆东门'
  const PLACE_B = '植物园温室'
  const BOOK_NOTES = `<记忆条目>
[约定与伏笔] 茶馆会合 | 茶馆, 东门
林雪约好在${PLACE_A}见面喝茶。
[约定与伏笔] 温室赏花 | 植物园, 樱花
林雪约好周日去${PLACE_B}看早樱。
</记忆条目>`
  let currentReply = '日常闲谈。'
  const env = await setup(t, {
    cardName: '林雪',
    roster: [{ name: '林雪' }],
    responder: req => {
      const tail = lastMessage(req)
      if (tail.includes('【暂停扮演：整理记忆】') || fullRequest(req).includes('<原文>')) return BOOK_NOTES
      return currentReply
    },
  })

  // Turn 1: two distinct promises on the same turn
  currentReply = `林雪说：「周六在${PLACE_A}碰头，周日再去${PLACE_B}看早樱。」<turn_memory>${JSON.stringify([
    { people: ['林雪'], basis: '亲历', kind: '约定', state: '待办', note: `林雪约好周六在${PLACE_A}喝茶`, quote: `周六在${PLACE_A}碰头`, keys: ['茶馆', '东门'] },
    { people: ['林雪'], basis: '亲历', kind: '约定', state: '待办', note: `林雪约好周日去${PLACE_B}看早樱`, quote: `周日再去${PLACE_B}看早樱`, keys: ['植物园', '樱花'] },
  ])}</turn_memory>`
  await env.runTurn('林雪，周末两件事都定下来吧。')

  currentReply = '日常散步。'
  for (let i = 2; i <= 10; i++) await env.runTurn(`第${i}天买菜。`)
  assert.equal(await env.engine.tidyMemory(env.chat.id, await env.leafId()), true)
  const turn10Tip = await env.leafId()

  // Turn 11: cancel ONLY promise A (before next tidy); promise B stays active!
  const rowsBeforeCancel = branchExperiences(activePath(await env.store.getChat(env.chat.id)))
  const promiseA = rowsBeforeCancel.find(r => r.note.includes(PLACE_A))
  assert.ok(promiseA)
  currentReply = `林雪点头：「好，周六去茶馆的安排就作罢吧。」<turn_memory>${JSON.stringify([
    { people: ['林雪'], basis: '亲历', kind: '约定', state: '取消', note: '周六茶馆之约不再前往', quote: '周六去茶馆的安排就作罢吧', keys: ['茶馆', '东门'], replaces: promiseA.id },
  ])}</turn_memory>`
  await env.runTurn('林雪，周六去茶馆的安排先不去了。')

  // Turns 12..16: long dialogue pushes Turn 1 & Turn 11 outside the 8,000-char voice window, with NO new tidy
  for (let i = 12; i <= 16; i++) {
    currentReply = `今天逛街买了新书。${'街灯照在河面上很安静。'.repeat(120)}`
    await env.runTurn(`第${i}天整理书架。${'窗外吹来一阵暖风。'.repeat(120)}`)
  }

  const voiceAfterCancel = await env.realtime('ja')
  assert.equal(voiceAfterCancel.includes(PLACE_A), false, 'cancelled promise A must not resurrect from stale pre-cancel book on voice reconnect')
  assert.equal(voiceAfterCancel.includes(PLACE_B), true, 'un-cancelled sibling promise B must remain active on voice reconnect')

  // Recall check on stale snapshot also excludes causally superseded promise A while keeping promise B
  const pathAfterCancel = activePath(await env.store.getChat(env.chat.id))
  const snap = memoryOf(pathAfterCancel)
  const recalledAfterCancel = recallEntries(snap, {
    path: pathAfterCancel,
    compactedTurns: 10,
    scanText: '茶馆 植物园',
    focusText: '明日、どこで会うんだっけ？',
    roster: ['林雪'],
    focusActors: ['林雪'],
    singleActor: true,
  })
  assert.equal(recalledAfterCancel.some(e => e.text.includes(PLACE_A)), false, 'recallEntries must suppress causally cancelled entry A')
  assert.equal(recalledAfterCancel.some(e => e.text.includes(PLACE_B)), true, 'recallEntries must keep un-cancelled entry B')

  // Rollback to Turn 10 (before cancellation): promise A MUST restore automatically!
  {
    const saved = await env.store.getChat(env.chat.id)
    rollbackTo(saved, turn10Tip)
    await env.store.saveChat(saved)
  }
  const pathAtTurn10 = activePath(await env.store.getChat(env.chat.id))
  const recalledAtTurn10 = recallEntries(memoryOf(pathAtTurn10), {
    path: pathAtTurn10,
    compactedTurns: 10,
    scanText: '茶馆',
    focusText: '茶馆',
    roster: ['林雪'],
    focusActors: ['林雪'],
    singleActor: true,
  })
  assert.equal(recalledAtTurn10.some(e => e.text.includes(PLACE_A)), true, 'rollback before cancellation restores promise A')
  const instAtTurn10 = turnInstruction({ path: pathAtTurn10, input: '林雪，茶馆见？', roster: ['林雪'], memory: true })
  assert.equal(instAtTurn10.includes(PLACE_A), true, 'turnInstruction restores promise A on rollback')

  // Also verify non-cancel terminal state ('完成') without literal word '取消' suppresses stale book entry
  currentReply = `林雪笑道：「茶馆那顿早茶真舒服。」<turn_memory>${JSON.stringify([
    { people: ['林雪'], basis: '亲历', kind: '约定', state: '完成', note: '两人已经去过茶馆东门喝完早茶', quote: '茶馆那顿早茶真舒服', keys: ['茶馆', '东门'], replaces: promiseA.id },
  ])}</turn_memory>`
  await env.runTurn('林雪，刚才茶馆喝完茶真开心。')
  for (let i = 12; i <= 16; i++) {
    currentReply = `晚间散步。${'湖水泛起微微波光。'.repeat(120)}`
    await env.runTurn(`第${i}天闲聊。${'微风掠过树梢。'.repeat(120)}`)
  }
  const voiceAfterDone = await env.realtime('ja')
  assert.equal(voiceAfterDone.includes(PLACE_A), false, 'completed promise without literal 取消 must not resurrect as pending')
  assert.equal(voiceAfterDone.includes(PLACE_B), true, 'sibling pending promise B stays active after A completes')
})

test('A2: single cancelled promise before next tidy never resurrects through selectReconnectPromises on voice reconnect', async t => {
  const PLACE = '旧船坞南岸'
  const BOOK_NOTES = `<记忆条目>
[约定与伏笔] 船坞之约 | 船坞, 南岸
林雪约好周六在${PLACE}见。
</记忆条目>`
  let currentReply = '日常对话。'
  const env = await setup(t, {
    cardName: '林雪',
    roster: [{ name: '林雪' }],
    responder: req => {
      const tail = lastMessage(req)
      if (tail.includes('【暂停扮演：整理记忆】') || fullRequest(req).includes('<原文>')) return BOOK_NOTES
      return currentReply
    },
  })
  currentReply = `林雪说：「周六就在${PLACE}碰面。」<turn_memory>${JSON.stringify([
    { people: ['林雪'], basis: '亲历', kind: '约定', state: '待办', note: `林雪约你在${PLACE}碰面`, quote: `周六就在${PLACE}碰面`, keys: ['船坞', '南岸'] },
  ])}</turn_memory>`
  await env.runTurn('林雪，周六去哪儿见面？')
  currentReply = '日常聊起天气。'
  for (let i = 2; i <= 10; i++) await env.runTurn(`第${i}天闲聊。`)
  assert.equal(await env.engine.tidyMemory(env.chat.id, await env.leafId()), true)
  const first = branchExperiences(activePath(await env.store.getChat(env.chat.id)))[0]
  currentReply = `林雪应声：「好，周六的船坞行程先不去了。」<turn_memory>${JSON.stringify([
    { people: ['林雪'], basis: '亲历', kind: '约定', state: '取消', note: '周六船坞行程已作罢', quote: '周六的船坞行程先不去了', keys: ['船坞', '南岸'], replaces: first.id },
  ])}</turn_memory>`
  await env.runTurn('林雪，周六的船坞行程先不去了。')
  for (let i = 12; i <= 16; i++) {
    currentReply = `今天在城里逛街。${'秋风吹过梧桐树叶沙沙作响。'.repeat(120)}`
    await env.runTurn(`第${i}天日常。${'街角茶铺飘来淡淡桂花香。'.repeat(120)}`)
  }
  const voice = await env.realtime('ja')
  assert.equal(voice.includes(PLACE), false, 'single cancelled promise must not resurrect via selectReconnectPromises')
})
