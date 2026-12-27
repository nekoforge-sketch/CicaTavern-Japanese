import { splitLines } from './vn.js'

// Match the whole utterance; a request embedded in a longer story action is still a story turn.
function chineseRequest(words) {
  const action = words.replace(/^(?:你能不能|你能|能不能|麻烦你|麻烦|请你|请|你可以|可以|能|你)?(?:把)?(?:刚才那句(?:话)?|上一句(?:话)?|这句(?:话)?)?/u, '')
    .replace(/(?:给我听)?(?:好不好|好吗|可以吗|行吗|吗|吧)?$/u, '')
  return /^(?:再|重新)?(?:说得|讲得|读得)?慢(?:一些|一点儿?|点儿?|些|慢)?地?(?:再|重新)?(?:说|讲|念|读|重复|复述)(?:一次|一遍|一下|一回)?$/u.test(action) ||
    /^(?:再|重新)?(?:说|讲|读|念|复述|重复)(?:一次|一遍|一下|一回)?(?:得|再)?慢(?:一点儿?|点儿?|些|一些)$/u.test(action)
}
const jpRequest = /^(?:すみません)?(?:さっきの(?:言葉|セリフ|台詞|一言|文)?を?)?(?:もう(?:一度|一回|1度|1回))?(?:もう少し|もうちょっと|もっと|少し)?ゆっくり(?:と)?(?:もう(?:一度|一回|1度|1回))?(?:言って|いって|行って|話して|繰り返して|言い直して|読んで)(?:みて)?(?:ください(?:ませんか)?|欲しい(?:です)?|ほしい(?:です)?|くれる|くれますか|もらえる|もらえますか|いただけますか|くれませんか|もらえませんか)?$/u
const compact = value => String(value ?? '').normalize('NFKC').replace(/[\s\p{P}]/gu, '')

export function slowRepeatRequest(text, names) {
  const words = compact(text)
  function request(phrase, speaker) {
    const politeReplay = /^(?:もう(?:一|1)(?:度|回))(?:もう少し)?ゆっくり(?:と)?お願い(?:します|できますか)?$/u.test(phrase)
    if (!chineseRequest(phrase) && !jpRequest.test(phrase) && !politeReplay) return null
    // Whisper can hear 言って as 行って. Require an explicit replay cue for the travel spelling.
    const homophone = /(?:行って|いって)/u.test(phrase)
    if (homophone && !/さっき|もう(?:一|1)(?:度|回)/u.test(phrase)) return null
    return { speaker, homophone }
  }
  const direct = request(words, null)
  if (direct) return direct
  const prefix = /^(.{1,30}?)(?:さん|ちゃん|くん|君|先生|女士|小姐)[、,，\s]*|^([^,，、。！？!?\s]{1,30})[,，、]\s*/u.exec(String(text ?? '').trim())
  if (!prefix) return null
  const called = compact(prefix[1] ?? prefix[2])
  const matches = names.filter(entry => !entry.player && [entry.name, ...entry.keys, ...(entry.marks ?? [])]
    .some(key => compact(key) === called || (called.length >= 2 && (compact(key).endsWith(called) || compact(key).startsWith(called)))))
  return matches.length === 1 ? request(compact(String(text).trim().slice(prefix[0].length)), matches[0].name) : null
}

export function lastDialogue(path, names, request, reading = null) {
  const playerName = names.find(entry => entry.player)?.name
  const quotes = node => splitLines(node.display ?? node.text, { names, includeQuote: true, max: Infinity })
    .filter(beat => beat.kind === 'dialogue' && beat.quote && (!playerName || beat.speaker !== playerName) && (!request.speaker || beat.speaker === request.speaker))
  const result = (node, line) => {
    // In a discussion about travelling slowly, the ambiguous transcript is a normal story turn.
    if (request.homophone && /(?:歩(?:く|いて|き)|ゆっくり行|まで行(?:く|って)|先に行(?:く|って))/u.test(line.quote)) return null
    return { nodeId: node.id, quote: line.quote, speaker: line.speaker }
  }
  if (reading?.kind === 'dialogue' && reading.text) {
    const current = path.find(node => node.id === reading.nodeId && node.role === 'assistant')
    const text = compact(reading.text)
    const heard = current && quotes(current).findLast(beat => text.includes(compact(beat.quote)) || compact(beat.quote).includes(text))
    if (heard) return result(current, heard)
  }
  for (let i = path.length - 1; i >= 0; i--) {
    const node = path[i]
    if (node.role !== 'assistant') continue
    const line = quotes(node).at(-1)
    if (line) return result(node, line)
  }
  return null
}
