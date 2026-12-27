// Native end-to-end Realtime WebSocket proxy (Qwen-Realtime / OpenAI Realtime).
// Bridges browser PCM16 WebSocket (/api/voice/realtime) <-> upstream provider WSS
// without exposing API keys to the page and without any external ws dependency.
import { createHash, randomUUID } from 'node:crypto'
import { msg } from '../i18n.mjs'
import { buildRealtimeContext, realtimeBranchScope } from './realtime-context.mjs'
import { createRealtimeTurns, bindRealtimeBranch } from './realtime-turns.mjs'
import { createSceneChannel } from './scene-channel.mjs'
import { QIANWEN_URLS } from './cloud.mjs'

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export function realtimeEndpoint(provider, model) {
  const raw = String(provider?.baseURL ?? '').trim()
  if (!raw) throw new Error(msg`实时语音供应商缺少接口地址`)
  const url = new URL(raw)
  const encoded = encodeURIComponent(model)
  if (/dashscope-intl\.aliyuncs\.com/i.test(url.hostname)) {
    return `wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=${encoded}`
  }
  if (/dashscope\.aliyuncs\.com|qianwenaiapi\.com/i.test(url.hostname)) {
    return `wss://${url.host}/api-ws/v1/realtime?model=${encoded}`
  }
  const wsProto = url.protocol === 'http:' ? 'ws:' : 'wss:'
  let pathname = url.pathname.replace(/\/+$/, '')
  if (!/\/realtime$/i.test(pathname)) {
    pathname = pathname ? `${pathname}/realtime` : '/v1/realtime'
  }
  return `${wsProto}//${url.host}${pathname}?model=${encoded}`
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8')
  const len = data.length
  let header
  if (len < 126) {
    header = Buffer.alloc(2)
    header[0] = 0x80 | opcode
    header[1] = len
  } else if (len < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(len, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(len), 2)
  }
  return Buffer.concat([header, data])
}

export function acceptWebSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key']
  if (!key || String(req.headers.upgrade ?? '').toLowerCase() !== 'websocket') {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n')
    socket.destroy()
    return null
  }
  const accept = createHash('sha1').update(`${key}${WS_MAGIC}`).digest('base64')
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '',
    '',
  ].join('\r\n'))

  let buffer = head && head.length ? Buffer.from(head) : Buffer.alloc(0)
  let closed = false
  let fragOpcode = 0
  let fragChunks = []
  const handlers = { message: null, close: null }

  function sendText(text) {
    if (closed || socket.destroyed) return
    socket.write(encodeFrame(0x1, text))
  }

  function sendJson(obj) {
    sendText(JSON.stringify(obj))
  }

  function close(code = 1000, reason = '') {
    if (closed) return
    closed = true
    if (!socket.destroyed) {
      const msgBuf = Buffer.from(String(reason).slice(0, 120), 'utf8')
      const body = Buffer.alloc(2 + msgBuf.length)
      body.writeUInt16BE(code, 0)
      msgBuf.copy(body, 2)
      try { socket.end(encodeFrame(0x8, body)) } catch { socket.destroy() }
    }
    handlers.close?.()
  }

  function drain() {
    while (buffer.length >= 2 && !closed) {
      const b0 = buffer[0]
      const b1 = buffer[1]
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let len = b1 & 0x7f
      let offset = 2
      if (len === 126) {
        if (buffer.length < 4) return
        len = buffer.readUInt16BE(2)
        offset = 4
      } else if (len === 127) {
        if (buffer.length < 10) return
        const big = buffer.readBigUInt64BE(2)
        if (big > 16n * 1024n * 1024n) { close(1009, 'Message too big'); return }
        len = Number(big)
        offset = 10
      }
      const need = offset + (masked ? 4 : 0) + len
      if (buffer.length < need) return
      let payload = buffer.subarray(offset + (masked ? 4 : 0), need)
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4)
        payload = Buffer.from(payload)
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
      }
      buffer = buffer.subarray(need)

      if (opcode === 0x8) { close(1000); return }
      if (opcode === 0x9) { if (!socket.destroyed) socket.write(encodeFrame(0xA, payload)); continue }
      if (opcode === 0xA) continue

      if (opcode === 0x0) {
        fragChunks.push(payload)
        if (fin) {
          const full = Buffer.concat(fragChunks)
          const op = fragOpcode
          fragOpcode = 0
          fragChunks = []
          if (op === 0x1) handlers.message?.(full.toString('utf8'))
        }
        continue
      }
      if (!fin) {
        fragOpcode = opcode
        fragChunks = [payload]
        continue
      }
      if (opcode === 0x1) handlers.message?.(payload.toString('utf8'))
    }
  }

  socket.on('data', chunk => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk
    drain()
  })
  socket.on('error', () => close(1006))
  socket.on('close', () => {
    if (!closed) {
      closed = true
      handlers.close?.()
    }
  })
  if (buffer.length) drain()

  return {
    sendText,
    sendJson,
    close,
    onMessage(fn) { handlers.message = fn },
    onClose(fn) { handlers.close = fn; if (closed) fn() },
  }
}

