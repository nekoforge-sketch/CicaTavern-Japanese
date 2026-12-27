import { t } from '/i18n.js'

export function createModelPicker(el) {
  const title = el('h2', { id: 'model-picker-title' })
  const search = el('input', { type: 'search', placeholder: t`搜索模型或供应商`, 'aria-label': t`搜索模型或供应商` })
  const groups = el('select', { 'aria-label': t`供应商` })
  const list = el('div', { class: 'model-picker-list' })
  const dialog = el('dialog', { class: 'dialog model-picker-dialog', 'aria-labelledby': title.id }, [
    el('div', { class: 'model-picker-header' }, [title, el('button', { type: 'button', class: 'btn small ghost', text: t`关闭`, onclick: () => dialog.close() })]),
    el('div', { class: 'model-picker-tools' }, [search, groups]),
    list,
  ])
  document.body.append(dialog)
  let field

  const groupOf = option => option?.closest('optgroup')?.label ?? ''
  function render() {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const showing = new Map()
    const choice = option => {
      const active = option.value === field.value
      const text = option.textContent
      const id = option.value.slice(option.value.indexOf('/') + 1)
      return el('button', {
        class: 'model-picker-item', type: 'button', title: option.title || undefined, 'aria-pressed': String(active),
        onclick: () => {
          field.value = option.value
          field.dispatchEvent(new Event('change', { bubbles: true }))
          dialog.close()
        },
      }, [
        el('span', {}, [el('strong', { text }), id && id.toLowerCase() !== text.toLowerCase() ? el('small', { text: id }) : null].filter(Boolean)),
        active ? el('span', { text: '✓', 'aria-hidden': 'true' }) : null,
      ].filter(Boolean))
    }
    let reset
    for (const option of field.options) {
      if (option.disabled) continue
      const group = groupOf(option)
      if (groups.value && group !== groups.value) continue
      if (!terms.every(term => (option.textContent + ' ' + group + ' ' + option.value).toLowerCase().includes(term))) continue
      if (!option.value) {
        reset = choice(option)
        continue
      }
      if (!showing.has(group)) showing.set(group, [])
      showing.get(group).push(choice(option))
    }
    list.replaceChildren(...[
      reset,
      ...[...showing].map(([group, rows]) => el('section', {}, [
        group ? el('h3', { text: group }) : null, ...rows,
      ].filter(Boolean))),
      !reset && !showing.size ? el('p', { class: 'hint', text: t`没有匹配的模型` }) : null,
    ].filter(Boolean))
    list.scrollTop = 0
  }
  search.oninput = render
  groups.onchange = render
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    dialog.close()
  })
  search.onkeydown = event => {
    const choices = list.querySelectorAll('button')
    if (event.key === 'Enter' && choices.length === 1) choices[0].click()
    if (event.key === 'ArrowDown' && choices.length) {
      event.preventDefault()
      choices[0].focus()
    }
  }

  return (input, label) => {
    const button = el('button', {
      class: 'btn model-picker-trigger', type: 'button', 'aria-haspopup': 'dialog',
      onclick() {
        field = input
        search.value = ''
        title.textContent = label
        const names = [...new Set([...field.options].map(groupOf).filter(Boolean))]
        groups.replaceChildren(el('option', { value: '', text: t`全部供应商` }),
          ...names.map(name => el('option', { value: name, text: name })))
        groups.hidden = !names.length
        render()
        dialog.showModal()
        if (!matchMedia('(pointer: coarse)').matches) search.focus()
      },
    }, [el('span'), el('span', { text: '▾', 'aria-hidden': 'true' })])
    input.hidden = true
    input.after(button)
    return () => {
      const option = input.selectedOptions[0]
      const group = groupOf(option)
      const text = [group, option?.textContent || t`选择模型`].filter(Boolean).join(' · ')
      button.firstElementChild.textContent = text
      button.title = text
      button.setAttribute('aria-label', label + ' · ' + text)
    }
  }
}
