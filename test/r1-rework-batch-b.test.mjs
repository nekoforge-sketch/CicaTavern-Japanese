import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createChat, hideRound, memoryView, rollbackTo, saveMemory } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { isEntryVisible, pathVisibility } from '../server/memory.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { createStore } from '../server/store.mjs'
import { branchExperiences, turnInstruction } from '../server/turn-memory.mjs'
import { buildRealtimeContext } from '../server/voice/realtime-context.mjs'

const textOf = content => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''))
const fullRequest = request => request.messages.map(message => textOf(message.content)).join('\n')
const lastMessage = request => textOf(request.messages.at(-1).content)

async function setup(t, { cardName = '小禾', responder }) {
  const root = await mkdtemp(path.join(tmpdir(), 'tavern-r1-b-'))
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
    name: 'FakeR1B',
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
    data: { name: cardName, description: `${cardName}喜欢逛旧书铺。`, first_mes: '河岸边微风吹过。' },
  })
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

test('B1: split-turn 2-char and alphanumeric short answers are attributed via sole-origin, hide cleanly, unhide cleanly, and ignore unrelated filler turns', async t => {
  for (const shortPlace of ['北门', 'B2']) {
    const ARCHIVE = `<剧情存档>\n${'两人这几天聊了买菜、天气和附近巷子里的日常。'.repeat(10)}\n</剧情存档>`
    const NOTES = `<记忆条目>
[约定与伏笔] 书市会合 | 书市, 旧书
约好晚上在${shortPlace}相见。
</记忆条目>`
    let currentReply = '今天买了青菜。'
    const env = await setup(t, {
      responder: req => {
        const tail = lastMessage(req)
        const all = fullRequest(req)
        if (tail.includes('【暂停扮演：剧情存档】')) {
          const book = all.includes(shortPlace) ? NOTES : '<记忆条目>\n[事件] 买菜 | 青菜\n聊了买菜。\n</记忆条目>'
          return `${ARCHIVE}\n${book}`
        }
        if (tail.includes('【暂停扮演：整理记忆】') || all.includes('<原文>')) return NOTES
        return currentReply
      },
    })

    currentReply = '好啊。'
    const turn1 = await env.runTurn('小禾，周末去逛旧书市吧。')
    currentReply = `${shortPlace}吧。`
    const turn2 = await env.runTurn('那在哪儿集合？')
    currentReply = '今晚风挺大。'
    await env.runTurn('今天晚上风挺大。') // Turn 3 mentions '晚上' — unrelated filler must NOT become a source!
    const turn3Id = await env.leafId()
    currentReply = '买完菜回家了。'
    for (let i = 4; i <= 10; i++) await env.runTurn(`第${i}天买菜做饭。`)

    assert.equal(await env.engine.tidyMemory(env.chat.id, await env.leafId()), true)
    const entry = memoryView(await env.store.getChat(env.chat.id)).entries[0]
    assert.equal(entry.sources?.includes(turn1.nodeId), true, `${shortPlace}: topic Turn 1 in sources`)
    assert.equal(entry.sources?.includes(turn2.nodeId), true, `${shortPlace}: short answer Turn 2 in sources`)
    assert.equal(entry.sources?.includes(turn3Id), false, `${shortPlace}: unrelated filler Turn 3 mentioning 晚上 must not be attributed`)

    // Hide Turn 2 -> immediately invisible before compaction, during compaction, in text after compaction, and in realtime voice
    {
      const saved = await env.store.getChat(env.chat.id)
      hideRound(saved, turn2.nodeId, true)
      await env.store.saveChat(saved)
    }
    const beforeCompact = await env.runTurn('书市的事还记得吗？')
    assert.equal(beforeCompact.full.includes(shortPlace), false, `${shortPlace}: hidden Turn 2 absent before compaction`)

    // Verify legacy save without `sources` field also catches sole-origin hidden Turn 2, and unhiding before compaction restores it
    const legacyEntry = { ...entry }
    delete legacyEntry.sources
    legacyEntry.from = 1
    legacyEntry.to = 2
    const hiddenPath = activePath(await env.store.getChat(env.chat.id))
    assert.equal(isEntryVisible(legacyEntry, pathVisibility(hiddenPath)), false, `${shortPlace}: legacy entry without sources suspends when sole-origin Turn 2 hidden`)
    {
      const saved = await env.store.getChat(env.chat.id)
      hideRound(saved, turn2.nodeId, false)
      await env.store.saveChat(saved)
    }
    const restoredPath = activePath(await env.store.getChat(env.chat.id))
    assert.equal(isEntryVisible(legacyEntry, pathVisibility(restoredPath)), true, `${shortPlace}: legacy entry restores after unhide`)
    assert.equal(isEntryVisible(entry, pathVisibility(restoredPath)), true, `${shortPlace}: sourced entry restores after unhide`)

    // Re-hide Turn 2 -> remains absent through compaction, voice reconnect, and post-compaction text
    {
      const saved = await env.store.getChat(env.chat.id)
      hideRound(saved, turn2.nodeId, true)
      await env.store.saveChat(saved)
    }
    const reqBeforeCompact = env.requests.length
    await env.engine.compactChat(env.chat.id)
    const sentToCompact = env.requests.slice(reqBeforeCompact).some(r => fullRequest(r).includes(shortPlace))
    assert.equal(sentToCompact, false, `${shortPlace}: hidden short-answer entry must not leak into compaction`)
    const voiceHidden = await env.realtime('ja')
    const textHidden = await env.runTurn('书市在哪儿碰头？')
    assert.equal(voiceHidden.includes(shortPlace), false, `${shortPlace}: hidden short-answer entry absent from voice`)
    assert.equal(textHidden.full.includes(shortPlace), false, `${shortPlace}: hidden short-answer entry absent from text after compaction`)
  }
})

