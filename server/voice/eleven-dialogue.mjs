import http from 'node:http'
import https from 'node:https'
import { agentFor } from '../providers.mjs'

export const elevenUsesDialogueSocket = model => model === 'eleven_v4_turbo' || model === 'eleven_v3_conversational'

// Node's WebSocket handles framing, masking, fragmentation and TLS upgrade
// validation. For a configured proxy, use the same scoped agent as ordinary
// provider calls for the HTTP handshake (without changing global routing).
function websocketDispatcher(proxy) {
  return {
    dispatch(options, handler) {
      const url = new URL(options.path, options.origin)
      const transport = url.protocol === 'https:' ? https : http
      const request = transport.request(url, {
        method: 'GET', agent: agentFor(url, proxy),
        headers: { ...options.headers, Connection: 'Upgrade', Upgrade: 'websocket' },
      })
      handler.onConnect(reason => request.destroy(reason))
      request.once('upgrade', (response, socket, head) => {
        if (head.length) socket.unshift(head)
        handler.onUpgrade(response.statusCode, response.rawHeaders.map(s => Buffer.from(s, 'latin1')), socket)
      })
      request.once('response', response => {
        response.resume()
        const error = new Error('ElevenLabs WebSocket HTTP ' + response.statusCode)
        error.providerStatus = response.statusCode
        handler.onError(error)
      })
      request.once('error', error => handler.onError(error))
      request.end()
      return true
    },
  }
}

// A single selected character is a one-voice session on the official
// text-to-dialogue WS. close_socket flushes even a one-word Japanese line.
// https://elevenlabs.io/docs/eleven-api/guides/how-to/websockets/realtime-tdd
export async function synthElevenDialogue({ baseURL, key, model, voice, text, language, proxy, signal }) {
  if (!elevenUsesDialogueSocket(model)) throw new Error('请选择 ElevenLabs 实时朗读型号')
  signal?.throwIfAborted()
  const url = new URL(baseURL.replace(/\/$/, '') + '/v1/text-to-dialogue/stream-input')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('model_id', model)
  url.searchParams.set('output_format', 'mp3_44100_128')
  if (/^[a-z]{2,3}$/.test(language ?? '')) url.searchParams.set('language_code', language)
  const ws = new WebSocket(url, {
    headers: { 'xi-api-key': key }, ...(proxy ? { dispatcher: websocketDispatcher(proxy) } : {}),
  })
  return new Promise((resolve, reject) => {
    const chunks = []
    let ended = false
    const abort = () => finish(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    function finish(error) {
      if (ended) return
      ended = true
      signal?.removeEventListener('abort', abort)
      if (ws.readyState < WebSocket.CLOSING) ws.close()
      if (error) reject(error)
      else resolve({ buffer: Buffer.concat(chunks), contentType: 'audio/mpeg' })
    }
    ws.onopen = () => {
      if (ended) return
      try {
        ws.send(JSON.stringify({ voices: [voice] }))
        ws.send(JSON.stringify({ inputs: [{ text, voice_id: voice }] }))
        ws.send(JSON.stringify({ close_socket: true }))
      } catch (error) { finish(error) }
    }
    ws.onmessage = event => {
      try {
        const payload = JSON.parse(event.data)
        if (payload.error) throw new Error('ElevenLabs: ' + String(payload.error?.message ?? payload.error).slice(0, 250))
        if (typeof payload.audio === 'string' && payload.audio) chunks.push(Buffer.from(payload.audio, 'base64'))
        if (payload.is_final) finish(chunks.length ? null : new Error('ElevenLabs 没有返回语音'))
      } catch (error) { finish(error) }
    }
    ws.onerror = event => finish(event.error?.cause ?? new Error('ElevenLabs 实时朗读连接失败'))
    ws.onclose = event => finish(new Error('ElevenLabs 实时朗读提前断开（' + event.code + '）'))
    signal?.addEventListener('abort', abort, { once: true })
  })
}
