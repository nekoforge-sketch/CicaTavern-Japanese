// A chat may be forked. Only the visible, unchanged ancestors belong to both branches.
import { createHash } from 'node:crypto'
import { withoutHidden } from './recap.mjs'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function actorHistoryScope(chat, path) {
  const story = chat.forkedFrom?.storyId || chat.forkedFrom?.chatId || chat.id
  const player = chat.playerActorId || 'player'
  const identity = chat.playerActorId || digest([chat.personaId, chat.names?.user])
  const proofs = new Map()
  const order = new Map()
  let proof = ''
  for (const node of withoutHidden(path)) {
    // Exclude mutable selection pointers, receipts, usage and compression metadata.
    proof = digest([proof, node.id, node.role, node.text, node.display, node.memoryViewpoint, node.experiences])
    proofs.set(node.id, proof)
    order.set(node.id, order.size + 1)
  }
  return { story, player, identity, proofs, proof, order }
}

export function settlementSource(chat, path, actors) {
  const scope = actorHistoryScope(chat, path)
  const revision = digest([
    chat.id, chat.cardId, scope.identity, chat.names?.user, path.at(-1)?.id, scope.proof,
    chat.actorIds, chat.npcParticipants, actors.map(a => [a.id, a.kind, a.name]),
  ])
  return { scope, revision, tip: path.at(-1) }
}

function available(entry, scope) {
  if (!entry.sourceChatId) return true // Hand-authored and legacy entries have no reliable source.
  if (!scope) return false
  if (entry.sourceChatId === scope.story) {
    const proof = scope.proofs.get(entry.sourceNodeId)
    if (!proof || (entry.sourceProof && entry.sourceProof !== proof)) return false
    return !entry.sourcePlayer || entry.sourcePlayer === scope.identity || entry.share === 'public'
  }
  return entry.share === 'public' || (entry.share === 'player' && entry.sourcePlayer === scope.identity)
}

// Never bake a branch into a fixed prompt. A relation on the card is the latest editor
// value. Earlier branches resolve their own snapshot or the previous manual baseline.
export function actorAt(actor, scope) {
  if (!actor) return actor
  const chronicle = (actor.chronicle ?? []).filter(entry => available(entry, scope))
  if (scope && chronicle.length > 1) {
    // A later click on an earlier scene must not undo what happened afterwards.
    // Shared history is background, the present branch takes precedence.
    const rank = e => e.sourceChatId === scope.story ? scope.order.get(e.sourceNodeId) : 0
    chronicle.sort((a, b) => rank(a) - rank(b))
  }
  const relations = {}
  for (const [key, rel] of Object.entries(actor.relations ?? {})) {
    if (!rel.originId) {
      relations[key] = rel
      continue
    }
    const entry = key === scope?.player && chronicle.findLast(e => e.relation && e.sourcePlayer === scope.identity)
    if (entry) relations[key] = entry.id === rel.originId ? rel : { ...entry.relation, originId: entry.id }
    else if (rel.base) relations[key] = rel.base
  }
  return { ...actor, chronicle, relations }
}

export const fixedActor = actor => actorAt(actor)
