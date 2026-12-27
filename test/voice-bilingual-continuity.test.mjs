// Stage 3 regression tests: cross-mode memory continuity (text <-> cascade <-> native realtime),
// long-turn and 13+ turn reconnects, partial-playback barge-in isolation, bilingual CN/JA recall,
// and knower/cancellation/ambiguity boundaries.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createChat, memoryView, rollbackTo, selectNode } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { recallEntries, snapshotOf } from '../server/memory.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { createStore } from '../server/store.mjs'
import { turnInstruction } from '../server/turn-memory.mjs'
import { buildRealtimeContext, realtimeBranchScope } from '../server/voice/realtime-context.mjs'
import { bindRealtimeBranch, createRealtimeTurns } from '../server/voice/realtime-turns.mjs'
import { createSceneChannel } from '../server/voice/scene-channel.mjs'

const PLACE_A = '枫桥南口'
const PLACE_B = '河畔咖啡馆'
const UNHEARD_SECRET = '灯塔暗门'
const SUMMARY = `<剧情存档>\n${'两人这几天聊了不少日常和天气，各自忙完手头的事情。'.repeat(10)}\n</剧情存档>`

const textOf = content => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''))
const lastText = req => textOf(req.messages.at(-1).content)
const allText = req => [req.system ?? '', ...req.messages.map(m => textOf(m.content))].join('\n')

