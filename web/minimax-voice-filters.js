// Browsing metadata for cloud speech catalogs. Voice references and model choices stay with the host picker.
import { lang, locale, t, zh } from '/i18n.js'

// Keep the original search terms available when the displayed language changes.
const label = pair => pair?.[0] ?? ''
const unknown = [t`未标注`]
const terms = {
  language: {
    multi: [t`多语种`, zh`多语种 Multilingual 多语言 multilingue`],
    zh: [t`普通话`, zh`普通话 Mandarin 中文 汉语 国语 Chinese Mandarin`], ja: [t`日语`, zh`日语 Japanese 日文 日本語`],
    yue: [t`粤语`, zh`粤语 Cantonese 广东话 廣東話`], en: [t`英语`, zh`英语 English 英文`],
    ko: [t`韩语`, zh`韩语 Korean 韩文 韩国语`], es: [t`西班牙语`, zh`西班牙语 Spanish`], pt: [t`葡萄牙语`, zh`葡萄牙语 Portuguese`],
    fr: [t`法语`, zh`法语 French`], de: [t`德语`, zh`德语 German`], it: [t`意大利语`, zh`意大利语 Italian`], ru: [t`俄语`, zh`俄语 Russian`],
    id: [t`印度尼西亚语`, zh`印度尼西亚语 Indonesian 印尼语`], ar: [t`阿拉伯语`, zh`阿拉伯语 Arabic`], tr: [t`土耳其语`, zh`土耳其语 Turkish`],
    uk: [t`乌克兰语`, zh`乌克兰语 Ukrainian`], nl: [t`荷兰语`, zh`荷兰语 Dutch`], vi: [t`越南语`, zh`越南语 Vietnamese`],
    th: [t`泰语`, zh`泰语 Thai`], pl: [t`波兰语`, zh`波兰语 Polish`], ro: [t`罗马尼亚语`, zh`罗马尼亚语 Romanian`], el: [t`希腊语`, zh`希腊语 Greek`],
    cs: [t`捷克语`, zh`捷克语 Czech`], fi: [t`芬兰语`, zh`芬兰语 Finnish`], hi: [t`印地语`, zh`印地语 Hindi`],
  },
  gender: { neutral: [t`中性声线`, zh`中性声线 Neutral`], female: [t`女声`, zh`女声 Female 女性`], male: [t`男声`, zh`男声 Male 男性`] },
  age: { child: [t`儿童`, zh`儿童 Child 童声 少儿`], youth: [t`青少年 / 青年`, zh`青少年 / 青年 Youth 少年 少女 青年`], adult: [t`成年`, zh`成年 Adult 成人 成熟`], elder: [t`老年`, zh`老年 Elder 长者 老人`] },
  uses: {
    service: [t`客服`, zh`客服 Customer service`], advertising: [t`广告`, zh`广告 Advertising`], business: [t`商务`, zh`商务 Business`],
    narration: [t`旁白讲述`, zh`旁白讲述 Story narration 有声书 故事旁白`], news: [t`新闻播报`, zh`新闻播报 News & announcements 广播 通告`],
    documentary: [t`纪录片解说`, zh`纪录片解说 Documentary 记录片`], drama: [t`剧情演绎`, zh`剧情演绎 Drama & roleplay 角色对白 游戏 动画`],
    everyday: [t`日常交流`, zh`日常交流 Conversation 聊天 对话`], learning: [t`教学讲解`, zh`教学讲解 Education 讲课 教育`],
    comfort: [t`放松陪伴`, zh`放松陪伴 Relaxation 疗愈 冥想`], stage: [t`商务与主持`, zh`商务与主持 Presenting 演讲 主持`],
    entertainment: [t`综艺娱乐`, zh`综艺娱乐 Entertainment 喜剧 运动 励志`], kids: [t`亲子少儿`, zh`亲子少儿 For children 儿童内容`],
    campus: [t`青春校园`, zh`青春校园 Youth & campus 学生`],
  },
  styles: {
    gentle: [t`温柔`, zh`温柔 Gentle 温和 轻柔`], bright: [t`开朗`, zh`开朗 Cheerful 活泼 乐观`], calm: [t`沉静`, zh`沉静 Calm 冷静 沉稳 平静`],
    warm: [t`亲切`, zh`亲切 Warm 温暖 友好`], elegant: [t`优雅`, zh`优雅 Elegant`], firm: [t`坚定`, zh`坚定 Assertive 威严 果断 强势`],
    deep: [t`低沉`, zh`低沉 Deep 浑厚`], playful: [t`俏皮`, zh`俏皮 Playful 幽默 风趣`], serious: [t`严肃`, zh`严肃 Serious`],
    cool: [t`冷淡`, zh`冷淡 Aloof 高冷`], sweet: [t`甜美`, zh`甜美 Sweet 可爱`], clear: [t`清亮`, zh`清亮 Clear 清脆 清澈`],
  },
}
const categorized = new Set(['minimax','qianwenPayg','qianwenPlan','vertex','elevenlabs','deepgram'])
export const hasVoiceCategories = source => categorized.has(source)
const names = new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' })
const languageLabel = code => {
  try { return names.of(code) || code } catch { return code }
}
const term = (field, key) => terms[field][key] || (field === 'language' ? [languageLabel(key)] : [key])
const fields = {
  language: [[t`语言`], [t`全部语言`]],
  gender: [[t`声线`], [t`全部声线`]],
  age: [[t`年龄`], [t`全部年龄`]],
  uses: [[t`用途`], [t`全部用途`]],
}
const missing = '?'
function values(category, field) {
  const entries = [].concat(category?.[field] || [])
  if (field === 'language') entries.push(...(category?.languages || []))
  return [...new Set(entries.filter(code => typeof code === 'string' && code))]
}
const primaryLanguage = category => [].concat(category?.language || [])[0] || category?.languages?.[0] || missing
const fold = text => text.normalize('NFKC').toLowerCase()
const tags = (cat, field) => values(cat, field).map(key => term(field, key))
const currentRef = ref => ref.replace(/@[\w.-]+$/, '')
const voiceId = ref => currentRef(ref).split(':').slice(1).join(':')

