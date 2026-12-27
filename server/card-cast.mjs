// Phase 3A: on-demand cast organization for existing/legacy stories.
// Read-only candidate resolution across Forge drafts, card media.roster, and strictly structured worldbook entries;
// crash-safe batch commit with pre-allocated pending actor IDs, stale-preview 409 detection, and clean defaultCast updates.
import { createHash, randomBytes } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { cardSummary, cleanDefaultCast } from './cards.mjs'
import { msg } from './i18n.mjs'
import { cleanRoster } from './roster.mjs'
import { createLocks, httpError, readJsonFile, writeJson } from './store.mjs'

const SAFE_ID = /^[\w-]{1,64}$/
const GENERIC_PLAYER_NAME = /^(主角|玩家|你|protagonist|player|you)$/i
const VALID_MODES = new Set(['skip', 'create', 'link', 'local'])
const CHAR_TAG_RE = /<character_(basic|palette|notes|facets)\s+character="([^"]+)"\s*>([\s\S]*?)<\/character_\1>/gi

const clip = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function actorSummary(actor) {
  if (!actor) return null
  return {
    id: actor.id,
    kind: actor.kind === 'pc' ? 'pc' : 'npc',
    name: actor.name,
    aliases: actor.aliases ?? [],
    summary: actor.summary ?? '',
    group: actor.group ?? '',
  }
}

function splitAliases(raw) {
  if (Array.isArray(raw)) return raw.map(s => clip(s, 30)).filter(Boolean)
  if (typeof raw === 'string') return raw.split(/[,，、/|]+/).map(s => s.trim().slice(0, 30)).filter(Boolean)
  return []
}

function planCharProfile(planChar) {
  if (!planChar || typeof planChar !== 'object') return null
  const appText = Array.isArray(planChar.appearance) ? planChar.appearance.filter(Boolean).join('；') : clip(planChar.appearance, 400)
  const outfit = clip(planChar.outfit, 300)
  const appearance = [appText, outfit].filter(Boolean).join('；') || [clip(planChar.looks_tags, 400), clip(planChar.outfit_tags, 300)].filter(Boolean).join('；')
  const trait = typeof planChar.personality === 'string'
    ? clip(planChar.personality, 600)
    : planChar.personality && typeof planChar.personality === 'object'
      ? [planChar.personality.base, ...(planChar.personality.main ?? []), ...(planChar.personality.accent ?? [])].filter(Boolean).join('、')
      : ''
  return {
    summary: clip(planChar.identity || planChar.role || '', 240),
    personality: clip(trait || planChar.role || '', 600),
    appearance: clip(appearance, 600),
    speechStyle: clip(planChar.voice || planChar.speech || '', 300),
    background: clip(planChar.identity || '', 600),
    aliases: splitAliases(planChar.aliases),
    role: clip(planChar.role || planChar.relationship || '', 240),
    looks: clip(planChar.looks_tags || appText, 600),
    outfit: clip(planChar.outfit_tags || outfit, 400),
    kind: /女|female|woman|girl/i.test(String(planChar.gender ?? ''))
      ? 'girl'
      : /男|male|man|boy/i.test(String(planChar.gender ?? '')) ? 'boy' : 'other',
  }
}

/**
 * Extract character attributes ONLY from worldbook entries that declare structured ownership
 * (`entry.owner` or non-empty `<character_* character="...">...</character_*>` XML tags).
 */
export function structuredWorldbookCharacters(card, extraBooks = []) {
  const map = new Map()
  const add = (ownerName, text) => {
    const cleanOwner = clip(ownerName, 40)
    const cleanText = clip(text, 1200)
    if (!cleanOwner || !cleanText || GENERIC_PLAYER_NAME.test(cleanOwner)) return
    const cur = map.get(cleanOwner) ?? { name: cleanOwner, snippets: [] }
    if (!cur.snippets.includes(cleanText)) cur.snippets.push(cleanText)
    map.set(cleanOwner, cur)
  }
  const books = [card?.book, ...(Array.isArray(extraBooks) ? extraBooks : [])]
  for (const book of books) {
    for (const entry of book?.entries ?? []) {
      if (!entry || typeof entry !== 'object') continue
      const content = String(entry.content ?? '')
      if (typeof entry.owner === 'string' && entry.owner.trim()) {
        add(entry.owner, content)
      }
      CHAR_TAG_RE.lastIndex = 0
      let match
      while ((match = CHAR_TAG_RE.exec(content))) {
        add(match[2], match[3])
      }
    }
  }
  return map
}

