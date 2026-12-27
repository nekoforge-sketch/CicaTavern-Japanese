import { test } from 'node:test'
import assert from 'node:assert/strict'
import { activePath, hideRound, memoryView, saveMemory, selectNode } from '../server/chats.mjs'
import { actorFixture, annotation, markers } from './actor-memory-fixture.mjs'

const note = '约好私下说常体，保留悠さん。'
const detail = '悠给蓝色书签取名小鲸鱼。'
const rel = { people: ['灯里'], kind: '关系', basis: '亲历', state: '持续', note, quote: '私下可以说常体', keys: ['常体', '称呼'] }
const bookmark = { ...rel, kind: '事实', note: detail, quote: '书签叫小鲸鱼', keys: ['书签', '小鲸鱼'] }
const prose = '灯里点头。「私下可以说常体，还是叫悠さん。蓝色书签叫小鲸鱼。」'
const reply = prose + annotation([rel, bookmark])
const bookSentence = '灯里习惯把那枚蓝色书签叫作小鲸鱼。'
const summary = '<剧情存档>两人放学后在车站乘车回家，商量明天在小城见面。' + '海上的风很平静，月台上还有几位候车的人。'.repeat(13) + '</剧情存档>'
const book = '<记忆条目>\n[人物] 灯里的蓝色书签 | 灯里,小鲸鱼,书签\n' + bookSentence + '\n</记忆条目>'
const speak = (f, c) => f.run(c, '灯里，称呼和书签怎么办？', reply)

test('private chat recognises the sole speaker without repeating names and hides fragmented streaming tags', async t => {
  const f = await actorFixture(t)
  const c = await f.open('private')
  await f.run(c, '今天天气如何？', '今天是个好天气。')
  const spoken = '「书签叫小鲸鱼。」'
  const tag = annotation([bookmark, { ...rel, quote: '书签叫小鲸鱼', people: ['纱月'] }])
  const response = await f.run(c, '那这个呢？', [spoken + '<tu', 'rn_mem', tag.slice(9, -6), tag.slice(-6)])
  assert.equal(response.streamed, spoken)
  assert.equal(response.node.display, spoken)
  assert.deepEqual(response.node.experiences?.map(row => row.note), [detail])
  assert.ok((await f.run(c, '你还记得它吗？')).tail.includes(detail))
  const group = await f.open('group')
  await f.run(group, '今天天气如何？', '今天是个好天气。')
  const ambiguous = await f.run(group, '那这个呢？', spoken + annotation([bookmark]))
  assert.equal(ambiguous.node.experiences, undefined)
})

for (const type of ['story', 'private', 'group']) {
  test(type + ' stores two grounded records in one call and never displays internal markup', async t => {
    const f = await actorFixture(t)
    const c = await f.open(type)
    const a = await speak(f, c)
    assert.equal(a.count, 1)
    assert.ok(a.tail.includes('<turn_memory>'))
    if (type !== 'story') {
      assert.ok(!a.tail.includes('剧本目标') && !a.tail.includes('剧情选项') && !a.tail.includes('状态面板'))
    }
    assert.equal(a.streamed.trim(), prose)
    assert.equal(a.node.display.trim(), prose)
    assert.ok(!a.node.text.includes('turn_memory'))
    assert.deepEqual(a.node.experiences.map(row => row.note), [note, detail])
    await f.restart()
    assert.equal(memoryView(await f.get(c)).experiences.length, 2)
    const next = await f.run(c, type === 'group' ? '灯里，今天天气呢？' : '今天天气呢？', markers.greeting, { voiceTurn: true })
    assert.ok(next.tail.includes(note) && next.tail.includes(detail))
    assert.equal(next.messages.filter(m => JSON.stringify(m).includes('<turn_memory>')).length, 1)
    assert.equal((await f.actor()).chronicle.length, 0)
  })

  test(type + ' requests a memory book during compaction and recalls it after a cold reopen', async t => {
    const f = await actorFixture(t)
    const c = await f.open(type)
    await speak(f, c)
    for (let i = 0; i < 7; i++) await f.run(c, '灯里，天气怎么样？' + i)
    const before = f.requests.length
    await f.compact(c, summary + '\n' + book)
    assert.ok(JSON.stringify(f.requests[before].at(-1)).includes('<记忆条目>'))
    assert.equal(f.requests.length - before, 1)
    await f.restart()
    const tip = activePath(await f.get(c)).at(-1)
    assert.ok(tip.compaction.memory.entries.some(row => row.text === bookSentence))
    assert.ok(!tip.compaction.summary.includes(bookSentence))
    const result = await f.run(c, '灯里，蓝色书签有什么别称？')
    assert.ok(result.tail.includes(bookSentence))
    const saved = (await f.get(c)).nodes[result.node.parent]
    assert.equal(saved.recalled.length, 1)
    if (type === 'group') {
      const next = await f.run(c, '纱月，蓝色书签有什么别称？')
      assert.ok(!next.sent.includes(bookSentence) && !next.sent.includes(detail))
    }
  })
}

