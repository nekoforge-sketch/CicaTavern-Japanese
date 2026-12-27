import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createStore } from '../server/store.mjs'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createChat, hideRound, selectNode } from '../server/chats.mjs'
import { createEngine } from '../server/engine.mjs'
import { sceneChoiceHeading } from '../server/scene-response.mjs'
import { previewSavePc, applySavePc, previewSaveNpcs, applySaveNpcs } from '../server/chat-cast-save.mjs'
import { originalEntrySource, originalEntryVisibility, originalHistoryPolicy, originalHistoryVisibility } from '../server/original-visibility.mjs'
import { createItems } from '../server/sync/items.mjs'
import { createArtStyles, spriteFiles } from '../server/art-styles.mjs'
import { createCardPacks } from '../server/card-pack.mjs'
import { createScenes } from '../server/scenes.mjs'

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'tavern-fusion-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4 }))
  const store = createStore(root)
  await store.init()
  const card = normalizeCard({ spec: 'chara_card_v2', data: { name: '夜间车站', first_mes: '车站开门了。' } })
  card.media = { ...card.media, roster: [{ id: 'akari001', name: '明里', aliases: '小明' }] }
  await store.saveCard(card)
  return { root, store, card }
}

const ticket = p => ({ operationId: p.operationId, sourceNodeId: p.sourceNodeId, expectedTipId: p.branchTipId })
const refusal = code => error => error.status === 409 && error.code === code
const guide = '明里：「我在这里等你。」'
const twin = '夜野：「末班车停运了。」'
const engine = { askHelper: async () => JSON.stringify({ candidates: [
  { name: '明里', summary: '车站向导', sourceNodeId: 'a1', snippet: guide },
  { name: '夜野', summary: '另一条线的同行者', sourceNodeId: 'b1', snippet: twin },
] }) }

async function meeting(t) {
  const state = await setup(t)
  const { store, card } = state
  const chat = await createChat(store, card.id)
  chat.names.user = '秋绪'
  chat.nodes.root.sel = 'u1'
  chat.nodes.u1 = { id: 'u1', role: 'user', parent: 'root', text: '有人在吗？', sel: 'a1' }
  for (const [id, text] of [['a1', guide], ['b1', twin]]) {
    chat.nodes[id] = { id, role: 'assistant', parent: 'u1', text, display: text, state: {}, sel: null }
  }
  await store.saveChat(chat)
  return { ...state, chatId: chat.id, chat }
}

test('reusable protagonist and branch-only supporting actor survive a store reopen and a second story', async t => {
  const { store, root, card, chatId } = await meeting(t)
  const rulebooks = { read: async () => null }
  const pc = await previewSavePc({ store, rulebooks, chatId })
  const body = { ...ticket(pc), profile: { name: '秋绪', summary: '常去车站的旅人' }, chronicle: pc.candidate.chronicle, bindToChat: true }
  const saved = await applySavePc({ store, rulebooks, chatId, body })
  const again = await applySavePc({ store, rulebooks, chatId, body })
  assert.equal(again.actor.id, saved.actor.id)
  const preview = await previewSaveNpcs({ store, chatId, engine, focusName: '明里' })
  assert.ok(!preview.candidates.some(row => row.name === '夜野'))
  const picked = preview.candidates.find(row => row.name === '明里')
  assert.ok(picked)
  const payload = { ...ticket(preview), bindToChat: true, items: [{ ...picked, selected: true, resolution: 'create' }] }
  const result = await applySaveNpcs({ store, chatId, body: payload })
  const id = result.saved[0].actor.id
  const reopened = createStore(root)
  await reopened.init()
  const loaded = await reopened.getChat(chatId)
  assert.equal(loaded.playerActorId, saved.actor.id)
  assert.ok(loaded.actorIds.includes(id))
  assert.ok(!loaded.actorIds.includes(saved.actor.id))
  assert.equal((await reopened.actors.list()).length, 2)
  const next = await createChat(reopened, card.id, 0, null, { playerActorId: loaded.playerActorId, actorIds: [id] })
  assert.equal(next.names.user, '秋绪')
  assert.ok(next.actorIds.includes(id))
  assert.match(next.systemPrompt, /常去车站的旅人/)
  assert.match(next.systemPrompt, /明里/)
  await assert.rejects(applySavePc({ store: reopened, rulebooks, chatId, body: { ...body, operationId: '1234567890abcdef1234567890abcdef' } }), refusal('DUPLICATE_NAME'))
  assert.equal((await reopened.actors.list()).length, 2)
})

