import { createHash } from 'node:crypto'
import { activePath, chatView, selectNode } from '../chats.mjs'
import { originalHistoryPolicy } from '../original-visibility.mjs'

// The provider may finish generating seconds before the last audio sample plays.
// Only a completed, heard response and its own ASR transcript form a story turn.
export function createRealtimeTurns({ save, onError, onWarning = () => {} }) {
  const users = new Map()
  const responses = new Map()
  const finishedUsers = new Set()
  const finishedResponses = new Set()
  const queue = []
  let current = null
  let writing = false
  let failure = null
  const listeners = new Set()

  function remember(set, id) {
    set.add(id)
    if (set.size > 128) set.delete(set.values().next().value)
  }
  function user(id) {
    if (!id || finishedUsers.has(id)) return null
    if (users.has(id)) return users.get(id)
    const turn = { id, text: '', response: null }
    users.set(id, turn)
    queue.push(turn)
    return turn
  }
  function response(id) {
    if (!id || !current || finishedResponses.has(id)) return null
    if (responses.has(id)) return responses.get(id)
    const part = { id, turn: current, transcript: '', cue: '', played: null, heard: null, heardText: undefined, displayedText: undefined, done: false }
    current.response = part
    responses.set(id, part)
    return part
  }
  function retire(turn) {
    users.delete(turn.id)
    remember(finishedUsers, turn.id)
    for (const [id, part] of responses) {
      if (part.turn !== turn) continue
      responses.delete(id)
      remember(finishedResponses, id)
    }
    if (current === turn) current = null
    queue.shift()
  }
  async function drain() {
    if (writing || failure) return
    writing = true
    try {
      while (queue.length) {
        const turn = queue[0], part = turn.response
        if (turn.discard) { retire(turn); continue }
        if (!turn.text || !part?.done || part.played !== true || (part.cue && part.heard === null)) break
        const spoken = part.heardText !== undefined ? part.heardText : part.transcript
        if (!spoken) { retire(turn); continue }
        const displayed = part.displayedText !== undefined ? part.displayedText : spoken
        const delivery = {
          generatedChars: part.transcript.length,
          displayedChars: displayed.length,
          heardChars: spoken.length,
          savedChars: spoken.length,
          truncated: spoken.length < part.transcript.length,
        }
        await save({ id: turn.id, input: turn.text, output: spoken, cue: part.heard ? part.cue : '', delivery })
        retire(turn)
      }
    } catch (err) { failure = err; onError(err) }
    finally {
      writing = false
      if (!queue.length || failure) for (const wake of [...listeners]) wake()
    }
  }
  function incoming(event) {
    if (failure) return
    const kind = event.type
    if (kind === 'input_audio_buffer.speech_started' || kind === 'input_audio_buffer.committed' ||
        (kind === 'conversation.item.created' && event.item?.role === 'user') || kind === 'input_audio_buffer.speech_stopped') {
      const key = event.item_id || event.item?.id
      if (key && !users.has(key) && !finishedUsers.has(key)) {
        if (current && !current.response) current.discard = true
        // A tool-only turn interrupted before its follow-up had any audible answer.
        if (current?.response?.toolOnly) current.discard = true
        current = user(key)
      }
    } else if (kind === 'conversation.item.input_audio_transcription.completed') {
      const turn = users.get(event.item_id) ?? (!current ? user(event.item_id) : null)
      if (turn) {
        if (!current) current = turn
        turn.text = String(event.transcript ?? '').trim()
        if (!turn.text) turn.discard = true
      }
    } else if (kind === 'conversation.item.input_audio_transcription.failed') {
      const turn = users.get(event.item_id)
      if (turn) {
        turn.discard = true
        onWarning('这句话转写失败，本轮没有写入故事。请重新说一遍。')
      }
    } else if (kind === 'response.created') {
      response(event.response?.id)
    } else if (kind === 'response.audio_transcript.done' || kind === 'response.output_audio_transcript.done') {
      const part = responses.get(event.response_id)
      if (part) part.transcript = String(event.transcript ?? '').trim()
    } else if (kind === 'response.done') {
      const part = responses.get(event.response?.id)
      if (!part || part.done || part.toolOnly) return
      const output = event.response.output ?? []
      if (!part.transcript) {
        part.transcript = output.filter(i => i.type === 'message' && i.role === 'assistant')
          .flatMap(i => i.content ?? []).map(c => c.transcript || c.text || '').join('').trim()
      }
      if (event.response.status !== 'completed') part.turn.discard = true
      else if (!part.transcript && output.some(i => i.type === 'function_call')) part.toolOnly = true
      else if (!part.transcript) part.turn.discard = true
      else part.done = true
    }
    if (queue.length > 12) {
      failure = new Error('实时语音回合一直没有收到完整的转写或播放回执，请重新连接。')
      onError(failure)
    } else void drain()
  }
  function playback(event) {
    const part = responses.get(event.responseId)
    if (!part || failure) return
    if (event.type === 'tavern.played') {
      part.played = true
      if (typeof event.displayedText === 'string') part.displayedText = event.displayedText.trim()
      if (typeof event.heardText === 'string') {
        part.heardText = event.heardText.trim()
        if (!part.heardText) { part.played = false; part.turn.discard = true }
      }
    }
    if (event.type === 'tavern.unplayed') { part.played = false; part.turn.discard = true }
    if (event.type === 'tavern.narrated') part.heard = event.heard === true
    void drain()
  }
  function cue(event) {
    const part = responses.get(event.response_id)
    if (part) part.cue = event.text
  }
  async function finish(timeout = 5000) {
    void drain()
    if (failure) throw failure
    if (writing || queue.length) await new Promise((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer)
        listeners.delete(settle)
        if (failure) reject(failure)
        else if (writing || queue.length) reject(new Error('本次语音转写或播放尚未完成，未确认的回合未保存。'))
        else resolve()
      }
      const timer = setTimeout(settle, timeout)
      listeners.add(settle)
    })
  }
  return { incoming, playback, cue, finish }
}

