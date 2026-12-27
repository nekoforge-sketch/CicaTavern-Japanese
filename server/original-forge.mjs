import { createOriginalState, originalCanonSnapshot, originalReferenceAllowed } from './original-play.mjs'
import { originalEntryVisibility } from './original-visibility.mjs'

/** The chosen version and event remain fixed on the created story. */
export function forgedOriginalStart(opening, relationship) {
  return {
    ...opening,
    snapshot: originalCanonSnapshot(relationship, opening),
    relationship,
  }
}

export function forgedOriginalState(start) {
  return { ...createOriginalState(start), authored: true }
}

/** Only public information at the selected time may become general story material. */
export function originalPublicBooks(books, original) {
  const { relationship, initial } = original
  const publicPolicies = relationship.entryVisibility?.filter(policy => policy.scope === 'public') ?? []
  return books.filter(book => {
    const mount = relationship.mounts?.find(row => row.bookId === book.id)
    return (!mount?.afterEventId || initial.outcomes?.[mount.afterEventId] === 'completed') &&
      (!Array.isArray(mount?.personIds) || mount.personIds.includes(initial.characterId))
  }).map(book => ({
    ...book,
    entries: book.entries.filter(entry => publicPolicies.some(policy => policy.bookId === book.id && policy.entryId === String(entry.uid ?? entry.id)) &&
      originalEntryVisibility(initial, book.id, entry, { relationship }).allowed),
  }))
}

/** Imported novel material requires the same source policy as a mounted book in a versioned original.
 * Older official book-crossing cards predate the provenance flag, but carry their XML/text source markers. */
export function authoredOriginalEntryAllowed(state, relationship, bookId, entry) {
  if (!relationship?.versionId) return true
  const imported = entry.extra?.cicaCarriedSource || /<books?>|<book\s+name=|【出自《|\[From 《/iu.test(entry.content ?? '')
  return !imported || originalEntryVisibility(state, bookId, entry, { relationship }).allowed
}

/** Reuse current personae without importing their other adventures into this timeline. */
export function originalForgeActor(actor, state, relationship) {
  if (!actor) return null
  const profile = { ...actor, chronicle: [], relations: {}, memoryMode: 'minimal' }
  for (const key of ['summary', 'appearance', 'personality', 'speechStyle', 'background']) {
    if (!originalReferenceAllowed(state, profile[key], { relationship })) profile[key] = ''
  }
  return profile
}

export function originalForgeMaterial(start) {
  const { snapshot, character, playerName, name, label } = start
  const lead = snapshot.characters.find(person => person.id === character)
  return [
    `原作起点：《${name}》 · ${label}`,
    `玩家身份：${playerName}`,
    lead ? `开场对话人物：${lead.name}` : '',
    snapshot.overview,
    ...snapshot.facts,
    ...snapshot.characters.map(person => [person.name, person.summary].filter(Boolean).join('：')),
    '以这个时点已公开的信息来构思，不预写后续原作事件或人物秘密。人物卡与创作设定补充本局，角色知情和剧情推进以关系世界书为准。',
  ].filter(Boolean).join('\n')
}
