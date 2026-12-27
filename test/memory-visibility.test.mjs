// Stage 1 regression tests: memory entries solely supported by hidden rounds must not
// re-enter text prompts, compaction/tidy prompts, exported stories, or realtime voice context.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createChat, exportStory, hideRound, importStory, memoryView, rollbackTo, saveMemory, selectNode } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { memoryOf, snapshotOf } from '../server/memory.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { createStore } from '../server/store.mjs'
import { buildRealtimeContext } from '../server/voice/realtime-context.mjs'

const OLD_PLACE = '枫桥南口'
const SUMMARY = `<剧情存档>\n${'两人这几天闲聊了日常，湖边有游客经过，最近一直在讨论蔬菜的做法。'.repeat(8)}\n</剧情存档>`
const PROMISE_NOTES = `<记忆条目>
[约定与伏笔] 旧书店会合 | 旧书店, 书铺
约在${OLD_PLACE}相见。
</记忆条目>`
const VEGGIE_NOTES = `<记忆条目>
[事件] 闲谈 | 蔬菜
讨论蔬菜做法。
</记忆条目>`
const EVIDENCE = {
  people: ['小禾'],
  basis: '亲历',
  kind: '约定',
  state: '待办',
  note: `小禾约你在${OLD_PLACE}会合。`,
  quote: `周六在${OLD_PLACE}见`,
  keys: ['旧书店', '书铺', '古本屋'],
}

const textOf = content => (typeof content === 'string' ? content : content.map(part => part.text ?? '').join(''))
const lastText = req => textOf(req.messages.at(-1).content)
const allText = req => [req.system ?? '', ...req.messages.map(m => textOf(m.content))].join('\n')

