import { t } from '/i18n.js'
import {
  COC_ATTRIBUTES, COC_DIFFICULTIES, COC_PROFILES, COC_SKILLS, canPushCheck,
  cocMaxHp, cocMaxMp, cocMaxSan, investigatorOf, normalizeCocInput, targetForDifficulty,
} from '/shared/game/coc7.js'

const attributes = () => ({
  str: t`力量`, con: t`体质`, siz: t`体型`, dex: t`敏捷`,
  app: t`外貌`, int: t`智力`, pow: t`意志`, edu: t`教育`,
})
const skills = () => ({
  spotHidden: t`侦查`, listen: t`聆听`, libraryUse: t`图书馆使用`, psychology: t`心理学`,
  persuade: t`说服`, charm: t`魅惑`, fastTalk: t`话术`, intimidate: t`恐吓`,
  stealth: t`潜行`, firstAid: t`急救`, medicine: t`医学`, occult: t`神秘学`,
  cthulhuMythos: t`克苏鲁神话`, history: t`历史`, archaeology: t`考古学`, anthropology: t`人类学`,
  naturalWorld: t`博物学`, law: t`法律`, creditRating: t`信用评级`, accounting: t`会计`, appraise: t`估价`,
  electricalRepair: t`电气维修`, mechanicalRepair: t`机械维修`, locksmith: t`锁匠`, driveAuto: t`汽车驾驶`,
  navigate: t`导航`, track: t`追踪`, survival: t`生存`, disguise: t`乔装`, sleightOfHand: t`妙手`,
  climb: t`攀爬`, jump: t`跳跃`, swim: t`游泳`, throw: t`投掷`, brawl: t`斗殴`, dodge: t`闪避`,
  firearmsHandgun: t`手枪`, firearmsRifle: t`步枪／霰弹枪`, languageOwn: t`母语`, languageOther: t`其他语言`,
})
export { attributes as attributeNames, skills as skillNames }
const difficulty = () => ({ regular: t`普通`, hard: t`困难`, extreme: t`极难` })
const levels = () => ({ critical: t`大成功`, extreme: t`极难成功`, hard: t`困难成功`, regular: t`普通成功`, failure: t`失败`, fumble: t`大失败` })
const checkName = check => check.label ?? ({ san: t`理智`, luck: t`幸运` })[check.kind] ?? attributes()[check.key] ?? skills()[check.key] ?? check.key
const investigatorRole = profile => ({ journalist: t`记者`, detective: t`私家侦探`, doctor: t`医生` })[profile]
const COMMON_SKILLS = ['spotHidden', 'listen', 'libraryUse', 'psychology', 'persuade', 'stealth']

function popup(el, title, className, body, footer) {
  const dialog = el('dialog', { class: 'dialog ' + className, 'aria-label': title })
  const form = el('form', { method: 'dialog', class: 'cp-form' }, [
    el('h2', { text: title }), ...body,
    el('div', { class: 'row right' }, footer),
  ])
  dialog.append(form)
  document.body.append(dialog)
  dialog.showModal()
  return { dialog, form }
}

