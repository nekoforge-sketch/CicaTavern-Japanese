// A tool result is a silent, in-fiction action. The character's streamed voice never reads it.
const toolName = 'record_scene_cue'
const cueTool = {
  type: 'function', name: toolName,
  description: 'Record an important physical change that actually happens in this turn and would be missed by a listener, such as quietly putting a key in their hand. Use at most once for a change. Never use for conversation, intentions, hypotheticals, smiles, pauses, or already audible facts.',
  parameters: {
    type: 'object', properties: { text: { type: 'string', description: 'One short, audible narrator sentence in the scene narration language. Describe only the change that has just happened. No dialogue, quotes, explanations or markup.' } },
    required: ['text'],
  },
}
export const voiceNarrationMode = mode => ['smart', 'dialogue'].includes(mode) ? mode : 'legacy'

export function createSceneChannel({ initialMode, instructions, sendUpstream, notify, qwenAudio = false }) {
  let mode = voiceNarrationMode(initialMode)
  let generation = 0
  let cue = ''
  let announced = false
  let requestedContinuation = false
  const responses = new Map()
  const answered = new Set()

  function sessionFields() {
    if (mode === 'legacy') return { instructions, tools: [] }
    const role = '只用人物本人的口吻说自然对白，绝不把动作、舞台说明或旁白用角色声音说出来。没听清或听者停顿时给对方接话的时间。'
    const direction = mode === 'smart' ? '你也负责本轮真实发生的必要动作。若听者只听对白就会漏掉影响其下一步选择的事实，请用 record_scene_cue 单独提交一句简短旁白。例如你把钥匙真的递到对方手里时，用工具记录动作，角色可以自然说「どうぞ」。闲聊、点头微笑、被提及但未发生的动作、已经明确听见的消息都不调用工具。已做过的动作不重复。' : ''
    const { type, ...spec } = cueTool
    const tool = qwenAudio ? { type, function: spec } : cueTool
    return { instructions: [instructions, role, direction].filter(Boolean).join('\n'), tools: mode === 'smart' ? [tool] : [] }
  }

  function interrupt() {
    generation++
    cue = ''
    announced = false
    requestedContinuation = false
  }

  let pendingConfig = false
  function configure(newMode) {
    const next = voiceNarrationMode(newMode)
    if (mode === next) return
    mode = next
    interrupt()
    if (responses.size) pendingConfig = true
    else sendUpstream({ type: 'session.update', session: sessionFields() })
  }

  function record(response, item) {
    if (!item.call_id || item.name !== toolName || answered.has(item.call_id)) return
    answered.add(item.call_id)
    if (answered.size > 128) answered.delete(answered.values().next().value)
    try {
      const args = JSON.parse(item.arguments || '{}')
      const text = typeof args.text === 'string' ? args.text.trim() : ''
      if (response?.generation === generation && mode === 'smart' && !cue && !announced &&
          text && text.length <= 240 && !/[<>\r\n]/u.test(text)) cue = text
    } catch {}
    sendUpstream({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: item.call_id, output: 'Scene cue received. Continue with any necessary character dialogue; do not read or repeat the action.' } })
    if (response) response.tool = true
  }

  function incoming(event) {
    if (event.type === 'input_audio_buffer.speech_started') interrupt()
    if (event.type === 'response.created') {
      responses.set(event.response.id, { generation, tool: false, voiced: false })
      return
    }
    const id = event.response_id || event.response?.id
    const response = responses.get(id)
    if (event.type === 'response.function_call_arguments.done') record(response, event)
    if (response && ['response.audio.delta','response.output_audio.delta'].includes(event.type)) response.voiced = true
    if (event.type !== 'response.done' || !response) return
    responses.delete(id)
    for (const item of event.response.output ?? []) if (item.type === 'function_call') record(response, item)
    if (pendingConfig && !responses.size) {
      pendingConfig = false
      sendUpstream({ type: 'session.update', session: sessionFields() })
    }
    if (response.generation !== generation || mode !== 'smart' || event.response.status !== 'completed') return
    if (response.tool && !response.voiced && !requestedContinuation) {
      requestedContinuation = true
      sendUpstream({ type: 'response.create', ...(qwenAudio ? { response: { modalities: ['audio', 'text'] } } : {}) })
      return
    }
    if (cue && !announced) {
      announced = true
      notify({ type: 'tavern.narration', text: cue, response_id: id })
    }
  }
  return { sessionFields, configure, incoming }
}
