import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore } from '../server/store.mjs'
import { createApp } from '../server/http.mjs'
import { normalizeCard } from '../server/cards.mjs'
import { createChat } from '../server/chats.mjs'
import { createRulebooks } from '../server/game.mjs'

async function findBrowser() {
  const candidates = [
    process.env.CICA_BROWSER,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean)
  const { existsSync } = await import('node:fs')
  for (const p of candidates) if (existsSync(p)) return p
  throw new Error('No headless browser found')
}

async function launchCdp(browserPath) {
  const userDir = mkdtempSync(join(tmpdir(), 'cica-cdp-c-'))
  const port = 9422 + Math.floor(Math.random() * 500)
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
  throw new Error('Timed out waiting for CDP target')
}

async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let seq = 0
  const pending = new Map()
  const consoleErrors = []
  const pageErrors = []
  const failedHttp = []

  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else resolve(msg.result)
      return
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
      consoleErrors.push(msg.params.args?.map(a => a.value ?? a.description ?? '').join(' '))
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params?.exceptionDetails?.text || 'exceptionThrown')
    }
    if (msg.method === 'Network.responseReceived' && msg.params?.response?.status >= 400 && !msg.params?.response?.url?.includes('favicon')) {
      failedHttp.push(`${msg.params.response.status} ${msg.params.response.url}`)
    }
  })

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })

  const evalJs = async expr => {
    const res = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
    }
    return res.result?.value
  }

  const waitFor = async (predicateJs, timeout = 8000) => {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      const ok = await evalJs(predicateJs)
      if (ok) return ok
      await new Promise(r => setTimeout(r, 100))
    }
    const diag = await evalJs(`document.body?.innerText?.slice(0, 300)`).catch(() => '')
    throw new Error(`waitFor timed out: ${predicateJs}\nbody=${diag}\nerrors=${consoleErrors.join('; ')}\nhttp=${failedHttp.join('; ')}`)
  }

  return {
    send,
    evalJs,
    waitFor,
    consoleErrors,
    pageErrors,
    failedHttp,
    close: () => { try { ws.close() } catch {} },
  }
}

