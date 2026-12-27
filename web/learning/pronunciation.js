// Map offsets between the same reply as dialogue, styled prose, a selection, or a TTS chunk.
// Spaces, formatting punctuation and quote marks vary across these views.
function letters(text) {
  const offsets = [], positions = []
  let value = ''
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i))
    positions[i] = value.length
    if (/[\p{L}\p{N}\p{M}]/u.test(ch)) {
      value += ch
      for (let n = 0; n < ch.length; n++) offsets.push(i + n)
    }
    i += ch.length
  }
  positions[text.length] = value.length
  return { value, offsets, positions }
}

export function readingProjection({ text, words }) {
  if (!words.length) return () => []
  const source = letters(text)
  const byWord = new Map()
  for (const { start, word, reading } of words) {
    const entries = byWord.get(word) ?? []
    entries.push({ at: source.positions[start], reading })
    byWord.set(word, entries)
  }
  return function project(fragment, near) {
    const local = letters(fragment)
    const direct = local.value ? source.value.indexOf(local.value) : -1
    const unique = direct >= 0 && source.value.indexOf(local.value, direct + 1) < 0
    const spans = []
    for (const [word, entries] of byWord) {
      let start = fragment.indexOf(word)
      while (start >= 0) {
        const at = local.positions[start], length = word.length
        let best = -1, distance = Infinity, reading
        for (const candidate of entries) {
          const n = candidate.at
          if (unique && n !== direct + at) continue
          let left = 0, right = 0
          while (left < 64 && at > left && n > left && local.value[at-left-1] === source.value[n-left-1]) left++
          while (right < 64 && at+length+right < local.value.length && local.value[at+length+right] === source.value[n+length+right]) right++
          const score = left + right
          if (!unique && !score && local.value !== word) continue
          const delta = Number.isFinite(near) ? Math.abs(source.offsets[n] - near - start) : 0
          if (score > best || (score === best && delta < distance)) {
            best = score
            distance = delta
            reading = candidate.reading
          } else if (score === best && delta === distance && reading !== candidate.reading) reading = null
        }
        if (reading) spans.push({ start, end: start + word.length, reading })
        start = fragment.indexOf(word, start + word.length)
      }
    }
    // An occurrence matched as a whole dictionary word takes priority over a substring.
    spans.sort((a,b) => a.start - b.start || b.end - a.end)
    const result = []
    for (const span of spans) if (!result.length || result.at(-1).end <= span.start) result.push(span)
    return result
  }
}

export function speechWithReadings(text, spans) {
  let result = '', from = 0
  for (const { start, end, reading } of spans) {
    result += text.slice(from, start) + reading
    from = end
  }
  return result + text.slice(from)
}

export function combineReadings(baseline, chosen) {
  return [...baseline.filter(span => !chosen.some(other => other.start < span.end && other.end > span.start)), ...chosen]
    .sort((a, b) => a.start - b.start)
}
