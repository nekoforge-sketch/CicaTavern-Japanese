import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forkChat, hideRound, rollbackTo, selectNode } from '../server/chats.mjs'
import { actorFixture, markers } from './actor-memory-fixture.mjs'

const apply = 'settle/apply'
const checkMarkers = (text, expected) => {
  for (const word of [markers.relation, markers.event]) assert.equal(text.includes(word), expected, word)
}

test('settlement validates the visible branch, cast and player before writing anything', async t => {
  const f = await actorFixture(t)
  const chat = await f.open('private')
  const turn = await f.run(chat)
  const before = await f.actor()
  const draft = await f.preview(chat)
  assert.equal(draft.sourceNodeId, turn.node.id)
  await f.post(chat, apply, { ...draft, sourceNodeId: undefined }, 409)
  await f.post(chat, apply, { ...draft, playerKey: f.other.id }, 409)
  await f.post(chat, apply, { ...draft, items: [...draft.items, { actorId: f.peer.id, summary: '不在场' }] }, 409)
  const edited = await f.get(chat)
  edited.playerActorId = f.other.id
  await f.store.saveChat(edited)
  await f.post(chat, apply, draft, 409)
  edited.playerActorId = f.pc.id
  edited.actorIds.push(f.peer.id)
  await f.store.saveChat(edited)
  await f.post(chat, apply, draft, 409)
  edited.actorIds.pop()
  await f.store.saveChat(edited)
  await f.run(chat, '今天换个话题。', '灯里抬起头。', { parentId: 'root' })
  await f.post(chat, apply, draft, 409)
  assert.deepEqual(await f.actor(), before)
  assert.equal((await f.actor(f.peer)).chronicle.length, 0)
})

test('settlement rejects hidden evidence even when the active leaf is unchanged', async t => {
  const f = await actorFixture(t)
  const chat = await f.open()
  const a = await f.run(chat)
  await f.run(chat)
  const draft = await f.preview(chat)
  const fresh = await f.get(chat)
  hideRound(fresh, a.node.id, true)
  await f.store.saveChat(fresh)
  await f.post(chat, apply, draft, 409)
  assert.equal((await f.actor()).chronicle.length, 0)
})

test('concurrent confirmations and a new preview of the same node apply only once, including world events', async t => {
  const f = await actorFixture(t)
  await f.store.actors.save(f.npc.id, { sheets: { coc7: { hp: 9 } } })
  const chat = await f.open()
  const turn = await f.run(chat)
  const worldEvents = [{ comment: '小城', keys: ['白塔'], content: '白塔旁开了新书店。' }]
  const draft = await f.preview(chat, { worldEvents })
  draft.items[0].hpDelta = -2
  draft.items[0].relation.targetKey = f.other.id
  const results = await Promise.all([f.post(chat, apply, draft), f.post(chat, apply, draft)])
  assert.equal(results.reduce((sum, row) => sum + row.count, 0), 1)
  assert.equal(results.reduce((sum, row) => sum + row.worldCount, 0), 1)
  await f.restart()
  const second = await f.preview(chat, { worldEvents })
  const again = await f.post(chat, apply, second)
  assert.equal(again.count, 0)
  assert.equal(again.worldCount, 0)
  const a = await f.actor()
  assert.equal(a.chronicle.length, 1)
  assert.equal(a.chronicle[0].sourceNodeId, turn.node.id)
  assert.equal(a.sheets.coc7.hp, 7)
  assert.equal(a.relations[f.pc.id].impression, markers.relation)
  assert.equal(a.relations[f.other.id], undefined)
  assert.equal((await f.store.listBooks()).filter(b => b.name.includes('纪事')).length, 1)
})

test('a settled branch survives restart, disappears on rollback and rebuild, and returns only on its own history', async t => {
  const f = await actorFixture(t)
  const chat = await f.open()
  const a = await f.run(chat)
  await f.post(chat, apply, await f.preview(chat))
  await f.restart()
  checkMarkers((await f.run(chat)).sent, true)
  const fork = forkChat(await f.get(chat), a.node.id)
  await f.store.saveChat(fork)
  checkMarkers((await f.run(fork)).sent, true)
  await f.post(chat, 'preset')
  const b = await f.run(chat, '灯里，海鸥书签呢？', markers.greeting, { parentId: 'root' })
  checkMarkers(b.sent, false)
  await f.post(chat, 'preset')
  checkMarkers((await f.run(chat)).sent, false)
  const second = '只在图书馆轻声交谈。'
  const otherEvent = '午后修好了借书卡。'
  await f.post(chat, apply, await f.preview(chat, { summary: otherEvent, impression: second }))
  const inB = await f.run(chat)
  assert.ok(inB.sent.includes(second))
  checkMarkers(inB.sent, false)
  const reopened = await f.get(chat)
  selectNode(reopened, a.node.id)
  await f.store.saveChat(reopened)
  const back = await f.run(chat)
  checkMarkers(back.sent, true)
  assert.ok(!back.sent.includes(second) && !back.sent.includes(otherEvent))
  const hidden = await f.get(chat)
  hideRound(hidden, a.node.id, true)
  await f.store.saveChat(hidden)
  checkMarkers((await f.run(chat)).sent, false)
})