async function run() {
  const dataRoot = mkdtempSync(join(tmpdir(), 'cica-audit-c-'))
  const store = createStore(dataRoot, { subscription: false, lan: false })
  await store.init()
  const rulebooks = createRulebooks(store)

  const cardA = await store.saveCard({
    ...normalizeCard({ name: '夜车站台', first_mes: '雨落三号月台。' }),
    id: 'card_station',
    creation: {
      enabled: true,
      intro: '档案',
      questions: [
        { id: 'job', title: '职业身份', kind: 'text', target: 'background', varPath: '背景.职业' },
        { id: 'item', title: '行囊物件', kind: 'text', target: 'inventory', varPath: '背包' },
      ],
    },
    defaultCast: { playerActorId: '', actorIds: [] },
  })
  await store.saveCard({
    ...normalizeCard({ name: '下一站黎明', first_mes: '清晨列车进站。' }),
    id: 'card_next',
  })
  await rulebooks.change(cardA.id, () => ({
    level: 'light',
    system: 'modern',
    energyName: '精力',
    ranks: ['见习', '老手'],
  }))

  await store.actors.save(null, {
    id: 'actor_lu_existing',
    kind: 'npc',
    name: '陆沉',
    summary: '原有陆沉卡片简介',
    personality: '冷峻敏锐',
  })

  const chatA = await createChat(store, cardA.id, 0, null, {})
  chatA.title = '对话A'
  chatA.names = { ...chatA.names, user: '甲玩家' }
  chatA.nodes.uA = { id: 'uA', parent: 'root', role: 'user', text: '这是对话A的台词' }
  chatA.nodes.aA = { id: 'aA', parent: 'uA', role: 'assistant', text: '甲站长：欢迎来到对话A。' }
  chatA.nodes.root.sel = 'uA'
  chatA.nodes.uA.sel = 'aA'
  await store.saveChat(chatA)

  const chatB = await createChat(store, cardA.id, 0, null, {})
  chatB.title = '对话B'
  chatB.names = { ...chatB.names, user: '你' }
  chatB.creation = {
    questions: cardA.creation.questions,
    answers: { job: '夜班记者', item: '老式录音笔' },
  }
  chatB.nodes.root.state = { 背景: { 职业: '夜班记者' }, 背包: { 老式录音笔: 1 } }
  chatB.nodes.u1 = { id: 'u1', parent: 'root', role: 'user', text: '我走到窗口前。' }
  chatB.nodes.a1 = {
    id: 'a1',
    parent: 'u1',
    role: 'assistant',
    text: '周伯：深夜赶路可不好走。',
    state: { 背景: { 职业: '夜班记者' }, 背包: { 老式录音笔: 1, 古铜车票: 1 } },
  }
  chatB.nodes.u2 = { id: 'u2', parent: 'a1', role: 'user', text: '我顺着月台继续走。' }
  chatB.nodes.a2 = { id: 'a2', parent: 'u2', role: 'assistant', text: '陆沉：请出示证件。' }
  chatB.nodes.u2_alt = { id: 'u2_alt', parent: 'a1', role: 'user', text: '分支切换测试' }
  chatB.nodes.a2_alt = { id: 'a2_alt', parent: 'u2_alt', role: 'assistant', text: '黑影伪造者：我是旁支矛盾人物！' }
  chatB.nodes.root.sel = 'u1'
  chatB.nodes.u1.sel = 'a1'
  chatB.nodes.a1.sel = 'u2'
  chatB.nodes.u2.sel = 'a2'
  await store.saveChat(chatB)

  const app = createApp({ dataRoot, store })
  const server = await app.listen({ port: 0, host: '127.0.0.1' })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const browser = await findBrowser()
  const cdpInfo = await launchCdp(browser)
  const cdp = await connectCdp(cdpInfo.wsUrl)

  try {
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Network.enable')
    await cdp.send('Page.navigate', { url: `${baseUrl}/?t=${Date.now()}` })

    await cdp.waitFor(`Boolean(document.querySelector('#card-list li[data-id="card_station"]'))`)
    await cdp.evalJs(`document.querySelector('#card-list li[data-id="card_station"]').click()`)
    // Wait for initial auto-opened chat & chat list, then explicitly open 对话A on stage
    await cdp.waitFor(`[...document.querySelectorAll('.msg')].some(m => m.textContent.includes('周伯')) && [...document.querySelectorAll('#chat-list li')].some(li => li.textContent.includes('对话A')) && [...document.querySelectorAll('#chat-list li')].some(li => li.textContent.includes('对话B'))`)
    await cdp.evalJs(`(() => {
      const liA = [...document.querySelectorAll('#chat-list li')].find(li => li.textContent.includes('对话A'));
      liA.click();
    })()`)
    await cdp.waitFor(`document.querySelector('#chat-list li.active')?.textContent.includes('对话A') && [...document.querySelectorAll('.msg')].some(m => m.textContent.includes('甲站长'))`)

    // Click gear on Chat B while Chat A stays open on stage!
    await cdp.evalJs(`(() => {
      const liB = [...document.querySelectorAll('#chat-list li')].find(li => li.textContent.includes('对话B'));
      liB.querySelector('button[title="本局设定与人物"]').click();
    })()`)
    await cdp.waitFor(`Boolean(document.querySelector('dialog.story-console-dialog[open]'))`)

    // 1. Open Save Protagonist for Chat B, verify source = 对话B & generic prompt & cancel leaves 0 new PCs
    await cdp.evalJs(`(() => {
      const btn = [...document.querySelectorAll('dialog.story-console-dialog button')].find(b => b.textContent === '保存本局主角');
      btn.click();
    })()`)
    await cdp.waitFor(`Boolean(document.querySelector('dialog.cast-save-dialog[open]'))`)
    const pcPrevCheck = await cdp.evalJs(`(() => {
      const d = document.querySelector('dialog.cast-save-dialog[open]');
      const txt = d.textContent;
      return {
        hasSourceB: txt.includes('来源对话：对话B'),
        hasSourceA: txt.includes('对话A'),
        hasGenericPrompt: txt.includes('通用称呼'),
        hasNativeSheet: txt.includes('复制本局原生规则面板'),
        hasItems: d.innerHTML.includes('老式录音笔') || [...d.querySelectorAll('input')].some(i => i.value.includes('老式录音笔')),
      };
    })()`)
    assert.equal(pcPrevCheck.hasSourceB, true, 'PC preview must use Chat B')
    assert.equal(pcPrevCheck.hasSourceA, false, 'PC preview must not mix Chat A')
    assert.equal(pcPrevCheck.hasGenericPrompt, true)
    assert.equal(pcPrevCheck.hasNativeSheet, true)
    assert.equal(pcPrevCheck.hasItems, true)

    // Cancel -> 0 actors added
    await cdp.evalJs(`[...document.querySelectorAll('dialog.cast-save-dialog button')].find(b => b.textContent === '取消').click()`)
    await cdp.waitFor(`!document.querySelector('dialog.cast-save-dialog[open]')`)
    assert.equal((await store.actors.list()).length, 1)

    // Reopen and fill name -> Save PC
    await cdp.evalJs(`[...document.querySelectorAll('dialog.story-console-dialog button')].find(b => b.textContent === '保存本局主角').click()`)
    await cdp.waitFor(`Boolean(document.querySelector('dialog.cast-save-dialog[open]'))`)
    await cdp.evalJs(`(() => {
      const d = document.querySelector('dialog.cast-save-dialog[open]');
      const nameInput = d.querySelector('input[placeholder*="主角人物卡名称"]');
      nameInput.value = '林川';
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      [...d.querySelectorAll('button')].find(b => b.textContent === '确认保存主角').click();
    })()`)
    await cdp.waitFor(`!document.querySelector('dialog.cast-save-dialog[open]')`)
    const actorsAfterPc = await store.actors.list()
    assert.equal(actorsAfterPc.some(a => a.kind === 'pc' && a.name === '林川'), true)

    // 2. Open Save NPCs in Chat B console
    await cdp.evalJs(`[...document.querySelectorAll('dialog.story-console-dialog button')].find(b => b.textContent === '保存剧中人物').click()`)
    await cdp.waitFor(`Boolean(document.querySelector('dialog.cast-save-dialog[open]'))`)
    const npcTipCheck = await cdp.evalJs(`(() => {
      const txt = document.querySelector('dialog.cast-save-dialog[open]').textContent;
      return {
        hasSourceB: txt.includes('来源对话：对话B'),
        hasLu: txt.includes('陆沉'),
        hasLuDupWarn: txt.includes('人物库已有同名人物「陆沉」'),
        hasZhou: txt.includes('周伯'),
        hasSibling: txt.includes('黑影伪造者'),
        hasChatA: txt.includes('甲站长'),
      };
    })()`)
    assert.equal(npcTipCheck.hasSourceB, true)
    assert.equal(npcTipCheck.hasLu, true)
    assert.equal(npcTipCheck.hasLuDupWarn, true)
    assert.equal(npcTipCheck.hasZhou, true)
    assert.equal(npcTipCheck.hasSibling, false, 'sibling branch must not leak into NPC preview')
    assert.equal(npcTipCheck.hasChatA, false, 'Chat A must not leak into Chat B NPC preview')

    // Slice back to turn 1 (a1) -> only 周伯 remains, 陆沉 gone
    await cdp.evalJs(`(() => {
      const sel = document.querySelector('dialog.cast-save-dialog[open] .cast-save-branch-sel');
      sel.value = 'a1';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await cdp.waitFor(`!document.querySelector('dialog.cast-save-dialog[open] .cast-save-npc-list').textContent.includes('陆沉') && document.querySelector('dialog.cast-save-dialog[open] .cast-save-npc-list').textContent.includes('周伯')`)
    await cdp.evalJs(`(() => {
      const cards = [...document.querySelectorAll('dialog.cast-save-dialog[open] .cast-save-npc-card')];
      const zhou = cards.find(c => c.textContent.includes('周伯'));
      const cb = zhou?.querySelector('.cast-save-npc-head input[type="checkbox"]');
      if (cb && !cb.checked) cb.click();
      [...document.querySelectorAll('dialog.cast-save-dialog[open] button')].find(b => b.textContent === '确认保存所选人物').click();
    })()`)
    await cdp.waitFor(`!document.querySelector('dialog.cast-save-dialog[open]')`)

    // Reopen NPC modal at tip, select link for 陆沉, uncheck 周伯 (since 周伯 now is duplicate or uncheck it), save!
    await cdp.evalJs(`[...document.querySelectorAll('dialog.story-console-dialog button')].find(b => b.textContent === '保存剧中人物').click()`)
    await cdp.waitFor(`Boolean(document.querySelector('dialog.cast-save-dialog[open]')) && document.querySelector('dialog.cast-save-dialog[open]').textContent.includes('陆沉')`)
    await cdp.evalJs(`(() => {
      const cards = [...document.querySelectorAll('dialog.cast-save-dialog[open] .cast-save-npc-card')];
      for (const c of cards) {
        if (c.textContent.includes('周伯')) {
          const cb = c.querySelector('.cast-save-npc-head input[type="checkbox"]');
          cb.checked = false;
          cb.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (c.textContent.includes('陆沉')) {
          const cb = c.querySelector('.cast-save-npc-head input[type="checkbox"]');
          if (cb && !cb.checked) cb.click();
          const linkRadio = c.querySelector('input[type="radio"][value="link"]');
          linkRadio.click();
        }
      }
      [...document.querySelectorAll('dialog.cast-save-dialog[open] button')].find(b => b.textContent === '确认保存所选人物').click();
    })()`)
    await cdp.waitFor(`!document.querySelector('dialog.cast-save-dialog[open]')`)

    const luAfter = await store.actors.get('actor_lu_existing')
    assert.equal(luAfter.summary, '原有陆沉卡片简介', 'linked existing NPC summary stays untouched')
    assert.equal(luAfter.chronicle.length, 1)

    // Verify original bindings & defaultCast preserved
    const freshCardA = await store.getCard(cardA.id)
    assert.deepEqual(freshCardA.defaultCast, { playerActorId: '', actorIds: [] })
    const freshChatB = await store.getChat(chatB.id)
    assert.equal(freshChatB.playerActorId ?? '', '')
    assert.deepEqual(freshChatB.actorIds ?? [], [])

    // Close console modal, switch to Chat B, and verify topbar 「本局设定」 opens same controls
    await cdp.evalJs(`document.querySelector('dialog.story-console-dialog[open] .dialog-head button').click()`)
    await cdp.waitFor(`!document.querySelector('dialog.story-console-dialog[open]')`)
    await cdp.evalJs(`[...document.querySelectorAll('#chat-list li')].find(li => li.textContent.includes('对话B')).click()`)
    await cdp.waitFor(`document.querySelector('#chat-list li.active')?.textContent.includes('对话B') && [...document.querySelectorAll('.msg')].some(m => m.textContent.includes('周伯'))`)
    await cdp.evalJs(`document.querySelector('#story-console-btn').click()`)
    await cdp.waitFor(`Boolean(document.querySelector('dialog.story-console-dialog[open]'))`)
    const consoleBtns = await cdp.evalJs(`(() => {
      const txt = document.querySelector('dialog.story-console-dialog[open]').textContent;
      return txt.includes('保存本局主角') && txt.includes('保存剧中人物');
    })()`)
    assert.equal(consoleBtns, true)

    // Check overflow on viewport
    const overflow = await cdp.evalJs(`document.documentElement.scrollWidth > window.innerWidth`)
    assert.equal(overflow, false, 'unexpected horizontal overflow')

    assert.deepEqual(cdp.consoleErrors, [], `console errors: ${cdp.consoleErrors.join('; ')}`)
    assert.deepEqual(cdp.pageErrors, [], `page errors: ${cdp.pageErrors.join('; ')}`)
    assert.deepEqual(cdp.failedHttp, [], `HTTP >= 400: ${cdp.failedHttp.join('; ')}`)

    console.log('BATCH C AUDIT PASS: PC & NPC extraction/saving, Chat A/B isolation, early nodeId slice, namesake confirmation, idempotency, and topbar Story Console verified.')
  } finally {
    cdp.close()
    await cdpInfo.close()
    app.network.stop()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    try { rmSync(dataRoot, { recursive: true, force: true }) } catch {}
  }
}

run().catch(err => {
  console.error('BATCH C AUDIT FAILED:', err)
  process.exit(1)
})