test('private chat reselects the current agreement for revisions, regeneration, branches and hiding', async t => {
  const f = await actorFixture(t)
  const c = await f.open('private')
  const first = await speak(f, c)
  const newer = '在学校恢复使用敬语。'
  const update = { ...rel, note: newer, quote: '在学校用敬语吧', replaces: first.node.id + '.0' }
  const second = await f.run(c, '灯里，在学校呢？', '灯里说「在学校用敬语吧」。' + annotation([update]))
  assert.equal(second.node.experiences?.[0]?.replaces, update.replaces)
  const probe = await f.run(c)
  assert.ok(probe.tail.includes(newer) && !probe.tail.includes(note))
  const b = await f.run(c, '灯里，早。', markers.greeting, { parentId: first.node.id })
  assert.ok(!b.sent.includes(newer) && b.tail.includes(note))
  const root = await f.run(c, '灯里，早。', markers.greeting, { parentId: 'root' })
  assert.ok(!root.sent.includes(newer) && !root.sent.includes(detail))
  const chat = await f.get(c)
  selectNode(chat, probe.node.id)
  hideRound(chat, second.node.id, true)
  await f.store.saveChat(chat)
  const regenerate = await f.run(c, '', markers.greeting, { userNodeId: probe.node.parent })
  assert.ok(!regenerate.sent.includes(newer) && regenerate.tail.includes(note))
  const restore = await f.get(c)
  hideRound(restore, second.node.id, false)
  await f.store.saveChat(restore)
  const again = await f.run(c)
  assert.ok(again.tail.includes(newer) && !again.tail.includes(note))
})

test('group chat chooses only records known to the people being addressed', async t => {
  const f = await actorFixture(t)
  const c = await f.open('group')
  await speak(f, c)
  const a = await f.run(c, '灯里，书签叫什么？')
  assert.ok(a.tail.includes(detail))
  const b = await f.run(c, '纱月，书签叫什么？')
  assert.ok(!b.sent.includes(detail) && !b.sent.includes(note))
  assert.ok(!(await f.run(c, '灯里、纱月，一起回答。')).tail.includes(note))
})

test('actor chat honours disabled long-term memory, ignores fabricated quotes and leaves the plain assistant alone', async t => {
  const f = await actorFixture(t)
  const c = await f.open('private')
  const invalid = await f.run(c, '灯里，早。', markers.greeting + annotation([rel]))
  assert.equal(invalid.node.experiences, undefined)
  assert.ok(!invalid.streamed.includes('turn_memory'))
  await speak(f, c)
  await f.run(c)
  const settings = await f.store.getSettings()
  await f.store.saveSettings({ ...settings, memory: { ...settings.memory, enabled: false } })
  const off = await speak(f, c)
  assert.ok(!off.sent.includes('<turn_memory>') && !off.sent.includes(detail))
  assert.equal(off.node.experiences, undefined)
  assert.equal(off.node.display.trim(), prose)
  await f.store.saveSettings(settings)
  const chat = await f.open('assistant')
  assert.ok(!chat.isActorChat)
  const raw = '示例代码 <turn_memory>[]</turn_memory>'
  const plain = await f.run(chat, '示例', raw)
  assert.ok(!plain.tail.includes('<turn_memory>'))
  assert.equal(plain.node.display.trim(), raw)
  assert.equal(plain.node.experiences, undefined)
})

