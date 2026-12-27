import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../server/store.mjs'
import { createApp } from '../server/http.mjs'
import { normalizeCard } from '../server/cards.mjs'

async function findBrowser() {
  const candidates = [
    process.env.CICA_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean)
  const { existsSync } = await import('node:fs')
  for (const path of candidates) if (existsSync(path)) return path
  throw new Error('No headless browser found')
}

async function launchCdp(browserPath) {
  const userDir = mkdtempSync(join(tmpdir(), 'cica-cdp-b-'))
  const port = 9322 + Math.floor(Math.random() * 500)
  const { spawn } = await import('node:child_process')
  const proc = spawn(browserPath, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    'about:blank',
  ], { stdio: 'ignore' })
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = targets.find(t => t.type === 'page')
      if (page?.webSocketDebuggerUrl) {
        return {
          wsUrl: page.webSocketDebuggerUrl,
          close: async () => {
            try { proc.kill() } catch {}
            await new Promise(r => setTimeout(r, 200))
            try { rmSync(userDir, { recursive: true, force: true }) } catch {}
          },
        }
      }
    } catch {}
    await new Promise(r => setTimeout(r, 150))
  }
  proc.kill()
  rmSync(userDir, { recursive: true, force: true })
  throw new Error('CDP did not become ready')
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let seq = 0
  const pending = new Map()
  const listeners = new Map()
  ws.addEventListener('message', ev => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    } else if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) fn(msg.params)
    }
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const on = (method, fn) => {
    const arr = listeners.get(method) ?? []
    arr.push(fn)
    listeners.set(method, arr)
  }
  const evaluate = async expression => {
    const res = await send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval failed')
    return res.result?.value
  }
  return { send, on, evaluate, close: () => ws.close() }
}

const LEDGER_CSS = [
  '.status-bar { --sheet: #fbf8f3; background: linear-gradient(180deg,#fdfbf7 0%,#f7f3ec 100%); color: var(--ink); border: 1px solid var(--line-soft); border-radius: 22px; padding: 14px 16px 16px; font-family: "Hiragino Sans","PingFang SC",sans-serif }',
  '.status-bar::before { content: ""; position: absolute; left: 0; right: 0; top: 0; height: 3px; background: linear-gradient(90deg,var(--accent-soft),var(--accent),var(--accent-soft)) }',
  '.status-head { border-bottom: 1px dashed var(--line-soft) }',
  '.status-toggle { border: 1px solid var(--line-soft); background: #fff; color: var(--muted) }',
  '.status-tab { border: 1px solid var(--line-soft); background: #fff }',
  '.status-group { background: #fff; border: 1px solid var(--line-soft); border-radius: 16px; padding: 12px 14px }',
  '.status-tag { background: #f6f2ea; border: 1px solid var(--line-soft) }',
  '.status-long { background: #fdfaf5; border-left: 2px solid var(--accent-soft) }',
  '.status-app { background: #fff; border: 1px solid var(--line-soft) }',
  '.status-app-icon { background: linear-gradient(135deg,#fff,var(--accent-soft)) }',
  '.status-phone-frame { background: #fff; border: 1px solid var(--line-soft); border-radius: 24px; padding: 10px; box-shadow: 0 12px 28px -20px rgba(60,58,56,.7),inset 0 0 0 6px #fbf8f3 }',
  '.status-phone-screen { border-radius: 16px; background: linear-gradient(180deg,#fdfbf7,#f5f1e9); border: 1px solid var(--line-soft); padding: 10px }',
  '.cover { border-radius: 24px; background: linear-gradient(170deg,#fdfbf7 0%,#f4f6f7 55%,#f8f2ea 100%); border: 1px solid #eadfd2; padding: 26px 22px 20px }',
].join('\n')

