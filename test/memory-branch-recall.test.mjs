import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createStore } from '../server/store.mjs'
import { normalizeCard } from '../server/cards.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { activePath, createChat, editMessage, memoryView, rollbackTo, saveMemory } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { isEntryVisible, locateSources, pathVisibility, recallEntries, selectReconnectPromises, turnTexts } from '../server/memory.mjs'
import { branchExperiences, selectBranchExperiences } from '../server/turn-memory.mjs'
import { buildRealtimeContext } from '../server/voice/realtime-context.mjs'

const roster = [{ name: '青叶' }, { name: '晴子', aliases: '小晴、ハル' }]
const place = '滨河东门'
const corrected = '钟塔南侧'
const later = '竹林茶室'
const sibling = '山顶天文台'
const publicFact = '渡轮八点停运'
const ask = '明日の待ち合わせはどこ？'
const book = [
  '[约定与伏笔] 书展会合 | 书展, 旧书摊, 读书会',
  '约在' + place + '会合。',
  '[约定与伏笔] 观星 | 星图, 夜空, 读书会',
  '周日一起去' + sibling + '看星星。',
  '[物品与地点] 渡轮班次 | 渡轮, 轮船',
  publicFact + '。',
]
const promise = (note, keys, changes = {}) => ({
  people: ['青叶'], basis: '亲历', kind: '约定', state: '待办', note, quote: note, keys, ...changes,
})
const first = promise('周六在' + place + '碰头看书展', ['书展', '旧书摊', '读书会'])
const second = promise('周日去' + sibling + '看星星', ['星图', '夜空', '读书会'])
const response = (line, facts) => line + '<turn_memory>' + JSON.stringify(facts) + '</turn_memory>'

