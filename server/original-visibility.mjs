import { createHash } from 'node:crypto'
import { entryText, entryTitle } from './worldbook.mjs'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const viewer = state => state.characterId || '@narrator'
const denied = reason => ({ allowed: false, reason })
const emptyConditions = () => ({ anyOf: [] })
const plain = value => value && typeof value === 'object' && !Array.isArray(value)

/** The exact review unit includes display text and every activation-affecting field. */
export function originalEntrySource(bookId, entry) {
  const entryId = String(entry.uid ?? entry.id ?? '')
  const title = entryTitle(entry)
  const content = entryText(entry)
  const source = { bookId: String(bookId), entryId, title, content,
    rawContent: String(entry.content ?? ''), keys: [...(entry.keys ?? [])], secondaryKeys: [...(entry.secondaryKeys ?? [])],
    constant: entry.constant === true, enabled: entry.enabled !== false, selective: entry.selective !== false,
    selectiveLogic: Number(entry.selectiveLogic ?? 0), caseSensitive: entry.caseSensitive === true,
    wholeWords: entry.wholeWords === true, probability: Number(entry.probability ?? 100), useProbability: entry.useProbability === true }
  return { kind: 'worldbook-entry', bookId: String(bookId), entryId, title, text: title + '\n' + content, sourceHash: digest(source) }
}

/** Retrieved text is a separate review unit; a reviewed entry never licenses an arbitrary source window. */
export function originalEvidenceSource(sourceId, input = {}) {
  const source = { sourceId: String(sourceId), bookId: String(input.bookId ?? ''), sectionId: String(input.sectionId ?? ''),
    start: input.start ?? null, end: input.end ?? null, text: String(input.text ?? '') }
  return { kind: 'evidence', ...source, sourceHash: digest(source) }
}

export function originalMessageSource(node, { raw = false } = {}) {
  const text = String(raw || node.role === 'user' ? node.text ?? '' : node.display ?? node.text ?? '')
  return { kind: 'history', nodeId: String(node.id), role: node.role, text,
    sourceHash: digest({ nodeId: String(node.id), role: node.role, text: String(node.text ?? ''), display: String(node.display ?? node.text ?? '') }) }
}

function conditionsMatch(state, input) {
  if (input === undefined) return true
  if (!plain(input) || !Array.isArray(input.anyOf)) return false
  if (!input.anyOf.length) return true
  return input.anyOf.some(group => plain(group) && Array.isArray(group.allOf) && group.allOf.length > 0 && group.allOf.every(condition =>
    plain(condition) && typeof condition.factId === 'string' && typeof condition.value === 'boolean' &&
    Object.hasOwn(state.facts ?? {}, condition.factId) && state.facts[condition.factId].value === condition.value))
}

/** Fail closed. This decision never reads content to guess whether it sounds secret. */
export function originalVisibilityDecision(state, source, policy, { relationship = null, contextKey = null } = {}) {
  if (!relationship?.versionId || state?.versionId !== relationship.versionId || state?.snapshot?.bookId !== relationship.bookId) return denied('version-mismatch')
  if (!plain(policy)) return denied('unreviewed')
  if (policy.versionId && policy.versionId !== relationship.versionId) return denied('version-mismatch')
  if (!/^[a-f0-9]{64}$/.test(policy.reviewedSourceHash ?? '') || policy.reviewedSourceHash !== source.sourceHash) return denied('source-changed')
  if (!Number.isSafeInteger(policy.sourceRevealAt) || policy.sourceRevealAt < 0) return denied('invalid-time')
  if (policy.sourceRevealAt > state.snapshot.end) return denied('not-revealed')
  if (policy.scope === 'person') {
    if (!Array.isArray(policy.personIds) || !policy.personIds.includes(viewer(state))) return denied('wrong-audience')
  } else if (policy.scope !== 'public') return denied('invalid-audience')
  if (policy.afterEventId && state.outcomes?.[policy.afterEventId] !== 'completed') return denied('event-not-completed')
  if (!conditionsMatch(state, policy.conditions)) return denied('conditions-not-met')
  if (source.kind === 'history' && (!contextKey || policy.contextKey !== contextKey)) return denied('history-context-changed')
  return { allowed: true, reason: 'allowed', policy }
}

export function originalEntryVisibility(state, bookId, entry, { relationship = null } = {}) {
  if (!relationship?.versionId) return { allowed: true, reason: 'legacy' }
  const source = originalEntrySource(bookId, entry)
  const policies = (relationship.entryVisibility ?? []).filter(row => row.bookId === String(bookId) && row.entryId === source.entryId)
  if (policies.length > 1) return denied('ambiguous-policy')
  return originalVisibilityDecision(state, source, policies[0], { relationship })
}

export function originalEvidenceVisibility(state, sourceId, input, { relationship = null } = {}) {
  const source = originalEvidenceSource(sourceId, input)
  const policies = (relationship?.evidenceVisibility ?? []).filter(row => row.sourceId === String(sourceId))
  if (policies.length > 1) return denied('ambiguous-policy')
  return originalVisibilityDecision(state, source, policies[0], { relationship })
}

export function filterOriginalEvidence(state, rows, options = {}) {
  return (rows ?? []).filter(row => originalEvidenceVisibility(state, row.sourceId, row, options).allowed)
}

/** Fresh turns are explicitly addressed to one current role; the tag is immutable evidence of that scope. */
export function originalHistoryPolicy(state, node, { relationship = null, contextKey } = {}) {
  if (!relationship?.versionId || state.versionId !== relationship.versionId || !contextKey) return null
  return { versionId: relationship.versionId, scope: 'person', personIds: [viewer(state)],
    sourceRevealAt: state.snapshot.end, afterEventId: '', conditions: emptyConditions(), contextKey,
    reviewedSourceHash: originalMessageSource(node).sourceHash, origin: 'scoped-turn' }
}

export function originalHistoryVisibility(state, node, options = {}) {
  return originalVisibilityDecision(state, originalMessageSource(node), node.originalVisibility, options)
}

/** Manual notes are not library text and cannot silently acquire a wider audience later. */
export function originalNotePolicy(state, note, { relationship = null } = {}) {
  if (!relationship?.versionId || state.versionId !== relationship.versionId) return null
  return { versionId: relationship.versionId, scope: 'person', personIds: [viewer(state)], sourceRevealAt: state.snapshot.end,
    afterEventId: '', conditions: emptyConditions(), reviewedSourceHash: digest({ text: String(note.text ?? ''), character: String(note.character ?? '') }) }
}
export function originalNoteVisibility(state, note, options = {}) {
  return originalVisibilityDecision(state, { kind: 'note', sourceHash: digest({ text: String(note.text ?? ''), character: String(note.character ?? '') }) }, note.visibility, options)
}
