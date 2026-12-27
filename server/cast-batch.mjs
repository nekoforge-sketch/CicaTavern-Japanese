// Transactional batch commit & write-ahead recovery journal for save-pc / save-npcs.
// Always acquires locks in global order: withChat(chatId) -> withActors(sortedActorIds),
// snapshots involved records before writing formal files, and rolls back before releasing locks.
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

export function createCastBatchManager({
  root,
  getChat,
  saveChatSilent,
  restoreChat,
  withChat,
  actors,
  writeJson,
  readJsonFile,
  removeFile = file => fsp.rm(file, { force: true }),
  httpError,
  notifyChange,
}) {
  const journalDir = path.join(root, 'cast-save-journal')
  const blocked = new Map() // journalId -> { id, operationId, chatId, actorIds: Set, status }
  const activeScope = new AsyncLocalStorage() // Set<journalId> currently committing or recovering

  const journalIdFor = (chatId, operationId) => {
    const hash = createHash('sha256').update(`${String(chatId ?? '')}\0${String(operationId ?? '')}`).digest('hex').slice(0, 24)
    return `cb_${hash}`
  }
  const journalFile = journalId => path.join(journalDir, `${journalId}.json`)

  const trackJournal = journal => {
    blocked.set(journal.id, {
      id: journal.id,
      operationId: journal.operationId,
      chatId: journal.chatId,
      actorIds: new Set(journal.affectedActorIds ?? []),
      status: journal.status,
    })
  }

  function findBlocker({ chatId = '', actorIds = [] } = {}) {
    const allowed = activeScope.getStore()
    for (const entry of blocked.values()) {
      if (allowed?.has(entry.id)) continue
      if (entry.status === 'prepared' || entry.status === 'committed') continue
      if (chatId && entry.chatId === chatId) return entry
      for (const id of actorIds) {
        if (id && entry.actorIds.has(id)) return entry
      }
    }
    return null
  }

  function assertNotBlocked({ chatId = '', actorIds = [] } = {}) {
    const blocker = findBlocker({ chatId, actorIds })
    if (blocker) {
      throw httpError(409, '存在未完成的人物保存恢复记录，受影响记录暂不可写入', {
        code: 'RECOVERY_PENDING',
        journalId: blocker.id,
        operationId: blocker.operationId,
      })
    }
  }

  async function readCommitState(journal) {
    if (journal.status === 'committed') return 'committed'
    try {
      const currentChat = await getChat(journal.chatId)
      const token = currentChat.castSaveLedger?.[journal.operationId]?.commitToken
      return token && token === journal.commitToken ? 'committed' : 'uncommitted'
    } catch {
      // A missing or unreadable chat cannot prove that a batch failed. In particular,
      // an older server could delete a committed chat while its prepared journal remained.
      trackJournal({ ...journal, status: 'commit_status_unknown' })
      return 'unknown'
    }
  }

  async function cleanupCommittedJournal(journal, file) {
    try {
      await removeFile(file)
      blocked.delete(journal.id)
      return true
    } catch {
      if (journal.status !== 'committed') {
        // Once the chat can be deleted, recovery must recognize the commit from the
        // journal alone. Its rollback snapshots are no longer needed.
        const { id, chatId, operationId, commitToken } = journal
        const committedJournal = { id, chatId, operationId, commitToken, status: 'committed' }
        try {
          await writeJson(file, committedJournal)
          trackJournal(committedJournal)
        } catch {
          // Keep the chat's token around until the journal can be removed or marked on disk.
          trackJournal({ ...journal, status: 'commit_cleanup_pending' })
        }
      }
      return false
    }
  }

  async function performRollback(journal, file) {
    const rollbackRecord = {
      ...journal,
      status: 'rolling_back',
      rollbackAt: new Date().toISOString(),
    }
    try {
      trackJournal(rollbackRecord)
      await writeJson(file, rollbackRecord)
      const actorIds = Object.keys(journal.actorSnapshots ?? {}).sort()
      for (const actorId of actorIds) {
        const snapshot = journal.actorSnapshots[actorId]
        if (snapshot) {
          await actors.restore(actorId, snapshot)
        } else {
          await actors.remove(actorId).catch(err => {
            if (err?.status !== 404) throw err
          })
        }
      }
      if (journal.chatSnapshot?.id) {
        await restoreChat(journal.chatSnapshot)
      }
      await removeFile(file)
      blocked.delete(journal.id)
      return true
    } catch (recErr) {
      const failed = {
        ...rollbackRecord,
        status: 'rollback_failed',
        failedAt: new Date().toISOString(),
        lastError: String(recErr?.message ?? recErr).slice(0, 500),
      }
      trackJournal(failed)
      await writeJson(file, failed).catch(() => {})
      throw recErr
    }
  }

  async function recoverCastSaves() {
    let names
    try {
      names = await fsp.readdir(journalDir)
    } catch (err) {
      if (err?.code === 'ENOENT') return { recovered: 0, failed: 0 }
      throw err
    }
    let recovered = 0
    let failed = 0
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const file = path.join(journalDir, name)
      const listed = await readJsonFile(file, null)
      if (!listed?.id || !listed?.chatId) continue
      try {
        const didRecover = await withChat(listed.chatId, async () => {
          // A live save may have finalized this journal while recovery waited for the lock.
          const journal = await readJsonFile(file, null)
          if (!journal?.id || journal.chatId !== listed.chatId) return null
          const ids = Array.isArray(journal.affectedActorIds) ? journal.affectedActorIds : []
          return actors.withActors(ids, () => activeScope.run(new Set([journal.id]), async () => {
            trackJournal(journal)
            const state = await readCommitState(journal)
            if (state === 'committed') return cleanupCommittedJournal(journal, file)
            if (state === 'unknown') return false
            await performRollback(journal, file)
            return true
          }))
        })
        if (didRecover === true) recovered++
        if (didRecover === false) failed++
      } catch {
        failed++
      }
    }
    return { recovered, failed }
  }

  async function commitCastSaveBatch(plan) {
    const affectedActorIds = [...new Set((plan.actorOps ?? []).map(op => op.actorId).filter(Boolean))].sort()
    return withChat(plan.chatId, () => actors.withActors(affectedActorIds, async () => {
      // A writer can arrive during another batch's rollback. Wait for its locks
      // before distinguishing an active rollback from one that needs recovery.
      assertNotBlocked({ chatId: plan.chatId, actorIds: affectedActorIds })

      const latestChat = await getChat(plan.chatId)
      const replay = latestChat.castSaveLedger?.[plan.operationId]
      if (replay?.kind === plan.kind && replay.result) {
        if (plan.kind === 'pc' && replay.result.actor?.id) {
          const refreshed = await actors.get(replay.result.actor.id).catch(() => null)
          return {
            ...replay.result,
            actor: refreshed ?? replay.result.actor,
            duplicate: true,
            reused: true,
          }
        }
        return { ...replay.result, duplicate: true, reused: true }
      }

      const needDuplicateCheck = (plan.actorOps ?? []).some(op => op.resolution === 'create' && op.confirmDuplicate !== true)
      const existingList = needDuplicateCheck ? await actors.list() : []
      const batchCreatedNames = new Set()
      const normName = s => String(s ?? '').trim().toLowerCase()

      const actorSnapshots = {}
      const workingActors = new Map()
      const dirtyActorIds = new Set()
      const createdActorIds = new Set()
      const opOutputs = []

      for (const op of plan.actorOps ?? []) {
        if (op.resolution === 'create') {
          const nameKey = normName(op.name)
          if (op.confirmDuplicate !== true) {
            const matches = existingList.filter(a => normName(a.name) === nameKey)
            if (matches.length || batchCreatedNames.has(nameKey)) {
              const dupMessage = typeof plan.duplicateMessage === 'function'
                ? plan.duplicateMessage(op.name)
                : `Duplicate actor name: ${op.name}`
              throw httpError(
                409,
                dupMessage,
                {
                  code: 'DUPLICATE_NAME',
                  matches: matches.map(a => ({ id: a.id, kind: a.kind, name: a.name, summary: a.summary ?? '', group: a.group ?? '' })),
                },
              )
            }
          }
          batchCreatedNames.add(nameKey)
          if (!(op.actorId in actorSnapshots)) actorSnapshots[op.actorId] = null
          createdActorIds.add(op.actorId)
          const created = actors.cleanActor({
            ...op.createInput,
            id: op.actorId,
            chronicle: op.chronicleEntry ? [op.chronicleEntry] : [],
          }, null)
          workingActors.set(op.actorId, created)
          dirtyActorIds.add(op.actorId)
          opOutputs.push(created)
        } else {
          let current = workingActors.get(op.actorId)
          if (!current) {
            current = await actors.get(op.actorId)
            actorSnapshots[op.actorId] = structuredClone(current)
            workingActors.set(op.actorId, current)
          }
          const patch = {}
          if (op.updateProfile) {
            if (plan.kind === 'pc') {
              patch.name = op.name
              const fields = ['summary', 'personality', 'appearance', 'background', 'speechStyle', 'group']
              for (const f of fields) {
                if (op.profile?.[f] === undefined) continue
                const val = String(op.profile[f] ?? '').trim()
                if (op.overwriteFields || val) patch[f] = val
              }
              if (Array.isArray(op.profile?.aliases) && (op.overwriteFields || op.profile.aliases.length)) {
                patch.aliases = op.profile.aliases
              }
            } else {
              const fields = ['summary', 'personality', 'appearance', 'background', 'speechStyle']
              for (const f of fields) {
                if (op.profile?.[f] === undefined) continue
                const val = String(op.profile[f] ?? '').trim()
                if (val && (op.overwriteFields || !current[f])) patch[f] = val
              }
            }
          }
          if (op.copySheet && op.allowedSheets && Object.keys(op.allowedSheets).length) {
            patch.sheets = { ...(current.sheets ?? {}), ...op.allowedSheets }
          }
          if (op.chronicleEntry) {
            patch.chronicle = [...(current.chronicle ?? []), op.chronicleEntry]
          }
          if (Object.keys(patch).length) {
            const nextActor = actors.cleanActor(patch, current)
            workingActors.set(op.actorId, nextActor)
            dirtyActorIds.add(op.actorId)
            opOutputs.push(nextActor)
          } else {
            opOutputs.push(current)
          }
        }
      }

      const commitToken = randomBytes(6).toString('hex')
      const { nextChat, castChanged, result } = await plan.buildChatUpdate({
        latestChat,
        workingActors,
        opOutputs,
        commitToken,
      })

      const jId = journalIdFor(plan.chatId, plan.operationId)
      const file = journalFile(jId)
      const dirtyActorSnapshots = {}
      for (const actorId of dirtyActorIds) {
        if (actorId in actorSnapshots) dirtyActorSnapshots[actorId] = actorSnapshots[actorId]
      }
      const journalActorIds = Object.keys(dirtyActorSnapshots).sort()
      const journal = {
        id: jId,
        operationId: plan.operationId,
        kind: plan.kind,
        chatId: plan.chatId,
        commitToken,
        status: 'prepared',
        createdAt: new Date().toISOString(),
        affectedActorIds: journalActorIds,
        createdActorIds: [...createdActorIds],
        actorSnapshots: dirtyActorSnapshots,
        chatSnapshot: structuredClone(latestChat),
      }

      return activeScope.run(new Set([jId]), async () => {
        trackJournal(journal)
        try {
          await fsp.mkdir(journalDir, { recursive: true })
          await writeJson(file, journal)
        } catch (prepErr) {
          blocked.delete(jId)
          await removeFile(file).catch(() => {})
          throw prepErr
        }

        try {
          for (const actorId of dirtyActorIds) {
            const data = workingActors.get(actorId)
            const written = await actors.save(createdActorIds.has(actorId) ? null : actorId, data)
            if (written) {
              workingActors.set(actorId, written)
              plan.syncActorResult?.(result, actorId, written)
            }
          }
          if (castChanged && plan.prepareChat) {
            await plan.prepareChat(nextChat).catch(() => {})
          }
          await saveChatSilent(nextChat)
        } catch (err) {
          const state = await readCommitState(journal)
          if (state !== 'committed') {
            try {
              if (state === 'unknown') throw err
              await performRollback(journal, file)
            } catch (recErr) {
              const recoveryError = httpError(500, '保存失败且回退恢复未完成，受影响记录已锁定等待恢复', {
                code: 'RECOVERY_PENDING',
                journalId: jId,
                cause: recErr,
                forwardError: err,
              })
              throw recoveryError
            }
            throw err
          }
        }
        await cleanupCommittedJournal(journal, file)
        notifyChange({ kind: 'chat', id: plan.chatId, cardId: nextChat.cardId })
        return result
      })
    }))
  }

  return {
    recoverCastSaves,
    commitCastSaveBatch,
    assertNotBlocked,
  }
}
