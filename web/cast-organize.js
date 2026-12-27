// Story cast organizer: inspect existing story roster/drafts and explicitly create,
// link, unbind (story-only), or configure default cast without modifying open chats.
import { t } from '/i18n.js'

const SOURCE_LABELS = {
  roster: () => t`名册`,
  draft: () => t`向导方案`,
  worldbook: () => t`世界书`,
}

function actorOptionLabel(actor) {
  const role = actor.kind === 'pc' ? t`PC` : t`NPC`
  const group = actor.group ? ` [${actor.group}]` : ''
  const summary = actor.summary ? ` — ${actor.summary}` : ''
  return `${actor.name} · ${role}${group} · ${actor.id}${summary}`
}

function makeOperationId() {
  return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export async function openCastOrganize({
  cardId,
  api,
  el,
  toast,
  guard,
  onActorsChanged,
  onCardChanged,
}) {
  const dialog = el('dialog', { class: 'dialog forge-cast-dialog cast-organize-dialog' })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    if (dialog.open) dialog.close()
    dialog.remove()
  }
  dialog.addEventListener('cancel', event => {
    event.preventDefault()
    close()
  })

  const state = {
    data: null,
    draftId: '',
    rows: [],
    removeDefaultIds: new Set(),
    staleError: '',
    globalError: '',
    saving: false,
    operationId: makeOperationId(),
  }

  function initRows(data) {
    state.data = data
    state.draftId = data.activeDraftId || ''
    state.staleError = ''
    state.globalError = ''
    state.removeDefaultIds = new Set()
    state.operationId = makeOperationId()
    state.rows = (data.rows ?? []).map(row => ({
      row,
      mode: 'skip',
      kind: (row.bindingStatus === 'bound' ? row.defaultRole === 'pc' : row.player) ? 'pc' : 'npc',
      actorId: row.bindingStatus === 'bound' ? row.actorId : '',
      confirmed: row.bindingStatus === 'bound',
      defaultCast: Boolean(row.inDefaultCast),
      profile: {
        name: row.name || '',
        aliases: (row.aliases ?? []).join(', '),
        summary: row.profile?.summary || '',
        personality: row.profile?.personality || '',
        appearance: row.profile?.appearance || '',
        speechStyle: row.profile?.speechStyle || '',
        background: row.profile?.background || '',
      },
      error: '',
    }))
  }

  function applyPendingDraft() {
    const pending = state.data?.pending
    if (!pending) return
    const byKey = new Map((pending.items ?? []).map(it => [it.rowKey, it]))
    for (const item of state.rows) {
      const saved = byKey.get(item.row.rowKey)
      if (!saved) continue
      item.mode = saved.mode || 'skip'
      if (saved.kind === 'pc' || saved.kind === 'npc') item.kind = saved.kind
      item.defaultCast = Boolean(saved.defaultCast)
      if (saved.mode === 'link') {
        item.actorId = saved.actorId || ''
        item.confirmed = Boolean(saved.confirmed)
      }
      if (saved.profile && typeof saved.profile === 'object') {
        Object.assign(item.profile, {
          name: saved.profile.name ?? item.profile.name,
          aliases: Array.isArray(saved.profile.aliases) ? saved.profile.aliases.join(', ') : (saved.profile.aliases ?? item.profile.aliases),
          summary: saved.profile.summary ?? item.profile.summary,
          personality: saved.profile.personality ?? item.profile.personality,
          appearance: saved.profile.appearance ?? item.profile.appearance,
          speechStyle: saved.profile.speechStyle ?? item.profile.speechStyle,
          background: saved.profile.background ?? item.profile.background,
        })
      }
      item.error = ''
    }
    state.removeDefaultIds = new Set(pending.removeDefaultActorIds ?? [])
    if (pending.operationId) state.operationId = pending.operationId
    render()
  }

  async function loadPreview(draftId = '') {
    dialog.replaceChildren(
      el('h2', { text: t`整理登场人物` }),
      el('p', { class: 'hint', text: t`正在读取故事名册与候选人物…` }),
    )
    const query = draftId ? `?draftId=${encodeURIComponent(draftId)}` : ''
    const data = await api(`/api/cards/${cardId}/cast-organize${query}`)
    initRows(data)
    render()
  }

  function previewDefaultCast() {
    const data = state.data
    if (!data) return { player: null, npcs: [], errors: [] }
    const actorsById = new Map((data.actors ?? []).map(a => [a.id, a]))
    const current = data.defaultCast ?? {}
    let playerId = current.player?.actorId && !state.removeDefaultIds.has(current.player.actorId) ? current.player.actorId : ''
    const explicitPcIds = new Set()
    const npcIds = new Set((current.npcs ?? []).map(x => x.actorId).filter(id => id && !state.removeDefaultIds.has(id)))

    const released = new Set()
    const retained = new Set()
    const activeBound = new Set()
    const pendingCreates = new Map()

    for (const st of state.rows) {
      const row = st.row
      if (st.mode === 'local') {
        if (row.actorId) released.add(row.actorId)
        continue
      }
      if (st.mode === 'create') {
        if (row.actorId) released.add(row.actorId)
        const pendingId = data.pending?.reservations?.[row.rowKey] || `pending:${row.rowKey}`
        pendingCreates.set(pendingId, {
          id: pendingId,
          name: st.profile.name || row.name,
          kind: st.kind,
          status: 'pending-create',
        })
        if (st.defaultCast) {
          retained.add(pendingId)
          if (st.kind === 'pc') {
            npcIds.delete(pendingId)
          } else {
            npcIds.add(pendingId)
          }
        }
        continue
      }
      if (st.mode === 'link' && st.actorId) {
        if (row.actorId && row.actorId !== st.actorId) released.add(row.actorId)
        activeBound.add(st.actorId)
        if (st.defaultCast) {
          retained.add(st.actorId)
          if (st.kind === 'pc') {
            npcIds.delete(st.actorId)
            explicitPcIds.add(st.actorId)
          } else {
            if (playerId === st.actorId) playerId = ''
            npcIds.add(st.actorId)
          }
        } else {
          if (playerId === st.actorId && !retained.has(st.actorId)) playerId = ''
          if (!retained.has(st.actorId)) npcIds.delete(st.actorId)
        }
        continue
      }
      // mode === 'skip'
      if (row.bindingStatus === 'bound' && row.actorId) {
        activeBound.add(row.actorId)
        const baseRole = row.defaultRole === 'pc' ? 'pc' : 'npc'
        if (st.defaultCast !== Boolean(row.inDefaultCast) || st.kind !== baseRole) {
          if (st.defaultCast) {
            retained.add(row.actorId)
            if (st.kind === 'pc') {
              npcIds.delete(row.actorId)
              explicitPcIds.add(row.actorId)
            } else {
              if (playerId === row.actorId) playerId = ''
              npcIds.add(row.actorId)
            }
          } else {
            if (playerId === row.actorId && !retained.has(row.actorId)) playerId = ''
            if (!retained.has(row.actorId)) npcIds.delete(row.actorId)
          }
        }
      }
    }

    for (const oldId of released) {
      if (activeBound.has(oldId) || retained.has(oldId)) continue
      if (playerId === oldId) playerId = ''
      npcIds.delete(oldId)
    }

    const pcSet = new Set(explicitPcIds)
    if (playerId) pcSet.add(playerId)
    for (const st of state.rows) {
      if (st.mode === 'create' && st.defaultCast && st.kind === 'pc') {
        pcSet.add(data.pending?.reservations?.[st.row.rowKey] || `pending:${st.row.rowKey}`)
      }
    }

    const resolveMember = id => {
      if (pendingCreates.has(id)) return pendingCreates.get(id)
      const known = actorsById.get(id)
      if (known) return { id, name: known.name, kind: known.kind, status: 'ok' }
      const fromDefault = current.player?.actorId === id ? current.player : (current.npcs ?? []).find(x => x.actorId === id)
      return { id, name: fromDefault?.actor?.name || id, kind: fromDefault?.actor?.kind || 'npc', status: 'broken' }
    }

    const errors = []
    if (pcSet.size > 1) {
      errors.push(t`一个故事只能设定 1 位默认主角 PC，请把多余角色改回 NPC`)
    }
    const playerIds = [...pcSet]
    return {
      players: playerIds.map(resolveMember),
      npcs: [...npcIds].filter(id => !pcSet.has(id)).map(resolveMember),
      errors,
    }
  }

  function validateRows() {
    let valid = true
    for (const st of state.rows) {
      st.error = ''
      if (st.mode === 'link') {
        if (!st.actorId) {
          st.error = t`请先选择要关联的已有角色卡`
          valid = false
          continue
        }
        if (!st.confirmed) {
          st.error = t`请勾选确认将「${st.row.name}」关联到所选角色`
          valid = false
        }
      } else if (st.mode === 'create') {
        if (!String(st.profile.name ?? '').trim()) {
          st.error = t`新建人物的名称不能为空`
          valid = false
        }
      }
    }
    const dc = previewDefaultCast()
    if (dc.errors.length) {
      state.globalError = dc.errors[0]
      valid = false
    } else {
      state.globalError = ''
    }
    return valid
  }

  async function submit() {
    if (state.saving) return
    if (!validateRows()) {
      render()
      return
    }
    state.saving = true
    state.staleError = ''
    render()

    const items = state.rows.map(st => {
      const row = st.row
      let effectiveMode = st.mode
      let actorId = st.actorId
      let confirmed = st.confirmed
      if (
        st.mode === 'skip'
        && row.bindingStatus === 'bound'
        && row.actorId
        && (st.defaultCast !== Boolean(row.inDefaultCast) || st.kind !== (row.defaultRole === 'pc' ? 'pc' : 'npc'))
      ) {
        effectiveMode = 'link'
        actorId = row.actorId
        confirmed = true
      }
      if (effectiveMode === 'skip') {
        return { rowKey: row.rowKey, expectedName: row.name, mode: 'skip' }
      }
      if (effectiveMode === 'local') {
        return { rowKey: row.rowKey, expectedName: row.name, mode: 'local', kind: st.kind, defaultCast: false }
      }
      if (effectiveMode === 'link') {
        return {
          rowKey: row.rowKey,
          expectedName: row.name,
          mode: 'link',
          kind: st.kind,
          actorId,
          confirmed,
          defaultCast: st.defaultCast,
        }
      }
      return {
        rowKey: row.rowKey,
        expectedName: row.name,
        mode: 'create',
        kind: st.kind,
        defaultCast: st.defaultCast,
        planCharIndex: row.planCharIndex,
        profile: { ...st.profile },
      }
    })

    try {
      const res = await api(`/api/cards/${cardId}/cast-organize`, {
        method: 'POST',
        body: {
          expectedRevision: state.data.revision,
          operationId: state.operationId,
          draftId: state.draftId,
          removeDefaultActorIds: [...state.removeDefaultIds],
          items,
        },
      })
      toast?.(t`已更新登场人物设定：新建 ${res.created?.length ?? 0}，关联 ${res.linked?.length ?? 0}，解绑 ${res.unbound?.length ?? 0}`)
      await onActorsChanged?.()
      await onCardChanged?.()
      close()
    } catch (error) {
      if (error?.status === 409 && (error?.code === 'STALE_PREVIEW' || error?.data?.code === 'STALE_PREVIEW')) {
        state.staleError = error.message || t`故事名册或默认阵容已在别处改动，请刷新后再确认`
      } else {
        state.globalError = error?.message || t`保存失败，请重试`
      }
    } finally {
      state.saving = false
      if (!closed) render()
    }
  }

  function renderRow(st) {
    const row = st.row
    const actors = state.data?.actors ?? []
    const isBound = row.bindingStatus === 'bound'
    const isBroken = row.bindingStatus === 'broken'

    const statusTag = isBound
      ? el('span', { class: 'tag', text: t`已关联：${row.resolvedActor?.name || row.actorId}` })
      : isBroken
        ? el('span', { class: 'chip warn', text: t`待关联（${row.actorId}）` })
        : el('span', { class: 'chip quiet', text: t`未关联` })

    const sourceTags = (row.sources ?? []).map(src => el('span', {
      class: 'chip quiet',
      text: SOURCE_LABELS[src]?.() ?? src,
    }))

    const localAssetHints = [
      row.looks ? t`外貌` : '',
      row.outfit ? t`穿着` : '',
      row.lora ? `LoRA` : '',
      row.voice ? t`音色` : '',
    ].filter(Boolean)

    const modeSelect = el('select', {
      'aria-label': t`${row.name} 处理方式`,
      onchange: e => {
        st.mode = e.target.value
        st.error = ''
        state.operationId = makeOperationId()
        if (st.mode === 'link') {
          if (row.bindingStatus === 'bound' && !st.actorId) {
            st.actorId = row.actorId
            st.confirmed = true
          } else if (st.actorId !== row.actorId) {
            st.confirmed = false
          }
        } else if (st.mode === 'local') {
          st.defaultCast = false
        }
        render()
      },
    }, [
      el('option', { value: 'skip', text: isBound ? t`暂不处理（保留当前关联）` : t`暂不处理` }),
      el('option', { value: 'create', text: t`新建人物` }),
      el('option', { value: 'link', text: t`关联已有` }),
      el('option', { value: 'local', text: t`仅留本剧` }),
    ])
    modeSelect.value = st.mode

    const kindSelect = el('select', {
      'aria-label': t`${row.name} 角色定位`,
      disabled: st.mode === 'local' || (st.mode === 'skip' && !isBound),
      onchange: e => {
        st.kind = e.target.value === 'pc' ? 'pc' : 'npc'
        state.operationId = makeOperationId()
        render()
      },
    }, [
      el('option', { value: 'npc', text: t`配角 NPC` }),
      el('option', { value: 'pc', text: t`主角 PC` }),
    ])
    kindSelect.value = st.kind

    const defaultDisabled = st.mode === 'local' || (st.mode === 'skip' && !isBound)
    const defaultHint = st.mode === 'local'
      ? t`「仅留本剧」不可设为新对话默认带入；请先选「新建人物」或「关联已有」`
      : (st.mode === 'skip' && !isBound ? t`请先改选「新建人物」或「关联已有」，才可在本轮设为新对话默认带入` : '')
    const defaultCheck = el('input', {
      type: 'checkbox',
      checked: !defaultDisabled && st.defaultCast,
      disabled: defaultDisabled,
      title: defaultHint || undefined,
      onchange: e => {
        st.defaultCast = e.target.checked
        state.operationId = makeOperationId()
        render()
      },
    })

    const children = [
      el('div', { class: 'forge-cast-head' }, [
        el('div', { class: 'forge-cast-who' }, [
          el('strong', { text: row.name }),
          statusTag,
          ...sourceTags,
        ]),
        el('div', { class: 'forge-cast-controls' }, [
          modeSelect,
          kindSelect,
          el('label', { class: 'forge-cast-link-check', title: defaultHint || t`勾选决定新对话默认带入该人物卡，不影响故事原本的剧情登场。` }, [
            defaultCheck,
            el('span', { text: t`新对话默认带入此人物卡` }),
          ]),
        ]),
      ]),
    ]

    if (st.mode === 'skip' && !isBound) {
      children.push(el('p', {
        class: 'hint',
        style: 'margin:0',
        text: t`改选「新建人物」或「关联已有」后，可在同一次保存中设置角色定位并勾选「新对话默认带入此人物卡」。`,
      }))
    }

    if (row.aliases?.length || row.profile?.summary || localAssetHints.length) {
      const metaParts = []
      if (row.aliases?.length) metaParts.push(t`别名：${row.aliases.join(', ')}`)
      if (row.profile?.summary) metaParts.push(row.profile.summary)
      if (localAssetHints.length) metaParts.push(t`本剧保留：${localAssetHints.join(' / ')}`)
      children.push(el('p', { class: 'hint', style: 'margin:0', text: metaParts.join(' · ') }))
    }

    if (row.namesakes?.length) {
      const names = row.namesakes.map(a => `${a.name} (${a.kind === 'pc' ? 'PC' : 'NPC'} · ${a.id})`).join(', ')
      children.push(el('p', {
        class: 'forge-cast-namesake',
        text: t`提示：人物库已有同名/同别名「${names}」— 不会自动绑定，请确认是要新建还是关联已有。`,
      }))
    }

    if (st.mode === 'link') {
      const actorSelect = el('select', {
        class: 'forge-cast-actor',
        'aria-label': t`${row.name} 选择已有角色`,
        onchange: e => {
          st.actorId = e.target.value
          st.confirmed = Boolean(row.bindingStatus === 'bound' && st.actorId && st.actorId === row.actorId)
          st.error = ''
          state.operationId = makeOperationId()
          render()
        },
      }, [
        el('option', { value: '', text: t`— 请手动选择人物卡 —` }),
        ...actors.map(a => el('option', { value: a.id, text: actorOptionLabel(a) })),
      ])
      actorSelect.value = st.actorId

      const pickedActor = actors.find(a => a.id === st.actorId)
      const confirmInput = el('input', {
        type: 'checkbox',
        checked: st.confirmed,
        disabled: !st.actorId,
        onchange: e => {
          st.confirmed = e.target.checked
          st.error = ''
          state.operationId = makeOperationId()
          render()
        },
      })

      children.push(el('div', { class: 'forge-cast-link-box' }, [
        actorSelect,
        el('label', { class: 'forge-cast-link-check' }, [
          confirmInput,
          el('span', {
            text: pickedActor
              ? t`确认关联已有「${pickedActor.name}」（保留原有基础人设，不自动覆盖）`
              : t`确认关联选定人物卡`,
          }),
        ]),
      ]))
    }

    if (st.mode === 'create') {
      const needsMore = !st.profile.summary && !st.profile.personality
      const fields = [
        ['name', t`人物名称`, 'input'],
        ['aliases', t`别名（逗号分隔）`, 'input'],
        ['summary', t`一句话定位`, 'input'],
        ['personality', t`性格`, 'textarea'],
        ['appearance', t`外貌描述`, 'textarea'],
        ['speechStyle', t`说话风格`, 'input'],
        ['background', t`背景经历`, 'textarea'],
      ]
      children.push(el('details', { class: 'cast-org-profile', open: needsMore }, [
        el('summary', { text: needsMore ? t`填写新建人物基础人设（来源故事未附向导方案）` : t`查看或编辑将写入人物库的基础人设` }),
        el('div', { class: 'cast-org-fields' }, fields.map(([key, label, tag]) => el('label', { class: 'cast-org-field' }, [
          el('span', { class: 'hint', text: label }),
          tag === 'textarea'
            ? el('textarea', {
                rows: 2,
                value: st.profile[key],
                oninput: e => {
                  st.profile[key] = e.target.value
                  state.operationId = makeOperationId()
                },
              })
            : el('input', {
                value: st.profile[key],
                oninput: e => {
                  st.profile[key] = e.target.value
                  state.operationId = makeOperationId()
                },
              }),
        ]))),
      ]))
    }

    if (st.error) {
      children.push(el('p', { class: 'forge-cast-error', text: st.error }))
    }

    return el('div', { class: 'forge-cast-row', 'data-row-key': row.rowKey }, children)
  }

  function renderDefaultCastBox() {
    const dc = previewDefaultCast()
    const chipFor = (m, isPc) => el('span', { class: `chip ${m.status === 'broken' ? 'warn' : ''}` }, [
      el('span', {
        text: m.status === 'broken'
          ? t`${m.name} · 待关联`
          : m.status === 'pending-create'
            ? (isPc ? t`主角 PC：${m.name}（待新建）` : t`配角：${m.name}（待新建）`)
            : (isPc ? t`主角 PC：${m.name}` : t`配角：${m.name}`),
      }),
      m.status !== 'pending-create'
        ? el('button', {
            type: 'button',
            class: 'chip-x',
            title: t`移出默认阵容`,
            text: '×',
            onclick: () => {
              state.removeDefaultIds.add(m.id)
              for (const st of state.rows) {
                if (st.actorId === m.id || (st.row.actorId === m.id && st.mode === 'skip')) {
                  st.defaultCast = false
                }
              }
              state.operationId = makeOperationId()
              render()
            },
          })
        : null,
    ])

    const items = [
      ...dc.players.map(p => chipFor(p, true)),
      ...dc.npcs.map(n => chipFor(n, false)),
    ]

    return el('div', { class: 'cast-org-default-box' }, [
      el('div', { class: 'forge-cast-head' }, [
        el('span', { class: 'forge-cast-label', text: t`新对话默认带入阵容预览（仅影响新开对话，不改动已开对话）` }),
      ]),
      items.length
        ? el('div', { class: 'forge-cast-picks' }, items)
        : el('p', { class: 'hint', style: 'margin:0', text: t`当前未设定新对话默认带入人物` }),
    ])
  }

  function render() {
    const data = state.data
    if (!data) return

    const banners = []
    if (data.pending) {
      banners.push(el('div', { class: 'cast-org-banner warn' }, [
        el('p', { text: t`检测到上次写入在完成前中断，已保留待新建人物的预留 ID。点击「恢复上次选择」再保存可避免重复建卡。` }),
        el('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' }, [
          el('button', {
            type: 'button',
            class: 'btn',
            text: t`恢复上次选择`,
            onclick: applyPendingDraft,
          }),
          el('button', {
            type: 'button',
            class: 'btn',
            text: t`放弃未完成记录`,
            onclick: guard(async () => {
              await api(`/api/cards/${cardId}/cast-organize/pending`, { method: 'DELETE' })
              await loadPreview(state.draftId)
            }),
          }),
        ]),
      ]))
    }

    if (state.staleError) {
      banners.push(el('div', { class: 'cast-org-banner bad' }, [
        el('p', { text: state.staleError }),
        el('button', {
          type: 'button',
          class: 'btn',
          text: t`重新加载最新状态`,
          onclick: guard(() => loadPreview(state.draftId)),
        }),
      ]))
    }

    let draftPicker = null
    if ((data.draftSources ?? []).length > 1) {
      const sel = el('select', {
        'aria-label': t`选择向导方案来源`,
        onchange: guard(e => loadPreview(e.target.value)),
      }, data.draftSources.map(d => el('option', {
        value: d.id,
        text: t`${d.title}（${d.characterCount} 人 · ${d.id}）`,
      })))
      sel.value = data.activeDraftId || data.draftSources[0].id
      draftPicker = el('label', { class: 'row', style: 'gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px' }, [
        el('span', { class: 'hint', text: t`匹配向导方案来源：` }),
        sel,
      ])
    } else if ((data.draftSources ?? []).length === 0 && state.rows.length > 0) {
      banners.push(el('p', {
        class: 'hint',
        style: 'margin:0 0 8px',
        text: t`未找到关联向导草稿，已从名册与结构化世界书读取名单；选择「新建人物」时可先补充基础人设。`,
      }))
    }

    const body = state.rows.length
      ? el('div', { class: 'forge-cast-list' }, state.rows.map(renderRow))
      : el('p', { class: 'cast-org-empty', text: t`暂无可整理的登场人物` })

    const hasDanglingRemovals = state.removeDefaultIds.size > 0
    const submitDisabled = state.saving || (!state.rows.length && !hasDanglingRemovals)

    dialog.replaceChildren(...[
      el('h2', { text: t`整理登场人物 · ${data.cardName}` }),
      el('p', {
        class: 'hint',
        style: 'margin:0 0 10px',
        text: t`逐人确认新建人物、关联已有卡或仅留本剧。勾选「新对话默认带入此人物卡」仅影响新开对话默认阵容，不影响故事原本的剧情登场；立绘、LoRA、音色与阶段关系仍归本故事保存。`,
      }),
      ...banners,
      draftPicker,
      body,
      renderDefaultCastBox(),
      state.globalError ? el('p', { class: 'forge-cast-error', text: state.globalError }) : null,
      el('div', { class: 'row slash-dialog-actions', style: 'margin-top:12px' }, [
        el('button', { type: 'button', class: 'btn', text: t`取消`, onclick: close }),
        el('button', {
          type: 'button',
          class: 'btn primary',
          text: state.saving ? t`正在保存…` : t`确认并保存`,
          disabled: submitDisabled,
          onclick: submit,
        }),
      ]),
    ].filter(Boolean))
  }

  document.body.append(dialog)
  dialog.showModal()
  try {
    await loadPreview('')
  } catch (error) {
    dialog.replaceChildren(
      el('h2', { text: t`整理登场人物` }),
      el('p', { class: 'forge-cast-error', text: error?.message || t`读取失败` }),
      el('div', { class: 'row slash-dialog-actions', style: 'margin-top:12px' }, [
        el('button', { type: 'button', class: 'btn primary', text: t`关闭`, onclick: close }),
      ]),
    )
  }
}
