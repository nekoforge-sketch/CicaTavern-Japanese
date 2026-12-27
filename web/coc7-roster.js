import { t } from '/i18n.js'
import { COC_ATTRIBUTES, COC_SKILLS, cocMaxHp } from '/shared/game/coc7.js'
import { attributeNames, skillNames } from '/coc7.js'
import { referenceBody } from '/talk.js'

const newWeapon = () => ({ name: '', damage: '1D4', impale: false, addBonus: true })
const newActor = name => ({
  name, side: 'enemy', attributes: Object.fromEntries(Object.keys(COC_ATTRIBUTES).map(key => [key, 50])),
  skills: { brawl: 25, dodge: 25 }, hp: null, armor: 0, weapon: null, damageBonus: null,
})

export function openCoCRoster({ el, initial, save, suggest }) {
  if (document.querySelector('.coc7-roster[open]')) return
  const combat = structuredClone(initial ?? { roster: [], playerWeapon: null })
  const revealed = new WeakSet()
  const names = attributeNames()
  const skills = skillNames()
  const content = el('div', { class: 'coc7-roster-content' })
  let source = null
  const sourceLabel = el('span', { class: 'hint', role: 'status' })
  const attach = el('input', { type: 'file', accept: '.txt,.md,.markdown,.json,text/plain', hidden: true, onchange: async event => {
    const file = event.target.files[0]
    if (!file) return
    try {
      source = await referenceBody(file)
      sourceLabel.textContent = file.name
      error.hidden = true
    } catch (failure) { showError(failure.message) }
    finally { attach.value = '' }
  } })
  const error = el('p', { class: 'hint warn', role: 'alert', hidden: true })
  const close = el('button', { type: 'button', class: 'btn', text: t`取消`, onclick: () => dialog.close() })
  const submit = el('button', { type: 'submit', class: 'btn primary', text: t`保存` })
  const add = el('button', { type: 'button', class: 'btn small', text: t`添加角色`, onclick: () => {
    if (combat.roster.length >= 24) return
    const actor = newActor('')
    revealed.add(actor)
    combat.roster.push(actor)
    render(combat.roster.length - 1)
    content.querySelector('details[open] input')?.focus()
  } })
  const propose = el('button', { type: 'button', class: 'btn small', text: t`让向导补齐`, onclick: async () => {
    const controls = lock()
    propose.textContent = t`正在读取剧情和剧本…`
    try {
      const suggested = await suggest(source)
      const kept = new Set(combat.roster.map(actor => actor.name.trim()))
      const additions = suggested.roster.filter(actor => !kept.has(actor.name)).slice(0, 24 - combat.roster.length)
      combat.roster.push(...additions)
      const addedWeapon = !player.weapon && suggested.playerWeapon
      if (addedWeapon) player.weapon = addedWeapon
      render(additions.length ? combat.roster.length - additions.length : -1)
      if (!additions.length && !addedWeapon) showError(t`向导没有找到新的参战角色。可以手动添加。`)
    } catch (failure) { showError(failure.message) }
    finally {
      unlock(controls)
      propose.textContent = t`让向导补齐`
    }
  } })
  const dialog = el('dialog', { class: 'dialog wide coc7-roster', 'aria-label': t`参战角色` })
  const form = el('form', { class: 'cp-form', method: 'dialog' }, [
    el('h2', { text: t`参战角色` }),
    el('p', { class: 'hint', text: t`只添加会参战的队友和敌人。向导会参考剧本里的数值，保存前可以修改。` }),
    el('div', { class: 'row coc7-roster-tools' }, [
      add, suggest ? propose : null,
      suggest ? el('button', { type: 'button', class: 'btn small ghost', text: t`附剧本`, onclick: () => attach.click() }) : null,
      attach, sourceLabel,
    ]),
    content,
    error,
    el('div', { class: 'row right' }, [close, submit]),
  ])
  const showError = message => {
    error.textContent = message
    error.hidden = false
    error.scrollIntoView({ block: 'nearest' })
  }
  let busy = false
  const lock = () => {
    busy = true
    error.hidden = true
    const controls = [...form.querySelectorAll('button, input, select')].filter(control => !control.disabled)
    for (const control of controls) control.disabled = true
    return controls
  }
  const unlock = controls => {
    busy = false
    for (const control of controls) control.disabled = false
    add.disabled = combat.roster.length >= 24
  }
  function input(label, value, update, attrs = {}) {
    return el('label', {}, [label, el('input', {
      value: String(value ?? ''), ...attrs, oninput: event => update(event.target),
    })])
  }
  const number = (label, value, update, { min = 0, optional = false, placeholder = '' } = {}) =>
    input(label, value, field => update(field.value === '' && optional ? null : field.valueAsNumber),
      { type: 'number', min, max: 999, required: !optional, placeholder })
  const check = (label, value, update) => el('label', { class: 'check-row' }, [
    el('input', { type: 'checkbox', checked: value, onchange: event => update(event.target.checked) }), label,
  ])
  function weaponEditor(actor) {
    const settings = el('div', { class: 'coc7-weapon-fields' })
    const fields = () => {
      const weapon = actor.weapon
      settings.replaceChildren(...(weapon ? [
        el('div', { class: 'coc7-form-identity' }, [
          input(t`武器名称`, weapon.name, field => { weapon.name = field.value }, { required: true, maxlength: 40 }),
          input(t`武器伤害`, weapon.damage, field => { weapon.damage = field.value }, { required: true, maxlength: 20, placeholder: '1D4' }),
        ]),
        check(t`穿刺武器`, weapon.impale, value => { weapon.impale = value }),
        check(t`计入伤害加值`, weapon.addBonus, value => { weapon.addBonus = value }),
      ] : []))
    }
    fields()
    return el('div', {}, [
      check(t`装备近战武器`, Boolean(actor.weapon), value => { actor.weapon = value ? newWeapon() : null; fields() }),
      settings,
    ])
  }
  function actorEditor(actor, index, open) {
    const side = value => value === 'ally' ? t`队友` : t`敌人`
    if (actor.side === 'enemy' && !revealed.has(actor)) {
      const enemyOrder = combat.roster.slice(0, index + 1).filter(a => a.side === 'enemy').length
      return el('details', { class: 'coc7-roster-actor coc7-spoiler-hidden', open }, [
        el('summary', {}, el('span', { text: t`敌人 #${enemyOrder} · 已隐藏防剧透` })),
        el('p', { class: 'hint', text: t`该敌人的姓名与全部数值已隐藏，防止提前剧透。` }),
        el('div', { class: 'row' }, [
          el('button', { type: 'button', class: 'btn small', text: t`确认查看剧透`, onclick: () => { revealed.add(actor); render(index) } }),
          el('button', { type: 'button', class: 'btn small ghost', text: t`移除`, onclick: () => { combat.roster.splice(index, 1); render() } }),
        ]),
      ])
    }
    const title = el('span', {})
    const summary = () => {
      const hp = actor.hp ?? Math.max(1, cocMaxHp(actor))
      title.textContent = [actor.name || t`新角色`, side(actor.side), 'HP ' + hp].join(' · ')
    }
    const hpInput = number(t`HP 上限`, actor.hp, value => { actor.hp = value; summary() }, { min: 1, optional: true, placeholder: t`自动计算` })
    const scores = el('div', { class: 'coc7-form-scores' }, Object.entries(names).map(([key, label]) =>
      number(label, actor.attributes[key], value => { actor.attributes[key] = value; summary() })))
    const baseOf = key => {
      const base = COC_SKILLS[key]?.[1]
      return base === 'dex/2' ? Math.floor((actor.attributes.dex ?? 50) / 2) : base === 'edu' ? (actor.attributes.edu ?? 50) : (base ?? 0)
    }
    const skillInput = key => number(skills[key], actor.skills[key], value => {
      if (value === null || Number.isNaN(value)) delete actor.skills[key]
      else actor.skills[key] = value
    }, { optional: key !== 'brawl' && key !== 'dodge', placeholder: key !== 'brawl' && key !== 'dodge' ? t`基础 ${baseOf(key)}` : '' })
    const customList = Object.entries(actor.customSkills ?? {}).map(([key, item]) => ({ key, name: item.name, value: item.value }))
    let customSeq = 1
    const nextCustomKey = () => {
      while (customList.some(item => item.key === 'diy_' + customSeq)) customSeq++
      return 'diy_' + customSeq++
    }
    const syncCustom = () => {
      const next = {}
      for (const item of customList) {
        const trimmed = item.name.trim()
        if (trimmed) next[item.key] = { name: trimmed, value: Number.isInteger(item.value) ? item.value : 50 }
      }
      if (Object.keys(next).length) actor.customSkills = next
      else delete actor.customSkills
    }
    const customGrid = el('div', { class: 'coc7-custom-skills' })
    const renderCustom = () => {
      customGrid.replaceChildren(...customList.map((item, idx) => el('div', { class: 'coc7-custom-row' }, [
        el('input', {
          type: 'text', maxlength: 40, required: true, placeholder: t`技能名称`, value: item.name,
          oninput: event => { item.name = event.target.value; syncCustom() },
        }),
        el('input', {
          type: 'number', min: 0, max: 99, step: 1, required: true, value: String(item.value),
          oninput: event => { item.value = event.target.valueAsNumber; syncCustom() },
        }),
        el('button', {
          type: 'button', class: 'btn small ghost', text: t`移除`,
          onclick: () => { customList.splice(idx, 1); syncCustom(); renderCustom() },
        }),
      ])))
    }
    renderCustom()
    const addCustomBtn = el('button', {
      type: 'button', class: 'btn small', text: t`+ 添加自定义技能`,
      onclick: () => {
        customList.push({ key: nextCustomKey(), name: '', value: 50 })
        renderCustom()
        customGrid.lastElementChild?.querySelector('input')?.focus()
      },
    })
    summary()
    return el('details', { class: 'coc7-roster-actor', open }, [
      el('summary', {}, title),
      el('div', { class: 'coc7-form-identity' }, [
        input(t`名称`, actor.name, field => { actor.name = field.value; summary() }, { required: true, maxlength: 40 }),
        el('label', {}, [t`阵营`, el('select', { onchange: event => { actor.side = event.target.value; if (actor.side === 'enemy') revealed.add(actor); summary() } },
          ['enemy', 'ally'].map(value => el('option', { value, selected: value === actor.side, text: side(value) }))) ]),
      ]),
      el('h3', { text: t`属性` }), scores,
      el('div', { class: 'coc7-form-identity' }, [
        hpInput,
        number(t`护甲`, actor.armor, value => { actor.armor = value }),
        input(t`伤害加值`, actor.damageBonus, field => { actor.damageBonus = field.value.trim() || null }, { maxlength: 20, placeholder: t`自动计算` }),
      ]),
      el('h3', { text: t`技能` }), el('div', { class: 'coc7-form-scores' }, ['brawl', 'dodge'].map(skillInput)),
      el('details', { class: 'coc7-sheet-detail' }, [
        el('summary', { text: t`更多技能` }),
        el('div', { class: 'coc7-form-scores' }, Object.keys(COC_SKILLS).filter(key => key !== 'brawl' && key !== 'dodge').map(skillInput)),
        el('div', { class: 'coc7-custom-bar' }, [addCustomBtn]),
        customGrid,
      ]),
      weaponEditor(actor),
      el('div', { class: 'row' }, [
        actor.side === 'enemy' ? el('button', { type: 'button', class: 'btn small ghost', text: t`隐藏剧透`, onclick: () => { revealed.delete(actor); render() } }) : null,
        el('button', { type: 'button', class: 'btn small ghost', text: t`移除`, onclick: () => { combat.roster.splice(index, 1); render() } }),
      ]),
    ])
  }
  const player = { weapon: combat.playerWeapon }
  function render(open = -1) {
    content.replaceChildren(
      ...combat.roster.map((actor, index) => actorEditor(actor, index, index === open)),
      el('details', { class: 'coc7-roster-actor' }, [
        el('summary', { text: t`玩家的近战武器` }), weaponEditor(player),
      ]),
    )
    add.disabled = combat.roster.length >= 24
  }
  form.addEventListener('invalid', event => {
    for (let parent = event.target.closest('details'); parent; parent = parent.parentElement.closest('details')) parent.open = true
  }, true)
  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (busy) return
    const controls = lock()
    try {
      await save({ roster: combat.roster, playerWeapon: player.weapon })
      dialog.close()
    } catch (failure) { showError(failure.message) }
    finally { unlock(controls) }
  })
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  dialog.append(form)
  render()
  document.body.append(dialog)
  dialog.showModal()
}
