import { openMicrophone, transcribe, wavBlob } from '/dictation.js'
import { t } from '/i18n.js'

const RATE = 16000
const FRAME_MS = 20
const PRE_ROLL = 260 / FRAME_MS
const END_SILENCE = 760
const MAX_FRAMES = 60000 / FRAME_MS
const ECHO_TAIL = 100
const MIN_AFTER_PAUSE = 60
const ASR_TIMEOUT = 30000

function compactText(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

function wave(frames) {
  if (!frames.length) return wavBlob(new Float32Array(0), RATE)
  const frameSize = frames[0].length
  const samples = new Float32Array(frameSize * frames.length)
  frames.forEach((frame, index) => samples.set(frame, index * frameSize))
  return wavBlob(samples, RATE)
}

const releaseTracks = stream => stream?.getTracks().forEach(track => track.stop())

const REALTIME_OUTPUT_RATE = 24000

function floatToPcm16Base64(frames) {
  let total = 0
  for (const f of frames) total += f.length
  const bytes = new Uint8Array(total * 2)
  const view = new DataView(bytes.buffer)
  let offset = 0
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) {
      const clamped = Math.max(-1, Math.min(1, frame[i]))
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
      offset += 2
    }
  }
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64Pcm16ToFloat(base64) {
  const binary = atob(base64)
  const len = Math.floor(binary.length / 2)
  const out = new Float32Array(len)
  for (let i = 0; i < len; i++) {
    const lo = binary.charCodeAt(i * 2)
    const hi = binary.charCodeAt(i * 2 + 1)
    let val = (hi << 8) | lo
    if (val >= 0x8000) val -= 0x10000
    out[i] = val / 32768
  }
  return out
}