test('a preview cannot save a person from a sibling branch or after the branch changes', async t => {
  const { store, chatId, chat } = await meeting(t)
  await assert.rejects(previewSaveNpcs({ store, chatId, engine, nodeId: 'b1' }), refusal('NOT_IN_ACTIVE_BRANCH'))
  const p = await previewSaveNpcs({ store, chatId, engine, focusName: '明里' })
  const items = p.candidates.map(c => ({ ...c, selected: true, resolution: 'create' }))
  assert.deepEqual(items.map(c => c.name), ['明里'])
  selectNode(chat, 'b1')
  await store.saveChat(chat)
  await assert.rejects(applySaveNpcs({ store, chatId, body: { ...ticket(p), items } }), refusal('BRANCH_CHANGED'))
  assert.equal((await store.actors.list()).length, 0)
})

test('actor previews never use hidden dialogue as evidence', async t => {
  const { store, chatId, chat } = await meeting(t)
  const shown = await previewSaveNpcs({ store, chatId, engine, focusName: '明里' })
  const npc = shown.candidates.find(c => c.name === '明里')
  const stale = { ...ticket(shown), items: [{ ...npc, selected: true, resolution: 'create' }] }
  hideRound(chat, 'a1', true)
  await store.saveChat(chat)
  const hidden = await previewSaveNpcs({ store, chatId, engine, focusName: '明里' })
  assert.ok(!hidden.candidates.some(c => c.name === '明里'))
  await assert.rejects(applySaveNpcs({ store, chatId, body: stale }), refusal('BRANCH_CHANGED'))
  assert.equal((await store.actors.list()).length, 0)
  hideRound(chat, 'a1', false)
  await store.saveChat(chat)
  const restored = await previewSaveNpcs({ store, chatId, engine, focusName: '明里' })
  assert.ok(restored.candidates.some(c => c.name === '明里'))
})

test('a role, event or source change invalidates private original-story evidence and history', () => {
  const entry = { uid: 'arrival', comment: '到站', content: '停运的真正原因', enabled: true, constant: true }
  const source = originalEntrySource('rail', entry)
  const policy = { bookId: 'rail', entryId: source.entryId, versionId: 'v1', reviewedSourceHash: source.sourceHash,
    scope: 'person', personIds: ['guide'], afterEventId: 'last-train', sourceRevealAt: 20 }
  const relationship = { versionId: 'v1', bookId: 'novel', entryVisibility: [policy] }
  const state = { versionId: 'v1', characterId: 'guide', snapshot: { bookId: 'novel', end: 24 }, outcomes: { 'last-train': 'completed' } }
  const visible = (s, row = entry) => originalEntryVisibility(s, 'rail', row, { relationship }).allowed
  assert.equal(visible(state), true)
  assert.equal(visible({ ...state, outcomes: {} }), false)
  assert.equal(visible({ ...state, characterId: 'visitor' }), false)
  assert.equal(visible(state, { ...entry, content: '未经确认的新原因' }), false)
  assert.equal(visible({ ...state, snapshot: { ...state.snapshot, end: 14 } }), false)
  const node = { id: 'a1', role: 'assistant', text: guide }
  const scope = { relationship, contextKey: 'guide-a' }
  node.originalVisibility = originalHistoryPolicy(state, node, scope)
  assert.ok(originalHistoryVisibility(state, node, scope).allowed)
  assert.ok(!originalHistoryVisibility(state, node, { ...scope, contextKey: 'guide-b' }).allowed)
})

test('a voluntary gap in a conversation does not request extra choices, a required format still does', async t => {
  const { store, chat } = await meeting(t)
  const engine = createEngine(store, { proxy: null })
  const tip = activePath(chat).at(-1)
  chat.presetId = ''
  chat.systemPrompt = sceneChoiceHeading + '\n<choices>\nA. …\n</choices>'
  assert.equal(engine.missesChoices(chat, tip), false)
  assert.equal(engine.missesChoices(chat, tip, true), true)
  assert.equal(engine.missesChoices(chat, { ...tip, hidden: true }, true), false)
  assert.equal(engine.missesChoices({ ...chat, original: { id: 'rail' } }, tip, true), false)
  assert.equal(engine.missesChoices(chat, { ...tip, cocCheck: {} }, true), false)
  assert.equal((await store.getSettings()).autoFillChoices, 'preset')
  for (const policy of [true, false, 'preset']) {
    await store.saveSettings({ autoFillChoices: policy })
    assert.equal((await store.getSettings()).autoFillChoices, policy)
  }
  chat.systemPrompt = '结尾必须有 <choices>…</choices> 块。'
  assert.equal(engine.missesChoices(chat, tip), true)
  assert.equal(engine.missesChoices(chat, tip, false), false)
  assert.equal(engine.missesChoices({ ...chat, original: { id: 'rail' } }, tip), false)
  assert.equal(engine.missesChoices(chat, { ...tip, cocCheck: {} }), false)
})