/** The same sheet is used in the forge and when starting a chat. */
export function chooseInvestigator(el, cardName, { defaultName = '', initial = null, prepare = false, confirm = null } = {}) {
  const seed = initial ? normalizeCocInput(initial) : null
  return new Promise(resolve => {
    const field = (name, title, value, numeric = true) => el('label', {}, [
      title, el('input', numeric
        ? { name, type: 'number', min: 0, max: 99, step: 1, required: true, value: String(value) }
        : { name, type: 'text', maxlength: 40, required: true, value }),
    ])
    const profile = el('select', { name: 'profile' }, COC_PROFILES.map(key => el('option', { value: key, text: investigatorRole(key), selected: seed?.profile === key })))
    const name = field('name', t`调查员姓名`, seed?.name ?? defaultName, false)
    const luck = field('luck', t`幸运`, seed?.luck ?? 55)
    const spend = el('label', { class: 'check-row' }, [el('input', { type: 'checkbox', name: 'spendLuck', checked: seed?.spendLuck === true }), t`允许消耗幸运`])
    const stats = el('div', { class: 'hint coc7-resources' })
    const attributeGrid = el('div', { class: 'coc7-form-scores' })
    const commonSkills = el('div', { class: 'coc7-form-scores' })
    const skillGrid = el('div', { class: 'coc7-form-scores' })
    const customGrid = el('div', { class: 'coc7-custom-skills' })
    const customList = Object.entries(seed?.customSkills ?? {}).map(([key, item]) => ({ key, name: item.name, value: item.value }))
    let customSeq = 1
    const nextCustomKey = () => {
      while (customList.some(item => item.key === 'diy_' + customSeq)) customSeq++
      return 'diy_' + customSeq++
    }
    const renderCustom = () => {
      customGrid.replaceChildren(...customList.map((item, idx) => el('div', { class: 'coc7-custom-row' }, [
        el('input', {
          type: 'text', maxlength: 40, required: true, placeholder: t`技能名称`, value: item.name,
          oninput: event => { item.name = event.target.value; event.target.setCustomValidity('') },
        }),
        el('input', {
          type: 'number', min: 0, max: 99, step: 1, required: true, value: String(item.value),
          oninput: event => { item.value = event.target.valueAsNumber },
        }),
        el('button', {
          type: 'button', class: 'btn small ghost', text: t`移除`,
          onclick: () => { customList.splice(idx, 1); renderCustom() },
        }),
      ])))
    }
    const addCustomBtn = el('button', {
      type: 'button', class: 'btn small', text: t`+ 添加自定义技能`,
      onclick: () => {
        customList.push({ key: nextCustomKey(), name: '', value: 50 })
        renderCustom()
        customGrid.lastElementChild?.querySelector('input')?.focus()
      },
    })
    const numbers = (keys, prefix) => Object.fromEntries(Object.keys(keys).map(key => [key, form.elements[prefix + key].valueAsNumber]))
    const current = () => {
      const customSkills = {}
      for (const item of customList) {
        const trimmed = item.name.trim()
        if (trimmed) customSkills[item.key] = { name: trimmed, value: item.value }
      }
      return {
        attributes: numbers(COC_ATTRIBUTES, 'attribute.'),
        skills: numbers(COC_SKILLS, 'skill.'),
        ...(Object.keys(customSkills).length ? { customSkills } : {}),
      }
    }
    const describe = sheet => {
      stats.textContent = t`生命 ${cocMaxHp(sheet)} · 魔法值 ${cocMaxMp(sheet)} · 理智 ${Math.min(sheet.attributes.pow, cocMaxSan(sheet))}`
    }
    const render = (edits = {}) => {
      const sheet = investigatorOf(profile.value, edits)
      const skillNames = skills()
      attributeGrid.replaceChildren(...Object.entries(attributes()).map(([key, label]) => field('attribute.' + key, label, sheet.attributes[key])))
      const skillField = key => field('skill.' + key, skillNames[key], sheet.skills[key])
      commonSkills.replaceChildren(...COMMON_SKILLS.map(skillField))
      skillGrid.replaceChildren(...Object.keys(skillNames).filter(key => !COMMON_SKILLS.includes(key)).map(skillField))
      renderCustom()
      describe(sheet)
    }
    const skillDetails = el('details', { class: 'coc7-sheet-detail' }, [
      el('summary', { text: t`更多技能` }), skillGrid,
      el('div', { class: 'coc7-custom-bar' }, [addCustomBtn]),
      customGrid,
    ])
    const cancel = el('button', { type: 'button', class: 'btn', text: t`取消`, onclick: () => dialog.close() })
    const submit = el('button', { type: 'submit', class: 'btn primary', text: prepare ? t`保存调查员` : t`开始调查` })
    const title = prepare
      ? seed ? t`编辑调查员` : t`创建调查员`
      : seed ? t`确认调查员` : t`选择调查员`
    const error = el('p', { class: 'hint warn', role: 'alert', hidden: true })
    const { dialog, form } = popup(el, title, 'coc7-setup', [
      el('p', { class: 'hint', text: cardName + ' · CoC7' }),
      el('div', { class: 'coc7-form-identity' }, [name, el('label', {}, [t`预设调查员`, profile]), luck]),
      spend, stats, el('h3', { text: t`属性` }), attributeGrid,
      el('h3', { text: t`常用技能` }), commonSkills, skillDetails, error,
    ], [cancel, submit])
    let result = null
    profile.addEventListener('change', () => render())
    form.addEventListener('input', event => {
      if (event.target === form.elements.name) event.target.setCustomValidity('')
      for (const key of ['pow', 'con', 'siz']) form.elements['attribute.' + key].setCustomValidity('')
      if (event.target.type !== 'number' || !event.target.validity.valid) return
      if (event.target.name === 'attribute.dex' || event.target.name === 'attribute.edu') {
        const key = event.target.name === 'attribute.dex' ? 'dodge' : 'languageOwn'
        const skill = form.elements['skill.' + key]
        if (skill.value === skill.defaultValue) skill.defaultValue = String(investigatorOf(profile.value, { attributes: current().attributes }).skills[key])
      }
      describe(investigatorOf(profile.value, current()))
    })
    form.addEventListener('invalid', event => {
      if (skillDetails.contains(event.target)) skillDetails.open = true
    }, true)
    dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault() })
    form.addEventListener('submit', async event => {
      event.preventDefault()
      if (submit.disabled) return
      const nameInput = form.elements.name
      const said = nameInput.value.trim()
      if (!said) {
        nameInput.setCustomValidity(t`请填写调查员姓名`)
        return nameInput.reportValidity()
      }
      const scores = current()
      const invalid = scores.attributes.pow === 0 ? 'pow' : cocMaxHp(scores) === 0 ? 'con' : ''
      if (invalid) {
        const input = form.elements['attribute.' + invalid]
        input.setCustomValidity(t`调查员的生命和意志必须大于零`)
        return input.reportValidity()
      }
      const setup = { profile: profile.value, name: said, luck: form.elements.luck.valueAsNumber, spendLuck: form.elements.spendLuck.checked, ...scores }
      if (confirm) {
        submit.disabled = cancel.disabled = true
        error.hidden = true
        const controls = [...form.querySelectorAll('input, select')]
        for (const control of controls) control.disabled = true
        try { await confirm(setup) } catch (failure) {
          error.textContent = failure.message
          error.hidden = false
          for (const control of controls) control.disabled = false
          submit.disabled = cancel.disabled = false
          return
        }
      }
      result = setup
      dialog.close()
    })
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result) }, { once: true })
    render(seed ?? {})
  })
}

