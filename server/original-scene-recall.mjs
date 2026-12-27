const LOCAL_LIMIT = 20
const MODEL_LIMIT = 8
const NEAR_EDGE = 780

function ranksOf(rows, score) {
  return new Map([...rows]
    .sort((a, b) => score(b) - score(a) || a.rank - b.rank)
    .map((row, index) => [row.section.id, index + 1]))
}

function passageEvidence(source, chunks, termWeights) {
  let strongest = 0
  for (const { start, end } of chunks) {
    const text = source.slice(start, end).toLowerCase()
    let weight = 0
    for (const [term, value] of termWeights) if (text.includes(term)) weight += value
    strongest = Math.max(strongest, weight)
  }
  return strongest
}

/** Select the sections to be checked by the scene model, using the existing index hits. */
export function recallQuotedSections({ sections, ranked, best, source, termWeights, lexicalRanks }) {
  const initial = ranked.slice(0, LOCAL_LIMIT)
  if (initial.length <= MODEL_LIMIT || !termWeights.length) return initial.slice(0, MODEL_LIMIT)

  const positions = new Map(sections.map((section, index) => [section.id, index]))
  const byId = new Map(ranked.map((section, index) => [section.id, {
    section, rank: index + 1, hit: best.get(section.index), neighbor: 0,
  }]))
  const candidates = new Set(initial.map(section => byId.get(section.id)))
  for (const section of initial) {
    const seed = byId.get(section.id)
    const position = positions.get(section.id)
    for (const step of [-1, 1]) {
      const adjacent = sections[position + step]
      const neighbor = byId.get(adjacent?.id)
      if (!neighbor) continue
      candidates.add(neighbor)
      // An adjacent section gains a small prior when a strong initial hit is close
      // to the shared boundary. Its own words and vector still determine its rank.
      const gap = step < 0 ? seed.hit.start - section.start : section.end - seed.hit.end
      if (seed.rank <= MODEL_LIMIT && gap < NEAR_EDGE) {
        const proximity = (MODEL_LIMIT + 1 - seed.rank) / MODEL_LIMIT * (1 - gap / NEAR_EDGE)
        neighbor.neighbor = Math.max(neighbor.neighbor, proximity)
      }
    }
  }

  const dense = ranksOf(candidates, row => row.hit.score)
  const lexical = ranksOf([...candidates].filter(({ section }) => lexicalRanks.has(positions.get(section.id))),
    ({ section }) => -lexicalRanks.get(positions.get(section.id)))
  const evidence = new Map()
  for (const { section, hit } of candidates) {
    const score = passageEvidence(source, hit.chunks, termWeights)
    if (score) evidence.set(section.id, score)
  }
  if (!evidence.size) return initial.slice(0, MODEL_LIMIT)
  const passage = ranksOf([...candidates].filter(({ section }) => evidence.has(section.id)),
    ({ section }) => evidence.get(section.id))
  const scoreOf = row => {
    const id = row.section.id
    // Reciprocal ranks keep term overlap and cosine similarity on comparable
    // scales. Give evidence in one passage more weight than whole-section matches.
    return .15 / (4 + row.rank)
      + .20 / (4 + dense.get(id))
      + .10 / (4 + (lexical.get(id) ?? Infinity))
      + .55 / (4 + (passage.get(id) ?? Infinity))
      + .004 * row.neighbor
  }
  return [...candidates]
    .map(row => ({ ...row, score: scoreOf(row) }))
    .sort((a, b) => b.score - a.score || a.rank - b.rank)
    .slice(0, MODEL_LIMIT)
    .map(row => row.section)
}