test('private settlement never becomes shared through a new chat, a saved actor or a keyword', async t => {
  const f = await actorFixture(t)
  const chat = await f.open('private')
  await f.run(chat)
  await f.post(chat, apply, await f.preview(chat))
  const a = await f.actor()
  await f.store.actors.save(a.id, { ...a, group: '同学' })
  checkMarkers((await f.run(chat)).sent, true)
  for (const pc of [f.pc, f.other, null]) {
    for (const type of ['private', 'story', 'group']) {
      const opened = await f.open(type, pc)
      checkMarkers(opened.systemPrompt, false)
      checkMarkers((await f.run(opened, '灯里，海鸥书签？')).sent, false)
    }
  }
})

test('settling an ancestor later cannot replace a more recent relationship in the same story', async t => {
  const f = await actorFixture(t)
  const c = await f.open('private')
  const early = await f.run(c)
  const later = await f.run(c)
  await f.post(c, apply, await f.preview(c))
  const move = async id => {
    const chat = await f.get(c)
    if (id === early.node.id) rollbackTo(chat, id)
    else selectNode(chat, id)
    await f.store.saveChat(chat)
  }
  await move(early.node.id)
  const firstImpression = '第一次见面，仍然客气。'
  await f.post(c, apply, await f.preview(c, { summary: '在站台初次打招呼。', impression: firstImpression }))
  const start = await f.run(c)
  assert.ok(start.sent.includes(firstImpression) && !start.sent.includes(markers.relation))
  await move(later.node.id)
  await f.restart()
  const last = await f.run(c)
  assert.ok(last.sent.includes(markers.relation) && !last.sent.includes(firstImpression))
})

test('in group chat a private settlement on the player and NPC cards stays with its witness', async t => {
  const f = await actorFixture(t)
  const c = await f.open('group')
  await f.run(c)
  const preview = await f.preview(c)
  preview.items.push({ actorId: f.pc.id, summary: markers.event, pinned: true })
  await f.post(c, apply, preview)
  checkMarkers((await f.run(c, '灯里，海鸥书签呢？')).sent, true)
  checkMarkers((await f.run(c, '纱月，海鸥书签呢？')).sent, false)
  checkMarkers((await f.run(c, '灯里、纱月，都听到了吗？')).sent, false)
})

for (const share of ['player', 'public']) {
  test('explicit sharing ' + share + ' respects player identity and the source story boundary', async t => {
    const f = await actorFixture(t)
    const chat = await f.open('private')
    await f.run(chat)
    const draft = await f.preview(chat)
    draft.items[0].share = share
    await f.post(chat, apply, draft)
    const same = await f.run(await f.open('private'))
    checkMarkers(same.sent, true)
    const other = await f.run(await f.open('story', f.other), '灯里，海鸥书签呢？')
    assert.equal(other.sent.includes(markers.event), share === 'public')
    assert.equal(other.sent.includes(markers.relation), false)
    const fork = forkChat(await f.get(chat), 'root')
    await f.store.saveChat(fork)
    await f.post(fork, 'preset')
    checkMarkers((await f.run(fork)).sent, false)
  })
}

test('manually locked relationships and unmarked legacy background survive settlement', async t => {
  const f = await actorFixture(t)
  const legacy = { label: '悠', locked: true, impression: '始终称呼为悠先生。' }
  const background = '从小住在北边的灯塔。'
  await f.store.actors.save(f.npc.id, { relations: { [f.pc.id]: legacy }, chronicle: [{ summary: background, pinned: true }] })
  const c = await f.open('private')
  await f.run(c)
  await f.post(c, apply, await f.preview(c))
  const saved = await f.actor()
  assert.equal(saved.relations[f.pc.id].impression, legacy.impression)
  assert.equal(saved.chronicle.length, 2)
  const next = await f.run(c)
  assert.ok(next.sent.includes(legacy.impression) && !next.sent.includes(markers.relation))
  const other = await f.open('story', f.other)
  assert.ok(other.systemPrompt.includes(background) && !other.systemPrompt.includes(legacy.impression))
})