export function coCResources(chat, node) {
  return node?.cocState ?? chat.coc7.initial
}

export function coCResourcesLine(chat, node) {
  const { hp, mp, san, luck } = coCResources(chat, node)
  return t`生命 ${hp} · 魔法值 ${mp} · 理智 ${san} · 幸运 ${luck}`
}

export function showInvestigator(el, chat, node, manageCombat) {
  const { investigator } = chat.coc7
  const list = (words, values) => el('dl', { class: 'coc7-score-list' }, Object.entries(words).map(([key, word]) =>
    el('div', {}, [el('dt', { text: word }), el('dd', { text: String(values[key]) })]),
  ))
  const allSkills = { ...skills(), ...Object.fromEntries(Object.entries(investigator.customSkills ?? {}).map(([k, v]) => [k, v.name])) }
  const skillValues = { ...investigator.skills, ...Object.fromEntries(Object.entries(investigator.customSkills ?? {}).map(([k, v]) => [k, v.value])) }
  const { dialog } = popup(el, investigator.name, 'wide coc7-sheet', [
    el('p', { class: 'hint', text: 'CoC7 · ' + coCResourcesLine(chat, node) }),
    el('h3', { text: t`属性` }), list(attributes(), investigator.attributes),
    el('h3', { text: t`技能` }), list(allSkills, skillValues),
  ], [
    manageCombat ? el('button', { type: 'button', class: 'btn', text: t`参战角色`, onclick: () => { dialog.close(); manageCombat() } }) : null,
    el('button', { type: 'submit', class: 'btn primary', text: t`关闭` }),
  ])
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
}

export function coCRollRecord(check) {
  if (check.kind === 'melee') {
    const { result, attacker, defender } = check
    const move = result.response === 'dodge' ? t`闪避` : t`反击`
    const verdict = { hit: t`攻击命中`, counter: t`反击命中`, dodged: t`闪避成功`, miss: t`双方未命中` }[result.outcome]
    const target = result.damage?.target === attacker.id ? attacker : defender
    const wound = result.damage ? t`${target.name} 受到 ${result.damage.taken} 点伤害，HP ${result.damage.hp}/${result.damage.maxHp}` : ''
    const scores = 'D100 ' + result.attack.value + '/' + attacker.brawl + ' ↔ ' +
      result.defense.value + '/' + (result.response === 'dodge' ? defender.dodge : defender.brawl)
    const text = [t`${attacker.name} 攻击 ${defender.name}`, move, scores, verdict, wound].filter(Boolean).join(' · ')
    const playerHit = result.damage?.target === 'player'
    return { tier: playerHit ? 'fail' : 'success', text }
  }
  const result = check.result
  const threshold = targetForDifficulty(check.target, check.difficulty)
  const parts = [
    checkName(check) + ' D100 ' + result.value + ' / ' + threshold,
    levels()[result.level],
    !result.success && COC_DIFFICULTIES.includes(result.level) ? t`未达到所需难度` : '',
    result.loss ? t`理智 −${result.loss.total}` : '',
    result.luckSpent ? t`消耗幸运 ${result.luckSpent}` : '',
    result.pushed ? t`孤注一掷` : '',
  ].filter(Boolean)
  return { tier: result.success ? result.level === 'critical' ? 'crit' : 'success' : 'fail', text: parts.join(' · ') }
}

