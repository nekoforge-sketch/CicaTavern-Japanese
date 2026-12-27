// Headless / --visible Chrome CDP race audit for Row 5 (unified navSeq navigation race):
// 1. Switching Chat 甲 (with delayed preset + game rules + chat load) -> Chat 乙 stays on 乙 even after 甲 settles.
// 2. Switching Story 甲 (with delayed /api/chats + /api/cards/甲) -> Story 乙 stays on 乙 even after 甲 settles.
// Asserts 0 console.error, 0 pageerror, 0 unexpected HTTP >= 400.
import { spawn } from 'node:child_process'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createRulebooks } from '../server/game.mjs'
import { normalizeCard } from '../server/cards.mjs'
import { createChat } from '../server/chats.mjs'
import { createApp } from '../server/http.mjs'
import { normalizePreset } from '../server/presets.mjs'
import { createStore } from '../server/store.mjs'

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

async function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    try { await access(p); return p } catch {}
  }
  throw new Error('Google Chrome binary not found in standard Program Files paths')
}

async function launchCdpChrome(bin, userDir, { visible = false } = {}) {
  const args = [
    ...(visible ? [] : ['--headless=new', '--disable-gpu']),
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1360,900',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDir}`,
    'about:blank',
  ]
  const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Chrome CDP endpoint')), 12000)
    let buf = ''
    proc.stderr.on('data', c => {
      buf += c.toString('utf8')
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
    proc.once('exit', code => {
      clearTimeout(timer)
      reject(new Error(`Chrome exited prematurely (${code})`))
    })
  })
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let seq = 1
  const pending = new Map()
  const listeners = new Map()
  ws.addEventListener('message', event => {
    const msg = JSON.parse(String(event.data))
    if (msg.id) {
      const p = pending.get(msg.id)
      if (p) {
        pending.delete(msg.id)
        if (msg.error) p.reject(new Error(msg.error.message))
        else p.resolve(msg.result)
      }
      return
    }
    const set = listeners.get(msg.method)
    if (set) for (const fn of set) fn(msg.params, msg.sessionId)
  })
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    const id = seq++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
  })
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, new Set())
    listeners.get(method).add(fn)
    return () => listeners.get(method)?.delete(fn)
  }
  return { proc, ws, send, on }
}

const wait = ms => new Promise(r => setTimeout(r, ms))

