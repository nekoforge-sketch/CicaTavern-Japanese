import { participatingActorIds, pathTo } from '../chats.mjs'
import { httpError } from '../store.mjs'
import { visibleStoryText } from '../state.mjs'
import { selectBranchExperiences, storyOutput, viewpointPath } from '../turn-memory.mjs'
import { memoryOf, memoryText, recallEntries, selectReconnectPromises } from '../memory.mjs'
import { withoutHidden } from '../recap.mjs'
import { originalAt, originalReferenceAllowed, originalRelationshipAt, originalTurnPrompt } from '../original-play.mjs'
import { originalMaterials } from '../original-materials.mjs'
import { originalHistoryVisibility } from '../original-visibility.mjs'
import { createRulebooks } from '../game.mjs'
import { rulesOn, sheetOf, sheetOnPath } from '../../web/shared/game/sheet.js'
import { heroesOn } from '../../web/shared/game/heroes.js'

export async function realtimeBranchScope(store, chat, nodeId) {
  const branch = pathTo(chat, nodeId)
  const parent = branch.at(-1)
  const originalState = originalAt(chat, branch)
  if (originalState) {
    const relationship = originalRelationshipAt(chat, originalState)
    const contextKey = relationship?.versionId ? (await originalMaterials(store, chat, originalState)).contextKey : null
    return { viewpoint: '', originalState, relationship, contextKey }
  }
  // Include a switch already committed by the rules engine, even on the first voice turn.
  const card = chat.cardId && store.dirs?.cards ? await createRulebooks(store).read(chat.cardId).catch(error => {
    if (error.status !== 404) throw error
    return null
  }) : null
  const viewpoint = rulesOn(card) && heroesOn(card)
    ? sheetOf(card, sheetOnPath(branch), parent.state).hero || parent.memoryViewpoint || ''
    : parent.memoryViewpoint || ''
  return { viewpoint, originalState: null, relationship: null, contextKey: null }
}

function authorizedHistory(chat, branch, scope) {
  const path = withoutHidden(viewpointPath(branch, scope.viewpoint, chat.names?.user))
  if (!scope.contextKey) return path
  // A change of original-world visibility is a boundary, as it is for text chat.
  let start = path.length
  while (start > 0 && originalHistoryVisibility(scope.originalState, path[start - 1], scope).allowed) start--
  return path.slice(start)
}

