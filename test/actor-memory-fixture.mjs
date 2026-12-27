// F1: capture requests from the real engine and exercise the same preview/apply routes as the page.
import { createServer } from 'node:http'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { normalizeCard } from '../server/cards.mjs'
import { activePath, createActorGroupChat, createChat } from '../server/chats.mjs'
import { createApp } from '../server/http.mjs'
import { normalizeProvider } from '../server/providers.mjs'
import { createStore } from '../server/store.mjs'

export const markers = {
  event: '两人在白塔门口交换了海鸥书签。',
  relation: '只在放学后才用小船长这个昵称。',
  greeting: '灯里举起她的课本。「おはよう。」',
}
export const annotation = rows => '<turn_memory>' + JSON.stringify(rows) + '</turn_memory>'

export async function actorFixture(t) {
  const temp = await realpath(tmpdir())
  const root = await mkdtemp(path.join(temp, 'cica-actor-memory-'))
  let reply = ''
  const requests = []
  const model = createServer(async (req, res) => {
    let text = ''
    req.setEncoding('utf8')
    for await (const chunk of req) text += chunk
    const body = JSON.parse(text)
    requests.push(body.messages)
    const content = reply
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunks = Array.isArray(content) ? content : [content]
      chunks.forEach((part, i) => {
        const finish_reason = i === chunks.length - 1 ? 'stop' : null
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: part }, finish_reason }] }) + '\n\n')
      })
      res.end('data: [DONE]\n\n')
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] }))
    }
  })
  let app, server
  const close = async s => {
    if (!s?.listening) return
    await new Promise(resolve => {
      s.close(resolve)
      s.closeAllConnections()
    })
  }
  const shutdown = async () => {
    await close(server)
    await app?.sync?.stop?.()
    await app?.network?.stop?.()
  }
  t.after(async () => {
    await shutdown()
    await close(model)
    const target = await realpath(root)
    assert.equal(path.dirname(target), temp)
    assert.match(path.basename(target), /^cica-actor-memory-[\w-]+$/)
    await rm(target, { recursive: true, force: true, maxRetries: 3 })
  })
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  const init = createStore(root)
  await init.init()
  const provider = normalizeProvider({
    name: 'offline', api: 'openai-completions', baseURL: 'http://127.0.0.1:' + model.address().port + '/v1',
    apiKey: 'fixture-only', models: [{ id: 'test' }],
  })
  await init.saveProviders([provider])
  await init.saveSettings({ privacyNotice: 1, cdnLibraries: false, subscription: 'off', model: provider.id + '/test',
    memory: { enabled: true, tidy: { enabled: false, every: 10, model: 'helper' }, budget: 1500 } })
  const pc = await init.actors.save(null, { kind: 'pc', name: '悠', summary: '住在小城。' })
  const npc = await init.actors.save(null, { kind: 'npc', name: '灯里', summary: '喜欢用蓝色墨水写信。', speechStyle: '喜欢说日语。' })
  const peer = await init.actors.save(null, { kind: 'npc', name: '纱月' })
  const other = await init.actors.save(null, { kind: 'pc', name: '遥' })
  const card = normalizeCard({ spec: 'chara_card_v2', data: {
    name: '沿海慢车', description: '小城里的日常。', first_mes: '灯里在车站等你。',
  } })
  await init.saveCard(card)
  const start = async () => {
    app = createApp({ dataRoot: root, edition: 'release', isolatedPreview: true, proxy: 'off',
      sync: { timers: false }, workshop: { sources: [] }, update: { features: { updates: null } } })
    server = await app.listen({ host: '127.0.0.1', port: 0, listen: 'local' })
  }
  await start()
  const get = chat => app.store.getChat(chat.id)
  const actor = (who = npc) => app.store.actors.get(who.id)
  const open = (kind = 'story', player = pc) => {
    if (kind === 'assistant') return createChat(app.store, 'direct')
    const opts = { actorIds: kind === 'group' ? [npc.id, peer.id] : [npc.id], playerActorId: player?.id || '' }
    return kind === 'story' ? createChat(app.store, card.id, 0, null, opts) : createActorGroupChat(app.store, opts)
  }
  const post = async (chat, route, body = {}, expect = 200) => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/chats/' + chat.id + '/' + route, {
      method: 'POST', headers: { 'x-agent-tavern': '1', 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const data = await res.json()
    assert.equal(res.status, expect, route + ' ' + res.status + ' ' + (data.error ?? ''))
    return data
  }
  const run = async (chat, input = '灯里，早。', response = markers.greeting, options = {}) => {
    reply = response
    const start = requests.length
    const parentId = activePath(await get(chat)).at(-1).id
    const deltas = []
    const result = await app.engine.runTurn(chat.id, { parentId, input, ...options }, event => {
      if (event.type === 'delta') deltas.push(event.text)
    })
    const first = requests[start]
    assert.ok(first)
    const node = (await get(chat)).nodes[result.nodeId]
    return { node, streamed: deltas.join(''), count: requests.length - start, sent: JSON.stringify(first), tail: JSON.stringify(first.at(-1)), messages: first }
  }
  const preview = async (chat, { summary = markers.event, impression = markers.relation, worldEvents = [] } = {}) => {
    reply = JSON.stringify({ items: [{ actorId: npc.id, summary, keywords: ['海鸥书签'], relation: { bond: '同学', impression } }], worldEvents })
    const result = await post(chat, 'settle')
    const item = result.items.find(row => row.actorId === npc.id)
    assert.equal(item?.summary, summary)
    return { ...result, items: [item] }
  }
  const compact = (chat, text) => {
    reply = text
    return app.engine.compactChat(chat.id, { again: true })
  }
  return { pc, npc, other, peer, get, actor, run, post, open, preview, compact, requests,
    get store() { return app.store },
    restart: async () => { await shutdown(); await start() },
  }
}