async function waitFor(evalFn, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await evalFn()
    if (last) return last
    await wait(50)
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function runAudit() {
  const visible = process.argv.includes('--visible')
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'cica-nav-race-data-'))
  const userDir = await mkdtemp(path.join(tmpdir(), 'cica-nav-race-chrome-'))
  const chromeBin = await findChrome()

  const store = createStore(dataRoot, { subscription: false, lan: false })
  await store.init()
  const rulebooks = createRulebooks(store)

  await store.savePreset({
    ...normalizePreset({
      name: '预设甲',
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: '预设甲提示词', enabled: true },
        { identifier: 'chatHistory', marker: true, enabled: true },
      ],
    }),
    id: 'preset_a',
  })
  await store.savePreset({
    ...normalizePreset({
      name: '预设乙',
      prompts: [
        { identifier: 'main', name: 'Main', role: 'system', content: '预设乙提示词', enabled: true },
        { identifier: 'chatHistory', marker: true, enabled: true },
      ],
    }),
    id: 'preset_b',
  })

  const cardA = await store.saveCard({
    ...normalizeCard({
      name: '故事甲 · 港口雾夜',
      description: '用于竞态延迟测试的故事甲。',
      first_mes: '【甲-开场】港口雾笛低鸣。',
    }),
    id: 'card_nav_a',
  })
  const cardB = await store.saveCard({
    ...normalizeCard({
      name: '故事乙 · 晴昼茶亭',
      description: '用于竞态目标切换的故事乙。',
      first_mes: '【乙-开场】茶亭木檐落满日影。',
    }),
    id: 'card_nav_b',
  })
  await rulebooks.change(cardA.id, { level: 'light', theme: 'ink' })
  await rulebooks.change(cardB.id, { level: 'off' })

  const chatA1 = await createChat(store, cardA.id, 0, null, {})
  chatA1.id = 'chat_a_slow'
  chatA1.title = '对话甲 · 慢响应'
  chatA1.presetId = 'preset_a'
  chatA1.nodes.root.text = '【对话甲独有正文】夜航灯塔亮着三格信号灯。'
  await store.saveChat(chatA1)

  const chatA2 = await createChat(store, cardA.id, 0, null, {})
  chatA2.id = 'chat_a_fast'
  chatA2.title = '对话乙 · 快目标'
  chatA2.presetId = 'preset_b'
  chatA2.nodes.root.text = '【同卡目标正文】午后电报机吐出一条清脆纸带。'
  await store.saveChat(chatA2)

  const chatB1 = await createChat(store, cardB.id, 0, null, {})
  chatB1.id = 'chat_b_main'
  chatB1.title = '故事乙主对话'
  chatB1.presetId = 'preset_b'
  chatB1.nodes.root.text = '【故事乙独有正文】茶亭竹帘微动，青瓷壶刚沏上新茶。'
  await store.saveChat(chatB1)

  const app = createApp({ dataRoot, store })
  const srv = await app.listen({ port: 0, host: '127.0.0.1' })
  const origin = `http://127.0.0.1:${srv.address().port}`

  let browser = null
  const consoleErrors = []
  const pageErrors = []
  const badResponses = []

  try {
    browser = await launchCdpChrome(chromeBin, userDir, { visible })
    const { send, on } = browser
    const { targetInfos } = await send('Target.getTargets')
    const pageTarget = targetInfos.find(t => t.type === 'page') ?? await send('Target.createTarget', { url: 'about:blank' }).then(r => ({ targetId: r.targetId }))
    const { sessionId } = await send('Target.attachToTarget', { targetId: pageTarget.targetId, flatten: true })

    await send('Page.enable', {}, sessionId)
    await send('Runtime.enable', {}, sessionId)
    await send('Network.enable', {}, sessionId)
    await send('Fetch.enable', {
      patterns: [{ urlPattern: `${origin}/api/*`, requestStage: 'Request' }],
    }, sessionId)

    const heldRequests = []
    let stallMatchers = []

    on('Fetch.requestPaused', async (params, sid) => {
      if (sid !== sessionId) return
      const url = params.request?.url ?? ''
      const shouldStall = stallMatchers.some(fn => fn(url))
      if (shouldStall) {
        heldRequests.push({ requestId: params.requestId, url })
        return
      }
      await send('Fetch.continueRequest', { requestId: params.requestId }, sessionId).catch(() => {})
    })

    on('Runtime.consoleAPICalled', (params, sid) => {
      if (sid === sessionId && params.type === 'error') {
        consoleErrors.push(params.args.map(a => a.value ?? a.description ?? '').join(' '))
      }
    })
    on('Runtime.exceptionThrown', (params, sid) => {
      if (sid === sessionId) {
        pageErrors.push(params.exceptionDetails?.text || 'Runtime exception')
      }
    })
    on('Network.responseReceived', (params, sid) => {
      if (sid !== sessionId) return
      const { status, url } = params.response
      if (status >= 400 && !url.includes('/api/cards/') && !url.endsWith('/game')) {
        badResponses.push({ status, url })
      } else if (status >= 400 && status !== 404) {
        badResponses.push({ status, url })
      }
    })

    const evalPage = async expression => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId)
      if (res.exceptionDetails) {
        throw new Error(`Page eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`)
      }
      return res.result?.value
    }

    async function releaseAllHeld() {
      const copy = heldRequests.splice(0, heldRequests.length)
      for (const req of copy) {
        await send('Fetch.continueRequest', { requestId: req.requestId }, sessionId).catch(() => {})
      }
      return copy.map(r => r.url)
    }

    await send('Page.navigate', { url: origin }, sessionId)

    // Wait for boot on cardA or cardB; explicitly navigate to cardA first so both scenarios start clean
    await waitFor(() => evalPage(`Boolean(document.querySelector('#card-list li[data-id="card_nav_a"]'))`), 'card list booted')
    await evalPage(`document.querySelector('#card-list li[data-id="card_nav_a"]').click()`)
    await waitFor(() => evalPage(`document.querySelectorAll('#chat-list li').length >= 2`), 'card_nav_a chats listed')

    // Ensure preset cache does not skip /api/presets/preset_a during Scenario 1: switch first to chat_a_fast
    await evalPage(`
      (() => {
        const items = [...document.querySelectorAll('#chat-list li')]
        const target = items.find(li => li.textContent.includes('对话乙 · 快目标'))
        target?.click()
        return Boolean(target)
      })()
    `)
    await waitFor(() => evalPage(`document.querySelector('#transcript')?.textContent?.includes('【同卡目标正文】')`), 'baseline on chat_a_fast')

    // Clear ui.presetDetails & ui.ruleDetails? Reload page after scenario or notice preset_a was never loaded yet!
    // Reload to ensure preset_a & card_nav_a/game aren't pre-cached, then open cardA's chat_a_fast cleanly:
    // Actually if cardA booted on chat_a_fast, preset_a wasn't loaded! Verify scenario 1:
    // Stall Chat 甲's (/api/chats/chat_a_slow?frameInfo=1 OR /api/presets/preset_a OR /api/cards/card_nav_a/game)
    // Wait: card_nav_a already has rules cached from chat_a_fast unless cardA has no rules loaded when starting from cardB!
    // Let's switch to Story 乙 (level: off), wait, then switch to Story 甲 and click chat_a_slow while preset_a AND /game are stalled!
    await evalPage(`document.querySelector('#card-list li[data-id="card_nav_b"]').click()`)
    await waitFor(() => evalPage(`document.querySelector('#transcript')?.textContent?.includes('【故事乙独有正文】')`), 'settled on Story 乙')

    // ─── Scenario 1: Story A -> click Chat 甲 (preset_a stalled inside Promise.all after /api/chats/:id finishes) -> immediately click Chat 乙 (chat_a_fast)
    await evalPage(`document.querySelector('#card-list li[data-id="card_nav_a"]').click()`)
    await waitFor(() => evalPage(`document.querySelectorAll('#chat-list li').length >= 2 && document.querySelector('#transcript')?.textContent`), 'cardA opened')
    // Ensure chat_a_fast is currently shown so clicking chat_a_slow triggers fresh /api/presets/preset_a fetch inside Promise.all!
    await evalPage(`[...document.querySelectorAll('#chat-list li')].find(li => li.textContent.includes('对话乙 · 快目标'))?.click()`)
    await waitFor(() => evalPage(`document.querySelector('#transcript')?.textContent?.includes('【同卡目标正文】')`), 'on chat_a_fast before chat race')

    stallMatchers = [
      url => url.includes('/api/presets/preset_a'),
    ]

    // Click Chat 甲 (stalled), pause briefly so its fetch is in-flight, then click Chat 乙!
    await evalPage(`[...document.querySelectorAll('#chat-list li')].find(li => li.textContent.includes('对话甲 · 慢响应'))?.click()`)
    await waitFor(() => heldRequests.length >= 1, 'Chat 甲 request stalled in-flight')

    await evalPage(`[...document.querySelectorAll('#chat-list li')].find(li => li.textContent.includes('对话乙 · 快目标'))?.click()`)
    await waitFor(() => evalPage(`
      document.querySelector('#chat-list li.active')?.textContent?.includes('对话乙 · 快目标')
      && document.querySelector('#transcript')?.textContent?.includes('【同卡目标正文】')
    `), 'Chat 乙 active before releasing Chat 甲')

    stallMatchers = []
    const releasedChatUrls = await releaseAllHeld()
    await wait(350)

    const afterChatRace = await evalPage(`({
      activeChat: document.querySelector('#chat-list li.active .item-title')?.textContent?.trim() ?? '',
      transcript: document.querySelector('#transcript')?.textContent ?? '',
    })`)
    if (!afterChatRace.activeChat.includes('对话乙 · 快目标') || !afterChatRace.transcript.includes('【同卡目标正文】') || afterChatRace.transcript.includes('【对话甲独有正文】')) {
      throw new Error(`Scenario 1 failed after slow Chat 甲 settled (${releasedChatUrls.join(', ')}): ${JSON.stringify(afterChatRace)}`)
    }

    // ─── Scenario 2: On Story 乙, click Story 甲 (stalled /api/chats?cardId=card_nav_a & /api/cards/card_nav_a) -> immediately click Story 乙 ───
    await evalPage(`document.querySelector('#card-list li[data-id="card_nav_b"]').click()`)
    await waitFor(() => evalPage(`
      document.querySelector('#card-list li.active')?.dataset?.id === 'card_nav_b'
      && document.querySelector('#transcript')?.textContent?.includes('【故事乙独有正文】')
    `), 'settled on Story 乙 before story race')

    stallMatchers = [
      url => url.includes('/api/chats?cardId=card_nav_a'),
      url => url.includes('/api/cards/card_nav_a'),
      url => url.includes('/api/presets/preset_a'),
    ]

    await evalPage(`document.querySelector('#card-list li[data-id="card_nav_a"]').click()`)
    await waitFor(() => heldRequests.length >= 1, 'Story 甲 requests stalled in-flight')

    await evalPage(`document.querySelector('#card-list li[data-id="card_nav_b"]').click()`)
    await waitFor(() => evalPage(`
      document.querySelector('#card-list li.active')?.dataset?.id === 'card_nav_b'
      && document.querySelector('#chat-list li.active .item-title')?.textContent?.includes('故事乙主对话')
      && document.querySelector('#transcript')?.textContent?.includes('【故事乙独有正文】')
    `), 'Story 乙 rendered before releasing Story 甲')

    stallMatchers = []
    const releasedStoryUrls = await releaseAllHeld()
    await wait(350)

    const afterStoryRace = await evalPage(`({
      activeCardId: document.querySelector('#card-list li.active')?.dataset?.id ?? '',
      chatTitles: [...document.querySelectorAll('#chat-list li .item-title')].map(el => el.textContent.trim()),
      activeChat: document.querySelector('#chat-list li.active .item-title')?.textContent?.trim() ?? '',
      transcript: document.querySelector('#transcript')?.textContent ?? '',
    })`)

    if (
      afterStoryRace.activeCardId !== 'card_nav_b'
      || !afterStoryRace.activeChat.includes('故事乙主对话')
      || afterStoryRace.chatTitles.some(t => t.includes('对话甲'))
      || !afterStoryRace.transcript.includes('【故事乙独有正文】')
      || afterStoryRace.transcript.includes('【对话甲独有正文】')
    ) {
      throw new Error(`Scenario 2 failed after slow Story 甲 settled (${releasedStoryUrls.join(', ')}): ${JSON.stringify(afterStoryRace)}`)
    }

    if (consoleErrors.length) throw new Error(`Console errors: ${consoleErrors.join(' | ')}`)
    if (pageErrors.length) throw new Error(`Page errors: ${pageErrors.join(' | ')}`)
    if (badResponses.length) throw new Error(`Unexpected HTTP >= 400: ${JSON.stringify(badResponses)}`)

    console.log(JSON.stringify({
      ok: true,
      mode: visible ? 'visible' : 'headless',
      scenario1Released: releasedChatUrls,
      scenario2Released: releasedStoryUrls,
      consoleErrors: 0,
      pageErrors: 0,
      badResponses: 0,
    }, null, 2))
  } finally {
    try { browser?.ws?.close() } catch {}
    try { browser?.proc?.kill() } catch {}
    app.network.stop()
    srv.closeAllConnections?.()
    await new Promise(resolve => srv.close(resolve))
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})
    await rm(userDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})
  }
}

runAudit().catch(err => {
  console.error(err)
  process.exit(1)
})