function computeRevision(card, activeDraft) {
  const payload = {
    roster: (card?.media?.roster ?? []).map(e => ({
      id: e.id ?? '',
      name: e.name ?? '',
      aliases: e.aliases ?? '',
      kind: e.kind ?? '',
      player: e.player === true,
      looks: e.looks ?? '',
      outfit: e.outfit ?? '',
      lora: e.lora ?? '',
      voice: e.voice ?? '',
      actorId: e.actorId ?? '',
      sourceKey: e.sourceKey ?? '',
    })),
    defaultCast: cleanDefaultCast(card?.defaultCast) ?? null,
    draftId: activeDraft?.id ?? '',
    draftChars: (activeDraft?.plan?.characters ?? []).map(c => ({ id: c.id ?? '', name: c.name ?? '' })),
  }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16)
}

export function createCardCast(store, { forgeDir = path.join(store.dirs.root, 'forge') } = {}) {
  const lock = createLocks()
  const withCard = (cardId, fn) => (store?.withCard ? store.withCard(cardId, fn) : fn())
  const ledgerPath = cardId => path.join(store.dirs.cards, cardId, 'cast-organize.json')

  async function findMatchingDrafts(cardId) {
    let files = []
    try {
      files = await readdir(forgeDir)
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
    const found = []
    for (const file of files) {
      if (!/^[\w-]+\.json$/.test(file)) continue
      const draft = await readJsonFile(path.join(forgeDir, file), null)
      if (!draft || typeof draft !== 'object') continue
      const savedId = clip(draft.savedCardId || draft.card?.savedCardId || '', 64)
      if (savedId !== cardId) continue
      if (!Array.isArray(draft.plan?.characters) || !draft.plan.characters.length) continue
      found.push(draft)
    }
    return found.sort((a, b) => {
      const ta = String(a.card?.savedAt || a.updatedAt || '')
      const tb = String(b.card?.savedAt || b.updatedAt || '')
      return tb.localeCompare(ta)
    })
  }

  async function loadCardBooks(card) {
    const ids = Array.isArray(card?.bookIds) ? card.bookIds : []
    if (!ids.length || !store?.getBook) return []
    const books = await Promise.all(ids.map(id => store.getBook(id).catch(() => null)))
    return books.filter(Boolean)
  }

  function buildState({ card, activeDraft, actors, ledger, extraBooks = [] }) {
    const actorsById = new Map(actors.map(a => [a.id, a]))
    const roster = Array.isArray(card.media?.roster) ? card.media.roster : []
    const planChars = Array.isArray(activeDraft?.plan?.characters) ? activeDraft.plan.characters : []
    const wbMap = structuredWorldbookCharacters(card, extraBooks)
    const defaultCast = cleanDefaultCast(card.defaultCast)
    const defaultPlayerId = defaultCast?.playerActorId ?? ''
    const defaultNpcIds = defaultCast?.actorIds ?? []
    const allDefaultIds = new Set([defaultPlayerId, ...defaultNpcIds].filter(Boolean))

    const rosterNameCounts = new Map()
    for (const entry of roster) {
      const n = clip(entry?.name, 40).toLowerCase()
      if (n) rosterNameCounts.set(n, (rosterNameCounts.get(n) ?? 0) + 1)
    }
    const planNameCounts = new Map()
    for (const c of planChars) {
      const n = clip(c?.name, 40).toLowerCase()
      if (n) planNameCounts.set(n, (planNameCounts.get(n) ?? 0) + 1)
    }

    const matchedPlanIndices = new Set()
    const matchedWbOwners = new Set()
    const rows = []

    const namesakesFor = (name, aliases = []) => {
      const own = new Set([name, ...splitAliases(aliases)].map(s => s.trim().toLowerCase()).filter(Boolean))
      if (!own.size) return []
      return actors
        .filter(a => [a.name, ...(a.aliases ?? [])].some(s => own.has(String(s ?? '').trim().toLowerCase())))
        .map(actorSummary)
    }

    roster.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return
      const name = clip(entry.name, 40)
      if (!name) return
      const rawActorId = clip(entry.actorId, 64)
      if (entry.player === true && GENERIC_PLAYER_NAME.test(name) && !rawActorId) return

      const normName = name.toLowerCase()
      const sourceKey = clip(entry.sourceKey, 64)
      let planIdx = sourceKey ? planChars.findIndex(c => clip(c?.id, 64) === sourceKey) : -1
      let ambiguousDraftMatch = false
      const ambiguousRosterName = (rosterNameCounts.get(normName) ?? 0) > 1
      if (planIdx < 0 && normName) {
        const pCount = planNameCounts.get(normName) ?? 0
        if (!ambiguousRosterName && pCount === 1) {
          planIdx = planChars.findIndex(c => clip(c?.name, 40).toLowerCase() === normName)
        } else if (pCount > 0) {
          ambiguousDraftMatch = true
        }
      }
      const planChar = planIdx >= 0 ? planChars[planIdx] : null
      if (planIdx >= 0) matchedPlanIndices.add(planIdx)

      const wbInfo = !ambiguousRosterName ? wbMap.get(name) ?? null : null
      if (wbInfo) matchedWbOwners.add(name)

      const draftProf = planCharProfile(planChar)
      const rosterAliases = splitAliases(entry.aliases)
      const mergedProfile = {
        summary: draftProf?.summary || (wbInfo ? wbInfo.snippets[0].slice(0, 200) : ''),
        personality: draftProf?.personality || '',
        appearance: [clip(entry.looks, 400), clip(entry.outfit, 300)].filter(Boolean).join('；') || draftProf?.appearance || '',
        speechStyle: draftProf?.speechStyle || '',
        background: draftProf?.background || (wbInfo ? wbInfo.snippets.join('\n').slice(0, 600) : ''),
        aliases: rosterAliases.length ? rosterAliases : (draftProf?.aliases ?? []),
        role: draftProf?.role || '',
      }

      const resolvedActor = rawActorId ? (actorsById.get(rawActorId) ?? null) : null
      const bindingStatus = !rawActorId ? 'unbound' : (resolvedActor ? 'bound' : 'broken')
      const inDefaultCast = Boolean(resolvedActor && allDefaultIds.has(resolvedActor.id))
      const defaultRole = resolvedActor && defaultPlayerId === resolvedActor.id ? 'pc' : 'npc'
      const sources = ['roster']
      if (planChar) sources.push('draft')
      if (wbInfo) sources.push('worldbook')

      rows.push({
        rowKey: entry.id ? `roster:${entry.id}` : `roster_idx:${idx}`,
        rosterId: entry.id ?? '',
        sourceKey: sourceKey || clip(planChar?.id, 64),
        sources,
        name,
        aliases: mergedProfile.aliases,
        rosterKind: entry.kind || draftProf?.kind || 'girl',
        player: entry.player === true,
        looks: clip(entry.looks, 600) || draftProf?.looks || '',
        outfit: clip(entry.outfit, 400) || draftProf?.outfit || '',
        lora: clip(entry.lora, 200),
        voice: clip(entry.voice, 250),
        actorId: rawActorId,
        resolvedActor: actorSummary(resolvedActor),
        bindingStatus,
        inDefaultCast,
        defaultRole,
        planCharIndex: planIdx >= 0 ? planIdx : null,
        ambiguousName: ambiguousRosterName || ambiguousDraftMatch,
        hasStructuredDetails: Boolean(planChar || wbInfo),
        profile: mergedProfile,
        namesakes: namesakesFor(name, mergedProfile.aliases),
        draftCharChoices: ambiguousDraftMatch
          ? planChars
              .map((c, i) => ({ index: i, id: clip(c.id, 64), name: clip(c.name, 40), role: clip(c.identity || c.role, 80) }))
              .filter(c => c.name.toLowerCase() === normName)
          : [],
      })
    })

    // Include remaining planned draft characters not yet represented in card.media.roster
    planChars.forEach((planChar, idx) => {
      if (matchedPlanIndices.has(idx)) return
      const name = clip(planChar?.name, 40)
      if (!name || GENERIC_PLAYER_NAME.test(name)) return
      const key = clip(planChar?.id, 64)
      const prof = planCharProfile(planChar)
      const wbInfo = wbMap.get(name) ?? null
      if (wbInfo) matchedWbOwners.add(name)
      const sources = wbInfo ? ['draft', 'worldbook'] : ['draft']
      rows.push({
        rowKey: key ? `draft:${key}` : `draft_idx:${idx}`,
        rosterId: '',
        sourceKey: key,
        sources,
        name,
        aliases: prof?.aliases ?? [],
        rosterKind: prof?.kind || 'girl',
        player: false,
        looks: prof?.looks || '',
        outfit: prof?.outfit || '',
        lora: '',
        voice: '',
        actorId: '',
        resolvedActor: null,
        bindingStatus: 'unbound',
        inDefaultCast: false,
        defaultRole: 'npc',
        planCharIndex: idx,
        ambiguousName: (planNameCounts.get(name.toLowerCase()) ?? 0) > 1,
        hasStructuredDetails: true,
        profile: {
          summary: prof?.summary || '',
          personality: prof?.personality || '',
          appearance: prof?.appearance || '',
          speechStyle: prof?.speechStyle || '',
          background: prof?.background || (wbInfo ? wbInfo.snippets.join('\n').slice(0, 600) : ''),
          aliases: prof?.aliases ?? [],
          role: prof?.role || '',
        },
        namesakes: namesakesFor(name, prof?.aliases),
        draftCharChoices: [],
      })
    })

    // Include strictly structured worldbook character entries when neither roster nor draft covered them
    for (const [ownerName, wbInfo] of wbMap.entries()) {
      if (matchedWbOwners.has(ownerName)) continue
      rows.push({
        rowKey: `wb:${ownerName}`,
        rosterId: '',
        sourceKey: '',
        sources: ['worldbook'],
        name: ownerName,
        aliases: [],
        rosterKind: 'other',
        player: false,
        looks: '',
        outfit: '',
        lora: '',
        voice: '',
        actorId: '',
        resolvedActor: null,
        bindingStatus: 'unbound',
        inDefaultCast: false,
        defaultRole: 'npc',
        planCharIndex: null,
        ambiguousName: false,
        hasStructuredDetails: true,
        profile: {
          summary: wbInfo.snippets[0]?.slice(0, 200) ?? '',
          personality: '',
          appearance: '',
          speechStyle: '',
          background: wbInfo.snippets.join('\n').slice(0, 600),
          aliases: [],
          role: '',
        },
        namesakes: namesakesFor(ownerName, []),
        draftCharChoices: [],
      })
    }

    const defaultCastView = {
      player: defaultPlayerId
        ? {
            actorId: defaultPlayerId,
            resolved: actorsById.has(defaultPlayerId),
            actor: actorSummary(actorsById.get(defaultPlayerId)),
            status: actorsById.has(defaultPlayerId) ? 'bound' : 'broken',
          }
        : null,
      npcs: defaultNpcIds.map(id => ({
        actorId: id,
        resolved: actorsById.has(id),
        actor: actorSummary(actorsById.get(id)),
        status: actorsById.has(id) ? 'bound' : 'broken',
      })),
    }

    const revision = computeRevision(card, activeDraft)
    const activePending = ledger?.status === 'pending' && ledger.revision === revision
      ? {
          operationId: ledger.operationId,
          revision: ledger.revision,
          draftId: ledger.draftId ?? '',
          reservations: ledger.reservations ?? {},
          items: ledger.items ?? [],
          removeDefaultActorIds: ledger.removeDefaultActorIds ?? [],
          updatedAt: ledger.updatedAt ?? '',
        }
      : null

    return {
      cardId: card.id,
      cardName: card.name,
      revision,
      activeDraftId: activeDraft?.id ?? '',
      rows,
      defaultCast: defaultCastView,
      actors: actors.map(actorSummary),
      pending: activePending,
    }
  }

  return {
    async preview(cardId, { draftId = '' } = {}) {
      const card = await store.getCard(cardId)
      if (card.direct) throw httpError(400, msg`直连助手不需要整理登场人物`)
      const [drafts, actors, ledger, extraBooks] = await Promise.all([
        findMatchingDrafts(cardId),
        store.actors?.list?.().catch(() => []) ?? [],
        readJsonFile(ledgerPath(cardId), null),
        loadCardBooks(card),
      ])
      const requestedDraftId = clip(draftId, 64)
      const activeDraft = (requestedDraftId ? drafts.find(d => d.id === requestedDraftId) : null) ?? drafts[0] ?? null
      const state = buildState({ card, activeDraft, actors, ledger, extraBooks })
      return {
        ...state,
        draftSources: drafts.map(d => ({
          id: d.id,
          title: clip(d.plan?.name || d.brief?.title || card.name, 80),
          savedAt: clip(d.card?.savedAt || d.updatedAt || '', 40),
          characterCount: d.plan?.characters?.length ?? 0,
        })),
      }
    },

    async clearPending(cardId) {
      return lock(`cast-organize:${cardId}`, async () => {
        await store.getCard(cardId)
        await rm(ledgerPath(cardId), { force: true })
        return { ok: true }
      })
    },

    async apply(cardId, body = {}) {
      if (!store?.actors?.save) throw httpError(501, msg`当前未启用独立人物存储`)
      return lock(`cast-organize:${cardId}`, async () => {
        const card = await withCard(cardId, () => store.getCard(cardId))
        if (card.direct) throw httpError(400, msg`直连助手不支持整理登场人物`)
        const [drafts, actors, ledger, extraBooks] = await Promise.all([
          findMatchingDrafts(cardId),
          store.actors.list().catch(() => []),
          readJsonFile(ledgerPath(cardId), null),
          loadCardBooks(card),
        ])
        const opId = clip(body?.operationId, 80) || `op_${randomBytes(6).toString('hex')}`
        if (ledger?.status === 'completed' && body?.operationId && ledger.operationId === opId && ledger.result) {
          return { ...ledger.result, idempotent: true, card: cardSummary(card) }
        }

        const requestedDraftId = clip(body?.draftId, 64)
        const activeDraft = (requestedDraftId ? drafts.find(d => d.id === requestedDraftId) : null) ?? drafts[0] ?? null
        const snapshot = buildState({ card, activeDraft, actors, ledger, extraBooks })

        const expectedRevision = clip(body?.expectedRevision, 32)
        if (!expectedRevision || expectedRevision !== snapshot.revision) {
          throw httpError(409, msg`预览后故事名册或默认阵容已发生改动，请刷新后再确认`, {
            code: 'STALE_PREVIEW',
            revision: snapshot.revision,
          })
        }

        const reqItems = Array.isArray(body?.items) ? body.items : []
        const removeDefaultIds = new Set((Array.isArray(body?.removeDefaultActorIds) ? body.removeDefaultActorIds : []).map(x => clip(x, 64)).filter(Boolean))
        const rowByKey = new Map(snapshot.rows.map(r => [r.rowKey, r]))
        const actorsById = new Map(actors.map(a => [a.id, a]))
        const existingReservations = ledger?.status === 'pending' && ledger.revision === snapshot.revision
          ? (ledger.reservations ?? {})
          : {}
        const reservations = { ...existingReservations }
        const usedIds = new Set([...actorsById.keys(), ...Object.values(reservations).filter(Boolean)])
        const allocateActorId = () => {
          let id = `actor_${randomBytes(6).toString('hex')}`
          while (usedIds.has(id)) id = `actor_${randomBytes(6).toString('hex')}`
          usedIds.add(id)
          return id
        }

        const seenRowKeys = new Set()
        const resolvedItems = []
        for (const req of reqItems) {
          if (!req || typeof req !== 'object') continue
          const rowKey = clip(req.rowKey, 80)
          if (!rowKey || seenRowKeys.has(rowKey)) throw httpError(400, msg`重复或无效的角色条目引用`)
          seenRowKeys.add(rowKey)
          const row = rowByKey.get(rowKey)
          if (!row) {
            throw httpError(409, msg`待整理的人物条目已变化，请刷新预览后重试`, { code: 'STALE_PREVIEW', revision: snapshot.revision })
          }
          if (req.expectedName && clip(req.expectedName, 40) !== row.name) {
            throw httpError(409, msg`条目「${row.name}」与当前故事名册不一致，请刷新后重试`, { code: 'STALE_PREVIEW', revision: snapshot.revision })
          }
          const mode = VALID_MODES.has(req.mode) ? req.mode : 'skip'
          if (mode === 'skip') continue
          const roleKind = req.kind === 'pc' ? 'pc' : 'npc'
          const includeInDefault = req.defaultCast === true

          if (mode === 'link') {
            const actorId = clip(req.actorId, 64)
            if (!actorId) throw httpError(400, msg`关联已有角色时要先选定人物卡`)
            if (req.confirmed !== true) throw httpError(409, msg`关联已有角色「${row.name}」前需要明确确认`)
            const actor = actorsById.get(actorId) ?? (await store.actors.get(actorId).catch(() => null))
            if (!actor) throw httpError(404, msg`选定的已有角色不存在`)
            resolvedItems.push({ mode: 'link', row, roleKind, includeInDefault, actor })
            continue
          }
          if (mode === 'local') {
            resolvedItems.push({ mode: 'local', row, roleKind, includeInDefault: false })
            continue
          }
          // mode === 'create'
          let targetId = clip(reservations[rowKey], 64)
          if (!targetId || !SAFE_ID.test(targetId)) {
            targetId = allocateActorId()
            reservations[rowKey] = targetId
          }
          const patch = req.profile && typeof req.profile === 'object' ? req.profile : {}
          const summary = clip(patch.summary ?? row.profile.summary, 240)
          const personality = clip(patch.personality ?? row.profile.personality, 3000)
          const appearance = clip(patch.appearance ?? row.profile.appearance, 2000)
          const speechStyle = clip(patch.speechStyle ?? row.profile.speechStyle, 1000)
          const background = clip(patch.background ?? row.profile.background, 4000)
          const aliases = patch.aliases !== undefined ? splitAliases(patch.aliases) : row.aliases
          const draftCharOverride = Number.isInteger(Number(req.planCharIndex))
            ? activeDraft?.plan?.characters?.[Number(req.planCharIndex)]
            : null
          const overrideProf = draftCharOverride ? planCharProfile(draftCharOverride) : null
          resolvedItems.push({
            mode: 'create',
            row,
            roleKind,
            includeInDefault,
            targetId,
            payload: {
              kind: roleKind,
              name: clip(patch.name, 40) || row.name,
              aliases: aliases.length ? aliases : (overrideProf?.aliases ?? []),
              summary: summary || overrideProf?.summary || '',
              personality: personality || overrideProf?.personality || '',
              appearance: appearance || overrideProf?.appearance || '',
              speechStyle: speechStyle || overrideProf?.speechStyle || '',
              background: background || overrideProf?.background || '',
              voice: row.voice || '',
            },
          })
        }

        // Validate resulting defaultCast PC limit (<= 1 PC) BEFORE any writes.
        const currentDefault = cleanDefaultCast(card.defaultCast)
        let previewPc = currentDefault?.playerActorId && !removeDefaultIds.has(currentDefault.playerActorId) ? currentDefault.playerActorId : ''
        const previewNpcs = new Set((currentDefault?.actorIds ?? []).filter(id => !removeDefaultIds.has(id)))
        const previewReleased = new Set()
        for (const item of resolvedItems) {
          if (item.row.actorId && (item.mode === 'local' || (item.mode === 'link' && item.actor.id !== item.row.actorId) || item.mode === 'create')) {
            previewReleased.add(item.row.actorId)
          }
        }
        const remainingRowRefs = new Set()
        for (const row of snapshot.rows) {
          const matched = resolvedItems.find(it => it.row.rowKey === row.rowKey)
          if (!matched && row.bindingStatus === 'bound' && row.actorId) remainingRowRefs.add(row.actorId)
          else if (matched && matched.mode === 'link') remainingRowRefs.add(matched.actor.id)
          else if (matched && matched.mode === 'create') remainingRowRefs.add(matched.targetId)
        }
        for (const oldId of previewReleased) {
          if (!remainingRowRefs.has(oldId)) {
            if (previewPc === oldId) previewPc = ''
            previewNpcs.delete(oldId)
          }
        }
        const selectedDefaultPcs = new Set()
        if (previewPc) selectedDefaultPcs.add(previewPc)
        for (const item of resolvedItems) {
          if (item.mode === 'local' || !item.includeInDefault) continue
          const aid = item.mode === 'create' ? item.targetId : item.actor.id
          if (item.roleKind === 'pc') selectedDefaultPcs.add(aid)
        }
        // Only check >1 distinct PC if another distinct PC remains in defaultCast
        for (const item of resolvedItems) {
          if (item.mode === 'local') continue
          const aid = item.mode === 'create' ? item.targetId : item.actor.id
          if (item.roleKind === 'npc' && !item.includeInDefault && previewPc === aid) {
            selectedDefaultPcs.delete(aid)
          }
        }
        if (selectedDefaultPcs.size > 1) {
          throw httpError(400, msg`一个故事只能设定 1 位默认主角 PC，请把多余角色改回 NPC`)
        }

        // Persist pending batch & reservations BEFORE any actor write (crash-safe resume across retries/restarts).
        const pendingLedger = {
          status: 'pending',
          operationId: opId,
          revision: snapshot.revision,
          draftId: activeDraft?.id ?? '',
          reservations,
          items: reqItems,
          removeDefaultActorIds: [...removeDefaultIds],
          updatedAt: new Date().toISOString(),
        }
        await writeJson(ledgerPath(cardId), pendingLedger)

        // Execute actor creation writes sequentially so partial failure preserves already written IDs + reservations.
        // Keep actor writes outside `withCard` so concurrent media/card saves neither deadlock nor get overwritten.
        const created = []
        const linked = []
        const unbound = []
        const writtenCreates = new Map()
        for (const item of resolvedItems) {
          if (item.mode !== 'create') continue
          const existingOnDisk = actorsById.get(item.targetId) ?? (await store.actors.get(item.targetId).catch(() => null))
          const actorPayload = {
            ...(existingOnDisk ? {} : { id: item.targetId, group: card.name }),
            ...item.payload,
          }
          const savedActor = await store.actors.save(existingOnDisk ? item.targetId : null, actorPayload)
          actorsById.set(savedActor.id, savedActor)
          writtenCreates.set(item.row.rowKey, savedActor)
          created.push(savedActor)
        }

        // All actor writes succeeded: re-acquire card commit lock, re-verify revision, and merge refs onto latest card.
        return withCard(cardId, async () => {
          const latestCard = await store.getCard(cardId)
          if (latestCard.direct) throw httpError(400, msg`直连助手不支持整理登场人物`)
          const latestDrafts = await findMatchingDrafts(cardId)
          const latestDraft = (requestedDraftId ? latestDrafts.find(d => d.id === requestedDraftId) : null) ?? latestDrafts[0] ?? null
          const latestRevision = computeRevision(latestCard, latestDraft)

          if (latestRevision !== snapshot.revision) {
            await writeJson(ledgerPath(cardId), {
              ...pendingLedger,
              revision: latestRevision,
              updatedAt: new Date().toISOString(),
            })
            throw httpError(409, msg`预览后故事名册或默认阵容已发生改动，请刷新后再确认`, {
              code: 'STALE_PREVIEW',
              revision: latestRevision,
            })
          }

          const nextRoster = (latestCard.media?.roster ?? []).map(entry => ({ ...entry }))
          const findRosterEntry = row => {
            if (row.rosterId) return nextRoster.find(e => e.id === row.rosterId) ?? null
            if (row.sourceKey) return nextRoster.find(e => e.sourceKey === row.sourceKey) ?? null
            return null
          }

          const latestDefault = cleanDefaultCast(latestCard.defaultCast)
          let nextPlayerId = latestDefault?.playerActorId && !removeDefaultIds.has(latestDefault.playerActorId) ? latestDefault.playerActorId : ''
          let nextNpcIds = (latestDefault?.actorIds ?? []).filter(id => !removeDefaultIds.has(id))
          const releasedActorIds = new Set()
          const retainedDefaultIds = new Set()

          const setDefaultMember = (actorId, roleKind, include) => {
            if (!actorId) return
            if (include) {
              retainedDefaultIds.add(actorId)
              if (roleKind === 'pc') {
                nextNpcIds = nextNpcIds.filter(x => x !== actorId)
                nextPlayerId = actorId
              } else {
                if (nextPlayerId === actorId) nextPlayerId = ''
                if (!nextNpcIds.includes(actorId)) nextNpcIds.push(actorId)
              }
            } else {
              if (nextPlayerId === actorId && !retainedDefaultIds.has(actorId)) nextPlayerId = ''
              if (!retainedDefaultIds.has(actorId)) nextNpcIds = nextNpcIds.filter(x => x !== actorId)
            }
          }

          for (const item of resolvedItems) {
            const { row, mode, roleKind, includeInDefault } = item
            let targetEntry = findRosterEntry(row)
            if (mode === 'local') {
              if (targetEntry) {
                if (targetEntry.actorId) releasedActorIds.add(targetEntry.actorId)
                delete targetEntry.actorId
                targetEntry.player = false
              } else if (row.actorId) {
                releasedActorIds.add(row.actorId)
              }
              unbound.push({ rowKey: row.rowKey, name: row.name, oldActorId: row.actorId || '' })
              continue
            }

            const finalActor = mode === 'create' ? writtenCreates.get(row.rowKey) : item.actor
            if (mode === 'link') linked.push(finalActor)
            if (row.actorId && row.actorId !== finalActor.id) releasedActorIds.add(row.actorId)

            if (!targetEntry) {
              const added = cleanRoster([{
                name: row.name,
                aliases: row.aliases.join('，'),
                kind: row.rosterKind || 'girl',
                player: roleKind === 'pc',
                looks: row.looks,
                outfit: row.outfit,
                lora: row.lora,
                voice: row.voice,
                actorId: finalActor.id,
                ...(row.sourceKey ? { sourceKey: row.sourceKey } : {}),
              }])[0]
              if (added) nextRoster.push(added)
            } else {
              targetEntry.actorId = finalActor.id
              targetEntry.player = roleKind === 'pc'
              if (row.sourceKey && !targetEntry.sourceKey) targetEntry.sourceKey = row.sourceKey
            }
            setDefaultMember(finalActor.id, roleKind, includeInDefault)
          }

          // Remove stale references from defaultCast only when no remaining bound roster entry references them.
          const activeBoundIds = new Set(nextRoster.map(e => clip(e.actorId, 64)).filter(Boolean))
          for (const oldId of releasedActorIds) {
            if (activeBoundIds.has(oldId) || retainedDefaultIds.has(oldId)) continue
            if (nextPlayerId === oldId) nextPlayerId = ''
            nextNpcIds = nextNpcIds.filter(id => id !== oldId)
          }

          const nextDefaultCast = cleanDefaultCast({
            ...(nextPlayerId ? { playerActorId: nextPlayerId } : {}),
            ...(nextNpcIds.length ? { actorIds: nextNpcIds } : {}),
          })

          const nextCard = {
            ...latestCard,
            media: {
              ...(latestCard.media ?? {}),
              roster: cleanRoster(nextRoster),
            },
          }
          if (nextDefaultCast) nextCard.defaultCast = nextDefaultCast
          else delete nextCard.defaultCast

          await store.saveCard(nextCard)

          const newRevision = computeRevision(nextCard, latestDraft)
          const resultPayload = {
            ok: true,
            operationId: opId,
            revision: newRevision,
            created: created.map(actorSummary),
            linked: linked.map(actorSummary),
            unbound,
            defaultCast: nextDefaultCast,
            roster: nextCard.media.roster,
            card: cardSummary(nextCard),
          }
          await writeJson(ledgerPath(cardId), {
            status: 'completed',
            operationId: opId,
            revision: newRevision,
            result: resultPayload,
            completedAt: new Date().toISOString(),
          })
          return resultPayload
        })
      })
    },
  }
}
