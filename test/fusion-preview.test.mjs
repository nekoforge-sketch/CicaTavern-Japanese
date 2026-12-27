import { test } from 'node:test'
import { Server } from 'node:http'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createApp } from '../server/http.mjs'

test('isolated F1 exposes its own identity and no sync, launcher helpers or shared ASR', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'f1-isolated-'))
  const app = createApp({ dataRoot: root, edition: 'release', isolatedPreview: true, proxy: 'off', sync: { timers: false }, workshop: { sources: [] } })
  const attempts = []
  const listen = Server.prototype.listen
  const mock = t.mock.method(Server.prototype, 'listen', function (port, ...args) {
    attempts.push(port)
    if (attempts.length === 1) {
      queueMicrotask(() => this.emit('error', Object.assign(new Error('occupied trial port'), { code: 'EADDRINUSE' })))
      return this
    }
    return listen.call(this, port, ...args)
  })
  const server = await app.listen({ host: '127.0.0.1', port: 0, listen: 'local' })
  mock.mock.restore()
  t.after(async () => {
    app.network.stop()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    await app.sync.stop()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  assert.ok(attempts.length >= 2)
  assert.ok(attempts.every(port => port >= 49152 && port <= 65535))
  assert.equal(server.address().port, attempts.at(-1))
  const base = 'http://127.0.0.1:' + server.address().port
  const req = (endpoint, post = false) => fetch(base + '/api/' + endpoint, {
    method: post ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-agent-tavern': '1' }, body: post ? '{}' : undefined,
  })
  const status = await (await req('status')).json()
  assert.match(status.features.appName, /F1/)
  assert.equal(status.dataRoot, root)
  for (const key of ['subscription', 'lan', 'codexDrawing', 'xiaoya']) assert.equal(status.features[key], false)
  assert.equal(status.features.updates, null)
  assert.equal(app.sync.serverPort(), null)
  assert.equal((await req('sync')).status, 200)
  assert.equal((await req('sync/find', true)).status, 403)
  assert.equal((await req('media/stt/local-start', true)).status, 403)
  assert.deepEqual(await (await req('media/stt/local-status')).json(), { available: false, running: false, model: '', device: '' })
})
