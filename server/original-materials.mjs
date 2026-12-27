import { createHash } from 'node:crypto'
import { participatingActorIds } from './chats.mjs'
import { originalContextKey, originalRelationshipAt, originalRelationshipBookIds } from './original-play.mjs'
import { filterOriginalEvidence, originalEntrySource, originalEntryVisibility, originalEvidenceSource, originalEvidenceVisibility } from './original-visibility.mjs'

export async function originalMaterials(store, chat, current) {
  const relationship = originalRelationshipAt(chat, current)
  const ids = originalRelationshipBookIds(chat, current)
  const card = chat.original.authored ? await store.getCard(chat.cardId) : null
  // A selected book may supplement the story, but it cannot bypass a scheduled mount.
  for (const id of card ? [...(card.worldbookIds ?? []), ...(chat.extraBookIds ?? [])] : []) {
    if (!ids.includes(id) && !relationship.mounts?.some(mount => mount.bookId === id)) ids.push(id)
  }
  const books = (await Promise.all(ids.map(id => store.getBook(id).catch(error => {
    if (error.status !== 404) throw error
    return null
  })))).filter(Boolean)
  if (!relationship?.versionId) return { books, evidence: [], contextKey: null }
  const rows = chat.original.retrievedEvidence ?? []
  // Revalidate library sources on every request. A changed or deleted source
  // also invalidates old replies which may have repeated its previous text.
  const contextKey = createHash('sha256').update(JSON.stringify({
    state: originalContextKey(current, { relationship }),
    ...(card ? { authored: [card.description, card.personality, card.scenario, card.postHistoryInstructions, card.book, chat.playerActorId, participatingActorIds(chat)] } : {}),
    entries: books.flatMap(book => book.entries.map(entry => ({
      source: originalEntrySource(book.id, entry).sourceHash,
      allowed: originalEntryVisibility(current, book.id, entry, { relationship }).allowed,
    }))),
    evidence: rows.map(row => ({ source: originalEvidenceSource(row.sourceId, row).sourceHash,
      allowed: originalEvidenceVisibility(current, row.sourceId, row, { relationship }).allowed })),
  })).digest('hex')
  return { books, card, contextKey, evidence: filterOriginalEvidence(current, rows, { relationship }) }
}