const nodeId = (session, item, role) => createHash('sha256').update(JSON.stringify([session, item, role])).digest('hex').slice(0, 16)
const branchError = () => Object.assign(new Error('当前分支或主角已切换，请在新分支重新连接语音。'), { branchChanged: true })

export async function bindRealtimeBranch({ store, chatId, node, tip, scopeOf, session, model, notify, isRunning = () => false, onSaved }) {
  const checkIdle = () => {
    if (isRunning(chatId)) throw new Error('这局故事正在生成文字，请等本轮结束后重新连接语音。')
  }
  checkIdle()
  const chat = await store.getChat(chatId)
  const path = activePath(chat)
  let expected = path.at(-1)?.id
  let parentId = node || expected
  if ((tip && tip !== expected) || !path.some(n => n.id === parentId && n.role === 'assistant' && !n.deleted && !n.hidden)) throw branchError()
  const scope = await scopeOf(store, chat, parentId)
  checkIdle()
  async function save(turn) {
    const saved = await store.withChat(chatId, async () => {
      checkIdle()
      const fresh = await store.getChat(chatId)
      const parent = fresh.nodes[parentId]
      if (!parent || parent.deleted || parent.hidden || activePath(fresh).at(-1)?.id !== expected) throw branchError()
      const nowScope = await scopeOf(store, fresh, parentId)
      checkIdle()
      if (scope.viewpoint !== nowScope.viewpoint || scope.contextKey !== nowScope.contextKey) throw branchError()
      const time = new Date().toISOString()
      const common = { source: 'native-realtime', createdAt: time, ...(scope.viewpoint ? { memoryViewpoint: scope.viewpoint } : {}) }
      const userId = nodeId(session, turn.id, 'user'), id = nodeId(session, turn.id, 'assistant')
      const dialogue = /^[「『“"]/.test(turn.output) ? turn.output : '「' + turn.output + '」'
      const heard = turn.cue ? dialogue + '\n' + turn.cue : dialogue
      const user = { ...common, id: userId, role: 'user', parent: parentId, text: turn.input, prompt: turn.input, sel: id }
      const reply = { ...common, id, role: 'assistant', parent: userId, sel: null,
        text: heard, display: heard, state: parent.state ?? {}, model, voiceCue: turn.cue,
        ...(turn.delivery ? { voiceDelivery: turn.delivery } : {}) }
      for (const key of ['game', 'cocState', 'cocCheck', 'gate']) if (parent[key]) reply[key] = parent[key]
      if (scope.originalState) {
        for (const n of [user, reply]) n.originalVisibility = originalHistoryPolicy(scope.originalState, n, scope)
      }
      if (fresh.nodes[id] || fresh.nodes[userId]) throw new Error('实时语音回合编号重复，请重新连接。')
      fresh.nodes[userId] = user
      fresh.nodes[id] = reply
      selectNode(fresh, id)
      await store.saveChat(fresh)
      const previous = parentId
      expected = parentId = id
      return { type: 'tavern.turn_saved', chatId, parentId: previous, userId, nodeId: id, chat: chatView(fresh) }
    })
    // Durability and playback are settled before background maintenance can start.
    try { notify(saved) } finally {
      if (onSaved) void Promise.resolve().then(() => onSaved(chatId, saved.nodeId)).catch(() => {})
    }
  }
  return { save, head: () => parentId }
}
