import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createApp } from '../server/http.mjs'
import { createStore } from '../server/store.mjs'
import { browserPath, openPage } from './browser-page.mjs'

const mode = 'select[name=autoFillChoices]'
const item = title => `[...document.querySelectorAll('#settings-dialog[open] button.menu-entry')].find(e => e.textContent.startsWith(${JSON.stringify(title)}))`

test('settings reopen, choose suggestions, find Japanese voices and explain what is portable', { skip: !browserPath() && 'needs a headless browser', timeout: 150000 }, async t => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'cica-options-'))
  const app = createApp({ dataRoot, proxy: 'off', sync: { timers: false }, workshop: { sources: [] }, update: { features: { updates: null } } })
  const server = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    app.network.stop()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    await app.sync.stop()
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 6 })
  })
  await app.store.saveSettings({ privacyNotice: 1 })
  const root = 'http://127.0.0.1:' + server.address().port
  const page = await openPage(root + '/?mute', { width: 390, height: 844 })
  try {
    const open = async () => {
      await page.click('#open-settings')
      await page.until("document.querySelector('#settings-dialog[open] .menu-entry')", 11500)
    }
    const read = () => page.evaluate(`document.querySelector('${mode}').value`)
    const alerts = [['备份与换设备', 'backup'], ['多端同步', 'sync']]
    await open()
    for (const width of [390, 1200]) {
      await page.resize(width, width === 390 ? 844 : 900)
      for (const [label, css] of alerts) {
        await page.clickWhen(item(label))
        await page.until(`document.querySelector('dialog.${css}[open]')?.innerText.includes('独立人物库')`, 9000)
        assert.ok(await page.evaluate(`(() => { const d = document.querySelector('dialog.${css}[open]'); return d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().width <= innerWidth + 1 })()`))
        await page.evaluate(`document.querySelector('dialog.${css}').close()`)
      }
    }
    assert.equal(app.sync.serverPort(), null)
    const voices = await page.evaluate(`(async () => {
      const { voiceDisplayName, createVoiceFilters } = await import('/minimax-voice-filters.js')
      const { pickLanguage } = await import('/ai-voice-pick.js')
      const el = (tag, props = {}, children = []) => {
        const node = document.createElement(tag)
        for (const [k,v] of Object.entries(props)) {
          if (k === 'text') node.textContent = v
          else if (k === 'class') node.className = v
          else if (k in node) node[k] = v
          else node.setAttribute(k, v)
        }
        node.append(...children)
        return node
      }
      const ja = { label: 'Haru', ref: 'minimax:Haru', category: { language: ['ja'], alias: '小春', originalName: 'Haru' } }
      const zh = { label: 'Yue', ref: 'minimax:Yue', category: { language: ['zh'] } }
      const search = el('input')
      const filters = createVoiceFilters(el, search, el('div'), () => {})
      const names = ['日语', '日文', '日本語', 'Japanese']
      const matches = names.map(name => {
        search.value = name
        return filters.render('minimax', [ja, zh], item => el('span', { text: item.label }))
      })
      return [voiceDisplayName(ja), names.map(name => pickLanguage(name)), matches]
    })()`)
    assert.deepEqual(voices, ['小春', ['ja', 'ja', 'ja', 'ja'], [1, 1, 1, 1]])
    for (const [before, next, stored] of [['preset', 'on', true], ['on', 'off', false], ['off', 'preset', 'preset']]) {
      await page.clickWhen(item('扫描与状态'))
      await page.until(`document.querySelector('${mode}')?.offsetWidth > 0`, 7000)
      assert.equal(await read(), before)
      await page.evaluate(`(() => { const s = document.querySelector('${mode}'); s.value = '${next}'; s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
      await page.click('#settings-dialog .menu-foot .btn.primary')
      await page.until("document.querySelector('#toast')?.textContent.includes('设置已保存')", 12000)
      const reopened = createStore(dataRoot)
      await reopened.init()
      assert.equal((await reopened.getSettings()).autoFillChoices, stored)
      await page.evaluate('window.__beforeReload = true')
      await page.cdp('Page.reload')
      await page.until("!window.__beforeReload && document.documentElement.dataset.edition && document.readyState === 'complete' && document.querySelector('#open-settings')", 15000)
      await open()
      assert.equal(await read(), next)
    }
  } finally {
    await page.close()
  }
})

test('first voice setup chooses a dialogue default, keeps the chosen provider and survives reload', { skip: !browserPath() && 'needs a headless browser', timeout: 85000 }, async t => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'cica-options-'))
  const app = createApp({ dataRoot, proxy: 'off', sync: { timers: false }, workshop: { sources: [] }, update: { features: { updates: null } } })
  const server = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(async () => {
    app.network.stop()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    await app.sync.stop()
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 6 })
  })
  await app.store.saveSettings({ privacyNotice: 1 })
  const root = 'http://127.0.0.1:' + server.address().port
  const provider = await fetch(root + '/api/providers', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-agent-tavern': '1' },
    body: JSON.stringify({ name: '模拟朗读', api: 'openai-completions', baseURL: root + '/unused/v1', apiKey: 'synthetic-voice-only', models: ['chat'] }),
  }).then(r => r.json())
  assert.ok(provider.id)
  const page = await openPage(root + '/?mute', { width: 390, height: 844 })
  try {
    const open = async () => {
      await page.click('#open-settings')
      await page.until("document.querySelector('#settings-dialog[open] .menu-entry')", 11500)
    }
    await open()
    await page.clickWhen(item('朗读'))
    await page.clickWhen("[...document.querySelectorAll('#media-dialog[open] button.menu-entry')].find(e => e.textContent.startsWith('朗读来源'))")
    await page.until("document.querySelector('#media-form select[name=ttsProvider]')", 7500)
    const configured = await page.evaluate(`(() => {
      const p = document.querySelector('#media-form select[name=ttsProvider]')
      p.closest('details').open = true
      p.value = ${JSON.stringify(provider.id)}
      p.dispatchEvent(new Event('change', { bubbles:true }))
      return p.value
    })()`)
    assert.equal(configured, provider.id)
    await page.click('#media-dialog .menu-foot .btn.primary')
    const dialog = 'dialog[open][aria-label=默认对白音色]'
    await page.clickWhen(`[...document.querySelectorAll('${dialog} button')].find(e => e.textContent.includes('是，选一个音色'))`)
    await page.until(`document.querySelector('${dialog} input[name=pick]') || document.querySelector('${dialog}')?.innerText.includes('没拉取到')`, 12500)
    const first = await page.evaluate(`document.querySelector('${dialog} input[name=pick]')?.value || document.querySelector('${dialog}').innerText`)
    assert.match(first, /^openai:/)
    await page.clickWhen(`[...document.querySelectorAll('${dialog} button')].find(e => e.textContent === '设为默认')`)
    await page.until(`!document.querySelector('${dialog}') && document.querySelector('#toast')?.textContent.includes('默认对白音色')`, 10000)
    const reopened = createStore(dataRoot)
    await reopened.init()
    const media = (await reopened.getSettings()).media
    assert.equal(media.defaultVoice, first)
    assert.equal(media.ttsProvider, provider.id)
    assert.ok(media.defaultVoiceAsked.includes('openai'))
    await page.evaluate('window.__beforeReload = true')
    await page.cdp('Page.reload')
    await page.until("!window.__beforeReload && document.documentElement.dataset.edition && document.readyState === 'complete' && document.querySelector('#open-settings')", 15000)
    await open()
    await page.clickWhen(item('朗读'))
    await page.until("document.querySelector('#media-dialog[open] input[name=defaultVoice]')", 8000)
    assert.equal(await page.evaluate("document.querySelector('#media-form input[name=defaultVoice]').value"), first)
  } finally {
    await page.close()
  }
})