async function story(t, { multiple = false, two = false } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cica-recall-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const store = createStore(dir)
  await store.init()
  const notes = '<记忆条目>\n' + book.filter((_, i) => two || i < 2 || i > 3).join('\n') + '\n</记忆条目>'
  const summary = '<剧情存档>\n' + '最近几天两人在讨论买菜做饭和赏花的心得。'.repeat(12) + '\n</剧情存档>'
  let reply, full
  const server = createServer(async (req, res) => {
    let data = ''
    for await (const chunk of req) data += chunk
    const messages = JSON.parse(data).messages.map(m => typeof m.content === 'string' ? m.content : m.content.map(p => p.text).join(''))
    full = messages.join('\n')
    const last = messages.at(-1)
    const content = last.includes('【暂停扮演：剧情存档】') ? summary + '\n' + notes :
      last.includes('【暂停扮演：整理记忆】') || full.includes('<原文>') ? notes : reply
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const provider = normalizeProvider({
    name: 'Fixture', api: 'openai-completions', baseURL: 'http://127.0.0.1:' + server.address().port + '/v1',
    apiKey: 'fixture', models: [{ id: 'main' }, { id: 'helper' }],
  })
  await store.saveProviders([provider])
  await store.saveSettings({ model: provider.id + '/main', subscription: 'off',
    memory: { enabled: true, tidy: { enabled: true, every: 10, model: 'helper' }, budget: 1500 },
    media: { helperModel: provider.id + '/helper' } })
  const card = normalizeCard({ spec: 'chara_card_v2', data: { name: '青叶', first_mes: '今天晴朗。' } })
  if (multiple) card.media = { ...card.media, roster }
  await store.saveCard(card)
  const { id } = await createChat(store, card.id)
  const engine = createEngine(store, { proxy: null })
  const read = () => store.getChat(id)
  const branch = async () => activePath(await read())
  const tip = async () => (await branch()).at(-1).id
  const change = async fn => {
    const chat = await read()
    fn(chat)
    await store.saveChat(chat)
  }
  const turn = async (input, answer = '微风吹过。', repeat = null) => {
    reply = answer
    await engine.runTurn(id, repeat ? { userNodeId: repeat } : { parentId: await tip(), input }, () => {})
    return full
  }
  const voice = async () => buildRealtimeContext(store, id, await tip(), new URLSearchParams('dialogueLanguage=ja'))
  const facts = two ? [first, second] : [first]
  await turn('青叶，读书会去哪里？', response('青叶说：' + facts.map(f => f.quote).join('，') + '。', facts))
  await turn('渡轮呢？', publicFact + '。')
  for (let n = 3; n <= 15; n++) await turn('第' + n + '天聊家常。')
  await engine.compactChat(id)
  const correct = () => change(chat => saveMemory(chat, memoryView(chat).entries.map(e =>
    e.title === '书展会合' ? { ...e, text: e.text.replace(place, corrected), edited: true } : e)))
  return { turn, voice, branch, change, tip, correct, read }
}

test('switching listeners filters replayed recalls and honors string aliases without editing history', async t => {
  const s = await story(t, { multiple: true })
  const known = await s.turn('青叶，渡轮呢？' + ask, '青叶点头。')
  assert.ok(known.includes(place) && known.includes(publicFact))
  const before = (await s.branch()).at(-2)
  for (const name of ['小晴', '晴子', 'ハル']) {
    const text = await s.turn(name + '，' + ask, name + '摇头。')
    assert.equal(text.includes(place), false, name + ': no private recall in any message')
    assert.ok(text.includes(publicFact) && text.includes('青叶点头。'))
    assert.equal((await s.voice()).includes(place), false, name + ': voice')
  }
  assert.equal((await s.read()).nodes[before.id].prompt, before.prompt)
  assert.ok((await s.turn('青叶，' + ask)).includes(place))
  assert.ok((await s.voice()).includes(place))
})

test('regenerating an edited question rechecks the listener of the saved recall block', async t => {
  const s = await story(t, { multiple: true })
  assert.ok((await s.turn('青叶，' + ask, '青叶点头。')).includes(place))
  const user = (await s.branch()).at(-2)
  await s.change(chat => editMessage(chat, user.id, '小晴，' + ask))
  assert.equal((await s.turn('', '小晴摇头。', user.id)).includes(place), false)
  assert.ok((await s.turn('青叶，' + ask)).includes(place))
})

test('an edit affects only its own promise even when simultaneous plans share a keyword', async t => {
  const s = await story(t, { two: true })
  await s.correct()
  const text = await s.turn('青叶，周六和周日怎么安排？')
  for (const view of [text, await s.voice()]) {
    assert.ok(view.includes(corrected) && view.includes(sibling))
    assert.ok(!view.includes(place))
  }
})

for (const state of ['取消', '完成', '待办']) {
  test('an explicit ' + state + ' supersedes a manual correction on this branch only', async t => {
    const s = await story(t, { two: true })
    const old = branchExperiences(await s.branch()).find(f => f.note.includes(place))
    await s.correct()
    assert.ok((await s.turn('青叶，书展在哪儿？')).includes(corrected))
    const point = await s.tip()
    const line = state === '待办' ? '改到' + later + '会合' : '书展之约已' + state
    const updated = promise(line, first.keys, { replaces: old.id, state })
    await s.turn('青叶，书展呢？', response('青叶答道：' + line + '。', [updated]))
    assert.equal(branchExperiences(await s.branch()).at(-1).replaces, old.id)
    const next = await s.turn('青叶，周末呢？')
    for (const view of [next, await s.voice()]) {
      assert.equal(view.includes(corrected), false, 'no obsolete pending place in new or replayed messages')
      assert.ok(view.includes(sibling))
      if (state === '待办') assert.ok(view.includes(later))
    }
    await s.change(chat => rollbackTo(chat, point))
    const restored = await s.voice()
    assert.ok(restored.includes(corrected) && restored.includes(sibling) && !restored.includes(later))
    assert.ok(memoryView(await s.read()).entries.some(e => e.text.includes(corrected)))
  })
}

const pair = (id, user, answer, extra = {}) => [
  { id: 'u' + id, role: 'user', text: user },
  { id, parent: 'u' + id, role: 'assistant', text: answer, ...extra },
]

test('a corrected promise that was cancelled cannot reappear when voice has no recent context', () => {
  const entry = { id: 'book', kind: 'promise', title: '书展', keys: first.keys, text: corrected, edited: true, sources: ['r1'], from: 1, to: 1 }
  const snapshot = { turns: 1, entries: [entry] }
  const original = pair('r1', '青叶，书展呢？', first.note, { experiences: [first], memory: snapshot })
  const closed = promise('周六书展不去了', first.keys, { state: '取消', replaces: 'r1.0' })
  const branch = [...original, ...pair('r2', '青叶，书展呢？', closed.note, { experiences: [closed] })]
  const reconnect = path => selectReconnectPromises(snapshot, { path, cutoffTurns: 2, singleActor: true })
  assert.deepEqual(reconnect(original), [entry])
  assert.deepEqual(reconnect(branch), [])
  assert.deepEqual(reconnect(original), [entry])
})

test('a same-turn keyword alone does not give one listener access to the other private plan', () => {
  const experiences = [first, { ...second, people: ['晴子'] }]
  const branch = pair('r1', '各自的安排', first.note + '。' + second.note, { experiences })
  const entries = [first, second].map((fact, i) => ({
    id: String(i), kind: 'promise', title: fact.keys[0], keys: fact.keys, text: fact.note, sources: ['r1'],
  }))
  const scan = focus => recallEntries({ entries }, {
    path: branch, compactedTurns: 1, scanText: '读书会', roster, focusActors: [focus],
  })
  assert.deepEqual(scan('青叶').map(e => e.id), ['0'])
  assert.deepEqual(scan('晴子').map(e => e.id), ['1'])
})

test('a single remaining experience must not inherit the edit to a different same-turn book entry', () => {
  const entries = [
    { id: 'a', kind: 'promise', title: '书展', text: corrected, keys: ['书展'], sources: ['r1'], edited: true },
    { id: 'b', kind: 'promise', title: '观星', text: second.note, keys: ['星图'], sources: ['r1'] },
  ]
  const branch = pair('r1', '周末', first.note + '。' + second.note, { experiences: [second], memory: { entries } })
  assert.equal(selectBranchExperiences(branch, { input: '青叶', roster }).items[0].note, second.note)
})

for (const placeName of ['西门', 'B2', '海浜公園']) {
  test('legacy topic-only sources do not expose a hidden short answer: ' + placeName, () => {
    const topic = pair('r1', '周末去书展吧', '好啊。')
    const short = pair('r2', '在哪里碰头？', placeName + '吧。', { hidden: true })
    const other = pair('r3', '书展几点开？', '九点。')
    const visible = pathVisibility([...topic, ...short, ...other])
    const entry = { kind: 'promise', title: '书展会合', keys: ['书展'], text: '约在' + placeName + '相见。', from: 1, to: 1 }
    for (const candidate of [entry, { ...entry, sources: ['r1'] }]) {
      assert.equal(isEntryVisible(candidate, visible), false)
      assert.equal(isEntryVisible({ ...candidate, edited: true }, visible), true)
      assert.equal(isEntryVisible(candidate, pathVisibility([...topic, ...pair('r2', '在哪里碰头？', placeName + '吧。')])), true)
      const repeated = pair('r4', '书展的约定', '书展约在' + placeName + '相见。')
      assert.equal(isEntryVisible(candidate, pathVisibility([...topic, ...short, ...repeated])), true)
    }
    assert.equal(isEntryVisible({ ...entry, title: '开门时间', text: '书展九点开门。', sources: ['r3'] }, visible), true)
  })
}

test('hidden short answers and unrelated mentions stay distinct from independent confirmations', () => {
  const topic = pair('r1', '周末去植物园？', '好。')
  const hidden = pair('r2', '哪里碰头？', '北门吧。', { hidden: true })
  const other = pair('r3', '北门附近修路。', '是啊。')
  const stated = pair('r4', '植物园那次在哪见？', '约好晚上在北门见面。')
  const entry = { kind: 'promise', title: '植物园之行', keys: ['植物园'], text: '约好晚上在北门见面。', from: 1, to: 1 }
  const visible = branch => isEntryVisible(entry, pathVisibility(branch))
  assert.equal(visible([...topic, ...hidden, ...other]), false)
  assert.equal(visible([...topic, ...hidden, ...stated]), true)
  assert.equal(isEntryVisible({ ...entry, sources: ['r1', 'r2', 'r4'] }, pathVisibility([...topic, ...hidden, ...stated])), true)
})

test('a separate conversation about dinner in the evening is not a source of the meeting place', () => {
  const valid = pair('r1', '去植物园赏花吗？', '好，晚上九点到北门碰头。')
  const unrelated = pair('r2', '今天晚上在家吃饭。', '好啊。')
  const entry = { kind: 'promise', title: '植物园之行', keys: ['植物园'], text: '约好晚上在北门见面。', from: 1, to: 1 }
  const sources = locateSources(entry, turnTexts([...valid, ...unrelated]))
  assert.deepEqual(sources, ['r1'])
  unrelated[1].hidden = true
  assert.equal(isEntryVisible({ ...entry, sources }, pathVisibility([...valid, ...unrelated])), true)
})

test('an earlier hidden turn cannot shift a legacy book entry to a different experience', () => {
  const entry = { id: 'a', title: '书展', keys: first.keys, kind: 'promise', text: corrected, edited: true, from: 2, to: 2 }
  const before = [
    ...pair('r0', '随便聊聊', '好。', { hidden: true }),
    ...pair('r1', '青叶，书展呢？', first.note, { experiences: [first] }),
  ]
  const update = promise('书展取消', first.keys, { state: '取消', replaces: 'r1.0' })
  const after = [...before, ...pair('r2', '改天吧。', update.note, { experiences: [update] })]
  const reconnect = path => selectReconnectPromises({ entries: [entry] }, { path, cutoffTurns: 3, singleActor: true })
  assert.deepEqual(reconnect(before), [entry])
  assert.deepEqual(reconnect(after), [])
})

test('an ambiguous nickname does not select the previous private listener', () => {
  const branch = pair('r1', '青叶去哪里？', '青叶说' + first.note, { experiences: [first] })
  const cast = [{ name: '青叶', aliases: '小叶' }, { name: '红叶', aliases: ['小叶'] }]
  assert.equal(selectBranchExperiences(branch, { input: '小叶，' + ask, roster: cast }).items.length, 0)
  assert.equal(selectBranchExperiences(branch, { input: '青叶，' + ask, roster: cast }).items.length, 1)
})

test('mentioning someone in the source is not proof of sharing a private plan with them', () => {
  const branch = pair('r1', '青叶，先别告诉晴子，书展在哪里集合？', '这个只跟你说，在河畔石阶。')
  const entries = [{ id: 'a', kind: 'promise', title: '书展', keys: ['书展'], text: '在河畔石阶集合。', sources: ['r1'] }]
  const scan = actor => recallEntries({ entries }, {
    path: branch, compactedTurns: 1, scanText: '书展', roster, focusActors: [actor],
  })
  assert.deepEqual(scan('晴子'), [])
  branch[1].experiences = [promise('在河畔石阶集合。', ['书展'], { quote: '在河畔石阶' })]
  assert.deepEqual(scan('青叶'), entries)
  assert.deepEqual(scan('晴子'), [])
  branch[1].experiences[0].people.push('晴子')
  assert.deepEqual(scan('晴子'), entries)
})
