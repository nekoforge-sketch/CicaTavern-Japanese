// Stage 2 regression tests: memory book edits, cancellations, reversions, regenerations,
// and branch-local plot revisions must supersede stale <往事> blocks and recall IDs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createChat, memoryView, rollbackTo, saveMemory, selectNode } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { createStore } from '../server/store.mjs'

const OLD_PLACE = '枫桥南口'
const NEW_PLACE = '柳堤北口'
const CANCEL_NOTE = '原定旧书店会合已取消，不再前往。'
const SUMMARY = `<剧情存档>\n${'两人聊了许多日常，天气晴朗，顺便谈起做饭和散步。'.repeat(12)}\n</剧情存档>`
const OLD_NOTES = `<记忆条目>
[约定与伏笔] 旧书店会合 | 旧书店, 书铺
约在${OLD_PLACE}相见。
[事件] 闲谈 | 蔬菜
讨论了蔬菜做法。
</记忆条目>`
const NEW_NOTES = `<记忆条目>
[约定与伏笔] 旧书店会合 | 旧书店, 书铺
改约在${NEW_PLACE}相见。
</记忆条目>`

const textOf = content => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''))
const lastText = req => textOf(req.messages.at(-1).content)
const allText = req => [req.system ?? '', ...req.messages.map(m => textOf(m.content))].join('\n')
const historyText = req => req.messages.slice(0, -1).map(m => textOf(m.content)).join('\n')

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'tavern-mem-rev-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const requests = []
  let replyText = '今天的菜很新鲜。'
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const obj = JSON.parse(body)
    requests.push(obj)
    const tail = lastText(obj)
    const full = allText(obj)
    let out = replyText
    if (tail.includes('【暂停扮演：剧情存档】')) {
      out = `${SUMMARY}\n${full.includes(NEW_PLACE) ? NEW_NOTES : OLD_NOTES}`
    } else if (tail.includes('【暂停扮演：整理记忆】') || full.includes('<原文>')) {
      out = full.includes(NEW_PLACE) ? NEW_NOTES : OLD_NOTES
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
    memory: { enabled: true, tidy: { enabled: true, every: 5, model: 'helper' }, budget: 1500 },
    media: { helperModel: `${provider.id}/helper` },
  })
  const card = normalizeCard({
    spec: 'chara_card_v2',
    data: { name: '小禾', description: '小禾喜欢散步。', first_mes: '傍晚河边很安静。' },
  })
  await store.saveCard(card)
  const engine = createEngine(store, { proxy: null })

  const start = async () => (await createChat(store, card.id)).id
  const leaf = async id => activePath(await store.getChat(id)).at(-1).id
  const step = async (id, input, answer = '今天的菜很新鲜。', customEngine = engine, customStore = store) => {
    replyText = answer
    const parentId = activePath(await customStore.getChat(id)).at(-1).id
    const { nodeId } = await customEngine.runTurn(id, { input, parentId }, () => {})
    const req = requests.at(-1)
    return { nodeId, prompt: lastText(req), history: historyText(req), full: allText(req), req }
  }
  const editPromise = async (id, nextText, customStore = store) => {
    const chat = await customStore.getChat(id)
    const entries = memoryView(chat).entries
    const updated = nextText === null
      ? entries.filter(e => e.title !== '旧书店会合')
      : entries.map(e => (e.title === '旧书店会合' ? { ...e, text: nextText, edited: true } : e))
    saveMemory(chat, updated)
    await customStore.saveChat(chat)
  }

  return { root, store, engine, requests, start, leaf, step, editPromise, setReply: s => { replyText = s } }
}