async function setup(t, { roster = null, extraAnswer = null } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'tavern-s3-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const requests = []
  let replyText = '今天的天气不错。'
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const obj = JSON.parse(body)
    requests.push(obj)
    const tail = lastText(obj)
    const full = allText(obj)
    let out = extraAnswer ? extraAnswer(obj, { tail, full }) : null
    if (out == null) {
      if (tail.includes('【暂停扮演：剧情存档】')) {
        out = `${SUMMARY}\n<记忆条目>\n[约定与伏笔] 旧书店会合 | 旧书店, 古本屋\n周六约在${PLACE_A}相见。\n</记忆条目>`
      } else if (tail.includes('【暂停扮演：整理记忆】') || full.includes('<原文>')) {
        out = full.includes(PLACE_A)
          ? `<记忆条目>\n[约定与伏笔] 旧书店会合 | 旧书店, 古本屋\n周六约在${PLACE_A}相见。\n</记忆条目>`
          : '<记忆条目>\n[事件] 日常闲谈 | 蔬菜\n讨论了日常做饭。\n</记忆条目>'
      } else {
        out = replyText
      }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: out }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`)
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
    models: [{ id: 'default' }, { id: 'helper' }],
  })
  await store.saveProviders([provider])
  await store.saveSettings({
    model: `${provider.id}/default`,
    subscription: 'off',
    memory: { enabled: true, tidy: { enabled: true, every: 10, model: 'helper' }, budget: 1500 },
    media: { helperModel: `${provider.id}/helper` },
  })
  const card = normalizeCard({
    spec: 'chara_card_v2',
    data: { name: '小禾', description: '小禾喜欢散步。', first_mes: '傍晚河边很安静。' },
  })
  if (roster) card.media = { ...(card.media ?? {}), roster }
  await store.saveCard(card)
  const engine = createEngine(store, { proxy: null })
  const start = async () => (await createChat(store, card.id)).id
  const leaf = async id => activePath(await store.getChat(id)).at(-1).id
  const step = async (id, input, answer = '今天的菜很新鲜。', voiceTurn = false) => {
    replyText = answer
    const { nodeId } = await engine.runTurn(id, { input, parentId: await leaf(id), voiceTurn }, () => {})
    const req = requests.at(-1)
    return { nodeId, prompt: lastText(req), full: allText(req) }
  }
  const rt = async (id, query = 'dialogueLanguage=ja') =>
    buildRealtimeContext(store, id, await leaf(id), new URLSearchParams(query))
  return { store, engine, requests, start, leaf, step, rt }
}

test('S3 pre-compaction realtime reconnect retains Turn 1 promise across turns 12, 13, 15 and early long-message overflow', async t => {
  const { engine, start, leaf, step, rt } = await setup(t)
  const ev = { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: `小禾约你在${PLACE_A}会合。`, quote: `周六在${PLACE_A}见`, keys: ['旧书店', '古本屋'] }

  // Short-sentence path: turns 1..15 (uncompacted).
  const id = await start()
  await step(id, '小禾，周六要去旧书店吗？', `小禾说：「好，周六在${PLACE_A}见。」<turn_memory>${JSON.stringify([ev])}</turn_memory>`)
  for (let i = 2; i <= 15; i++) {
    const { nodeId } = await step(id, `今天蔬菜第${i}种做法？`)
    await engine.tidyMemory(id, nodeId)
    if ([12, 13, 15].includes(i)) {
      const ctx = await rt(id)
      assert.equal(ctx.includes(PLACE_A), true, `turn ${i} realtime reconnect retains ${PLACE_A}`)
      assert.match(ctx, /不要.*复述|自然涉及/, `turn ${i} instructs not to unsolicitedly recite`)
    }
  }

  // Long-message path: overflows the 8000-char verbatim window well before turn 12 (by turn 6, no tidy/compaction).
  const longId = await start()
  await step(longId, '小禾，周六要去旧书店吗？', `小禾说：「好，周六在${PLACE_A}见。」<turn_memory>${JSON.stringify([ev])}</turn_memory>`)
  const longChunk = '河岸边微风拂过，树影摇曳，行人来来往往聊着日常琐事。'.repeat(40) // ~1000 chars each
  for (let i = 2; i <= 6; i++) {
    await step(longId, `第${i}段长聊：${longChunk}`, `回复第${i}段：${longChunk}`)
  }
  const longCtx = await rt(longId)
  assert.equal(longCtx.includes(PLACE_A), true, 'early character-budget overflow still retains ongoing promise on reconnect')
})

test('S3 cross-mode round-trip (text -> cascade -> native realtime -> tidy -> reconnect -> text) with barge-in, unplayed, duplicate & late callback', async t => {
  const { store, engine, start, leaf, step, rt } = await setup(t)
  const id = await start()

  // Turn 1 via native realtime voice establishes PLACE_A, plus one unplayed turn and one partial-barge-in turn.
  const tidyCalls = []
  const branch = await bindRealtimeBranch({
    store,
    chatId: id,
    node: await leaf(id),
    tip: await leaf(id),
    session: 's3-rt-1',
    model: 'local-rt',
    notify: () => {},
    scopeOf: realtimeBranchScope,
    onSaved: async (chatId, nodeId) => {
      tidyCalls.push(nodeId)
      await engine.tidyMemory(chatId, nodeId)
    },
  })
  const turns = createRealtimeTurns({ save: branch.save, onError: err => { throw err } })

  // 1) Unplayed turn: must NOT persist.
  turns.incoming({ type: 'input_audio_buffer.speech_started', item_id: 'u-unplayed' })
  turns.incoming({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u-unplayed', transcript: '顺便提一下密室。' })
  turns.incoming({ type: 'response.created', response: { id: 'r-unplayed' } })
  turns.incoming({ type: 'response.output_audio_transcript.done', response_id: 'r-unplayed', transcript: `秘密在${UNHEARD_SECRET}。` })
  turns.incoming({ type: 'response.done', response: { id: 'r-unplayed', status: 'completed' } })
  turns.playback({ type: 'tavern.unplayed', responseId: 'r-unplayed' })
  await turns.finish()
  assert.equal(activePath(await store.getChat(id)).length, 1, 'unplayed turn discarded')

  // 2) Heard turn establishing PLACE_A via native realtime voice.
  turns.incoming({ type: 'input_audio_buffer.speech_started', item_id: 'u-heard' })
  turns.incoming({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u-heard', transcript: '小禾，周六去旧书店在哪里见？' })
  turns.incoming({ type: 'response.created', response: { id: 'r-heard' } })
  turns.incoming({ type: 'response.output_audio_transcript.done', response_id: 'r-heard', transcript: `周六去旧书店的话，在${PLACE_A}见吧。` })
  turns.incoming({ type: 'response.done', response: { id: 'r-heard', status: 'completed' } })
  turns.playback({ type: 'tavern.played', responseId: 'r-heard' })
  // Duplicate playback event must be ignored cleanly.
  turns.playback({ type: 'tavern.played', responseId: 'r-heard' })
  await turns.finish()

  // 3) Barge-in interrupted turn: only first half was played/shown; unheard second half contains UNHEARD_SECRET.
  turns.incoming({ type: 'input_audio_buffer.speech_started', item_id: 'u-partial' })
  turns.incoming({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u-partial', transcript: '那晚饭吃什么？' })
  turns.incoming({ type: 'response.created', response: { id: 'r-partial' } })
  turns.incoming({ type: 'response.output_audio_transcript.done', response_id: 'r-partial', transcript: `晚饭去吃拉面吧。对了，其实钥匙藏在${UNHEARD_SECRET}。` })
  turns.incoming({ type: 'response.done', response: { id: 'r-partial', status: 'completed' } })
  turns.playback({
    type: 'tavern.played',
    responseId: 'r-partial',
    heardText: '晚饭去吃拉面吧。',
    displayedText: '晚饭去吃拉面吧。',
  })
  await turns.finish()

  const partialNode = activePath(await store.getChat(id)).at(-1)
  assert.equal(partialNode.text.includes('拉面'), true, 'heard first half persisted')
  assert.equal(partialNode.text.includes(UNHEARD_SECRET), false, 'unheard second half excluded from story')
  assert.equal(partialNode.voiceDelivery?.truncated, true, 'delivery metadata separates generated vs heard')
  assert.ok(partialNode.voiceDelivery.generatedChars > partialNode.voiceDelivery.heardChars)

  // 4) Cascade voice turn (voiceTurn: true) + more text turns past 13 turns, triggering tidy at turn 10.
  await step(id, '好的，拉面不错。', '那就这么定了。', true)
  // Late native callback from stale voice session after text advanced must be rejected.
  let lateRejected = false
  try {
    await branch.save({ id: 'u-late', input: '迟到', output: '旧连接' })
  } catch (err) {
    if (err.branchChanged) lateRejected = true
    else throw err
  }
  assert.equal(lateRejected, true, 'late voice callback rejected after cascade/text turn')

  for (let i = 4; i <= 15; i++) {
    const { nodeId } = await step(id, `第${i}轮闲聊蔬菜`)
    await engine.tidyMemory(id, nodeId)
  }

  // Native voice Turn 1 promise left the 24-node window, yet tidy captured it: reconnect & text must still have PLACE_A and never UNHEARD_SECRET!
  const reconnectCtx = await rt(id)
  assert.equal(reconnectCtx.includes(PLACE_A), true, 'native-voice-originated promise survives turn 15 reconnect via tidy book')
  assert.equal(reconnectCtx.includes(UNHEARD_SECRET), false, 'unheard/unplayed secret never enters reconnect context')

  // Verify all 3 narration modes still configure cleanly.
  const scene = createSceneChannel({ initialMode: 'smart', instructions: reconnectCtx, sendUpstream: () => {}, notify: () => {} })
  assert.equal(scene.sessionFields().tools.length, 1, 'smart mode exposes scene cue tool')
  scene.configure('dialogue')
  assert.equal(scene.sessionFields().tools.length, 0, 'dialogue mode removes cue tool')
  scene.configure('legacy')
  assert.equal(scene.sessionFields().instructions, reconnectCtx, 'legacy mode keeps raw instructions')
})

test('S3 bilingual CN/JA recall, elliptical question, wrong actor isolation, cancellation, and multi-place ambiguity', async t => {
  const { store, engine, start, leaf, step, rt } = await setup(t, {
    roster: [{ name: '小禾' }, { name: '小远' }],
  })

  // 1) Multi-actor isolation + cancelled vs two unresolved promises in turnInstruction & realtime reconnect.
  const id = await start()
  const evXiaohe1 = { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: `小禾约你在${PLACE_A}会合。`, quote: `周六在${PLACE_A}见`, keys: ['旧书店', '古本屋'] }
  const evXiaohe2 = { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: `小禾还提过周日去${PLACE_B}。`, quote: `周日去${PLACE_B}`, keys: ['咖啡馆', '喫茶店'] }
  const evXiaoyuan = { people: ['小远'], basis: '亲历', kind: '约定', state: '待办', note: '小远约你在车站西口碰头。', quote: '车站西口碰头', keys: ['车站'] }

  await step(id, '小禾，周六去旧书店吗？', `小禾说：「周六在${PLACE_A}见。」<turn_memory>${JSON.stringify([evXiaohe1])}</turn_memory>`)
  await step(id, '小禾，周日呢？', `小禾说：「周日去${PLACE_B}也可以。」<turn_memory>${JSON.stringify([evXiaohe2])}</turn_memory>`)
  await step(id, '小远，你也一起吗？', `小远说：「我明天在车站西口碰头。」<turn_memory>${JSON.stringify([evXiaoyuan])}</turn_memory>`)

  // Elliptical JA question addressed to 小禾: sees both of 小禾's unresolved promises (can clarify!), NEVER 小远's!
  const path = activePath(await store.getChat(id))
  const instXiaohe = turnInstruction({ path, input: '小禾、明日、どこで会うんだっけ？', roster: ['小禾', '小远'], memory: true })
  assert.equal(instXiaohe.includes(PLACE_A), true, 'elliptical JA recalls 小禾 promise A')
  assert.equal(instXiaohe.includes(PLACE_B), true, 'elliptical JA recalls 小禾 promise B for clarification')
  assert.equal(instXiaohe.includes('车站西口'), false, '小禾 never sees 小远 private promise')

  // Wrong actor (小远): NEVER sees 小禾's PLACE_A or PLACE_B!
  const instXiaoyuan = turnInstruction({ path, input: '小远、古本屋の待ち合わせはどこ？', roster: ['小禾', '小远'], memory: true })
  assert.equal(instXiaoyuan.includes(PLACE_A), false, 'wrong actor 小远 never sees 小禾 promise A')
  assert.equal(instXiaoyuan.includes(PLACE_B), false, 'wrong actor 小远 never sees 小禾 promise B')

  // Push past 24 nodes with generic neutral chat naming NEITHER actor: ambiguous multi-actor reconnect must NOT leak private promises!
  for (let i = 4; i <= 16; i++) await step(id, `第${i}轮天气晴朗。`, '微风吹过街道。')
  const ambiguousCtx = await rt(id)
  assert.equal(ambiguousCtx.includes(PLACE_A), false, 'ambiguous multi-actor reconnect does not leak 小禾 private promise')
  assert.equal(ambiguousCtx.includes('车站西口'), false, 'ambiguous multi-actor reconnect does not leak 小远 private promise')

  // Once 小远 speaks in recent turn: realtime reconnect sees ONLY 小远's promise, NOT 小禾's!
  await step(id, '小远，明天几点出发？', '小远挠了挠头：「嗯，我想想。」')
  const xiaoyuanCtx = await rt(id)
  assert.equal(xiaoyuanCtx.includes('车站西口'), true, '小远 focused reconnect recalls 小远 pending promise')
  assert.equal(xiaoyuanCtx.includes(PLACE_A), false, '小远 focused reconnect does not leak 小禾 promise')

  // Cancelled promise via replaces: once 小禾 cancels PLACE_A, reconnect to 小禾 carries PLACE_B and NOT active PLACE_A.
  const xiaoheExpId = memoryView(await store.getChat(id)).experiences.find(e => e.note.includes(PLACE_A)).id
  const evCancel = { people: ['小禾'], basis: '亲历', kind: '约定', state: '取消', note: '周六旧书店之约取消。', quote: '周六旧书店取消吧', keys: ['旧书店'], replaces: xiaoheExpId }
  await step(id, '小禾，周六旧书店取消吧。', `小禾说：「好，周六旧书店取消吧。」<turn_memory>${JSON.stringify([evCancel])}</turn_memory>`)
  for (let i = 1; i <= 13; i++) await step(id, `小禾，散步第${i}次。`, '小禾安静地走着。')
  const xiaoheAfterCancelCtx = await rt(id)
  assert.equal(xiaoheAfterCancelCtx.includes(PLACE_A), false, 'cancelled promise is not injected as active pending on reconnect')
  assert.equal(xiaoheAfterCancelCtx.includes(PLACE_B), true, 'remaining active promise still present')

  // 2) Post-compaction memory book: CN keyword, JA alias, elliptical JA question, and casual dinner chat (zero false trigger).
  const book = snapshotOf([
    { id: 'p1', kind: 'promise', title: '旧书店会合', keys: ['旧书店', '古本屋'], text: `周六约在${PLACE_A}相见。`, from: 1, to: 1 },
    { id: 'e1', kind: 'event', title: '晚霞散步', keys: ['晚霞'], text: '傍晚在河边看晚霞。', from: 2, to: 2 },
  ], { turns: 5, by: 'compaction' })
  assert.equal(recallEntries(book, { compactedTurns: 5, scanText: '旧书店在哪', focusText: '旧书店在哪' }).some(e => e.id === 'p1'), true, 'CN keyword recalls')
  assert.equal(recallEntries(book, { compactedTurns: 5, scanText: '古本屋はどこ', focusText: '古本屋はどこ' }).some(e => e.id === 'p1'), true, 'JA alias recalls')
  assert.equal(recallEntries(book, { compactedTurns: 5, scanText: '明日、どこで会うんだっけ？', focusText: '明日、どこで会うんだっけ？' }).some(e => e.id === 'p1'), true, 'elliptical JA meeting question recalls active promise')
  assert.equal(recallEntries(book, { compactedTurns: 5, scanText: '今晚吃什么拉面？', focusText: '今晚吃什么拉面？' }).length, 0, 'unrelated dinner chat does not trigger old promise')
})