export function createVoiceConversation({
  button, status, bar, modeButton, toast, settings, openSettings, getScope, getChatId, busy, getReading, holdReading,
  stopReading, replaySlowly, send, beforeStart, onActive, onSwitchMode, getNarrationMode, playNarrator,
  getTipId, onTurnSaved, onBranchChanged,
}) {
  let session = null

  function currentMode() {
    return settings()?.voiceConversationMode === 'realtime' ? 'realtime' : 'cascade'
  }

  function narrationMode() {
    const value = getNarrationMode?.()
    return ['smart', 'dialogue'].includes(value) ? value : 'legacy'
  }

  function notifyServer(s, type, fields = {}) {
    if (s.ws?.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type, ...fields }))
  }

  function cancelNarrator(s) {
    const cue = s.pendingCue ?? s.narrating
    if (cue) notifyServer(s, 'tavern.narrated', { responseId: cue.responseId, heard: false })
    s.narratorEpoch++
    s.pendingCue = null
    if (s.narrating) {
      s.narrating = false
      stopReading()
    }
  }

  function maybeNarrate(s) {
    if (!s.pendingCue || s.narrating || s.playingSources.size || s.userSpeaking || session !== s) return
    const cue = s.pendingCue
    s.pendingCue = null
    const stillCurrent = () => session === s && s.narratorEpoch === cue.epoch && s.scope === getScope() && narrationMode() === 'smart'
    if (!playNarrator || !stillCurrent()) {
      notifyServer(s, 'tavern.narrated', { responseId: cue.responseId, heard: false })
      return
    }
    s.narrating = cue
    show()
    Promise.resolve(playNarrator(cue.text, stillCurrent)).then(heard => {
      if (stillCurrent()) notifyServer(s, 'tavern.narrated', { responseId: cue.responseId, heard: heard === true })
    }).catch(error => {
      if (stillCurrent()) notifyServer(s, 'tavern.narrated', { responseId: cue.responseId, heard: false })
      if (stillCurrent()) toast(error.message, 7000)
    }).finally(() => {
      if (!stillCurrent()) return
      s.narrating = false
      show()
    })
  }

  function syncRealtimeMode(s) {
    const mode = narrationMode()
    if (s.sentMode === mode || !s.ready) return
    cancelNarrator(s)
    s.sentMode = mode
    s.ws.send(JSON.stringify({ type: 'tavern.narration_mode', mode }))
  }

  function stopRealtimePlayback(s, preserveHeard = false) {
    if (!s?.playingSources) return
    for (const [responseId, output] of s.outputs ?? []) {
      if (preserveHeard && output.heard && !output.chunks) continue
      notifyServer(s, 'tavern.unplayed', { responseId })
      s.outputs.delete(responseId)
    }
    for (const src of s.playingSources) {
      try { src.stop() } catch {}
    }
    s.playingSources.clear()
    s.nextPlayAt = 0
    s.aiSpeaking = false
  }

  function confirmPlayback(s, id, output) {
    if (!output?.done || output.chunks || !s.outputs.delete(id)) return
    notifyServer(s, 'tavern.played', { responseId: id })
  }

  function playRealtimeChunk(s, base64, id) {
    const output = s.outputs.get(id)
    if (!output || !s.context || !base64 || session !== s) return
    const samples = base64Pcm16ToFloat(base64)
    if (!samples.length) return
    const buffer = s.context.createBuffer(1, samples.length, REALTIME_OUTPUT_RATE)
    buffer.copyToChannel(samples, 0)
    const src = s.context.createBufferSource()
    src.buffer = buffer
    src.connect(s.context.destination)
    const now = s.context.currentTime
    const startAt = Math.max(now + 0.01, s.nextPlayAt || 0)
    s.nextPlayAt = startAt + buffer.duration
    s.aiSpeaking = true
    s.playingSources.add(src)
    output.chunks++
    src.onended = () => {
      s.playingSources.delete(src)
      output.chunks--
      output.heard = true
      confirmPlayback(s, id, output)
      if (s.playingSources.size === 0 && session === s) {
        s.aiSpeaking = false
        maybeNarrate(s)
        show()
      }
    }
    src.start(startAt)
    show()
  }

  function show() {
    const active = session !== null
    const mode = session?.mode ?? currentMode()
    const label = active ? t`结束语音对话` : t`语音对话`
    button.setAttribute('aria-pressed', String(active))
    button.title = active ? label : t`语音对话：持续开麦，说完自动发送`
    button.setAttribute('aria-label', label)
    if (bar) bar.hidden = !active
    if (modeButton) {
      modeButton.textContent = mode === 'realtime' ? t`原生实时 ⇄` : t`三段式 ⇄`
    }
    status.hidden = !active
    let message = ''
    let stage = ''
    if (session?.mode === 'realtime') {
      if (session.finishing) { stage = 'saving'; message = t`正在保存语音对话…` }
      else if (!session.ready) { stage = 'starting'; message = t`正在连接实时语音…` }
      else if (session.userSpeaking) { stage = 'speaking'; message = t`正在听你说…` }
      else if (session.aiSpeaking) {
        stage = 'playing'
        message = session.transcript ? t`对方说话中 · 开口可打断：${session.transcript.slice(-28)}` : t`对方说话中 · 开口可打断`
      } else if (session.narrating) {
        stage = 'playing'; message = t`旁白播放中 · 开口可打断`
      } else {
        stage = 'listening'
        message = t`实时对话中 · 随时开口`
      }
    } else if (session) {
      const reading = getReading()
      if (!session.ready) { stage = 'starting'; message = t`正在打开麦克风…` }
      else if (session.utterance) { stage = 'speaking'; message = t`正在听你说…` }
      else if (session.request) { stage = 'transcribing'; message = t`正在识别…` }
      else if (busy()) { stage = 'waiting'; message = t`正在等回复…` }
      else if (reading?.paused) { stage = 'paused'; message = t`已暂停朗读 · 在听` }
      else if (reading?.loading) { stage = 'loading'; message = t`正在准备朗读…` }
      else if (reading?.kind === 'narration') { stage = 'playing'; message = t`旁白播放中 · 开口可打断` }
      else if (reading) { stage = 'playing'; message = t`对白播放中 · 开口可打断` }
      else { stage = 'listening'; message = t`在听 · 说完自动发送` }
    }
    if (status.dataset.stage !== stage) status.dataset.stage = stage
    if (status.textContent !== message) status.textContent = message
  }

  function resetCapture(s, resume = true) {
    s.preRoll = []
    s.onset = 0
    s.utterance = null
    const unhold = s.unhold
    s.unhold = null
    if (resume) unhold?.()
  }

  function close({ resume = true, saved = false } = {}) {
    const s = session
    if (!s) return
    if (s.mode === 'realtime') {
      cancelNarrator(s)
      stopRealtimePlayback(s)
      clearTimeout(s.finishTimer)
      s.finishResolve?.(saved)
    }
    session = null
    s.request?.abort()
    if (s.ws) {
      try { s.ws.close() } catch {}
    }
    if (s.capture) {
      s.capture.port.onmessage = null
      s.capture.port.close()
    }
    releaseTracks(s.stream)
    s.context?.close().catch(() => {})
    resetCapture(s, resume)
    onActive(false)
    show()
  }

  // Stop capturing immediately, but keep the socket open for the final durable
  // turn and its new parent ID before switching to text or three-stage voice.
  function finishRealtime() {
    const s = session
    if (s?.mode !== 'realtime') return true
    if (s.finishing) return s.finishing
    if (!s.ready || s.ws?.readyState !== WebSocket.OPEN) {
      close()
      return true
    }
    s.finishing = new Promise(resolve => { s.finishResolve = resolve })
    if (s.capture) s.capture.port.onmessage = null
    releaseTracks(s.stream)
    cancelNarrator(s)
    stopRealtimePlayback(s, true)
    s.acceptResponse = false
    notifyServer(s, 'tavern.finish')
    s.finishTimer = setTimeout(() => {
      if (session !== s) return
      toast(t`未收到语音保存确认，请核对聊天记录后重试。`, 7000)
      close()
      onBranchChanged?.(s.chatId)
    }, 10000)
    show()
    return s.finishing
  }

  function sync() {
    if (session) {
      const m = settings()
      if (session.mode === 'realtime') {
        if (!m?.realtimeProvider || session.scope !== getScope()) return close()
        syncRealtimeMode(session)
      }
      if (session.mode === 'cascade' && !['local', 'provider'].includes(m?.sttSource)) return close()
    }
    show()
  }

  async function submit(s, utterance) {
    s.utterance = null
    s.preRoll = []
    s.onset = 0
    const end = Math.max(1, utterance.frames.length - Math.max(0, Math.floor((utterance.silence - 180) / FRAME_MS)))
    const request = new AbortController()
    s.request = request
    show()
    const timeout = setTimeout(() => request.abort(), ASR_TIMEOUT)
    let text
    try {
      const audio = wave(utterance.frames.slice(0, end))
      const media = settings()
      const result = await transcribe(audio, { names: media.names, media: media.overrides, signal: request.signal })
      text = String(result.text ?? '').trim()
    } catch (error) {
      if (session === s) toast(request.signal.aborted ? t`语音识别超时，请再说一次` : error.message, 8000)
    } finally {
      clearTimeout(timeout)
      s.request = null
    }
    if (session !== s) return
    const words = compactText(text ?? '')
    // A speaker can leave a brief echo after pausing. Suppress a matching
    // fragment only when little voice remained after the pause.
    const echo = words.length >= 4 && utterance.afterPause < 180 && utterance.playedText.includes(words)
    if (!words || echo || request.signal.aborted || busy() || getScope() !== utterance.scope) {
      resetCapture(s)
      show()
      return
    }
    s.sending = true
    try {
      const stillCurrent = () => session === s && getScope() === utterance.scope && !busy()
      if (await replaySlowly?.(text, stillCurrent)) {
        resetCapture(s)
        return
      }
      if (!stillCurrent()) return
      s.unhold = null
      stopReading()
      await send(text)
    } finally {
      s.sending = false
      if (session === s) show()
    }
  }

  function frame(s, { samples, rms }) {
    if (session !== s || !s.ready || s.request || s.sending) return
    const scope = getScope()
    const reading = getReading()
    if (reading?.stillCurrent && !reading.stillCurrent()) stopReading()
    if (!scope || busy()) {
      if (s.utterance || s.preRoll.length) resetCapture(s)
      return
    }
    const utterance = s.utterance
    if (utterance) {
      if (scope !== utterance.scope) {
        resetCapture(s)
        return show()
      }
      utterance.frames.push(samples)
      const voiced = rms >= Math.max(0.007, s.noise * 2.2)
      utterance.elapsed += FRAME_MS
      utterance.silence = voiced ? 0 : utterance.silence + FRAME_MS
      if (voiced && utterance.elapsed > ECHO_TAIL) utterance.afterPause += FRAME_MS
      const possibleEcho = utterance.duringPlayback && utterance.afterPause < MIN_AFTER_PAUSE
      if (utterance.silence >= END_SILENCE || utterance.frames.length >= MAX_FRAMES) {
        if (possibleEcho) {
          resetCapture(s)
          return show()
        }
        submit(s, utterance).catch(error => toast(error.message, 8000))
      }
      return
    }

    const sounding = Boolean(reading?.sounding)
    const threshold = sounding ? Math.max(0.017, s.noise * 4) : Math.max(0.009, s.noise * 3)
    if (!sounding && rms < threshold * 1.15) s.noise = Math.min(0.015, s.noise * 0.96 + rms * 0.04)
    s.preRoll.push(samples)
    if (s.preRoll.length > PRE_ROLL) s.preRoll.shift()
    s.onset = rms >= threshold ? s.onset + FRAME_MS : Math.max(0, s.onset - 2 * FRAME_MS)
    if (s.onset < (sounding ? 160 : 120)) return
    s.utterance = {
      scope,
      frames: s.preRoll,
      silence: 0,
      elapsed: 0,
      afterPause: 0,
      duringPlayback: sounding,
      playedText: sounding ? compactText(reading.text) : '',
    }
    s.preRoll = []
    s.unhold = holdReading()
    show()
  }

  function handleRealtimeEvent(s, msg) {
    if (session !== s || !msg || typeof msg !== 'object') return
    if (msg.type === 'tavern.turn_saved') {
      const next = s.chatId + ':' + msg.nodeId
      const current = getScope()
      if (msg.chatId === s.chatId && current === next && s.scope === next) return
      if (msg.chatId !== s.chatId || s.scope !== s.chatId + ':' + msg.parentId || (current !== s.scope && current !== next)) return close()
      s.scope = next
      onTurnSaved(msg)
      return
    }
    if (msg.type === 'tavern.finished') {
      if (s.finishing && msg.chatId === s.chatId) {
        const saved = s.scope === s.chatId + ':' + msg.nodeId && getScope() === s.scope
        close({ saved })
        if (!saved) onBranchChanged?.(s.chatId)
      }
      return
    }
    if (msg.type === 'tavern.branch_changed') {
      close()
      toast(t`分支已经切换，语音对话已结束。`)
      onBranchChanged?.(s.chatId)
      return
    }
    if (msg.type === 'tavern.error') {
      toast(msg.message || t`实时语音连接出错`, 8000)
      return close()
    }
    if (msg.type === 'tavern.ready') {
      s.ready = true
      syncRealtimeMode(s)
      return show()
    }
    if (msg.type === 'error') {
      const errText = msg.error?.message || msg.message || t`实时语音服务返回错误`
      toast(errText, 8000)
      return
    }
    if (msg.type === 'tavern.narration' && (s.finishing || narrationMode() !== 'smart' || !s.acceptResponse ||
        s.userSpeaking || msg.response_id !== s.responseId || !msg.text)) {
      notifyServer(s, 'tavern.narrated', { responseId: msg.response_id, heard: false })
      return
    }
    if (s.finishing) {
      if (msg.type === 'response.created' && msg.response?.id) notifyServer(s, 'tavern.unplayed', { responseId: msg.response.id })
      if (s.outputs.has(msg.response_id) && (msg.type === 'response.audio.delta' || msg.type === 'response.output_audio.delta')) {
        notifyServer(s, 'tavern.unplayed', { responseId: msg.response_id })
        s.outputs.delete(msg.response_id)
      }
      if (msg.type !== 'response.done') return
    }
    if (msg.type === 'input_audio_buffer.speech_started') {
      s.userSpeaking = true
      s.transcript = ''
      s.acceptResponse = false
      cancelNarrator(s)
      stopRealtimePlayback(s)
      return show()
    }
    if (msg.type === 'input_audio_buffer.speech_stopped') {
      s.userSpeaking = false
      return show()
    }
    if (msg.type === 'response.created') {
      s.responseId = msg.response?.id
      s.acceptResponse = !s.userSpeaking
      if (s.responseId) {
        if (s.acceptResponse) s.outputs.set(s.responseId, { chunks: 0, done: false })
        else notifyServer(s, 'tavern.unplayed', { responseId: s.responseId })
      }
      return
    }
    if (msg.type === 'response.done') {
      const id = msg.response?.id ?? s.responseId
      const output = s.outputs.get(id)
      if (output) {
        if (msg.response?.status === 'completed') {
          output.done = true
          confirmPlayback(s, id, output)
        } else {
          s.outputs.delete(id)
          notifyServer(s, 'tavern.unplayed', { responseId: id })
        }
      }
      if (id === s.responseId) s.transcript = ''
      return show()
    }
    if (msg.response_id && msg.response_id !== s.responseId) return
    if (msg.type === 'tavern.narration') {
      s.pendingCue = { text: msg.text, epoch: s.narratorEpoch, responseId: msg.response_id }
      maybeNarrate(s)
      return
    }
    if (!s.acceptResponse) return
    if ((msg.type === 'response.audio.delta' || msg.type === 'response.output_audio.delta') && msg.delta) {
      return playRealtimeChunk(s, msg.delta, msg.response_id ?? s.responseId)
    }
    if ((msg.type === 'response.audio_transcript.delta' || msg.type === 'response.output_audio_transcript.delta') && msg.delta) {
      s.transcript = (s.transcript || '') + msg.delta
      return show()
    }
  }

  async function toggle() {
    if (session) return session.mode === 'realtime' ? finishRealtime() : close()
    if (!getScope()) return
    const media = settings()
    if (!media) return
    const mode = currentMode()
    if (mode === 'realtime') {
      if (media.pendingHero) return toast(t`请先在文字或三段式对话中完成主角切换。`, 6500)
      if (!media.realtimeProvider) {
        toast(t`原生实时语音需要先在「模型总控」里选择实时语音供应商`, 7000)
        return openSettings('model')
      }
    } else if (!['local', 'provider'].includes(media.sttSource)) {
      if (media.sttSource === 'off') return
      toast(t`语音对话需要选择本地转写服务或供应商`, 7000)
      return openSettings('stt')
    }
    const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext
    if (!navigator.mediaDevices?.getUserMedia || !Context || !globalThis.AudioWorkletNode) {
      return toast(t`这个浏览器或地址无法连续开麦，请用支持麦克风的浏览器打开本机地址或 HTTPS`, 8000)
    }
    const s = {
      mode,
      ready: false, context: null, stream: null, capture: null, request: null, sending: false,
      preRoll: [], onset: 0, noise: 0.003, utterance: null, unhold: null,
      ws: null, pcmBatch: [], playingSources: new Set(), nextPlayAt: 0,
      userSpeaking: false, aiSpeaking: false, transcript: '', scope: getScope(),
      chatId: getChatId(), tipId: getTipId(), outputs: new Map(),
      sentMode: narrationMode(), narratedOnset: 0, narratorEpoch: 0, pendingCue: null, narrating: false,
      acceptResponse: true, responseId: null,
    }
    beforeStart()
    session = s
    onActive(true)
    show()
    try {
      const context = s.context = new Context({ latencyHint: 'interactive' })
      const resumed = context.resume()
      resumed.catch(() => {})
      const stream = await openMicrophone()
      if (session !== s) return releaseTracks(stream)
      s.stream = stream
      const end = () => {
        if (session !== s || s.finishing) return
        close()
        toast(t`麦克风已断开，语音对话结束`)
      }
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', end)
      await context.audioWorklet.addModule('/voice-capture.js')
      await resumed
      if (session !== s) return
      const capture = s.capture = new AudioWorkletNode(context, 'cica-voice-capture')
      if (mode === 'realtime') {
        const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:'
        if (s.scope !== getScope()) return close()
        const chatId = s.chatId
        const params = new URLSearchParams({ chatId, nodeId: s.scope.slice(chatId.length + 1), tipId: s.tipId, narration: s.sentMode })
        if (media.realtimeDialogueLanguage) params.set('dialogueLanguage', media.realtimeDialogueLanguage)
        if (media.realtimeNarrationLanguage) params.set('narrationLanguage', media.realtimeNarrationLanguage)
        const ws = s.ws = new WebSocket(`${wsProto}//${location.host}/api/voice/realtime?${params}`)
        ws.addEventListener('message', ev => {
          try { handleRealtimeEvent(s, JSON.parse(ev.data)) } catch {}
        })
        ws.addEventListener('close', () => {
          if (session !== s) return
          const lost = Boolean(s.finishing)
          close()
          if (lost) toast(t`未收到语音保存确认，请核对聊天记录后重试。`, 7000)
          if (s.ready) onBranchChanged?.(s.chatId)
        })
        ws.addEventListener('error', () => {
          if (session === s) {
            toast(t`实时语音连接失败，请检查供应商与网络设置`, 8000)
            close()
          }
        })
        capture.port.onmessage = event => {
          if (session !== s || !s.ready || ws.readyState !== WebSocket.OPEN) return
          if ((s.narrating || s.pendingCue || s.aiSpeaking) && event.data.rms >= Math.max(0.017, s.noise * 4)) {
            s.narratedOnset += FRAME_MS
            if (s.narratedOnset >= 100) {
              s.acceptResponse = false
              cancelNarrator(s)
              stopRealtimePlayback(s)
              show()
            }
          } else s.narratedOnset = 0
          s.pcmBatch.push(event.data.samples)
          if (s.pcmBatch.length >= 3) {
            const audio = floatToPcm16Base64(s.pcmBatch)
            s.pcmBatch = []
            ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio }))
          }
        }
      } else {
        capture.port.onmessage = event => frame(s, event.data)
      }
      capture.addEventListener('processorerror', end)
      const silent = context.createGain()
      silent.gain.value = 0
      context.createMediaStreamSource(stream).connect(capture).connect(silent).connect(context.destination)
      if (mode === 'cascade') {
        s.ready = true
        show()
      }
    } catch (error) {
        if (session !== s) return
      close()
      toast(error.message, 8000)
    }
  }

  button.addEventListener('click', toggle)
  if (modeButton && onSwitchMode) {
    modeButton.addEventListener('click', () => {
      const next = currentMode() === 'realtime' ? 'cascade' : 'realtime'
      onSwitchMode(next)
    })
  }
  window.addEventListener('pagehide', () => {
    if (!session) return
    close({ resume: false })
    stopReading()
  })
  document.addEventListener('cicatavern:reading', show)
  return { active: () => session !== null, realtime: () => session?.mode === 'realtime', finishRealtime, close, sync, toggle }
}