test('S2 edit before vs after recall: revised fact replaces stale <往事>, dedupes once stable, and handles A->B->A + cancel + delete', async t => {
  const { engine, start, step, editPromise } = await setup(t)

  // Control 1: Edit BEFORE first recall.
  const priorId = await start()
  await step(priorId, `周六去旧书店，在${OLD_PLACE}见面。`, '好的。')
  for (let i = 0; i < 4; i++) await step(priorId, `闲聊第${i}次`)
  await engine.compactChat(priorId)
  await editPromise(priorId, `约在${NEW_PLACE}相见。`)
  const prior1 = await step(priorId, '旧书店的会合地点？')
  const prior2 = await step(priorId, '旧书店的会合地点再说一遍？')
  assert.equal(prior1.prompt.includes(NEW_PLACE), true, 'prior1 carries new place')
  assert.equal(prior1.full.includes(OLD_PLACE), false, 'prior1 has no old place')
  assert.equal(prior2.prompt.includes('<往事>'), false, 'prior2 does not re-inject unchanged entry')
  assert.equal(prior2.full.includes(NEW_PLACE), true, 'prior2 still sees new place from history')

  // Control 2: Edit AFTER first recall, then revert A->B->A, cancel, and delete.
  const id = await start()
  await step(id, `周六去旧书店，在${OLD_PLACE}见面。`, '好的。')
  for (let i = 0; i < 4; i++) await step(id, `闲聊第${i}次`)
  await engine.compactChat(id)
  const t1 = await step(id, '旧书店的会合地点？')
  assert.equal(t1.prompt.includes(OLD_PLACE), true, 't1 recalls old place before edit')

  // Edit A -> B
  await editPromise(id, `约在${NEW_PLACE}相见。`)
  const t2 = await step(id, '旧书店的会合地点再说一遍？')
  assert.equal(t2.prompt.includes(NEW_PLACE), true, 't2 recalls updated place immediately')
  assert.equal(t2.full.includes(NEW_PLACE), true, 't2 full request contains new place')
  assert.equal(t2.full.includes(OLD_PLACE), false, 't2 strips stale old <往事> from history')

  // Next turn without further edit must NOT re-recall B (preserves dedup/cache stability).
  const t2b = await step(id, '旧书店附近有咖啡馆吗？')
  assert.equal(t2b.prompt.includes(NEW_PLACE), false, 't2b does not re-recall unchanged B')
  assert.equal(t2b.history.includes(NEW_PLACE), true, 't2b still sees B from t2 history')

  // Edit back B -> A
  await editPromise(id, `约在${OLD_PLACE}相见。`)
  const t3 = await step(id, '旧书店的集合点确认一下？')
  assert.equal(t3.prompt.includes(OLD_PLACE), true, 't3 recalls reverted place A')
  assert.equal(t3.full.includes(NEW_PLACE), false, 't3 strips superseded B from history')

  // Edit to cancelled
  await editPromise(id, CANCEL_NOTE)
  const t4 = await step(id, '明天旧书店还去吗？')
  assert.equal(t4.prompt.includes(CANCEL_NOTE), true, 't4 recalls cancellation')
  assert.equal(t4.full.includes(OLD_PLACE), false, 't4 strips superseded A from history')

  // Delete entry completely
  await editPromise(id, null)
  const t5 = await step(id, '旧书店那件事呢？')
  assert.equal(t5.full.includes(CANCEL_NOTE), false, 't5 strips deleted entry from history')
  assert.equal(t5.full.includes(OLD_PLACE), false)
  assert.equal(t5.full.includes(NEW_PLACE), false)
})