test('B2: manual edit of memory book overrides stale dual-channel experience in text, direct turnInstruction, and realtime voice while protecting sibling promise and rollback', async t => {
  const OLD_PLACE = '旧渡口西岸'
  const NEW_PLACE = '石拱桥北侧'
  const SIBLING_PLACE = '山顶气象站'
  const ARCHIVE = `<剧情存档>\n${'这些天两人在街区里慢慢逛着，聊了不少书店和茶馆的日常话题。'.repeat(10)}\n</剧情存档>`
  const NOTES = `<记忆条目>
[约定与伏笔] 书店会合 | 旧书店, 书铺
约在${OLD_PLACE}相见。
[约定与伏笔] 气象站之行 | 气象站, 观云
周日去${SIBLING_PLACE}看云海。
</记忆条目>`
  let currentReply = '今天天气挺舒服。'
  const env = await setup(t, {
    responder: req => {
      const tail = lastMessage(req)
      if (tail.includes('【暂停扮演：剧情存档】')) return `${ARCHIVE}\n${NOTES}`
      if (tail.includes('【暂停扮演：整理记忆】') || fullRequest(req).includes('<原文>')) return NOTES
      return currentReply
    },
  })

  // Turn 1: TWO distinct promises recorded in <turn_memory>
  currentReply = `小禾点头说：「周六在${OLD_PLACE}碰头去旧书店，周日再去${SIBLING_PLACE}看云海。」<turn_memory>${JSON.stringify([
    { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: `小禾约你在${OLD_PLACE}会合去旧书店`, quote: `周六在${OLD_PLACE}碰头去旧书店`, keys: ['旧书店', '书铺'] },
    { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: `小禾约你周日去${SIBLING_PLACE}看云海`, quote: `周日再去${SIBLING_PLACE}看云海`, keys: ['气象站', '观云'] },
  ])}</turn_memory>`
  await env.runTurn('小禾，周末两个安排定下来吧。')

  currentReply = '日常聊了晚饭。'
  for (let i = 2; i <= 15; i++) await env.runTurn(`第${i}天聊起家常菜。`)
  await env.engine.compactChat(env.chat.id)
  const firstRecall = await env.runTurn('小禾，记得旧书店吗？')
  assert.equal(firstRecall.full.includes(OLD_PLACE), true, 'before manual edit, old place is recalled')

  // Player manually edits ONLY the bookstore entry in memory book (OLD_PLACE -> NEW_PLACE)
  {
    const saved = await env.store.getChat(env.chat.id)
    const entries = memoryView(saved).entries
    saveMemory(saved, entries.map(e => (e.title === '书店会合' ? { ...e, edited: true, text: e.text.replace(OLD_PLACE, NEW_PLACE) } : e)))
    await env.store.saveChat(saved)
  }

  // Next text turn: ZERO old place anywhere in full request; NEW_PLACE present; sibling untouched!
  const afterEdit = await env.runTurn('小禾，旧书店的地点再确认一下。')
  assert.equal(afterEdit.prompt.includes(OLD_PLACE), false, 'current prompt must not contain stale OLD_PLACE from experience')
  assert.equal(afterEdit.full.includes(OLD_PLACE), false, 'full outgoing request must not contain stale OLD_PLACE')
  assert.equal(afterEdit.prompt.includes(NEW_PLACE), true, 'current prompt must contain manually edited NEW_PLACE')

  // Direct turnInstruction also honors manual book edit and keeps sibling promise intact
  const directInst = turnInstruction({ path: activePath(await env.store.getChat(env.chat.id)), input: '小禾，周末安排呢？', roster: ['小禾'], memory: true })
  assert.equal(directInst.includes(OLD_PLACE), false, 'direct turnInstruction must not emit stale OLD_PLACE')
  assert.equal(directInst.includes(NEW_PLACE), true, 'direct turnInstruction must reflect edited NEW_PLACE')
  assert.equal(directInst.includes(SIBLING_PLACE), true, 'sibling unrelated promise on same turn must remain intact')

  // Realtime voice reconnect: ZERO OLD_PLACE, HAS NEW_PLACE, HAS SIBLING_PLACE
  const voiceAfterEdit = await env.realtime('ja')
  assert.equal(voiceAfterEdit.includes(OLD_PLACE), false, 'realtime voice must not contain stale OLD_PLACE')
  assert.equal(voiceAfterEdit.includes(NEW_PLACE), true, 'realtime voice must contain edited NEW_PLACE')
  assert.equal(voiceAfterEdit.includes(SIBLING_PLACE), true, 'realtime voice must keep untouched sibling promise')

  // Later in-story organic plot revision replaces Turn 1's experience and wins over Turn 1's earlier book edit
  const preRevisionTip = await env.leafId()
  const bookExp = branchExperiences(activePath(await env.store.getChat(env.chat.id))).find(r => r.keys.includes('旧书店'))
  const PLOT_PLACE = '银杏茶寮'
  currentReply = `小禾临时改口：「下雨了，改去${PLOT_PLACE}汇合吧。」<turn_memory>${JSON.stringify([
    { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: `小禾改约在${PLOT_PLACE}汇合`, quote: `改去${PLOT_PLACE}汇合吧`, keys: ['旧书店', '书铺'], replaces: bookExp.id },
  ])}</turn_memory>`
  await env.runTurn('小禾，外面下大雨了，换个地方吧。')
  const instAfterPlot = turnInstruction({ path: activePath(await env.store.getChat(env.chat.id)), input: '小禾，旧书店改哪儿了？', roster: ['小禾'], memory: true })
  assert.equal(instAfterPlot.includes(PLOT_PLACE), true, 'newer in-story plot revision takes precedence over older Turn 1 edit')
  assert.equal(instAfterPlot.includes(OLD_PLACE), false, 'superseded OLD_PLACE stays absent')

  // Rollback before plot revision restores the manual edit cleanly
  {
    const saved = await env.store.getChat(env.chat.id)
    rollbackTo(saved, preRevisionTip)
    await env.store.saveChat(saved)
  }
  const instRolledBack = turnInstruction({ path: activePath(await env.store.getChat(env.chat.id)), input: '小禾，旧书店呢？', roster: ['小禾'], memory: true })
  assert.equal(instRolledBack.includes(NEW_PLACE), true, 'rollback restores edited NEW_PLACE')
  assert.equal(instRolledBack.includes(PLOT_PLACE), false, 'rollback removes rolled-back plot place')
})

