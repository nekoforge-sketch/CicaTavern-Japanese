// Native pre-chat questionnaire dialog (原生开局问卷): collects story-specific starting choices
// before POST /api/chats creates the chat, works seamlessly with/without bound PC and when regex is off.
import { t } from '/i18n.js'
import { DEFAULT_ROOT, MAX_CREATION_TEXT, applyCreationAnswers, creationFieldPath, randomCreationAnswers, validateCreationAnswers } from '/shared/creation.js'

function newToken() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  } catch {}
  return `cr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function seedAnswers(creation, initialAnswers) {
  const out = {}
  const src = initialAnswers && typeof initialAnswers === 'object' ? initialAnswers : {}
  for (const field of creation.fields) {
    if (field.kind === 'pick') {
      const val = typeof src[field.label] === 'string' ? src[field.label] : ''
      out[field.label] = field.options.includes(val) ? val : ''
    } else if (field.kind === 'points') {
      const dist = {}
      const raw = src[field.label] && typeof src[field.label] === 'object' ? src[field.label] : {}
      for (const opt of field.options) {
        const n = Number(raw[opt])
        dist[opt] = Number.isInteger(n) && n >= 0 ? n : 0
      }
      out[field.label] = dist
    } else {
      out[field.label] = typeof src[field.label] === 'string' ? src[field.label].slice(0, MAX_CREATION_TEXT) : ''
    }
  }
  return out
}

function sparePoints(field, answers) {
  const dist = answers[field.label] ?? {}
  let left = field.total
  for (const opt of field.options) left -= Number(dist[opt]) || 0
  return left
}

function optionPicture(pictures, label, option) {
  const src = pictures?.[label]?.[option]
  return typeof src === 'string' && src.length <= 64 * 1024 && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(src) ? src : ''
}

function formatError(check) {
  if (check.reason === 'pick') return t`请为「${check.field}」选一项`
  if (check.reason === 'points') return t`「${check.field}」需要正好分完 ${check.total} 点`
  if (check.reason === 'text') return t`请检查「${check.field}」的输入`
  return t`请先填完开局问卷`
}

export function openCreationDialog({
  dialog,
  el,
  creation,
  cardName = '',
  greetingIndex = 0,
  greetingCount = 1,
  playerActor = null,
  initialAnswers = null,
  pictures = null,
  previewOnly = false,
  variables = [],
  onSubmit,
}) {
  return new Promise(resolve => {
    const answers = seedAnswers(creation, initialAnswers)
    const token = newToken()
    let submitting = false
    let settled = false
    let errorText = ''

    const closeWith = value => {
      if (settled) return
      settled = true
      dialog.removeEventListener('cancel', onCancel)
      dialog.removeEventListener('close', onClose)
      if (dialog.open) dialog.close()
      dialog.replaceChildren()
      resolve(value)
    }

    const onCancel = event => {
      if (submitting) {
        event.preventDefault()
        return
      }
      event.preventDefault()
      closeWith(null)
    }
    const onClose = () => closeWith(null)
    dialog.addEventListener('cancel', onCancel)
    dialog.addEventListener('close', onClose)

    const rollField = field => {
      const sample = randomCreationAnswers({ fields: [field] })
      if (sample[field.label] !== undefined) answers[field.label] = sample[field.label]
    }

    const submit = async () => {
      if (submitting || settled) return
      const check = validateCreationAnswers(creation, answers)
      if (!check.ok) {
        errorText = formatError(check)
        render()
        return
      }
      submitting = true
      errorText = ''
      render()
      try {
        if (previewOnly) {
          const previewState = applyCreationAnswers({}, creation, check.cleaned, { variables })
          const out = onSubmit ? await onSubmit({ previewOnly: true, answers: check.cleaned, previewState }) : { previewOnly: true, answers: check.cleaned, previewState }
          closeWith(out ?? { previewOnly: true, answers: check.cleaned, previewState })
          return
        }
        const result = onSubmit ? await onSubmit({ answers: check.cleaned, token }) : { answers: check.cleaned, token }
        closeWith(result ?? { answers: check.cleaned, token })
      } catch (error) {
        submitting = false
        errorText = error?.message || t`提交开局问卷失败，请检查填写内容`
        render()
      }
    }

    const render = () => {
      const check = validateCreationAnswers(creation, answers)
      const subtitle = greetingCount > 1
        ? [cardName, t`开场 ${greetingIndex + 1}`].filter(Boolean).join(' · ')
        : cardName

      const fieldNodes = creation.fields.map(field => {
        const head = el('div', { class: 'cr-modal-field-head' }, [
          el('div', { class: 'cr-modal-field-title' }, [
            el('strong', { text: field.label }),
            field.target === 'inventory' ? el('span', { class: 'chip quiet', text: t`加入开局背包` }) : null,
            field.note ? el('span', { class: 'hint', text: field.note }) : null,
          ]),
          field.kind !== 'text'
            ? el('button', {
                type: 'button',
                class: 'btn ghost small',
                disabled: submitting,
                text: t`随机`,
                onclick: () => {
                  rollField(field)
                  errorText = ''
                  render()
                },
              })
            : null,
        ])

        let body
        if (field.kind === 'pick') {
          const options = field.options.map(opt => ({ opt, image: optionPicture(pictures, field.label, opt) }))
          const illustrated = options.some(({ image }) => image)
          body = el('div', { class: illustrated ? 'cr-modal-opts has-pictures' : 'cr-modal-opts', role: 'group', 'aria-label': field.label }, options.map(({ opt, image }) => {
            const on = answers[field.label] === opt
            return el('button', {
              type: 'button',
              class: `cr-modal-opt${on ? ' on' : ''}`,
              disabled: submitting,
              'aria-pressed': String(on),
              onclick: () => {
                answers[field.label] = opt
                errorText = ''
                render()
              },
            }, [
              image ? el('img', { class: 'cr-modal-option-image', src: image, alt: '', decoding: 'async' }) : null,
              el('span', { text: opt }),
            ].filter(Boolean))
          }))
        } else if (field.kind === 'points') {
          const left = sparePoints(field, answers)
          body = el('div', { class: 'cr-modal-points' }, [
            ...field.options.map(opt => {
              const dist = answers[field.label]
              const val = Number(dist[opt]) || 0
              return el('div', { class: 'cr-modal-point-row' }, [
                el('span', { class: 'cr-modal-point-name', text: opt }),
                el('div', { class: 'cr-modal-point-ctrl' }, [
                  el('button', {
                    type: 'button',
                    class: 'btn ghost small',
                    disabled: submitting || val <= 0,
                    'aria-label': `${field.label} ${opt} -`,
                    text: '−',
                    onclick: () => {
                      dist[opt] = Math.max(0, val - 1)
                      errorText = ''
                      render()
                    },
                  }),
                  el('span', { class: 'cr-modal-point-val', text: String(val) }),
                  el('button', {
                    type: 'button',
                    class: 'btn ghost small',
                    disabled: submitting || left <= 0,
                    'aria-label': `${field.label} ${opt} +`,
                    text: '+',
                    onclick: () => {
                      dist[opt] = val + 1
                      errorText = ''
                      render()
                    },
                  }),
                ]),
              ])
            }),
            el('div', {
              class: `hint cr-modal-point-left${left === 0 ? ' ready' : ''}`,
              text: left === 0 ? t`点数已分完` : t`还有 ${left} 点待分配`,
            }),
          ])
        } else {
          const area = el('textarea', {
            class: 'cr-modal-text',
            rows: '2',
            maxlength: String(MAX_CREATION_TEXT),
            disabled: submitting,
            placeholder: field.note || t`选填，留空则按默认值开局`,
            'aria-label': field.label,
          })
          area.value = answers[field.label] ?? ''
          area.addEventListener('input', () => {
            answers[field.label] = area.value
            if (previewBox) syncPreviewBox()
          })
          body = area
        }

        return el('div', { class: 'cr-modal-field', 'data-field': field.label }, [head, body])
      })

      const previewBox = previewOnly ? el('div', { class: 'cr-modal-preview' }) : null
      const syncPreviewBox = () => {
        if (!previewBox) return
        const root = creation.root || DEFAULT_ROOT
        const items = creation.fields.flatMap(field => {
          const val = answers[field.label]
          if (field.kind === 'points') {
            return field.options.map(opt => {
              const p = field.path ? `${field.path}.${opt}` : `${root}.${opt}`
              const num = Number(val?.[opt]) || 0
              return el('li', { text: t`${field.label} · ${opt} → 变量 ${p} = ${num}` })
            })
          }
          const path = creationFieldPath(field, root, variables)
          const textVal = typeof val === 'string' ? val.trim() : ''
          if (field.target === 'inventory') {
            return [el('li', { text: textVal ? t`${field.label} → 写入开局背包（${path}）：${textVal} × 1` : t`${field.label} → 写入开局背包（${path}）：未填写` })]
          }
          return [el('li', { text: t`${field.label} → 变量 ${path} = ${textVal || t`（留空）`}` })]
        })
        previewBox.replaceChildren(
          el('strong', { text: t`写入去向预览（不创建对话）` }),
          el('ul', { class: 'cr-modal-preview-list' }, items),
        )
      }
      if (previewBox) syncPreviewBox()

      const bodyNode = el('div', { class: 'cr-modal-box' }, [
        el('header', { class: 'cr-modal-head' }, [
          el('div', { class: 'cr-modal-head-text' }, [
            el('h2', { text: previewOnly ? t`预览开局问卷` : t`开局问卷` }),
            subtitle ? el('p', { class: 'muted small', text: subtitle }) : null,
          ]),
          el('button', {
            type: 'button',
            class: 'btn ghost icon cr-modal-close',
            'aria-label': t`关闭`,
            disabled: submitting,
            text: '×',
            onclick: () => closeWith(null),
          }),
        ]),
        previewOnly
          ? el('div', { class: 'cr-modal-pc-banner', text: t`试填预览模式：可以实际点击选择与分配点数，确认开局写入去向，不会创建对话。` })
          : playerActor?.name
            ? el('div', {
                class: 'cr-modal-pc-banner',
                text: t`已选定主角卡「${playerActor.name}」：人物身份与规则数值沿用主角卡，下面填写本剧专属设定。`,
              })
            : null,
        creation.intro ? el('p', { class: 'cr-modal-intro', text: creation.intro }) : null,
        el('div', { class: 'cr-modal-fields' }, fieldNodes),
        previewBox,
        errorText ? el('p', { class: 'cr-modal-error', role: 'alert', text: errorText }) : null,
        el('footer', { class: 'cr-modal-foot' }, [
          el('button', {
            type: 'button',
            class: 'btn ghost small',
            disabled: submitting,
            text: t`全部随机`,
            onclick: () => {
              const rolled = randomCreationAnswers(creation)
              for (const field of creation.fields) {
                if (field.kind !== 'text') answers[field.label] = rolled[field.label]
              }
              errorText = ''
              render()
            },
          }),
          el('span', { class: 'grow' }),
          el('button', {
            type: 'button',
            class: 'btn',
            disabled: submitting,
            text: previewOnly ? t`关闭` : t`取消`,
            onclick: () => closeWith(null),
          }),
          el('button', {
            type: 'button',
            class: 'btn primary cr-modal-submit',
            disabled: submitting || !check.ok,
            text: previewOnly ? t`完成试填` : (submitting ? t`正在开局…` : t`确认并开始`),
            onclick: submit,
          }),
        ]),
      ])

      dialog.replaceChildren(bodyNode)
    }

    render()
    dialog.showModal()
  })
}
