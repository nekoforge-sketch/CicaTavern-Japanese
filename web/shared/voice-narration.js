// Only smart voice turns ask the story writer for a cue. Quote an existing
// narration sentence so private thoughts, dialogue and suggestions cannot turn
// into a second, independently invented version of the scene.
export const voiceCueInstruction = '\n\n本轮同时供闭眼听故事。照常写正文和角色对白。写完原有格式后，在最末用一个 HTML 注释标记是否要播旁白：<!--voice-cue:正文中的一句原文-->。只逐字摘录已发生、玩家可觉察、会改变玩家下一步选择而且角色台词尚未告诉玩家的关键动作或变化（交接物品、场景改变或障碍等）。普通闲聊、表情、动作修饰、回忆、设想、想法和远处消息一律留空，写 <!--voice-cue:-->。不要为了标注而增加事件。' // i18n-ignore: fixed writer instruction for every UI language

const marker = '<!--voice-cue:'

export function withoutVoiceCue(text, streaming = false) {
  const source = String(text ?? '').replace(/<!--voice-cue:[\s\S]*?(?:-->|$)/gi, '')
  if (streaming) {
    const at = source.lastIndexOf('<')
    if (at >= 0 && marker.startsWith(source.slice(at).toLowerCase())) return source.slice(0, at)
  }
  return source
}

export function extractedVoiceCue(text) {
  const match = String(text ?? '').match(/<!--voice-cue:([^<>\n]{0,320}?)-->/i)
  return match ? match[1].trim() : undefined
}

// Old turns and models which omit the optional cue have no semantic decision.
// Recognize a few unambiguous changes conservatively. A marked empty string
// means the writer explicitly determined that nothing needs speaking.
const observable = /(?:递给|递到|交到|塞进|落入|放进.{0,8}(?:手|掌)|拦住去路|锁住了|被锁上|挡住(?:你|了去路)|停电了|警报响起|抵达了|到达了|渡し(?:た|ます)|手渡(?:す|した)|(?:手のひら|手の中|掌)に.{0,12}(?:置いた|載せた|落ちた)|立ちはだかった|閉じ込められた|鍵がかかった|警報が鳴|到着した|\b(?:handed (?:you|him|her|them)|slipped .{1,40} into your (?:hand|palm)|blocked your way|door locked behind|alarm went off|arrived at)\b)/iu
const unreal = /(?:如果|假如|要是|打算|想象|想起|回忆|还没|并没|没有|曾经|つもり|もし|渡していない|思い出|かもしれ|はずだ|\b(?:if|would|might|remembered|imagined|hadn't|had not|never)\b)/iu

export function selectNarrationSentences(text, cue) {
  const plain = String(text ?? '').trim()
  if (typeof cue === 'string') {
    const quoted = cue.trim()
    return quoted && plain.includes(quoted) ? [quoted] : []
  }
  return (plain.match(/[^。！？!?\n]+(?:[。！？!?]+|$)/gu) ?? [])
    .map(item => item.trim()).filter(item => item && observable.test(item) && !unreal.test(item)).slice(0, 1)
}

// The same timbre on two speech models is still the same speaker.
export function voiceIdentity(ref) {
  return String(ref ?? '').replace(/@[^:@]+$/, '').trim().toLowerCase()
}