const dir = mkdtempSync(join(tmpdir(), 'cica-batch-b-'))
let browser
let app
let server
try {
  app = createApp({ dataRoot: dir })
  server = await app.listen({ port: 0, host: '127.0.0.1' })
  const port = server.address().port
  const card = await app.store.saveCard({
    ...normalizeCard({
      spec: 'chara_card_v2',
      data: {
        name: '灯下手账验证故事',
        first_mes: '台灯亮着，桌上摊开一页手账。',
        alternate_greetings: ['窗外雨停了。'],
        character_book: {
          name: 'ledger',
          entries: [{
            id: 0,
            comment: '[InitVar] 初始变量',
            constant: true,
            enabled: true,
            content: '唐灯:\n  好感: 65\n主角:\n  出身: 档案员\n  背包:\n    $meta:\n      extensible: true\n    旧钥匙: "黄铜钥匙 × 1"',
          }],
        },
      },
    }),
    cover: { tagline: '手账与夜话', lines: ['台灯亮在书桌一角。'] },
    statusBar: {
      title: '灯下',
      fields: [
        { path: '唐灯.好感', label: '唐灯', show: 'meter', min: 0, max: 100 },
        { path: '主角.出身', label: '出身', show: 'badge' },
        { path: '主角.背包', label: '背包', show: 'list' },
      ],
      skin: { name: '灯下手账', css: LEDGER_CSS },
      palette: { bg: '#1a1c24', ink: '#e8e6e3', accent: '#c9953c' },
      phone: true,
    },
  })

  const browserPath = await findBrowser()
  const cdpInfo = await launchCdp(browserPath)
  browser = cdpInfo
  const cdp = await connectCdp(cdpInfo.wsUrl)

  const consoleErrors = []
  const pageErrors = []
  const badHttp = []
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Network.enable')
  cdp.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') consoleErrors.push(JSON.stringify(p.args)) })
  cdp.on('Runtime.exceptionThrown', p => pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception'))
  cdp.on('Network.responseReceived', p => { if (p.response.status >= 400 && !p.response.url.includes('favicon')) badHttp.push(`${p.response.status} ${p.response.url}`) })

  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  const waitFor = async (expr, label) => {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      const val = await cdp.evaluate(`return Boolean(${expr})`)
      if (val) return
      await new Promise(r => setTimeout(r, 100))
    }
    const diag = await cdp.evaluate(`return { url: location.href, cards: document.querySelectorAll('#card-list li').length, msgs: document.querySelectorAll('.msg').length, bars: document.querySelectorAll('.status-bar').length, covers: document.querySelectorAll('.cover').length, msgText: document.querySelector('.msg')?.innerText?.slice(0, 120), body: document.body.innerText.slice(0, 300) }`).catch(() => null)
    throw new Error(`Timed out waiting for: ${label}; diag=${JSON.stringify(diag)}; errors=${JSON.stringify(consoleErrors)}; pageErrors=${JSON.stringify(pageErrors)}`)
  }
  await waitFor(`document.querySelectorAll('#card-list li[data-id]').length > 0`, 'Card list loaded')

  // Create/open chat (pick opening if modal appears) so opening cover and live chat status bar exist
  await cdp.evaluate(`
    const item = [...document.querySelectorAll('#card-list li[data-id]')].find(x => x.innerText.includes('灯下手账验证故事'));
    item.click();
    await new Promise(r => setTimeout(r, 200));
    if (!document.querySelector('.msg .status-bar')) {
      document.getElementById('new-chat')?.click();
    }
  `)
  await waitFor(`document.querySelector('#greeting-dialog[open] .greeting-use') || document.querySelector('.msg .status-bar')`, 'Opening picker or live chat ready')
  await cdp.evaluate(`
    const openBtn = document.querySelector('#greeting-dialog[open] .greeting-use');
    if (openBtn) openBtn.click();
  `)
  await waitFor(`document.querySelector('.msg .status-bar')`, 'Live chat status bar rendered')

  // Open Edit Story -> 状态栏 -> 调整样式
  await cdp.evaluate(`
    const item = [...document.querySelectorAll('#card-list li[data-id]')].find(x => x.innerText.includes('灯下手账验证故事'));
    item.querySelector('.item-more').click();
  `)
  await waitFor(`[...document.querySelectorAll('.pop-menu button')].find(b => b.textContent.includes('编辑故事'))`, 'Card menu opened')
  await cdp.evaluate(`[...document.querySelectorAll('.pop-menu button')].find(b => b.textContent.includes('编辑故事')).click()`)
  await waitFor(`document.querySelector('dialog[open] .ce-statusbar button')`, 'Status section loaded before initialState')
  const initialState = await cdp.evaluate(`
    const d = document.querySelector('dialog[open]');
    const tuneBtn = [...d.querySelectorAll('.ce-statusbar button')].find(b => b.textContent.trim() === '调整样式');
    tuneBtn.click();
    await new Promise(r => setTimeout(r, 300));
    const warn = d.querySelector('.cc-skin-bg-warn')?.textContent || '';
    const barBefore = getComputedStyle(d.querySelector('.cc-status-preview .status-bar'));
    return { warn, bgImgBefore: barBefore.backgroundImage, borderRadius: barBefore.borderRadius };
  `)
  assert.match(initialState.warn, /自带固定背景/, 'Must show explicit conflict warning before skin bg override')
  assert.match(initialState.bgImgBefore, /gradient/, 'Initial preview should still reflect original skin gradient')
  assert.equal(initialState.borderRadius, '22px')

  // Apply #1a1c24 override, open backpack in preview, verify styles, before/after compare, and cancel preserves original
  const editedPreview = await cdp.evaluate(`
    const d = document.querySelector('dialog[open]');
    const applyPaletteBtn = [...d.querySelectorAll('button')].find(b => b.textContent.includes('按配色底色 #1a1c24 覆盖'));
    applyPaletteBtn.click();
    await new Promise(r => setTimeout(r, 250));
    const appBtn = d.querySelector('.cc-status-preview .status-app');
    appBtn.click();
    await new Promise(r => setTimeout(r, 120));
    const barAfter = d.querySelector('.cc-status-preview .status-bar');
    const groupAfter = barAfter.querySelector('.status-group');
    const phoneFrame = barAfter.querySelector('.status-phone-frame');
    const phoneScreen = barAfter.querySelector('.status-phone-screen');
    const barCs = getComputedStyle(barAfter);
    const groupCs = getComputedStyle(groupAfter);
    const frameCs = getComputedStyle(phoneFrame);
    const screenCs = getComputedStyle(phoneScreen);
    const snap = {
      okNotice: d.querySelector('.cc-skin-bg-ok')?.textContent || '',
      barBg: barCs.backgroundColor,
      barBgImg: barCs.backgroundImage,
      barRadius: barCs.borderRadius,
      accent: barCs.getPropertyValue('--accent').trim(),
      ink: barCs.getPropertyValue('--ink').trim(),
      groupBg: groupCs.backgroundColor,
      frameBg: frameCs.backgroundColor,
      screenBg: screenCs.backgroundColor,
      screenBgImg: screenCs.backgroundImage,
    };
    const beforeTab = [...d.querySelectorAll('.cc-compare-tab')].find(b => b.textContent.includes('对比修改前'));
    beforeTab.click();
    await new Promise(r => setTimeout(r, 120));
    const compareBeforeBgImg = getComputedStyle(d.querySelector('.cc-status-preview .status-bar')).backgroundImage;
    const afterTab = [...d.querySelectorAll('.cc-compare-tab')].find(b => b.textContent.includes('修改后效果'));
    afterTab.click();
    await new Promise(r => setTimeout(r, 120));
    return { ...snap, compareBeforeBgImg };
  `)
  assert.match(editedPreview.okNotice, /已生效/)
  assert.equal(editedPreview.barBg, 'rgb(26, 28, 36)')
  assert.equal(editedPreview.barBgImg, 'none')
  assert.equal(editedPreview.barRadius, '22px')
  assert.equal(editedPreview.accent, '#c9953c')
  assert.equal(editedPreview.ink, '#e8e6e3')
  assert.notEqual(editedPreview.groupBg, 'rgb(255, 255, 255)')
  assert.notEqual(editedPreview.frameBg, 'rgb(255, 255, 255)')
  assert.equal(editedPreview.screenBg, 'rgb(26, 28, 36)')
  assert.equal(editedPreview.screenBgImg, 'none')
  assert.match(editedPreview.compareBeforeBgImg, /gradient/, 'Before toggle must compare against original cream skin')

  // Cancel does NOT persist
  await cdp.evaluate(`
    const d = document.querySelector('dialog[open]');
    const cancel = [...d.querySelectorAll('.ce-statusbar .cc-actions button')].find(b => b.textContent.trim() === '取消');
    cancel.click();
    await new Promise(r => setTimeout(r, 200));
  `)
  const afterCancel = await (await fetch(`http://127.0.0.1:${port}/api/cards/${card.id}`)).json()
  assert.equal(afterCancel.statusBar.skin.bg, undefined, 'Cancel must leave saved card untouched')

  // Re-open 调整样式 -> type #1a1c24 -> 确认并保存 -> reload -> check live chat & opening cover!
  await cdp.evaluate(`
    const d = document.querySelector('dialog[open]');
    const tuneBtn = [...d.querySelectorAll('button')].find(b => b.textContent.trim() === '调整样式');
    tuneBtn.click();
    await new Promise(r => setTimeout(r, 200));
    const hex = d.querySelector('.cc-skin-bg-hex');
    hex.value = '#1a1c24';
    hex.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 200));
    const save = [...d.querySelectorAll('.ce-statusbar .cc-actions button')].find(b => b.textContent.includes('确认并保存'));
    save.click();
    await new Promise(r => setTimeout(r, 500));
    d.querySelector('.close-btn, .ce-close, button[aria-label="关闭"]')?.click();
  `)

  await cdp.send('Page.reload', { ignoreCache: true })
  await waitFor(`document.querySelector('.msg .status-bar')`, 'Live chat rendered after save & reload')
  await new Promise(r => setTimeout(r, 250))

  const liveChat = await cdp.evaluate(`
    document.querySelector('.msg .status-bar .status-app')?.click();
    await new Promise(r => setTimeout(r, 120));
    const bar = document.querySelector('.msg .status-bar');
    const barCs = getComputedStyle(bar);
    const groupCs = getComputedStyle(bar.querySelector('.status-group'));
    const screenCs = getComputedStyle(bar.querySelector('.status-phone-screen'));
    const coverEl = document.querySelector('.cover');
    const coverCs = coverEl ? getComputedStyle(coverEl) : null;
    return {
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      barBg: barCs.backgroundColor,
      barBgImg: barCs.backgroundImage,
      barRadius: barCs.borderRadius,
      groupBg: groupCs.backgroundColor,
      screenBg: screenCs.backgroundColor,
      coverBgImg: coverCs?.backgroundImage || 'none',
    };
  `)
  assert.equal(liveChat.overflow, false, 'No horizontal overflow on stage')
  assert.equal(liveChat.barBg, 'rgb(26, 28, 36)')
  assert.equal(liveChat.barBgImg, 'none')
  assert.equal(liveChat.barRadius, '22px')
  assert.notEqual(liveChat.groupBg, 'rgb(255, 255, 255)')
  assert.equal(liveChat.screenBg, 'rgb(26, 28, 36)')
  assert.match(liveChat.coverBgImg, /gradient/, 'Opening cover must retain original cream gradient skin untouched!')

  // Undo -> real chat restores original cream gradient skin
  await cdp.evaluate(`
    const item = [...document.querySelectorAll('#card-list li[data-id]')].find(x => x.innerText.includes('灯下手账验证故事'));
    item.querySelector('.item-more').click();
  `)
  await waitFor(`[...document.querySelectorAll('.pop-menu button')].find(b => b.textContent.includes('编辑故事'))`, 'Card menu opened for undo')
  await cdp.evaluate(`[...document.querySelectorAll('.pop-menu button')].find(b => b.textContent.includes('编辑故事')).click()`)
  await waitFor(`[...document.querySelectorAll('dialog[open] .ce-statusbar button')].find(b => b.textContent.includes('撤销'))`, 'Undo button visible')
  await cdp.evaluate(`
    [...document.querySelectorAll('dialog[open] .ce-statusbar button')].find(b => b.textContent.includes('撤销')).click();
    await new Promise(r => setTimeout(r, 400));
  `)
  await cdp.send('Page.reload', { ignoreCache: true })
  await waitFor(`document.querySelector('.msg .status-bar')`, 'Live chat rendered after undo & reload')
  const afterUndoBgImg = await cdp.evaluate(`return getComputedStyle(document.querySelector('.msg .status-bar')).backgroundImage;`)
  assert.match(afterUndoBgImg, /gradient/, 'Undo must restore original cream skin gradient')

  assert.deepEqual(consoleErrors, [], `console.error: ${consoleErrors.join('; ')}`)
  assert.deepEqual(pageErrors, [], `pageerror: ${pageErrors.join('; ')}`)
  assert.deepEqual(badHttp, [], `bad HTTP: ${badHttp.join('; ')}`)
  console.log('BATCH B AUDIT PASS: all skin background overrides, conflict warning, before/after compare, cover isolation, real chat persistence, and undo verified.')
  cdp.close()
} finally {
  await browser?.close?.()
  app?.network?.stop?.()
  server?.closeAllConnections?.()
  server?.close?.()
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
}