test('S2 preserves original story dialogue and untouched sibling <往事> entries when only one entry is edited', async t => {
  const { engine, start, step, editPromise } = await setup(t)
  const id = await start()
  await step(id, `周六去旧书店，在${OLD_PLACE}见面，顺便聊蔬菜。`, '好的。')
  for (let i = 0; i < 4; i++) await step(id, `聊聊蔬菜第${i}次`)
  await engine.compactChat(id)

  // Turn 1 recalls BOTH 旧书店会合 and 闲谈, and the assistant speaks original dialogue mentioning OLD_PLACE.
  const t1 = await step(id, '旧书店和蔬菜的事还记得吗？', `小禾笑着说：「嗯，我记得原来说过${OLD_PLACE}。」`)
  assert.match(t1.prompt, /<往事>[\s\S]*【事件｜闲谈】/)
  assert.match(t1.prompt, /<往事>[\s\S]*【约定与伏笔｜旧书店会合】/)

  // Unedited Turn 2: history replays Turn 1's user message verbatim (exact byte match for prefix cache).
  const t2 = await step(id, '今天风好大。')
  const t1UserMsgUnedited = t2.req.messages.find(m => m.role === 'user' && textOf(m.content).includes('旧书店和蔬菜的事'))
  assert.ok(textOf(t1UserMsgUnedited.content).includes('【约定与伏笔｜旧书店会合】'), 'unedited turn keeps <往事> intact')

  // Edit ONLY 旧书店会合; leave 闲谈 untouched.
  await editPromise(id, `约在${NEW_PLACE}相见。`)
  const t3 = await step(id, '再确认一下旧书店的地点。')
  const t1UserMsgEdited = t3.req.messages.find(m => m.role === 'user' && textOf(m.content).includes('旧书店和蔬菜的事'))
  const t1AssistantMsg = t3.req.messages.find(m => m.role === 'assistant' && textOf(m.content).includes('小禾笑着说'))
  assert.equal(textOf(t1UserMsgEdited.content).includes(OLD_PLACE), false, 'stale entry line removed from old <往事>')
  assert.equal(textOf(t1UserMsgEdited.content).includes('讨论了蔬菜做法'), true, 'untouched sibling entry remains in old <往事>')
  assert.equal(textOf(t1AssistantMsg.content).includes(OLD_PLACE), true, 'original assistant dialogue is preserved')
  assert.equal(t3.prompt.includes(NEW_PLACE), true, 'edited entry is freshly recalled')
  assert.equal(t3.prompt.includes('讨论了蔬菜做法'), false, 'untouched sibling entry is not redundantly re-recalled')
})

test('S2 regenerate, reopen from disk, and re-compaction honor manual corrections', async t => {
  const { root, store, engine, requests, start, step, editPromise, setReply } = await setup(t)
  const id = await start()
  await step(id, `周六去旧书店，在${OLD_PLACE}见面。`, '好的。')
  for (let i = 0; i < 4; i++) await step(id, `闲聊第${i}次`)
  await engine.compactChat(id)

  await step(id, '旧书店的会合地点？', '旧回复。')
  const userNode = activePath(await store.getChat(id)).at(-2)
  await editPromise(id, `约在${NEW_PLACE}相见。`)

  // Regenerate the user turn that originally recalled OLD_PLACE: must now carry NEW_PLACE, not OLD_PLACE.
  setReply('新回复。')
  await engine.runTurn(id, { userNodeId: userNode.id }, () => {})
  const regenReq = requests.at(-1)
  assert.equal(lastText(regenReq).includes(NEW_PLACE), true, 'regenerated prompt carries edited place')
  assert.equal(allText(regenReq).includes(OLD_PLACE), false, 'regenerated request drops stale old place')

  // Reopen from disk and ask again.
  const store2 = createStore(root)
  const engine2 = createEngine(store2, { proxy: null })
  const afterReopen = await step(id, '再确认一次旧书店地点。', '好的。', engine2, store2)
  assert.equal(afterReopen.full.includes(NEW_PLACE), true, 'reopened chat keeps edited place')
  assert.equal(afterReopen.full.includes(OLD_PLACE), false, 'reopened chat does not resurrect stale old place')

  // Re-compaction protects player-edited entry.
  await step(id, '再聊两句。', '好。', engine2, store2)
  await engine2.compactChat(id)
  const viewAfterCompact = memoryView(await store2.getChat(id))
  const entry = viewAfterCompact.entries.find(e => e.title === '旧书店会合')
  assert.equal(entry.text.includes(NEW_PLACE), true, 're-compaction preserves player edit')
})

