import { t } from '/i18n.js'

/**
 * CG 预览、回廊与绘制（从 web/vn.js 拆出）:
 * 左上角缩略图、全屏大图查看器（含重画/改提示词/翻页）以及整条故事线的 CG 回廊。
 */
export function initVnCg({
  el, toast, state, cgButton, cgView, control, getChat,
  setAuto, closePop, shownName, deps, api, guard, momentLines = 12,
}) {
  /** The turn's illustrations (配图) as a CG: a small picture in the corner, opened full size. */
  function drawCg(chat) {
    // From the chat as it is now: a picture just drawn joined that copy of the reply.
    const images = (chat?.path.find(node => node.id === state.node?.id) ?? state.node)?.media?.images ?? []
    const last = images.at(-1)
    cgButton.hidden = !last
    // Only the corner picture goes: a CG or the 回廊 open from an earlier turn stays until it is closed.
    if (!last) return void delete cgButton.dataset.src
    const src = `/api/media/${chat.id}/${last.file}`
    if (cgButton.dataset.src === src) return
    cgButton.dataset.src = src
    cgButton.replaceChildren(el('img', { src, alt: '' }), el('span', { text: images.length > 1 ? `CG ${images.length}` : 'CG' }))
  }

  /** Every illustration on the story's path so far, oldest first, with the turn it belongs to (0: the opening). */
  function allCgs(chat) {
    const out = []
    let turn = 0
    for (const node of chat?.path ?? []) {
      if (node.role === 'user') turn += 1
      if (node.role !== 'assistant') continue
      for (const image of node.media?.images ?? []) out.push({ src: `/api/media/${chat.id}/${image.file}`, file: image.file, nodeId: node.id, turn, prompt: image.prompt ?? '' })
    }
    return out
  }
  const cgLabel = cg => (cg.turn ? t`第 ${cg.turn} 轮` : t`开场`)

  /** 画 CG: the reply on screen, up to the line being read. */
  function drawMoment() {
    if (state.replay) return
    const node = state.node
    if (!getChat() || !node) return
    if (state.streaming) return toast(t`等这段写完再画`)
    const lines = state.steps.slice(0, state.index + 1).filter(step => step.type === 'line' && step.plain)
    const moment = lines.slice(-momentLines).map(step => (step.speaker && !step.plain.includes(step.speaker) ? `${shownName(step.speaker)}: ${step.plain}` : step.plain)).join('\n')
    if (!moment.trim()) return toast(t`这一轮没有能读的正文`)
    if (!deps.drawMoment(node, moment)) toast(t`这一轮的图还在画`)
  }

  /**
   * One picture full size, ‹ › through all of them (←/→), with 重画 and 改提示词. Without `start`,
   * this turn's newest; from the gallery, closing it in any way goes back to the gallery.
   */
  function openCg(start = null, fromGallery = false) {
    const chat = getChat()
    let all = allCgs(chat)
    if (!chat || !all.length) return
    setAuto(false)
    closePop()
    let at = start ?? Math.max(0, all.findLastIndex(cg => cg.nodeId === state.node?.id))
    const picture = el('img', { alt: '' })
    const count = el('span', { class: 'vn-cg-count' })
    const note = el('span', { class: 'vn-cg-note', hidden: true })
    /** What the buttons work on: the picture on screen, from the chat as it is now. */
    const onScreen = () => {
      const now = getChat()
      const node = now?.path.find(item => item.id === all[at].nodeId)
      const image = node?.media?.images?.find(item => item.file === all[at].file)
      return image ? { chatId: now.id, node, image } : null
    }
    const redraw = control(t`重画`, t`同一段提示词再画一张换掉这张，可以先选画图方式和模型；这张留在旧图里`, () => {
      const here = onScreen()
      if (here) deps.redrawPicture(here.node, here.image, here.chatId)
    })
    const edit = control(t`改提示词`, t`改这张图的提示词再画，新画的换掉这张`, () => {
      const here = onScreen()
      if (here) deps.editPicturePrompt(here.node, here.image, here.chatId)
    })
    const show = () => {
      state.cgAt = at
      if (picture.getAttribute('src') !== all[at].src) picture.src = all[at].src
      picture.alt = all[at].prompt
      count.textContent = `${cgLabel(all[at])} · ${at + 1} / ${all.length}`
      const work = deps.pictureWork?.(getChat()?.id) ?? { jobs: [], failures: [] }
      const job = work.jobs.find(item => item.nodeId === all[at].nodeId)
      const failure = work.failures.find(item => item.nodeId === all[at].nodeId)
      redraw.disabled = edit.disabled = Boolean(job)
      note.textContent = job ? t`这一轮的新图正在画…` : failure ? t`配图没画出来：${failure.message}` : ''
      note.classList.toggle('bad', !job && Boolean(failure))
      note.hidden = !note.textContent
    }
    // A picture redrawn comes in here: in the place of the one it replaces.
    state.cgRefresh = () => {
      const now = allCgs(getChat())
      if (!now.length) return closeCg()
      const same = now.findIndex(cg => cg.src === all[at].src)
      at = same >= 0 ? same : Math.min(at, now.length - 1)
      all = now
      show()
    }
    const step = by => {
      at = (at + by + all.length) % all.length
      show()
    }
    cgView.replaceChildren(picture, el('div', { class: 'vn-cg-tools' }, [
      count,
      ...(all.length > 1 ? [control('‹', t`上一张（←）`, () => step(-1)), control('›', t`下一张（→）`, () => step(1))] : []),
      // Opened from the gallery, 关闭 is the way back to it.
      fromGallery ? null : control(t`回廊`, t`这条故事线上所有的 CG（G）`, () => openGallery(state.cgAt)),
      redraw,
      edit,
      control(t`导出`, t`把这张存下来`, () => exportCg(all[at])),
      control(t`关闭`, t`Esc`, () => leaveCg()),
      note,
    ].filter(Boolean)))
    Object.assign(cgView.dataset, { mode: 'one', back: fromGallery ? '1' : '' })
    state.cgStep = step
    show()
    cgView.hidden = false
  }

  /** CG 回廊: every picture on the story's path as a wall of thumbnails, this turn's marked; `from`, the one just looked at, in view. */
  function openGallery(from = null) {
    const chat = getChat()
    if (!chat) return
    const all = allCgs(chat)
    setAuto(false)
    closePop()
    const grid = el('div', { class: 'vn-gallery-grid' }, all.map((cg, i) => {
      const item = el('button', { type: 'button', class: `vn-gallery-item${cg.nodeId === state.node?.id ? ' here' : ''}`, title: cg.prompt }, [el('img', { src: cg.src, alt: '', loading: 'lazy' }), el('span', { text: cgLabel(cg) })])
      item.addEventListener('click', event => {
        event.stopPropagation()
        openCg(i, true)
      })
      return item
    }))
    cgView.replaceChildren(el('section', { class: 'vn-gallery' }, [
      el('div', { class: 'vn-gallery-head' }, [
        el('b', { text: t`CG 回廊` }),
        el('span', { class: 'muted small', text: all.length ? t`这条故事线上的 ${all.length} 张配图` : '' }),
        deps.rulesRunning() ? control(t`成就`, t`这条故事线上做到的事`, () => deps.openBag('deeds')) : null,
        all.length ? control(t`全部导出`, t`这条故事线上的 CG 打成一个压缩包；别的对话和卡的图在「图库」里`, () => exportCgs(chat, all)) : null,
        control(t`关闭`, t`Esc`, () => closeCg()),
      ]),
      all.length ? grid : el('p', { class: 'vn-waiting', text: t`这条故事线上还没有配图。在顶部「朗读 · 配图」里开启配图后，新回复会自动配图。` }),
    ]))
    Object.assign(cgView.dataset, { mode: 'gallery', back: '' })
    state.cgStep = null
    state.cgAt = null
    state.cgRefresh = null
    cgView.hidden = false
    ;(from === null ? grid.querySelector('.here') : grid.children[from])?.scrollIntoView({ block: 'center' })
  }

  /** One CG saved under the chat's title and its turn. */
  function exportCg(cg) {
    const title = getChat()?.title ?? 'CG'
    deps.download(cg.src, `${title} ${cgLabel(cg)} ${cg.file}`, cg.file.endsWith('.png') ? 'image/png' : cg.file.endsWith('.webp') ? 'image/webp' : 'image/jpeg')
  }

  /** CG 回廊's 全部导出: the story line's pictures as a zip, through 图库's export (server/gallery.mjs). */
  const exportCgs = guard(async (chat, all) => {
    const { path, count, missing } = await api('/api/gallery/export', { method: 'POST', body: { ids: all.map(cg => `reply:${chat.id}:${cg.file}`) } })
    deps.download(path, `${chat.title || 'CG'}.zip`, 'application/zip')
    toast(missing ? t`导出了 ${count} 张，${missing} 张已经不在了` : t`导出了 ${count} 张`, 5000)
  })

  function closeCg() {
    cgView.hidden = true
    cgView.replaceChildren()
    state.cgStep = null
    state.cgAt = null
    state.cgRefresh = null
  }

  /** Out of what is showing: a picture opened from the gallery goes back to it, anything else to the story. */
  const leaveCg = () => (cgView.dataset.back ? openGallery(state.cgAt) : closeCg())
  cgButton.addEventListener('click', event => {
    event.stopPropagation()
    openCg()
  })
  cgView.addEventListener('click', event => {
    event.stopPropagation()
    if (event.target === cgView || event.target.tagName === 'IMG') leaveCg()
  })

  return { drawCg, allCgs, drawMoment, openCg, openGallery, closeCg, leaveCg }
}