export async function buildRealtimeContext(store, chatId, nodeId, query) {
  const chat = await store.getChat(chatId)
  if (!chat?.nodes?.[nodeId]) throw httpError(409, '语音所在分支已变化，请重新进入语音。')
  const scope = await realtimeBranchScope(store, chat, nodeId)
  const rawBranch = pathTo(chat, nodeId)
  const viewpointBranch = viewpointPath(rawBranch, scope.viewpoint, chat.names?.user)
  const branch = authorizedHistory(chat, rawBranch, scope)
  const card = chat.cardId ? await store.getCard(chat.cardId).catch(error => {
    if (error.status !== 404) throw error
    return null
  }) : null
  const allowed = text => text && (!scope.contextKey || originalReferenceAllowed(scope.originalState, text, scope))
  const player = scope.viewpoint || scope.originalState?.playerName || chat.names?.user || '玩家'
  const actors = (card?.media?.roster ?? []).filter(row => !row.player && allowed(row.name))
  const cast = scope.originalState?.character || actors.slice(0, 40).map(row => row.name).join('、') || card?.name || chat.names?.char
  const parts = [`玩家正在扮演「${player}」。`]
  if (cast && allowed(cast)) parts.push(`与玩家对话的人物：${cast}。根据玩家称呼和最近对白决定扮演谁。`)
  parts.push('保持口语化、自然、简练。玩家点名的是你，问你的事就以这个角色的第一人称回答。不要把玩家对你的提问当成玩家在讲自己的经历。不要输出舞台括号说明或 Markdown 格式。')
  for (const [key,label,limit] of [['description','角色设定',1200],['personality','性格',500],['scenario','场景',500]]) {
    if (allowed(card?.[key])) parts.push(`【${label}】\n${String(card[key]).slice(0,limit)}`)
  }
  const archiveIndex = branch.findLastIndex(n => n.compaction)
  const archive = branch[archiveIndex]?.compaction
  // Keep the exchanges immediately before a compaction, as text chat does on reopening.
  const path = scope.originalState ? branch : branch.slice(Math.max(0, archiveIndex - 6))
  const lines = []
  const includedNodeIds = new Set()
  let remaining = 8000
  for (const node of path.slice(-24).reverse()) {
    if (!['assistant','user'].includes(node.role)) continue
    const text = node.role === 'assistant' ? visibleStoryText(storyOutput(node.display ?? node.text)) : node.text
    if (!text?.trim()) continue
    const excerpt = text.trim().slice(-Math.min(1000, remaining))
    lines.unshift((node.role === 'user' ? '玩家：' : '人物或旁白：') + excerpt)
    if (node.id) includedNodeIds.add(node.id)
    remaining -= excerpt.length
    if (remaining < 150) break
  }
  const turnOfNode = new Map()
  let turnCounter = viewpointBranch[0]?.compaction?.imported ? Number(viewpointBranch[0].compaction.turns) || 0 : 0
  for (let i = 0; i < viewpointBranch.length; i++) {
    const n = viewpointBranch[i]
    if (n.role !== 'user') continue
    turnCounter++
    if (n.id) turnOfNode.set(n.id, turnCounter)
    const reply = viewpointBranch[i + 1]
    if (reply?.role === 'assistant' && reply.id) turnOfNode.set(reply.id, turnCounter)
  }
  const includedTurns = [...includedNodeIds].map(id => turnOfNode.get(id)).filter(t => Number.isInteger(t))
  const oldestIncludedTurn = includedTurns.length ? Math.min(...includedTurns) : turnCounter + 1
  const droppedBeforeTurn = oldestIncludedTurn > 1 ? oldestIncludedTurn - 1 : 0
  if (scope.originalState) {
    parts.push(originalTurnPrompt(scope.originalState, '', { relationship: scope.relationship, materialsOnly: true }).slice(0,3500))
  } else {
    const settings = await store.getSettings()
    if (archive?.summary) parts.push('本分支之前的剧情摘要：\n' + archive.summary.slice(0,3500))
    const cutoffTurns = Math.max(Number(archive?.turns) || 0, droppedBeforeTurn)
    if (settings.memory?.enabled && cutoffTurns > 0) {
      const ids = participatingActorIds(chat)
      const voiceRoster = ids.length && store.actors ? [...actors, ...await store.actors.getMany(ids)] : [...actors]
      if (!voiceRoster.length && (card?.name || chat.names?.char)) voiceRoster.push(card?.name || chat.names.char)
      const expSelection = selectBranchExperiences(viewpointBranch, {
        input: lines.slice(-2).join('\n'),
        fallbackInput: lines.slice(-4).join('\n'),
        roster: voiceRoster,
        viewpoint: scope.viewpoint,
        originalPlayer: chat.names?.user,
        allowSingleCastFallback: true,
        ongoingOnly: true,
        excludeSourceIds: includedNodeIds,
        limit: 3,
      })
      const expLines = []
      let expChars = 0
      for (const row of expSelection.items) {
        const line = `- [${row.kind}｜${row.state}] ${row.note}`
        if (expChars + line.length > 500) break
        expLines.push(line)
        expChars += line.length
      }
      if (expLines.length) {
        parts.push('以下是当前对话人物此前已确立、尚未结束的约定或关系背景（仅在对话自然涉及时使用，不要每次开口主动复述；如有多项未定安排请先向玩家确认）：\n' + expLines.join('\n'))
      }
      const snapshot = memoryOf(viewpointBranch)
      const focus = lines.slice(-2).join('\n')
      const recalled = recallEntries(snapshot, {
        path: viewpointBranch,
        compactedTurns: cutoffTurns,
        scanText: lines.join('\n'),
        focusText: focus,
        budget: settings.memory.budget,
        roster: voiceRoster,
        focusActors: expSelection.focus,
        singleActor: expSelection.singleActor,
        experiences: expSelection.records,
      })
      const existingBudget = recalled.reduce((sum, entry) => sum + entry.title.length + entry.text.length + 8, 0)
      const extraPromises = expLines.length
        ? []
        : selectReconnectPromises(snapshot, {
            path: viewpointBranch,
            cutoffTurns,
            roster: voiceRoster,
            focusActors: expSelection.focus,
            singleActor: expSelection.singleActor,
            experiences: expSelection.records,
            excludeIds: new Set(recalled.map(entry => entry.id)),
            budget: Math.max(0, Math.min(600, settings.memory.budget - existingBudget)),
            limit: 2,
          })
      const combined = [...recalled, ...extraPromises]
      if (combined.length) parts.push(memoryText(combined))
    }
  }
  if (lines.length) parts.push('以下是本局当前分支里已经发生的事。承接这些对话，不要把旧话当成刚刚说的新话，也不要一开口就主动复述旧约定。\n' + lines.join('\n'))
  for (const [field,label] of [['dialogueLanguage','人物对白'],['narrationLanguage','场景提示']]) {
    const language = query.get(field)
    if (language && /^[a-z]{2,3}(?:-[a-zA-Z]{2,8})?$/.test(language)) parts.push(label+'语言：'+language)
  }
  parts.push('如果听者请你把上一句再慢点说一遍，包括日语「もう一度ゆっくり言って」，请先用原角色的声音放慢复述刚才那句原话，给听者接话的时间。')
  return parts.join('\n\n')
}