test('B3: clearing per-chat replyPace removes old short pace on regenerate while preserving replyLength/softLength fallback', async t => {
  const shortPace = { mode: 'short', scene: 'auto', length: 150 }
  const smartPace = { mode: 'smart', scene: 'everyday', length: 150 }
  const env = await setup(t, { responder: () => '小禾点点头。' })

  // Start with per-chat short pace and empty global defaultReplyPace
  {
    const saved = await env.store.getChat(env.chat.id)
    saved.replyPace = shortPace
    await env.store.saveChat(saved)
  }
  const first = await env.runTurn('小禾，今天不想出门。')
  assert.equal(first.prompt.includes('用一到三句正文回应'), true, 'initial turn uses short pace')

  // Clear per-chat override -> regenerate MUST drop old short pace and <回复要求> completely
  const userNode = activePath(await env.store.getChat(env.chat.id)).at(-2)
  {
    const saved = await env.store.getChat(env.chat.id)
    delete saved.replyPace
    await env.store.saveChat(saved)
  }
  await env.engine.runTurn(env.chat.id, { userNodeId: userNode.id }, () => {})
  const regenNoOverride = lastMessage(env.requests.at(-1))
  assert.equal(regenNoOverride.includes('用一到三句正文回应'), false, 'regenerated prompt without override must drop old short pace')
  assert.equal(regenNoOverride.includes('<回复要求>'), false, 'empty default leaves no stale <回复要求> block')

  // With settings.replyLength = 350 and no replyPace -> regenerate must switch to replyLength rule
  await env.store.saveSettings({ ...await env.store.getSettings(), replyLength: 350 })
  await env.engine.runTurn(env.chat.id, { userNodeId: userNode.id }, () => {})
  const regenLength = lastMessage(env.requests.at(-1))
  assert.equal(regenLength.includes('约 350 字'), true, 'regenerate falls back to settings.replyLength when replyPace cleared')
  assert.equal(regenLength.includes('用一到三句正文回应'), false, 'short pace stays absent')

  // With global defaultReplyPace = smart -> regenerate picks up global smart pace
  await env.store.saveSettings({ ...await env.store.getSettings(), replyLength: 0, defaultReplyPace: smartPace })
  await env.engine.runTurn(env.chat.id, { userNodeId: userNode.id }, () => {})
  const regenGlobalSmart = lastMessage(env.requests.at(-1))
  assert.equal(regenGlobalSmart.includes('让人物接住玩家的话题'), true, 'regenerate picks up global smart pace')
  assert.equal(regenGlobalSmart.includes('用一到三句正文回应'), false, 'short pace absent under global smart')
})