async function setup(t, { answerHook = null } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'tavern-mem-vis-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const requests = []
  let replyText = '今天的菜很新鲜。'
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const obj = JSON.parse(body)
    requests.push(obj)
    let out = answerHook ? await answerHook(obj, { full: allText(obj), last: lastText(obj), replyText }) : null
    if (out == null) {
      const tail = lastText(obj)
      const full = allText(obj)
      if (tail.includes('【暂停扮演：剧情存档】')) {
        out = `${SUMMARY}\n${full.includes(OLD_PLACE) ? PROMISE_NOTES : VEGGIE_NOTES}`
      } else if (tail.includes('【暂停扮演：整理记忆】') || full.includes('<原文>')) {
        out = full.includes(OLD_PLACE) ? `${PROMISE_NOTES}\n[事件] 闲谈 | 蔬菜\n讨论蔬菜做法。\n</记忆条目>`.replace('</记忆条目>\n[事件]', '[事件]') : VEGGIE_NOTES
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
  await store.saveCard(card)
  const engine = createEngine(store, { proxy: null })

  const start = async () => (await createChat(store, card.id)).id
  const leaf = async id => activePath(await store.getChat(id)).at(-1).id
  const step = async (id, input, answer = '今天的菜很新鲜。') => {
    replyText = answer
    const { nodeId } = await engine.runTurn(id, { input, parentId: await leaf(id) }, () => {})
    const req = requests.at(-1)
    return { nodeId, prompt: lastText(req), full: allText(req) }
  }
  const mkPromise = async id =>
    step(id, '小禾，周六要去旧书店吗？', `小禾说：「好，周六在${OLD_PLACE}见。」<turn_memory>${JSON.stringify([EVIDENCE])}</turn_memory>`)
  const hide = async (id, nodeId, flag = true) => {
    const chat = await store.getChat(id)
    hideRound(chat, nodeId, flag)
    await store.saveChat(chat)
  }
  const rt = async (id, customStore = store) =>
    buildRealtimeContext(customStore, id, activePath(await customStore.getChat(id)).at(-1).id, new URLSearchParams('dialogueLanguage=ja'))

  return { root, store, engine, requests, start, leaf, step, mkPromise, hide, rt }
}

test('S1 five-scenario matrix: none/before/after/restored/independent produce expected text and realtime voice visibility', async t => {
  const { store, engine, requests, start, leaf, step, mkPromise, hide, rt } = await setup(t)
  const expected = {
    none: { immediate: true, onCompact: true, afterText: true, afterVoice: true },
    before: { immediate: false, onCompact: false, afterText: false, afterVoice: false },
    after: { immediate: false, onCompact: false, afterText: false, afterVoice: false },
    restored: { immediate: true, onCompact: true, afterText: true, afterVoice: true },
    independent: { immediate: true, onCompact: true, afterText: true, afterVoice: true },
  }

  for (const [mode, want] of Object.entries(expected)) {
    const id = await start()
    const { nodeId: target } = await mkPromise(id)
    if (mode === 'before') await hide(id, target, true)
    for (let i = 2; i <= 10; i++) await step(id, `第${i}次，谈谈蔬菜。`)
    const tidied = await engine.tidyMemory(id, await leaf(id))
    assert.equal(tidied, true, `${mode}: tidy ran`)

    if (['after', 'restored', 'independent'].includes(mode)) await hide(id, target, true)
    if (mode === 'restored') await hide(id, target, false)
    if (mode === 'independent') await step(id, `小禾，下周去旧书店，就在${OLD_PLACE}见面。`, '说好了。')

    const immediate = await step(id, '小禾，旧书店的事情你还记得吗？')
    const pos = requests.length
    await engine.compactChat(id)
    const onCompact = requests.slice(pos).some(r => allText(r).includes(OLD_PLACE))
    const afterVoice = (await rt(id)).includes(OLD_PLACE)
    const again = await step(id, '小禾，旧书店在哪里集合？')

    assert.equal(immediate.full.includes(OLD_PLACE), want.immediate, `${mode}: immediate`)
    assert.equal(onCompact, want.onCompact, `${mode}: onCompact`)
    assert.equal(afterVoice, want.afterVoice, `${mode}: afterVoice`)
    assert.equal(again.full.includes(OLD_PLACE), want.afterText, `${mode}: afterText`)
    if (mode === 'after') {
      assert.equal(again.prompt.includes(OLD_PLACE), false, 'after: hidden memory not recalled into <往事>')
      // Unrelated visible entry from turns 2..10 remains recallable after compaction (on `again` or `veg`).
      const veg = await step(id, '我们之前聊过什么蔬菜做法？')
      assert.match(veg.full, /<往事>[\s\S]*闲谈/, 'unrelated visible entry still recalls')
    }
  }
})

test('S1 person entry from hidden round does not leak via existingNote during compaction or subsequent tidy', async t => {
  const { engine, requests, start, leaf, step, hide, rt } = await setup(t, {
    answerHook: (obj, { last, full }) => {
      if (last.includes('【暂停扮演：剧情存档】')) {
        return `${SUMMARY}\n<记忆条目>\n[事件] 闲谈 | 蔬菜\n讨论蔬菜。\n</记忆条目>`
      }
      if (last.includes('【暂停扮演：整理记忆】') || full.includes('<原文>')) {
        if (full.includes(OLD_PLACE)) {
          return `<记忆条目>\n[人物] 小禾 | 小禾\n约你在${OLD_PLACE}见面。\n</记忆条目>`
        }
        return VEGGIE_NOTES
      }
      return null
    },
  })
  const id = await start()
  const { nodeId: target } = await step(id, '小禾，周六见。', `小禾说：「在${OLD_PLACE}见。」`)
  for (let i = 2; i <= 10; i++) await step(id, `第${i}次，谈谈蔬菜。`)
  assert.equal(await engine.tidyMemory(id, await leaf(id)), true)
  await hide(id, target, true)

  // Subsequent tidy at turn 20 must not receive hidden-only person entry in existingNote.
  for (let i = 11; i <= 20; i++) await step(id, `第${i}次，谈谈蔬菜。`)
  const tidyPos = requests.length
  assert.equal(await engine.tidyMemory(id, await leaf(id)), true)
  assert.equal(requests.slice(tidyPos).some(r => allText(r).includes(OLD_PLACE)), false, 'tidy prompt omits hidden person entry')

  // Compaction must not receive hidden-only person entry in existingNote either.
  const compactPos = requests.length
  await engine.compactChat(id)
  assert.equal(requests.slice(compactPos).some(r => allText(r).includes(OLD_PLACE)), false, 'compaction prompt omits hidden person entry')
  assert.equal((await rt(id)).includes(OLD_PLACE), false, 'realtime voice omits hidden person entry')
  const ask = await step(id, '小禾，我们约在哪里？')
  assert.equal(ask.full.includes(OLD_PLACE), false, 'text prompt omits hidden person entry')
})

test('S1 late background tidy: hiding round while tidy is in flight suspends the entry immediately and unhiding restores it', async t => {
  let hideInFlight = null
  const { engine, requests, start, leaf, step, mkPromise, hide, rt } = await setup(t, {
    answerHook: async (obj, { full }) => {
      if (full.includes('<原文>') && hideInFlight) {
        await hideInFlight()
        hideInFlight = null
        return PROMISE_NOTES
      }
      return null
    },
  })
  const id = await start()
  const { nodeId: target } = await mkPromise(id)
  for (let i = 2; i <= 10; i++) await step(id, `第${i}次，谈谈蔬菜。`)
  hideInFlight = () => hide(id, target, true)
  assert.equal(await engine.tidyMemory(id, await leaf(id)), true)

  // Compact while Turn 1 remains hidden: late-committed entry must stay suspended.
  await step(id, '小禾，旧书店的事情你还记得吗？')
  const pos = requests.length
  await engine.compactChat(id)
  assert.equal(requests.slice(pos).some(r => allText(r).includes(OLD_PLACE)), false, 'late tidy entry not sent to compaction')
  assert.equal((await rt(id)).includes(OLD_PLACE), false, 'late tidy entry not sent to realtime voice')
  const ask = await step(id, '小禾，旧书店在哪里集合？')
  assert.equal(ask.full.includes(OLD_PLACE), false, 'late tidy entry not recalled in text')

  // In a second chat, unhide before compaction: late-committed entry becomes usable again.
  const id2 = await start()
  const { nodeId: target2 } = await mkPromise(id2)
  for (let i = 2; i <= 10; i++) await step(id2, `第${i}次，谈谈蔬菜。`)
  hideInFlight = () => hide(id2, target2, true)
  assert.equal(await engine.tidyMemory(id2, await leaf(id2)), true)
  await hide(id2, target2, false)
  await step(id2, '小禾，旧书店的事情你还记得吗？')
  await engine.compactChat(id2)
  assert.equal((await rt(id2)).includes(OLD_PLACE), true, 'unhidden late-tidy entry works in voice')
  const ask2 = await step(id2, '小禾，旧书店在哪里集合？')
  assert.equal(ask2.full.includes(OLD_PLACE), true, 'unhidden late-tidy entry works in text')
})

test('S1 reopen, rollback, branch switch, and export/import preserve isolation and manual edits', async t => {
  const { root, store, engine, start, leaf, step, mkPromise, hide, rt } = await setup(t)
  const id = await start()
  const { nodeId: target } = await mkPromise(id)
  for (let i = 2; i <= 10; i++) await step(id, `第${i}次，谈谈蔬菜。`)
  const tidyTip = await leaf(id)
  assert.equal(await engine.tidyMemory(id, tidyTip), true)
  await hide(id, target, true)

  // Fork two branches after tidyTip: Branch A independently re-establishes OLD_PLACE, Branch B does not.
  const a11 = await step(id, `小禾，下周去旧书店，就在${OLD_PLACE}见面。`, '说好了。')
  await step(id, '聊点别的。')
  await engine.compactChat(id)
  const branchATip = await leaf(id)

  // Roll back to tidyTip and build Branch B without re-establishing OLD_PLACE.
  const chatForRollback = await store.getChat(id)
  rollbackTo(chatForRollback, tidyTip)
  await store.saveChat(chatForRollback)
  await step(id, '小禾，旧书店的事情你还记得吗？')
  await step(id, '小禾，旧书店的事情你还记得吗？')
  await engine.compactChat(id)
  const branchBTip = await leaf(id)

  // Reopen with a brand-new store & engine instance from disk.
  const reopenedStore = createStore(root)
  const reopenedEngine = createEngine(reopenedStore, { proxy: null })
  assert.equal((await rt(id, reopenedStore)).includes(OLD_PLACE), false, 'reopened Branch B voice has no leak')
  const bAsk = await reopenedEngine.runTurn(id, { input: '小禾，旧书店在哪里集合？', parentId: branchBTip }, () => {})
  assert.ok(bAsk.nodeId)
  // Export Branch B story and import into a new chat: hidden entry must not leak into export.
  const exportedB = exportStory(await reopenedStore.getChat(id))
  assert.equal((exportedB.memory ?? []).some(e => e.text.includes(OLD_PLACE)), false, 'exported story excludes hidden-only entry')
  assert.equal((exportedB.memory ?? []).some(e => e.title === '闲谈'), true, 'exported story retains visible entry')
  const importedB = await importStory(reopenedStore, (await reopenedStore.getChat(id)).cardId, JSON.parse(JSON.stringify(exportedB)))
  assert.equal(memoryView(importedB).entries.some(e => e.text.includes(OLD_PLACE)), false, 'imported story has no hidden leak')

  // Switch back to Branch A (where Turn 11A independently stated OLD_PLACE): must still work.
  const switched = await reopenedStore.getChat(id)
  selectNode(switched, branchATip)
  await reopenedStore.saveChat(switched)
  assert.equal((await rt(id, reopenedStore)).includes(OLD_PLACE), true, 'Branch A voice recalls independent source')

  // Manual player edit (edited: true) on Branch B stays respected even when Turn 1 is hidden.
  const chatEdit = await reopenedStore.getChat(id)
  selectNode(chatEdit, branchBTip)
  const viewB = memoryView(chatEdit)
  saveMemory(chatEdit, [...viewB.entries, { kind: 'promise', title: '玩家手动记录', keys: ['手记'], text: '柳堤北口见面。', edited: true, pinned: true }])
  await reopenedStore.saveChat(chatEdit)
  assert.equal((await rt(id, reopenedStore)).includes('柳堤北口'), true, 'manual edited entry stays active')
  assert.ok(a11.nodeId)
})

test('S1 legacy saves without sources field and mixed-source entries remain safe without rewriting old data', async t => {
  const { store, engine, start, leaf, step, mkPromise, hide, rt } = await setup(t)
  const id = await start()
  const { nodeId: target } = await mkPromise(id)
  // Turn 5 mentions keyword 旧书店 only (not OLD_PLACE), testing mixed-source safety.
  for (let i = 2; i <= 10; i++) {
    await step(id, i === 5 ? '小禾，旧书店周六开门吗？' : `第${i}次，谈谈蔬菜。`)
  }
  await step(id, '小禾，旧书店的事情你还记得吗？')
  await engine.compactChat(id)

  // Inject a legacy snapshot (no `sources` field) simulating an old pre-fix save:
  // one entry with exact [1,1], one with broad fallback [1,10] referencing OLD_PLACE, and one unrelated [1,10] veggie entry.
  const chat = await store.getChat(id)
  const tip = activePath(chat).at(-1)
  tip.compaction.memory = snapshotOf([
    { id: 'leg-exact', kind: 'promise', title: '旧书店会合', keys: ['旧书店'], text: `约在${OLD_PLACE}相见。`, from: 1, to: 1 },
    { id: 'leg-broad', kind: 'promise', title: '模糊约会', keys: ['周六'], text: `周六去${OLD_PLACE}逛书。`, from: 1, to: 10 },
    { id: 'leg-veg', kind: 'event', title: '闲谈', keys: ['蔬菜'], text: '讨论蔬菜做法。', from: 1, to: 10 },
  ], { turns: 11, by: 'compaction' })
  // Hide Turn 1 directly (simulating a pre-existing hidden turn in an old save before compaction).
  chat.nodes[target].hidden = true
  await store.saveChat(chat)

  assert.equal((await rt(id)).includes(OLD_PLACE), false, 'legacy entries backed by hidden turn do not leak to voice')
  const askPlace = await step(id, '小禾，周六去旧书店在哪里？')
  assert.equal(askPlace.full.includes(OLD_PLACE), false, 'legacy entries backed by hidden turn do not leak to text')
  const askVeg = await step(id, '我们之前聊了什么蔬菜？')
  assert.match(askVeg.full, /<往事>[\s\S]*闲谈/, 'unrelated legacy entry in visible turns still recalls')
  // Original legacy snapshot entries remain intact (not deleted/migrated destructively).
  assert.equal(memoryOf(activePath(await store.getChat(id))).entries.length, 3)

  // Mixed-source auto entry created by tidy (Turn 1 has OLD_PLACE + 旧书店, Turn 5 has 旧书店 only):
  const id2 = await start()
  const { nodeId: target2 } = await mkPromise(id2)
  for (let i = 2; i <= 10; i++) {
    await step(id2, i === 5 ? '小禾，旧书店周六开门吗？' : `第${i}次，谈谈蔬菜。`)
  }
  assert.equal(await engine.tidyMemory(id2, await leaf(id2)), true)
  await hide(id2, target2, true)
  await step(id2, '聊蔬菜。')
  await engine.compactChat(id2)
  assert.equal((await rt(id2)).includes(OLD_PLACE), false, 'mixed-source entry affected by hidden turn does not leak to voice')
  const ask2 = await step(id2, '旧书店在哪里见？')
  assert.equal(ask2.full.includes(OLD_PLACE), false, 'mixed-source entry affected by hidden turn does not leak to text')
})