test('a private aside in a group is not re-sent as raw dialogue, recent text or a stale summary to another listener', async t => {
  const f = await actorFixture(t)
  const c = await f.open('group')
  const secret = '青柠汽水'
  const row = { ...bookmark, note: '只有灯里知道暗号是青柠汽水。', quote: '暗号是青柠汽水', keys: ['暗号', secret] }
  await f.run(c, '灯里，只有你听得见，暗号是青柠汽水。', '灯里耳语。「记住了，青柠汽水。」' + annotation([row]))
  const outsider = await f.run(c, '纱月，你知道暗号吗？', '纱月摇了摇头。')
  assert.ok(!outsider.sent.includes(secret), 'private text in history')
  assert.ok((await f.run(c, '灯里，暗号是什么？', '灯里点头。')).sent.includes(secret))
  await f.compact(c, summary.replace('两人放学后', '灯里听到了青柠汽水的暗号。两人放学后') +
    '\n<记忆条目>\n[人物] 灯里的暗号 | 灯里,暗号\n只有灯里知道暗号是青柠汽水。\n</记忆条目>')
  await f.restart()
  const first = await f.run(c, '纱月，暗号？', '纱月摇了摇头。')
  assert.ok(!first.sent.includes(secret), 'private text in recap')
  assert.ok((await f.run(c, '灯里，暗号？', '灯里点头。')).sent.includes(secret))
  assert.ok(!(await f.run(c, '纱月，暗号？')).sent.includes(secret), 'private text in replay')
  const saved = await f.get(c)
  assert.ok(Object.values(saved.nodes).some(n => n.role === 'user' && n.text.includes(secret)))
})

test('a group can share one fact without sharing the aside in the same reply, even after a character leaves', async t => {
  const f = await actorFixture(t)
  const c = await f.open('group')
  const shared = { ...bookmark, people: ['灯里', '纱月'], quote: '周末去海洋馆', note: '周末大家约好去海洋馆。', keys: ['周末', '海洋馆'] }
  const aside = { ...bookmark, quote: '收件箱是雪橇', note: '私下把收件箱叫作雪橇。', keys: ['收件箱', '雪橇'] }
  await f.run(c, '灯里、纱月，周末有什么计划？', '纱月约大家周末去海洋馆。灯里悄悄说：「收件箱是雪橇。」' + annotation([shared, aside]))
  const ask = () => f.run(c, '纱月，周末和收件箱呢？', '纱月说「周末去海洋馆。」')
  const peer = await ask()
  assert.ok(peer.tail.includes(shared.note) && !peer.sent.includes('雪橇'))
  await f.run(c, '灯里，你还在吗？', '灯里道了别。')
  const updated = await f.get(c)
  updated.npcParticipants = [{ actorId: f.npc.id, name: f.npc.name, active: false }]
  await f.store.saveChat(updated)
  await f.restart()
  const implicit = await f.run(c, '还记得周末的事吗？', '纱月点头。')
  assert.ok(implicit.tail.includes(shared.note) && !implicit.sent.includes('雪橇'))
  const later = await ask()
  assert.ok(later.tail.includes(shared.note))
  assert.ok(!later.sent.includes('雪橇'))
})

test('private chat follows a manual change of meeting point, including on regeneration and reopen', async t => {
  const f = await actorFixture(t)
  const c = await f.open('private')
  const promise = { ...rel, kind: '约定', state: '待办', note: '灯里和悠明晚在枫桥南口见。', quote: '明晚在枫桥南口见', keys: ['见面', '枫桥南口'] }
  await f.run(c, '灯里，见面地点呢？', '灯里说「明晚在枫桥南口见。」' + annotation([promise]))
  for (let i = 0; i < 7; i++) await f.run(c)
  await f.compact(c, summary.replace('在车站乘车回家', '在枫桥南口见面') + '\n<记忆条目>\n[约定] 见面 | 灯里,见面\n灯里和悠明晚在枫桥南口见。\n</记忆条目>')
  const q = '灯里，明晚在哪里见面？'
  const first = await f.run(c, q)
  assert.ok(first.sent.includes('枫桥南口'))
  const revise = async place => {
    const chat = await f.get(c)
    const rows = memoryView(chat).entries.map(row => ({ ...row, edited: true, text: '灯里和悠明晚在' + place + '见。' }))
    assert.equal(rows.length, 1)
    saveMemory(chat, rows)
    await f.store.saveChat(chat)
  }
  await revise('柳堤北口')
  await f.restart()
  const again = await f.run(c, q, markers.greeting, { userNodeId: first.node.parent })
  assert.ok(!again.sent.includes('枫桥南口') && again.sent.includes('柳堤北口'))
  const next = await f.run(c, q)
  assert.ok(!next.sent.includes('枫桥南口') && next.sent.includes('柳堤北口'))
  await revise('枫桥南口')
  const back = await f.run(c, q)
  assert.ok(back.sent.includes('枫桥南口') && !back.sent.includes('柳堤北口'))
})
