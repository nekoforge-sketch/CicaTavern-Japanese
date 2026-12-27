import { lang } from '/i18n.js'
import { isEnglishQuery } from './selection.js'

const l = (zh, en) => lang === 'en' ? en : zh
export const dictionariesApi = '/api/learning/dictionaries'
const englishId = 'ecdict-en-zh'
export const englishDictionaryApi = dictionariesApi + '/' + englishId
const names = { wiktionary: l('中文维基词典', 'Chinese Wiktionary'), jmdict: 'JMdict', [englishId]: l('ECDICT 英中词典', 'ECDICT English–Chinese') }
const languages = { ja: l('日语', 'Japanese'), en: l('英语', 'English'), zh: l('中文', 'Chinese') }
const searchAliases = { wiktionary: '日中 日汉 日文 汉语 Japanese Chinese', jmdict: '日英 日文 英文 Japanese English', [englishId]: '英中 英汉 英文 汉语 English Chinese' }
const format = new Intl.NumberFormat(lang === 'en' ? 'en' : 'zh-CN', { maximumFractionDigits: 1 })
const size = bytes => format.format(bytes / 1_000_000) + ' MB'

export function initDictionaryPanel({ api, el, panel, lookup, renderEntries, getPreferences, loadPreferences, savePreferences, isSaving, onCatalog }) {
  const button = (text, onclick, attrs = {}) => el('button', { type: 'button', class: 'btn small', text, onclick, ...attrs })
  const statusLine = () => el('p', { role: 'status', class: 'learning-status' })
  let catalog = [], catalogJob, working = false, pendingRemoval, lookupVersion = 0

  const result = el('div', { class: 'learning-entries learning-dictionary-results', hidden: true })
  const lookupStatus = statusLine()
  const term = el('input', {
    type: 'search', maxlength: 100, placeholder: l('输入日语单词、假名或英文', 'Enter a Japanese or English word'),
    'aria-label': l('查询本地词典', 'Search local dictionaries'),
    oninput: () => { ++lookupVersion; result.hidden = true; result.replaceChildren(); lookupStatus.textContent = '' },
  })
  const lookupForm = el('form', {
    class: 'learning-dictionary-form', onsubmit: event => { event.preventDefault(); searchWord() },
  }, [term, el('button', { type: 'submit', class: 'btn small primary', text: l('查词', 'Look up') })])
  const filterLabel = l('搜索词典', 'Find a dictionary')
  const filter = el('input', {
    id: 'learning-dictionary-filter', type: 'search', maxlength: 80,
    placeholder: l('名称或语言，例如「英中」', 'Name or language, e.g. English–Chinese'), oninput: draw,
  })
  const status = statusLine()
  const retry = button(l('重新加载', 'Reload'), () => loadCatalog(), { hidden: true })
  const list = el('div', { class: 'learning-dictionary-list' })
  panel.append(lookupForm, lookupStatus, result, el('div', { class: 'learning-dictionary-catalog' }, [
    el('label', { for: filter.id, text: filterLabel }), filter,
    el('div', { class: 'learning-dictionary-status' }, [status, retry]), list,
  ]))

  const removeTitle = el('h2', { id: 'learning-dictionary-confirm-title' })
  const removePath = el('code')
  const removeSize = el('p')
  const cancelRemove = button(l('取消', 'Cancel'), () => confirm.close(), { autofocus: true })
  const confirmRemove = button(l('确认卸载', 'Uninstall dictionary'), removeDictionary, { class: 'btn small danger' })
  const confirm = el('dialog', { class: 'learning-notes learning-dictionary-confirm', 'aria-labelledby': 'learning-dictionary-confirm-title' }, [
    el('header', {}, [removeTitle]),
    el('div', { class: 'learning-dictionary-confirm-body' }, [removeSize, removePath]),
    el('footer', { class: 'learning-assistant-footer' }, [cancelRemove, confirmRemove]),
  ])
  document.body.append(confirm)
  confirm.addEventListener('close', () => { pendingRemoval = null })

  const englishInstalled = () => catalog.some(item => item.id === englishId && item.installed)
  const englishReady = () => englishInstalled() && getPreferences()?.dictionaries.englishEnabled !== false
  const japaneseAvailable = () => catalog.filter(item => item.from === 'ja' && item.installed)

  function emptyLookupMessage(query) {
    if (catalog.length && isEnglishQuery(query) && !englishReady()) {
      return englishInstalled() ? l('启用英中词典后即可查询英文。', 'Enable the English–Chinese dictionary to look up English.')
        : l('下载英中词典后即可查询英文。', 'Download the English–Chinese dictionary to look up English.')
    }
    if (catalog.length && !isEnglishQuery(query)) {
      if (!japaneseAvailable().length) return l('下载日中或日英词典后即可查日语。', 'Download a Japanese dictionary to look up Japanese.')
      const enabled = getPreferences()?.dictionaries.enabled
      if (enabled && !japaneseAvailable().some(item => enabled.includes(item.id))) {
        return l('启用一部日语词典后即可查日语。', 'Enable a Japanese dictionary to look up Japanese.')
      }
    }
    return l('启用的词典没有找到这个词。', 'The enabled dictionaries did not find this word.')
  }

  async function searchWord() {
    const query = term.value.trim()
    const version = ++lookupVersion
    result.hidden = true
    result.replaceChildren()
    if (!query) { lookupStatus.textContent = ''; return }
    lookupStatus.textContent = l('正在查询本地词典…', 'Searching local dictionaries…')
    try {
      await loadPreferences()
      const entries = await lookup(query)
      if (version !== lookupVersion) return
      result.replaceChildren(...renderEntries(entries))
      result.hidden = !entries.length
      lookupStatus.textContent = entries.length ? '' : emptyLookupMessage(query)
    } catch (error) {
      if (version === lookupVersion) lookupStatus.textContent = error.message || l('词典读取失败，可以重试。', 'Could not read the dictionary. Try again.')
    }
  }

  function loadCatalog() {
    if (catalogJob) return catalogJob
    if (working) return Promise.resolve(catalog)
    retry.hidden = true
    if (!catalog.length) status.textContent = l('正在加载词典目录…', 'Loading dictionary catalog…')
    catalogJob = api(dictionariesApi).then(data => {
      setCatalog(data.dictionaries)
      status.textContent = ''
      return catalog
    }).catch(error => {
      status.textContent = error.message
      retry.hidden = false
    }).finally(() => {
      catalogJob = null
      setBusy()
    })
    setBusy()
    return catalogJob
  }

  async function manage(message, action) {
    if (working || catalogJob || isSaving()) return
    working = true
    status.textContent = message
    setBusy()
    try { await action() }
    catch (error) { status.textContent = error.message }
    finally {
      working = false
      setBusy()
    }
  }

  function setCatalog(items) {
    catalog = items
    onCatalog(items)
    draw()
  }

  function replaceResource(item) {
    setCatalog(catalog.map(entry => entry.id === item.id ? item : entry))
    if (term.value) searchWord()
  }

  function installDictionary(id) {
    return manage(l('正在下载并校验词典…', 'Downloading and verifying the dictionary…'), async () => {
      replaceResource(await api(dictionariesApi + '/' + id + '/install', { method: 'POST' }))
      status.textContent = enabled(id) ? l('词典已下载。', 'Dictionary downloaded.')
        : l('词典已下载，可勾选「启用」开始查词。', 'Dictionary downloaded. Select Enabled to start looking up words.')
    })
  }

  function previewRemoval(id) {
    return manage(l('正在读取卸载信息…', 'Preparing uninstall…'), async () => {
      pendingRemoval = { id, ...await api(dictionariesApi + '/' + id + '/uninstall/preview', { method: 'POST' }) }
      removeTitle.textContent = l('卸载 ', 'Uninstall ') + names[id]
      removePath.textContent = pendingRemoval.path
      const diskSize = size(pendingRemoval.bytes)
      const bytes = format.format(pendingRemoval.bytes)
      removeSize.textContent = l('将释放 ' + diskSize + '（' + bytes + ' 字节）', 'Space to free ' + diskSize + ' (' + bytes + ' bytes)')
      status.textContent = ''
      confirm.showModal()
    })
  }

  function removeDictionary() {
    if (!pendingRemoval) return
    const { id, token } = pendingRemoval
    confirm.close()
    return manage(l('正在卸载词典…', 'Uninstalling the dictionary…'), async () => {
      replaceResource(await api(dictionariesApi + '/' + id, { method: 'DELETE', body: { token } }))
      status.textContent = l('词典已卸载。', 'Dictionary uninstalled.')
    })
  }

  async function updateSettings(dictionaries) {
    await savePreferences({ dictionaries })
    if (term.value) searchWord()
  }

  function setBusy() {
    const busy = working || Boolean(catalogJob) || isSaving()
    for (const control of list.querySelectorAll('[data-control]')) {
      control.disabled = busy || control.dataset.boundary === 'true' || (control.hasAttribute('data-preference') && !getPreferences())
    }
  }

  function draw() {
    const active = document.activeElement?.dataset.control
    const prefs = getPreferences()?.dictionaries
    const order = prefs?.order ?? catalog.filter(item => item.from === 'ja').map(item => item.id)
    const catalogOrder = [...order, ...catalog.filter(item => item.from !== 'ja').map(item => item.id)]
    const words = filter.value.normalize('NFKC').trim().toLowerCase().split(/\s+|→/)
    const visible = catalogOrder.map(id => catalog.find(item => item.id === id)).filter(item => {
      if (!item) return false
      const { id, from, to } = item
      const keywords = [names[id], id, languages[from], languages[to], from + '-' + to, searchAliases[id]].join(' ').toLowerCase()
      return words.every(word => keywords.includes(word))
    })
    list.replaceChildren(...[
      [l('已安装', 'Installed'), visible.filter(item => item.installed)],
      [l('可下载', 'Available'), visible.filter(item => !item.installed)],
    ].filter(([, rows]) => rows.length).map(([title, rows]) => el('section', { class: 'learning-dictionary-group' }, [
      el('h3', { text: title }), ...rows.map(item => row(item, order, prefs)),
    ])))
    if (catalog.length && !visible.length) list.append(el('p', { class: 'learning-status', text: l('没有匹配的词典。', 'No matching dictionaries.') }))
    setBusy()
    if (active) [...list.querySelectorAll('[data-control]')].find(control => control.dataset.control === active)?.focus({ preventScroll: true })
  }

  function enabled(id) {
    const prefs = getPreferences()?.dictionaries
    if (!prefs) return false
    return id === englishId ? prefs.englishEnabled : prefs.enabled.includes(id)
  }

  function row(item, order, prefs) {
    const { id, from, to, installed } = item
    const name = names[id]
    const index = order.indexOf(id)
    const move = by => {
      const next = [...order]
      next[index] = order[index + by]
      next[index + by] = id
      updateSettings({ order: next })
    }
    const toggle = el('input', {
      type: 'checkbox', checked: enabled(id), 'aria-label': l('启用 ', 'Enable ') + name,
      'data-control': id + '-enable', 'data-preference': true,
      onchange: event => {
        const checked = event.currentTarget.checked
        if (id === englishId) return updateSettings({ englishEnabled: checked })
        const enabled = prefs.enabled.filter(other => other !== id)
        updateSettings({ enabled: checked ? [...enabled, id] : enabled })
      },
    })
    const controls = installed ? [
      el('label', {}, [toggle, l('启用', 'Enabled')]),
      ...(from === 'ja' ? [-1, 1].map(by => button(by === -1 ? '↑' : '↓', () => move(by), {
        'aria-label': (by === -1 ? l('上移 ', 'Move up ') : l('下移 ', 'Move down ')) + name,
        'data-control': id + by, 'data-preference': true, 'data-boundary': String(!order[index + by]),
      })) : []),
      button(l('卸载', 'Uninstall'), () => previewRemoval(id), { 'data-control': id + '-remove', 'aria-label': l('卸载 ', 'Uninstall ') + name }),
    ] : [button(l('下载', 'Download'), () => installDictionary(id), {
      class: 'btn small primary', 'data-control': id + '-install', 'aria-label': l('下载 ', 'Download ') + name,
    })]
    return el('div', { class: 'learning-dictionary-source' }, [
      el('div', { class: 'learning-dictionary-info' }, [
        el('strong', { text: name }),
        el('div', { class: 'learning-dictionary-meta' }, [
          el('span', { text: languages[from] + ' → ' + languages[to] }),
          el('span', { text: item.version }),
          el('span', { text: (installed ? l('占用 ', 'On disk ') : l('下载 ', 'Download ')) + size(installed ? item.bytes : item.downloadBytes), title: item.path }),
          el('a', { href: item.sourceUrl, rel: 'noopener noreferrer', target: '_blank', text: l('来源', 'Source') }),
          el('a', { href: item.license.url, rel: 'noopener noreferrer', target: '_blank', text: item.license.name }),
        ]),
      ]),
      el('div', { class: 'learning-dictionary-actions' }, controls),
    ])
  }

  return { loadCatalog, draw, setBusy, englishReady, close: () => { if (confirm.open) confirm.close() } }
}