export function createRealtimeVoice({ media, providers, store, isRunning, onSaved }) {
  return async function handleUpgrade(req, socket, head) {
    const client = acceptWebSocket(req, socket, head)
    if (!client) return

    const url = new URL(req.url, 'http://localhost')
    const chatId = url.searchParams.get('chatId') || ''
    let upstream = null
    let upstreamOpen = false
    const pending = []

    const fail = message => {
      client.sendJson({ type: 'tavern.error', message })
      client.close(1011, 'Realtime error')
    }

    try {
      const m = await media.settings()
      const providerId = m.realtimeProvider
      const model = m.realtimeModel || 'qwen-audio-3.0-realtime-plus'
      const provider = providerId === 'voice:qianwen-payg'
        ? { name: '千问 AI 平台（按量付费）', baseURL: QIANWEN_URLS.payg, apiKey: await media.realtimePaygKey() }
        : (await providers()).find(p => p.id === providerId)
      if (!provider) {
        return fail(providerId
          ? msg`实时语音选的供应商已删除：请在「设置 → 模型总控」重新选择`
          : msg`还没选实时语音供应商：请在「设置 → 模型总控 → 连续语音对话模式」里选择`)
      }
      if (!provider.apiKey) {
        return fail(msg`实时语音供应商「${provider.name}」还没有填写 API Key`)
      }

      const targetUrl = realtimeEndpoint(provider, model)
      const hostname = new URL(targetUrl).hostname
      const isDashScope = /(?:^|\.)(?:dashscope(?:-intl)?\.aliyuncs\.com|qianwenaiapi\.com)$/i.test(hostname)
      const qwenAudio = isDashScope && /^qwen-audio-/i.test(model)
      const headers = {
        ...(provider.headers && typeof provider.headers === 'object' ? provider.headers : {}),
        Authorization: `Bearer ${provider.apiKey}`,
        ...(isDashScope ? {} : { 'OpenAI-Beta': 'realtime=v1' }),
      }

      const branch = await bindRealtimeBranch({
        store, chatId, node: url.searchParams.get('nodeId'), tip: url.searchParams.get('tipId'),
        session: randomUUID(), model, scopeOf: realtimeBranchScope, notify: event => client.sendJson(event), isRunning, onSaved,
      })
      const instructions = await buildRealtimeContext(store, chatId, branch.head(), url.searchParams)
      const turnError = err => {
        if (err.branchChanged) {
          client.sendJson({ type: 'tavern.branch_changed', chatId })
          client.close(1000, 'Story branch changed')
        } else fail(err.message || msg`实时语音回合保存失败`)
      }
      const turns = createRealtimeTurns({
        save: branch.save, onError: turnError,
        onWarning: message => client.sendJson({ type: 'error', error: { message } }),
      })
      let finishing = false
      upstream = new WebSocket(targetUrl, { headers })
      const scene = createSceneChannel({
        initialMode: url.searchParams.get('narration'), instructions, qwenAudio,
        notify: event => { turns.cue(event); client.sendJson(event) },
        sendUpstream: event => upstream.send(JSON.stringify(event)),
      })

      upstream.addEventListener('open', () => {
        const session = {
          modalities: ['text', 'audio'],
          input_audio_format: qwenAudio ? 'pcm' : 'pcm16',
          output_audio_format: qwenAudio ? 'pcm' : 'pcm16',
          turn_detection: {
            type: 'server_vad',
            threshold: 0.5,
            prefix_padding_ms: 300,
// Allow a natural pause inside a Qwen utterance. Barge-in still fires on speech onset.
            silence_duration_ms: qwenAudio ? 1000 : 600,
          },
        }
        if (!isDashScope) session.input_audio_transcription = { model: 'whisper-1' }
        if (m.realtimeVoice) session.voice = m.realtimeVoice
        Object.assign(session, scene.sessionFields())
        if (!session.tools.length) delete session.tools
        upstream.send(JSON.stringify({ type: 'session.update', session }))
      })

      upstream.addEventListener('message', event => {
        if (typeof event.data === 'string') {
          let data
          try { data = JSON.parse(event.data) } catch { return }
          if (!data.type && data.code && data.message) return fail(String(data.code) + ' · ' + String(data.message))
          if (!upstreamOpen && data.type === 'error') return fail(data.error?.message || data.message || msg`实时语音连接出错`)
          if (!upstreamOpen && data.type === 'session.updated') {
            upstreamOpen = true
            client.sendJson({ type: 'tavern.ready', model, provider: provider.name })
            while (pending.length) upstream.send(pending.shift())
          }
          client.sendText(event.data)
          scene.incoming(data)
          turns.incoming(data)
        }
      })

      upstream.addEventListener('error', () => {
        client.sendJson({ type: 'tavern.error', message: msg`连接实时语音服务失败，请检查供应商地址、Key 与模型名（${model}）` })
      })

      upstream.addEventListener('close', event => {
        client.close(1000, event.reason || '')
      })

      client.onMessage(text => {
        if (!upstream) return
        let event
        try { event = JSON.parse(text) } catch { return }
        if (['tavern.played', 'tavern.unplayed', 'tavern.narrated'].includes(event.type)) {
          turns.playback(event)
          return
        }
        if (event.type === 'tavern.finish') {
          if (!finishing) {
            finishing = true
            turns.finish().then(() => {
              client.sendJson({ type: 'tavern.finished', chatId, nodeId: branch.head() })
            }, turnError)
          }
          return
        }
        if (finishing) return
        if (event.type === 'tavern.narration_mode') {
          if (upstreamOpen) scene.configure(event.mode)
          return
        }
        if (upstreamOpen && upstream.readyState === WebSocket.OPEN) {
          upstream.send(text)
        } else if (pending.length < 200) {
          pending.push(text)
        }
      })

      client.onClose(() => {
        try { upstream?.close() } catch {}
      })
    } catch (error) {
      if (error?.branchChanged) client.sendJson({ type: 'tavern.branch_changed', chatId })
      fail(error?.message || msg`实时语音初始化失败`)
    }
  }
}