export function voiceDisplayName(item) {
  const name = item.label.split(' · ')[0]
  const cat = item.category
  return lang !== 'en' && cat?.alias && (name === cat.originalName || name === voiceId(item.ref)) ? cat.alias : name
}

function languageGroups(items) {
  const groups = new Map()
  for (const item of items) {
    const key = primaryLanguage(item.category)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return [...groups.keys()].sort((a,b) => a === missing ? 1 : b === missing ? -1 : label(term('language',a)).localeCompare(label(term('language',b)), locale)).map(key => ({
    key, items: groups.get(key), name: key === missing ? (t`语言未标注`) : label(term('language',key)),
  }))
}

// Keep native selectors in model settings and the NPC pool keyboard-accessible.
export function voiceOptionGroups(el, items, current, sourceLabel) {
  return languageGroups(items).map(group => el('optgroup', { label: sourceLabel + ' · ' + group.name + ' (' + group.items.length + ')' },
    group.items.map(item => {
      const name = voiceDisplayName(item), id = voiceId(item.ref)
      return el('option', { value: item.ref, text: name === id ? id : name + ' · ' + id, selected: item.ref === current })
    })))
}

export function voiceRowLabel(el, item) {
  if (!hasVoiceCategories(item.ref.split(':')[0])) return el('span', { class: 'voice-list-name', text: item.label })
  const cat = item.category
  const title = voiceDisplayName(item)
  const language = primaryLanguage(cat)
  const meta = [language === missing ? '' : label(term('language',language)),
    ...['gender','age','styles','uses'].flatMap(field => tags(cat, field).map(label))]
  if (cat?.earlyAccess) meta.push(t`抢先体验`)
  if (cat?.accent) meta.push(cat.accent)
  if (cat?.recommended) meta.push(t`官方推荐`)
  return el('span', { class: 'mm-voice-name', title: item.label + '\n' + voiceId(item.ref) }, [
    el('span', { text: title }), el('small', { text: meta.filter(Boolean).join(' · ') }),
  ])
}

function searchable(item) {
  const cat = item.category
  const entries = Object.keys(terms).flatMap(field => tags(cat, field).flat())
  if (cat?.recommended) entries.push(zh`官方推荐 MiniMax pick recommended`)
  return fold([item.label, item.ref, cat?.alias ?? '', cat?.accent ?? '', cat?.description ?? '', ...(cat?.traits || []), ...(cat?.tags || []), ...(cat?.keywords || []), ...entries].join(' '))
}

// Used by both the default-voice manager and the story/actor picker.
export function createVoiceFilters(el, search, list, redraw) {
  const selects = {}
  const controls = Object.entries(fields).map(([key, [title]]) => {
    const select = el('select', { 'aria-label': label(title), onchange: redraw })
    selects[key] = select
    return el('label', {}, [label(title),select])
  })
  const count = el('small', { class: 'hint', 'aria-live': 'polite' })
  const clear = el('button', { type: 'button', class: 'btn small ghost', text: t`清除筛选`, onclick: () => {
    search.value = ''
    for (const select of Object.values(selects)) select.value = ''
    redraw()
  } })
  const box = el('div', { class: 'mm-voice-filters', hidden: true }, [
    el('div', { class: 'mm-voice-facets' }, controls), el('div', { class: 'mm-voice-count' }, [count, clear]),
  ])
  const ordinaryPlaceholder = search.placeholder
  let previous, previousPlatform, searchIndex = new Map()
  const opened = new Map()

  function load(items) {
    if (previous === items) return
    previous = items
    searchIndex = new Map(items.map(item => [item.ref, searchable(item)]))
    for (const [key, select] of Object.entries(selects)) {
      const selected = select.value, counts = new Map()
      for (const item of items) {
        const keys = values(item.category, key)
        for (const value of keys.length ? keys : [missing]) counts.set(value, (counts.get(value) ?? 0) + 1)
      }
      select.replaceChildren(el('option', { value: '', text: label(fields[key][1]) }))
      select.parentElement.hidden = counts.size === 0 || (counts.size === 1 && counts.has(missing))
      for (const value of [...counts.keys()].sort((a,b) => a === missing ? 1 : b === missing ? -1 : label(term(key,a)).localeCompare(label(term(key,b)), locale))) {
        select.append(el('option', { value, text: label(value === missing ? unknown : term(key,value)) + ' (' + counts.get(value) + ')' }))
      }
      if (counts.has(selected)) select.value = selected
    }
  }

  function render(platform, items, row, current = '') {
    const classified = hasVoiceCategories(platform)
    if (previousPlatform !== platform) {
      for (const select of Object.values(selects)) select.value = ''
      previousPlatform = platform
    }
    box.hidden = !classified
    list.classList.toggle('mm-voice-list', classified)
    search.placeholder = classified ? (t`搜索音色名、ID 或风格`) : ordinaryPlaceholder
    list.replaceChildren()
    if (!classified) {
      const query = search.value.trim().toLowerCase()
      const matches = items.filter(item => (item.label + ' ' + item.ref).toLowerCase().includes(query))
      for (const item of matches) list.append(row(item))
      return matches.length
    }
    load(items)
    const query = fold(search.value.trim()).split(/\s+/).filter(Boolean)
    const active = Object.entries(selects).map(([key, select]) => [key, select.value]).filter(([, value]) => value)
    const matches = items.filter(item => query.every(term => searchIndex.get(item.ref).includes(term)) &&
      active.every(([key,value]) => {
        const keys = values(item.category, key)
        return value === missing ? !keys.length : keys.includes(value)
      }))
    count.textContent = t`显示 ${matches.length} / ${items.length} 个音色`
    clear.hidden = !active.length && !query.length
    if (selects.language.value) {
      for (const item of matches) list.append(row(item))
    } else {
      for (const { key, name, items: group } of languageGroups(matches)) {
        const details = el('details', { class: 'mm-voice-group' })
        const summary = el('summary', {}, [name, el('small', { text: String(group.length) })])
        details.append(summary)
        const bodies = el('div', { class: 'mm-voice-rows' })
        details.append(bodies)
        const fill = () => { if (!bodies.childElementCount) bodies.append(...group.map(row)) }
        const filtered = !!(active.length || query.length)
        const isCurrent = group.some(item => current && currentRef(item.ref) === currentRef(current))
        details.open = filtered || (opened.get(platform + ':' + key) ?? isCurrent)
        if (details.open) fill()
        details.addEventListener('toggle', () => {
          if (!details.isConnected) return
          if (!filtered) opened.set(platform + ':' + key, details.open)
          if (details.open) fill()
        })
        list.append(details)
      }
    }
    return matches.length
  }
  return { box, render }
}