test('S2 branch-local plot revision isolates Branch A from Branch B and restores on rollback; shared manual edit keeps existing scope', async t => {
  const { store, engine, start, leaf, step, editPromise } = await setup(t)
  const id = await start()
  const ev1 = { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: `小禾约你在${OLD_PLACE}会合。`, quote: `周六在${OLD_PLACE}见`, keys: ['旧书店'] }
  await step(id, '小禾，周六去旧书店吗？', `小禾说：「周六在${OLD_PLACE}见。」<turn_memory>${JSON.stringify([ev1])}</turn_memory>`)
  for (let i = 0; i < 4; i++) await step(id, `日常第${i}次`)
  await engine.compactChat(id)
  const baseId = await leaf(id)
  const baseExpId = memoryView(await store.getChat(id)).experiences[0].id

  // Branch A: first recalls OLD_PLACE, then revises plot to NEW_PLACE (with replaces + tidy on Branch A).
  await step(id, '小禾，旧书店在哪里集合？')
  const ev2 = { people: ['小禾'], basis: '亲历', kind: '约定', state: '待办', note: `小禾改约在${NEW_PLACE}会合。`, quote: `改到${NEW_PLACE}见`, keys: ['旧书店'], replaces: baseExpId }
  await step(id, `小禾，旧书店改到${NEW_PLACE}见吧。`, `小禾点头：「好，改到${NEW_PLACE}见。」<turn_memory>${JSON.stringify([ev2])}</turn_memory>`)
  for (let i = 0; i < 4; i++) await step(id, `A线日常${i}`)
  assert.equal(await engine.tidyMemory(id, await leaf(id)), true)
  const aCheck = await step(id, '小禾，旧书店最后定在哪儿？')
  const aTip = await leaf(id)
  assert.equal(aCheck.prompt.includes(NEW_PLACE), true, 'Branch A carries revised place')
  assert.equal(aCheck.prompt.includes(OLD_PLACE), false, 'Branch A latest prompt does not carry superseded old place')
  // Stale <往事> in Branch A's first recall turn is stripped once Branch A tidy updated the entry.
  const aFirstRecallUser = aCheck.req.messages.find(m => m.role === 'user' && textOf(m.content).includes('旧书店在哪里集合'))
  assert.equal(textOf(aFirstRecallUser.content).includes(OLD_PLACE), false, 'Branch A strips stale <往事> after branch tidy update')

  // Roll back to baseId -> fork Branch B: must still see OLD_PLACE, untouched by Branch A's plot revision.
  const chatRoll = await store.getChat(id)
  rollbackTo(chatRoll, baseId)
  await store.saveChat(chatRoll)
  const bCheck = await step(id, '小禾，旧书店在哪里集合？')
  const bTip = await leaf(id)
  assert.equal(bCheck.prompt.includes(OLD_PLACE), true, 'Branch B still sees original place before revision')
  assert.equal(bCheck.full.includes(NEW_PLACE), false, 'Branch B is unaffected by Branch A plot revision')

  // Shared-ancestor manual edit (existing semantics): editing when active on Branch B writes to shared checkpoint baseId.
  await editPromise(id, `共享纠错：${NEW_PLACE}。`)
  const chatCheck = await store.getChat(id)
  selectNode(chatCheck, baseId)
  assert.equal(memoryView(chatCheck).entries.find(e => e.title === '旧书店会合').text.includes(NEW_PLACE), true, 'shared checkpoint manual edit keeps existing scope')
  // Branch A still has its own tidy snapshot untouched by baseId edit.
  selectNode(chatCheck, aTip)
  assert.equal(memoryView(chatCheck).entries.find(e => e.title === '旧书店会合').text.includes(`改约在${NEW_PLACE}`), true)
  selectNode(chatCheck, bTip)
  assert.equal(memoryView(chatCheck).entries.find(e => e.title === '旧书店会合').text.includes('共享纠错'), true)
})