function diceFaces(el, check, animate) {
  const { result, first } = check
  if (!result) return null
  // When spending Luck, the physical faces still belong to the original roll.
  const value = first?.value ?? result.value
  const selected = result.candidates.indexOf(result.luckSpent ? value : result.value)
  const die = (face, name, picked) => el('span', { class: 'coc7-die' + (picked ? ' picked' : ''), title: name + ' ' + face }, [
    el('b', { text: face }), el('small', { text: name }),
  ])
  const faces = [
    ...result.tens.map((ten, index) => die(String(ten * 10).padStart(2, '0'), t`十位`, index === selected)),
    die(String(result.units), t`个位`, true),
  ]
  return el('div', { class: 'coc7-dice' + (animate ? ' rolling' : ''), 'aria-label': t`百分骰`, role: 'group' }, faces)
}

export function coCDice(el, check, animate) {
  if (check.kind !== 'melee') return diceFaces(el, check, animate)
  if (!check.result) return null
  const { attacker, defender, result } = check
  const row = (name, move, score, roll) => el('div', { class: 'coc7-melee-dice' }, [
    el('span', { text: `${name} · ${move} · D100 ${roll.value} / ${score} · ${levels()[roll.level]}` }),
    diceFaces(el, { result: roll }, animate),
  ])
  return el('div', { class: 'coc7-melee-rolls' }, [
    row(attacker.name, t`斗殴`, attacker.brawl, result.attack),
    row(defender.name, result.response === 'dodge' ? t`闪避` : t`反击`, result.response === 'dodge' ? defender.dodge : defender.brawl, result.defense),
  ])
}

/** The same actions drive the reading view and the VN's menu. */
export function coCGate(chat, node) {
  const check = node.cocCheck
  if (!check) return null
  const { result, accepted } = check
  if (check.kind === 'melee') {
    const { attacker, defender } = check
    const line = result ? coCRollRecord(check).text : t`${attacker.name} 攻击 ${defender.name}`
    const actions = result
      ? [accepted ? { label: t`继续剧情`, action: 'continue', primary: true } : { label: t`确认并继续`, action: 'accept', primary: true }]
      : check.response === 'choose'
        ? [{ label: t`闪避`, action: 'defend', value: 'dodge', primary: true }, { label: t`反击`, action: 'defend', value: 'fight' }]
        : [{ label: t`双方掷骰`, action: 'roll', primary: true }]
    return { title: t`CoC7 近战`, line, actions }
  }
  const limit = targetForDifficulty(check.target, check.difficulty)
  const line = result ? coCRollRecord(check).text : [
    checkName(check) + ' ' + check.target,
    difficulty()[check.difficulty] + ' ≤ ' + limit,
    check.bonus ? t`奖励骰 ${check.bonus}` : '',
    check.penalty ? t`惩罚骰 ${check.penalty}` : '',
    check.loss ? t`理智损失 ${check.loss.join('/')}` : '',
  ].filter(Boolean).join(' · ')
  if (!result) return { line, actions: [{ label: t`掷 D100`, action: 'roll', primary: true }] }
  if (accepted) return { line, actions: [{ label: t`继续剧情`, action: 'continue', primary: true }] }
  const actions = [{ label: t`确认并继续`, action: 'accept', primary: true }]
  if (!result.success && result.level !== 'fumble' && !result.luckSpent && !result.pushed) {
    const cost = result.value - limit
    if (chat.coc7.spendLuck && canPushCheck(check.kind, check.key) && limit >= 2 && cost > 0 && cost <= coCResources(chat, node).luck) {
      actions.push({ label: t`消耗 ${cost} 点幸运`, action: 'luck', value: cost })
    }
    if (check.push) actions.push({ label: t`孤注一掷`, action: 'push', value: check.push })
  }
  return { line, actions }
}

export function choosePush(el, stakes) {
  return new Promise(resolve => {
    const approach = el('textarea', { name: 'approach', required: true, rows: 3, maxlength: 120 })
    const { dialog, form } = popup(el, t`孤注一掷`, '', [
      el('p', { class: 'hint', text: t`再次失败会发生什么` + ' · ' + stakes }),
      el('label', {}, [t`换一种做法`, approach]),
    ], [
      el('button', { type: 'button', class: 'btn', text: t`取消`, onclick: () => dialog.close() }),
      el('button', { type: 'submit', class: 'btn primary', text: t`再掷一次` }),
    ])
    let value = ''
    form.addEventListener('submit', event => {
      event.preventDefault()
      value = approach.value.trim()
      if (value) dialog.close()
    })
    dialog.addEventListener('close', () => { dialog.remove(); resolve(value) }, { once: true })
  })
}