test('the portable settings keep language choices but omit local speech and embedding configuration', async t => {
  const { root, store } = await setup(t)
  const raw = { uiLanguage: 'zh', localEmbedding: { url: 'http://127.0.0.1:11434', model: 'fixture' },
    media: { sttUrl: 'http://127.0.0.1:1', sttLocalModel: 'local-fixture', ttsUrl: 'http://127.0.0.1:2', extra: 'kept' } }
  const items = createItems({ ...store, getSettings: async () => structuredClone(raw) }, { root: path.join(root, 'sync') })
  const portable = await items.readDoc('settings', { kinds: new Set(['settings', 'providers']) })
  assert.equal(portable.uiLanguage, raw.uiLanguage)
  assert.equal(portable.media.extra, 'kept')
  assert.ok(!Object.hasOwn(portable, 'localEmbedding'))
  for (const k of ['sttUrl', 'sttLocalModel', 'ttsUrl']) assert.ok(!Object.hasOwn(portable.media, k))
})

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const image = 'data:image/png;base64,' + png
const entryId = 'akari001'
async function outfit(t) {
  const { store, card } = await setup(t)
  const history = []
  const scenes = createScenes(store, { media: {}, history: { push: async (id, slot, row) => history.push({ id, slot, row }) } })
  await scenes.setSprite(card.id, entryId, Buffer.from(png, 'base64'))
  await scenes.setNamedOutfit(card.id, entryId, '冬装', image)
  const file = path.join(store.dirs.cards, card.id, 'sprites.json')
  const load = async () => JSON.parse(await readFile(file, 'utf8'))
  const data = await load()
  const [key, set] = Object.entries(data.outfits[entryId])[0]
  return { store, card, scenes, history, file, load, data, key, set }
}

test('changing an outfit or removing its expression preserves a shared base sprite and its history', async t => {
  const { store, card, scenes, history, file, load, data, set } = await outfit(t)
  const base = data.sprites[entryId]
  const bytes = () => readFile(path.join(store.dirs.cards, card.id, 'sprites', base.file))
  set.sprite = { ...base }
  set.expressions.smile = { ...base }
  await writeFile(file, JSON.stringify(data))
  assert.equal(spriteFiles(data).filter(f => f === base.file).length, 3)
  await scenes.setNamedOutfit(card.id, entryId, '冬装', image)
  assert.equal(history.length, 1)
  assert.deepEqual(history[0].row.buffer, await bytes())
  await scenes.removeOutfitExpression(card.id, entryId, set.id, 'smile')
  assert.deepEqual(await bytes(), Buffer.from(png, 'base64'))
  assert.equal(spriteFiles(await load()).filter(f => f === base.file).length, 1)
})

test('a style pack for only a named outfit adds a second style and keeps the original as default', async t => {
  const { store, card, load, key, set } = await outfit(t)
  const artStyles = createArtStyles(store)
  const packs = createCardPacks(store, { artStyles })
  const style = { id: 'snow', name: '初雪' }
  const sprite = { styles: { snow: { file: 'winter-snow.png' } } }
  const outfits = { [entryId]: { [key]: { id: set.id, name: set.name, sprite } } }
  const manifest = { parts: ['sprites'], styles: [style], outfits }
  await packs.restore(card.id, { manifest, file: async name => name === 'sprites/winter-snow.png' ? Buffer.from(png, 'base64') : null })
  const saved = (await load()).outfits[entryId][key].sprite
  assert.equal(saved.file, set.sprite.file)
  assert.ok(saved.styles?.snow?.file)
  assert.deepEqual((await artStyles.read(card.id)).styles.map(row => row.id), ['default', 'snow'])
})
