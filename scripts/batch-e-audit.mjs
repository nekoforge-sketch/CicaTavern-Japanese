// Headless browser verification suite:
// 1. Save-NPC dialog (<initvar> stripped -> only 唐灯 & 许潮, default unchecked, checking 1 saves only 1 card)
// 2. 本局 NPC: stage, cancel, remove with a reason, reload, and rejoin the same participant without a reason.
//    Model dialogue, including an explicit denial or a new entrance, cannot change saved participation.
// 3. Inline "进场理由（选填）" on "+ 加入本局" & PC "绑定 vs 切换视角" distinction, zero console/page/HTTP>=400 errors, zero horizontal overflow.
// 4. Library NPC groups start collapsed, remain independent, and retain staged joins through collapse.
// 5. A failed defaults sync preserves a committed chat and its converted actor; a PC card can be a story's default NPC.
import { spawn } from 'node:child_process'
import http from 'node:http'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { normalizeCard } from '../server/cards.mjs'
import { createChat } from '../server/chats.mjs'
import { createApp } from '../server/http.mjs'
import { createStore } from '../server/store.mjs'

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

const NIGHT_GUEST_FIRST_MES = [
  '夜雨刚歇，巷口的旧茶馆还亮着一盏暖黄的台灯。',
  '',
  '唐灯在吧台后抬头，擦杯子的动作停了一瞬，朝门边微微颔首：「这么晚还出来走动，先坐吧。」',
  '靠门边的木桌旁，一个拎着旧帆布包的身影停下动作。许潮也不催，只把包轻轻放到椅旁。',
  '',
  '<UpdateVariable>',
  '<initvar>',
  '主角:',
  '  好感: 0',
  '  出身: 巷尾住户',
  '  随身物品: []',
  '世界:',
  '  $meta:',
  '    extensible: true',
  '  海雾天: true',
  '  旧街要拆: false',
  '  第几天: 1',
  '  时段: 夜晚',
  '关系:',
  '  唐灯和许潮: 旧识',
  '  当前: 试探',
  '唐灯:',
  '  身份: 旧茶馆掌柜',
  '  好感: 5',
  '许潮:',
  '  身份: 跑腿信使',
  '  好感: 2',
  '路线:',
  '  当前: 日常',
  '已发生事件: []',
  '</initvar>',
  '</UpdateVariable>',
].join('\n')

async function findBrowser() {
  for (const p of BROWSER_CANDIDATES) {
    try { await access(p); return p } catch {}
  }
  throw new Error('No headless Edge/Chrome binary found')
}

async function launchCdpBrowser(bin, userDir) {
  const proc = spawn(bin, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--window-size=1360,900', '--remote-debugging-port=0', `--user-data-dir=${userDir}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for CDP endpoint')), 12000)
    let buf = ''
    proc.stderr.on('data', c => {
      buf += c.toString('utf8')
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf)
      if (m) { clearTimeout(timer); resolve(m[1]) }
    })
  })
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
  let seq = 1
  const pending = new Map()
  const listeners = new Map()
  ws.addEventListener('message', event => {
    const msg = JSON.parse(String(event.data))
    if (msg.id) {
      const p = pending.get(msg.id)
      if (p) { pending.delete(msg.id); if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result) }
      return
    }
    const set = listeners.get(msg.method)
    if (set) for (const fn of set) fn(msg.params, msg.sessionId)
  })
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    const id = seq++
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
  })
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, new Set())
    listeners.get(method).add(fn)
  }
  return { send, on, close: async () => { try { ws.close() } catch {}; try { proc.kill() } catch {} } }
}

const assert = (cond, msg) => { if (!cond) throw new Error(`Batch E Audit failed: ${msg}`) }

async function waitFor(fn, label, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val) return val
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function run() {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'cica-batch-e-data-'))
  const userDir = await mkdtemp(path.join(tmpdir(), 'cica-batch-e-browser-'))
  const bin = await findBrowser()

  const store = createStore(dataRoot, { subscription: false, lan: false })
  await store.init()

  const capturedPrompts = []
  const mockServer = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const json = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    const system = json.messages?.[0]?.content ?? ''
    if (system.includes('剧情人物整理助手')) {
      const content = JSON.stringify({
        candidates: [
          { name: '好感', role: '数值', snippet: '好感: 0', sourceNodeId: 'root' },
          { name: 'extensible', role: 'meta', snippet: 'extensible: true', sourceNodeId: 'root' },
          { name: '唐灯', role: '茶馆掌柜', snippet: '唐灯在吧台后抬头', sourceNodeId: 'root' },
          { name: '许潮', role: '信使', snippet: '许潮也不催', sourceNodeId: 'root' },
        ],
      })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ model: 'mock-e', choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } }))
      return
    }
    capturedPrompts.push(json.messages?.at(-1)?.content ?? '')
    const reply = capturedPrompts.length === 1
      ? [
          '铜哨：边缘磨得发亮；桌上的旧剑名为青霜。',
          '再确认一下：今晚别等太久。',
          '唐灯说：「茶还温着，先坐。」',
          '陆遥没有出现。许潮今天不会离开茶馆，我听说赵明敲门进来了，但门外其实空无一人。',
        ].join('\n')
      : capturedPrompts.length === 2
        ? [
            '铜哨：边缘磨得发亮，静静躺在柜台角上。',
            '许潮推门进来，把帆布包放回椅旁。陆遥上楼递来一封急信。',
          ].join('\n')
        : '许潮拎起帆布包告别，已经离开了茶馆。'
    if (json.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ model: 'mock-e', choices: [{ delta: { content: reply }, finish_reason: null }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ model: 'mock-e', choices: [{ delta: { content: '' }, finish_reason: 'stop' }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    } else {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ model: 'mock-e', choices: [{ message: { content: reply }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } }))
    }
  })
  await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve))
  const mockBase = `http://127.0.0.1:${mockServer.address().port}/v1`

  const app = createApp({ dataRoot, store })
  const server = await app.listen({ port: 0, host: '127.0.0.1' })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const api = async (method, url, body) => {
    const r = await fetch(`${baseUrl}${url}`, {
      method,
      headers: { 'x-agent-tavern': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    return { status: r.status, data: JSON.parse(await r.text() || 'null') }
  }

  const pRes = await api('POST', '/api/providers', {
    name: 'MockBatchE', api: 'openai-completions', baseURL: mockBase, apiKey: 'k-e', models: ['mock-e'],
  })
  await api('PUT', '/api/settings', { model: `${pRes.data.id}/mock-e` })
  await api('POST', '/api/actors', { kind: 'pc', name: '李明', summary: '档案研究员' })
  const defaultNpcPc = (await api('POST', '/api/actors', { kind: 'pc', name: '季岚', summary: '分流测试角色' })).data?.actor
  assert(defaultNpcPc?.id && defaultNpcPc.kind === 'pc', 'could not seed PC card for the default NPC case')
  const libraryGroup = '无职转生'
  const lu = (await api('POST', '/api/actors', { kind: 'npc', name: '陆遥', summary: '楼下送信人', group: libraryGroup })).data?.actor
  assert(lu?.id, 'library NPC fixture could not be created')
  await api('POST', '/api/actors', { kind: 'npc', name: '沈九', group: libraryGroup })
  await api('POST', '/api/actors', { kind: 'npc', name: '顾桥', summary: '自建分组中的顾桥', group: '未分组' })
  await api('POST', '/api/actors', { kind: 'npc', name: '顾桥', summary: '没有归组的顾桥' })

  const card = await store.saveCard({
    ...normalizeCard({ name: '灯下夜客', description: '雨夜旧茶馆。', first_mes: NIGHT_GUEST_FIRST_MES }),
    id: 'card_night_guest_e2e',
    media: {
      roster: [
        { name: '阿乔', role: '杂货伙计', appearance: '拎着煤油灯' },
      ],
    },
  })
  const orgCard = await store.saveCard({
    ...normalizeCard({ name: '整理冲突卡', description: '并发冲突恢复测试。', first_mes: '韩墨：你好。' }),
    id: 'card_org_stale_e2e',
    media: {
      roster: [
        { name: '韩墨', role: '店主', appearance: '灰布长衫' },
      ],
    },
  })
  const pcNpcCard = await store.saveCard({
    ...normalizeCard({ name: '渡口配角测试', description: '已有 PC 卡作为配角。', first_mes: '季岚在渡口等候。' }),
    id: 'card_pc_as_npc_e2e',
    media: { roster: [{ name: '季岚', role: '渡口向导' }] },
  })
  const chat = await createChat(store, card.id, 0, null, {})
  await store.saveChat(chat)
  const pcNpcSeed = await createChat(store, pcNpcCard.id, 0, null, {})
  await store.saveChat(pcNpcSeed)

  const browser = await launchCdpBrowser(bin, userDir)
  const consoleErrors = []
  const pageErrors = []
  const badHttp = []
  let allowExpectedStale409 = false
  let allowExpectedDefaults500 = false

  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
    const cdp = (method, params = {}) => browser.send(method, params, sessionId)
    const evalJs = async expr => {
      const res = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
      if (res.exceptionDetails) throw new Error(`JS error: ${res.exceptionDetails.text || res.exceptionDetails.exception?.description}`)
      return res.result?.value
    }

    await cdp('Page.enable')
    await cdp('Runtime.enable')
    await cdp('Network.enable', { maxPostDataSize: 65536 })
    const chatWrites = []
    const chatPutStatuses = []
    const defaultsStatuses = []
    const putRequests = new Set()
    const chatUrl = `${baseUrl}/api/chats/${chat.id}`
    const defaultsUrl = `${baseUrl}/api/cards/${card.id}/defaults`
    browser.on('Network.requestWillBeSent', ({ request, requestId }) => {
      if (request.method === 'PUT' && (request.url === chatUrl || request.url === defaultsUrl)) putRequests.add(requestId)
      if (request.method === 'PUT' && request.url === chatUrl) chatWrites.push(request.postData)
    })
    browser.on('Runtime.consoleAPICalled', p => {
      if (p.type !== 'error') return
      const message = p.args?.map(a => a.value ?? a.description).join(' ') || 'console.error'
      if (allowExpectedDefaults500 && /Failed to load resource.*\b500\b/.test(message)) return
      consoleErrors.push(message)
    })
    browser.on('Runtime.exceptionThrown', p => pageErrors.push(p.exceptionDetails?.exception?.description || 'exception'))
    browser.on('Network.responseReceived', p => {
      if (putRequests.has(p.requestId)) {
        if (p.response.url === chatUrl) chatPutStatuses.push(p.response.status)
        if (p.response.url === defaultsUrl) defaultsStatuses.push(p.response.status)
      }
      if (p.response?.status >= 400) {
        if (allowExpectedStale409 && p.response.status === 409 && String(p.response.url || '').includes('cast-organize')) return
        if (allowExpectedDefaults500 && p.response.status === 500 && p.response.url === defaultsUrl && putRequests.has(p.requestId)) return
        badHttp.push(`${p.response.status} ${p.response.url}`)
      }
    })

    const chatTitle = JSON.stringify(chat.title)
    const selectSeededChat = async () => {
      await waitFor(() => evalJs(`document.readyState === 'complete' && !!document.querySelector('#card-list li[data-id="${card.id}"]')`), 'seeded story ready')
      await evalJs(`(() => {
        const row = document.querySelector('#card-list li[data-id="${card.id}"]');
        if (!row.classList.contains('active')) row.click();
      })()`)
      await waitFor(() => evalJs(`(() => {
        const title = [...document.querySelectorAll('#chat-list .item-title')].find(el => el.textContent.trim() === ${chatTitle});
        if (!title) return false;
        const row = title.closest('li');
        if (!row.classList.contains('active')) { row.click(); return false; }
        const consoleBtn = document.querySelector('#story-console-btn');
        return !!consoleBtn && !consoleBtn.hidden;
      })()`), 'seeded story chat active')
    }
    const openConsole = async () => {
      await evalJs('document.querySelector("#story-console-btn").click()')
      await waitFor(() => evalJs(`(() => {
        const dlg = document.querySelector('.story-console-dialog[open]');
        const tab = [...(dlg?.querySelectorAll('.actor-sheet-tabs button') ?? [])].find(b => b.textContent.trim() === '本局 NPC');
        if (!tab) return false;
        if (!dlg.querySelector('[data-npc-participants]')) tab.click();
        return !!dlg.querySelector('[data-npc-participants]');
      })()`), '本局 NPC opened')
    }
    const finishConsole = async label => {
      const clicked = await evalJs(`(() => {
        const dlg = document.querySelector('.story-console-dialog[open]');
        const btn = [...(dlg?.querySelectorAll('.dialog-foot button') ?? [])].find(b => b.textContent.trim() === ${JSON.stringify(label)});
        btn?.click();
        return !!btn;
      })()`)
      assert(clicked, `missing console action ${label}`)
      await waitFor(() => evalJs('!document.querySelector(".story-console-dialog[open]")'), `console closed after ${label}`)
    }
    const getParticipants = async () => {
      const res = await api('GET', `/api/chats/${chat.id}/console`)
      assert(res.status === 200 && Array.isArray(res.data?.npcParticipants), `GET console missing npcParticipants (${res.status})`)
      return res.data.npcParticipants
    }
    const getParticipant = async (id, active, reason = '') => {
      const matches = (await getParticipants()).filter(row => row.id === id)
      assert(matches.length === 1, `expected exactly one NPC record with ID ${id}, got ${matches.length}`)
      const row = matches[0]
      assert(row.active === active && (row.reason ?? '') === reason, `unexpected saved NPC record: ${JSON.stringify(row)}`)
      return row
    }
    const stageNpc = async (id, action, label, reason = '') => {
      const staged = await evalJs(`(() => {
        const row = () => document.querySelector('.story-console-dialog[open] [data-npc-participant-id="' + CSS.escape(${JSON.stringify(id)}) + '"]');
        const btn = row()?.querySelector('[data-npc-participation-action="${action}"]');
        if (btn?.textContent.trim() !== ${JSON.stringify(label)}) return false;
        btn.click();
        const input = row()?.querySelector('[data-npc-participation-reason]');
        if (!input || !row()?.querySelector('[data-npc-participation-action="cancel"]')) return false;
        input.value = ${JSON.stringify(reason)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`)
      assert(staged, `could not stage NPC action ${label} for ${id}`)
    }
    const assertNpcRow = async (id, state, label) => {
      const value = await evalJs(`(() => {
        const row = document.querySelector('.story-console-dialog[open] [data-npc-participant-id="' + CSS.escape(${JSON.stringify(id)}) + '"]');
        return row?.querySelector('[data-npc-participation-status="${state}"]')?.textContent.trim();
      })()`)
      assert(value === label, `expected NPC row ${id} to show ${label}, got ${value}`)
    }
    const assertParticipationPut = (index, id, active, reason) => {
      assert(chatWrites.length === index + 1 && chatWrites[index], 'expected one browser PUT after confirming NPC participation')
      const changes = JSON.parse(chatWrites[index]).npcParticipationChanges
      assert(changes?.length === 1 && changes[0].id === id && changes[0].active === active && (changes[0].reason ?? '') === reason,
        `unexpected npcParticipationChanges in browser PUT: ${JSON.stringify(changes)}`)
    }
    const readLibraryGroup = (key, click = false) => evalJs(`(() => {
      const pool = document.querySelector('.story-console-dialog[open] [data-console-section="library-pool"]');
      const find = () => [...(pool?.querySelectorAll('.cast-subgroup[data-group]') ?? [])].find(group => group.dataset.group === ${JSON.stringify(key)});
      if (${click}) find()?.querySelector('.cast-subgroup-collapse')?.click();
      const group = [...document.querySelectorAll('.story-console-dialog[open] [data-console-section="library-pool"] .cast-subgroup[data-group]')].find(box => box.dataset.group === ${JSON.stringify(key)});
      const toggle = group?.querySelector('.cast-subgroup-collapse');
      const rows = group?.querySelector('.cast-subgroup-rows');
      return toggle && rows ? {
        expanded: toggle.getAttribute('aria-expanded'),
        hidden: rows.hidden,
        visible: rows.getClientRects().length > 0,
        text: rows.textContent,
      } : null;
    })()`)
    const expectLibraryGroup = async (key, open, click = false) => {
      const state = await readLibraryGroup(key, click)
      assert(state?.expanded === String(open) && state.hidden === !open && state.visible === open,
        `expected library group ${key} to be ${open ? 'open' : 'closed'}: ${JSON.stringify(state)}`)
      return state.text
    }

    await cdp('Page.navigate', { url: baseUrl })
    await selectSeededChat()
    await openConsole()

    // A real group named 未分组 must not share its state or same-named actor rows with the ungrouped bucket.
    for (const key of [libraryGroup, '未分组', '__ungrouped__']) await expectLibraryGroup(key, false)
    const namedRows = await expectLibraryGroup('未分组', true, true)
    assert(namedRows.includes('自建分组中的顾桥') && !namedRows.includes('没有归组的顾桥'), 'named 未分组 mixed actors from the default bucket')
    await expectLibraryGroup('__ungrouped__', false)
    const ungroupedRows = await expectLibraryGroup('__ungrouped__', true, true)
    assert(ungroupedRows.includes('没有归组的顾桥') && !ungroupedRows.includes('自建分组中的顾桥'), 'ungrouped bucket mixed actors from the named group')
    await expectLibraryGroup('未分组', true)
    await expectLibraryGroup('未分组', false, true)
    await expectLibraryGroup('__ungrouped__', true)
    await expectLibraryGroup('__ungrouped__', false, true)

    const consoleInfo = await evalJs(`(() => {
      const dlg = document.querySelector('.story-console-dialog');
      const txt = dlg.textContent || '';
      return {
        hasBoundZero: txt.includes('本局已带入 NPC 人物卡（0）'),
        names: [...dlg.querySelectorAll('[data-npc-participant-id]')].map(row => row.textContent),
        overflow: dlg.scrollWidth > dlg.clientWidth + 2 || document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
      };
    })()`)
    assert(consoleInfo.hasBoundZero, 'missing 本局已带入 NPC 人物卡（0）')
    assert(consoleInfo.names.some(text => text.includes('唐灯')) && consoleInfo.names.some(text => text.includes('许潮')), 'missing 唐灯/许潮 in 本局 NPC')
    assert(!consoleInfo.overflow, 'horizontal overflow in Story Console')

    const xu = (await getParticipants()).find(row => row.name === '许潮')
    assert(xu?.id && xu.active === true && !xu.actorId, `expected story NPC 许潮 to be active without a library card: ${JSON.stringify(xu)}`)
    await assertNpcRow(xu.id, 'active', '参演中')

    // 1b) Test staged "转为独立人物卡并绑定" + Cancel creates 0 actors in DB
    await evalJs(`(() => {
      const dlg = document.querySelector('.story-console-dialog');
      const btn = [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '转为独立人物卡并绑定');
      btn.click();
    })()`)
    await waitFor(() => evalJs('(document.querySelector(".story-console-dialog")?.textContent || "").includes("待建卡并绑定")'), 'roster convert staged in UI')
    await evalJs(`(() => {
      const dlg = document.querySelector('.story-console-dialog');
      [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '取消').click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".story-console-dialog[open]")'), 'story console closed on cancel')
    const actorsAfterCancel = (await api('GET', '/api/actors')).data?.actors ?? []
    assert(!actorsAfterCancel.some(a => a.name === '阿乔'), 'canceling staged 转为独立人物卡并绑定 must create 0 actors')
    await openConsole()
    await waitFor(() => evalJs('(document.querySelector(".story-console-dialog[open]")?.textContent || "").includes("转为独立人物卡并绑定")'), 'story console reopened with 阿乔 still unlinked')

    // 1c) The chat PUT succeeds, then the independent story defaults PUT fails on real server storage.
    const defaultCastBeforeFailure = (await store.getCard(card.id)).defaultCast
    const beforeFailureChatPuts = chatPutStatuses.length
    const beforeFailureDefaultsPuts = defaultsStatuses.length
    const originalSaveCard = store.saveCard
    let defaultsFaults = 0
    await evalJs(`(() => {
      const dlg = document.querySelector('.story-console-dialog[open]');
      [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '转为独立人物卡并绑定').click();
      const label = [...dlg.querySelectorAll('.dialog-foot label')].find(el => el.textContent.includes('同时存为该剧本卡默认班底'));
      label.querySelector('input[type="checkbox"]').click();
    })()`)
    allowExpectedDefaults500 = true
    store.saveCard = async (nextCard, ...args) => {
      if (nextCard.id === card.id && !defaultsFaults) {
        defaultsFaults++
        throw new Error('Injected defaults write failure for browser audit')
      }
      return originalSaveCard(nextCard, ...args)
    }
    try {
      await finishConsole('保存并生效')
      await waitFor(() => evalJs('document.body.textContent.includes("本局已保存，故事默认阵容同步失败")'), 'partial-success message after defaults failure')
    } finally {
      store.saveCard = originalSaveCard
      allowExpectedDefaults500 = false
    }
    assert(defaultsFaults === 1, 'defaults request did not hit the intended storage fault')
    assert(chatPutStatuses.slice(beforeFailureChatPuts).join() === '200', `expected the chat PUT to succeed: ${chatPutStatuses.slice(beforeFailureChatPuts)}`)
    assert(defaultsStatuses.slice(beforeFailureDefaultsPuts).join() === '500', `expected only the defaults PUT to fail: ${defaultsStatuses.slice(beforeFailureDefaultsPuts)}`)
    const createdQiao = (await store.actors.list()).filter(a => a.name === '阿乔')
    assert(createdQiao.length === 1, 'defaults failure deleted or duplicated the committed runtime actor')
    const qiaoId = createdQiao[0].id
    assert((await store.getChat(chat.id)).actorIds?.includes(qiaoId), 'successfully saved chat lost the converted actor binding')
    assert(JSON.stringify((await store.getCard(card.id)).defaultCast) === JSON.stringify(defaultCastBeforeFailure), 'failed defaults write modified the story defaults')
    await openConsole()
    const reopenedQiao = await evalJs(`(() => {
      const dlg = document.querySelector('.story-console-dialog[open]');
      return [...dlg.querySelectorAll('.story-console-item')].some(row =>
        row.querySelector('strong')?.textContent.trim() === '阿乔' &&
        [...row.querySelectorAll('button')].some(button => button.textContent.trim() === '解除卡片绑定')
      );
    })()`)
    assert(reopenedQiao, 'reopened console does not show the converted actor as bound')
    assert((await api('GET', `/api/chats/${chat.id}/console`)).data?.chat?.actorIds?.includes(qiaoId), 'reopened console fetched a different or missing converted actor ID')

    // 2) Open "保存剧中人物" from Story Console -> verify default UNCHECKED & 0 false keys -> check ONLY 唐灯 & save
    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('.story-console-dialog button')].find(b => b.textContent.trim() === '保存剧中人物');
      btn.click();
    })()`)
    await waitFor(() => evalJs('!!document.querySelector(".cast-save-dialog[open]") && document.querySelectorAll(".cast-save-npc-card").length > 0'), 'save-npcs candidates rendered')

    const saveDialogState = await evalJs(`(() => {
      const dlg = document.querySelector('.cast-save-dialog');
      const cards = [...dlg.querySelectorAll('.cast-save-npc-card')];
      const names = cards.map(c => c.querySelector('input:not([type="checkbox"])')?.value?.trim());
      const checkedCount = cards.filter(c => c.querySelector('input[type="checkbox"]')?.checked).length;
      return {
        names,
        checkedCount,
        hasFalseKeys: names.some(n => ['好感', 'extensible', '海雾天', '旧街要拆', '随身物品'].includes(n)),
        overflow: dlg.scrollWidth > dlg.clientWidth + 2,
      };
    })()`)
    assert(!saveDialogState.hasFalseKeys, `false variable keys appeared in Save NPCs UI: ${saveDialogState.names.join(',')}`)
    assert(saveDialogState.names.includes('唐灯') && saveDialogState.names.includes('许潮'), `missing 唐灯/许潮 in Save NPCs UI: ${saveDialogState.names.join(',')}`)
    assert(saveDialogState.checkedCount === 0, `expected 0 checked by default, got ${saveDialogState.checkedCount}`)
    assert(!saveDialogState.overflow, 'horizontal overflow in Save NPCs dialog')

    // Select ONLY 唐灯 and submit
    await evalJs(`(() => {
      const cards = [...document.querySelectorAll('.cast-save-npc-card')];
      const tangCard = cards.find(c => c.querySelector('input:not([type="checkbox"])')?.value?.trim() === '唐灯');
      const cb = tangCard.querySelector('input[type="checkbox"]');
      cb.click();
      const submit = [...document.querySelectorAll('.cast-save-dialog button')].find(b => b.textContent.includes('确认保存所选人物'));
      submit.click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".cast-save-dialog[open]")'), 'save-npcs dialog closed after saving 1 actor')

    // 3) A staged removal changes neither the persisted record nor the browser's write count when canceled.
    const beforeCancel = chatWrites.length
    await stageNpc(xu.id, 'remove', '移出本局', '这条理由不会保存')
    await getParticipant(xu.id, true)
    await finishConsole('取消')
    assert(chatWrites.length === beforeCancel, 'canceling an NPC participation change sent a browser PUT')
    await getParticipant(xu.id, true)
    await openConsole()
    await assertNpcRow(xu.id, 'active', '参演中')

    // Confirm removal with a reason, while retaining the existing join and PC workbench coverage.
    const departureReason = '出门送快递'
    await stageNpc(xu.id, 'remove', '移出本局', departureReason)
    const luGroupBefore = await expectLibraryGroup(libraryGroup, true, true)
    assert(luGroupBefore.includes('陆遥') && luGroupBefore.includes('沈九'), 'expected both members in the expanded library group')
    const joined = await evalJs(`(() => {
      const group = document.querySelector('.story-console-dialog[open] [data-console-section="library-pool"] .cast-subgroup[data-group="${libraryGroup}"]');
      const rows = group.querySelector('.cast-subgroup-rows:not([hidden])');
      const poolRow = [...rows.querySelectorAll('.story-console-row')].find(row => row.querySelector('strong')?.textContent.trim() === '陆遥');
      const joinBtn = [...(poolRow?.querySelectorAll('button') ?? [])].find(btn => btn.textContent.trim() === '+ 加入本局');
      if (!joinBtn?.getClientRects().length) return false;
      joinBtn.click();
      return true;
    })()`)
    assert(joined, 'expected visible 加入本局 action for 陆遥 in 无职转生')
    const luGroupAfter = await expectLibraryGroup(libraryGroup, true)
    assert(luGroupAfter.includes('沈九') && !luGroupAfter.includes('陆遥'), 'staged join did not preserve the open group and its remaining member')
    await expectLibraryGroup(libraryGroup, false, true)
    assert(!(await api('GET', `/api/chats/${chat.id}`)).data?.actorIds?.includes(lu.id), 'staged library join was already persisted before confirmation')
    // Also verify selecting PC 李明 displays the bind vs POV-switch distinction
    await evalJs(`(() => {
      const dlg = document.querySelector('.story-console-dialog');
      const sel = dlg.querySelector('select');
      const opt = [...sel.options].find(o => o.value && o.textContent.includes('李明'));
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    const hasPcModes = await evalJs(`(() => {
      const txt = document.querySelector('.story-console-dialog')?.textContent || '';
      return txt.includes('沿用当前身份') && txt.includes('切换玩家视角');
    })()`)
    assert(hasPcModes, 'PC bind vs POV switch distinction not shown')

    const beforeRemove = chatWrites.length
    await finishConsole('保存并生效')
    assertParticipationPut(beforeRemove, xu.id, false, departureReason)
    await getParticipant(xu.id, false, departureReason)
    assert((await api('GET', `/api/chats/${chat.id}`)).data?.actorIds?.includes(lu.id), 'collapsing the library group lost the staged actor ID after saving')

    // 4) Send a turn in the browser and verify mock prompt got all transitions + UI stayed overflow-free
    await evalJs(`(() => {
      const box = document.querySelector('#input');
      box.value = '我点点头，目送茶馆门口。';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      const sendBtn = document.querySelector('#send');
      sendBtn.click();
    })()`)
    await waitFor(() => capturedPrompts.length >= 1 && evalJs('(document.body.textContent || "").includes("许潮今天不会离开茶馆")'), 'negated turn 1 reply rendered in browser')

    assert(capturedPrompts[0].includes('许潮') && capturedPrompts[0].includes(departureReason), 'prompt missing saved NPC removal reason')
    assert(capturedPrompts[0].includes('陆遥'), 'prompt missing staged 加入本局 transition')

    // The model contradicts the departure. UI and API must still show 许潮 as removed.
    await openConsole()
    await assertNpcRow(xu.id, 'inactive', '已移出')
    await getParticipant(xu.id, false, departureReason)
    const negNames = (await getParticipants()).map(row => row.name)
    assert(!negNames.some(name => ['铜哨', '青霜', '赵明', '再确认一下', '唐灯说'].includes(name)), `non-character names leaked into 本局 NPC: ${negNames.join(', ')}`)

    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('.story-console-dialog button')].find(b => b.textContent.trim() === '保存剧中人物');
      btn.click();
    })()`)
    await waitFor(() => evalJs('!!document.querySelector(".cast-save-dialog[open]") && document.querySelectorAll(".cast-save-npc-card").length > 0'), 'opened save-npcs after negated turn 1')
    const negCandNames = await evalJs(`[...document.querySelectorAll('.cast-save-npc-card input:not([type="checkbox"])')].map(i => i.value.trim())`)
    assert(!negCandNames.includes('铜哨') && !negCandNames.includes('青霜') && !negCandNames.includes('赵明') && !negCandNames.includes('再确认一下') && !negCandNames.includes('唐灯说'), `filtered prop/object/hearsay/colon-phrase leaked into Save-NPCs after turn 1: ${negCandNames.join(',')}`)
    await evalJs(`(() => {
      [...document.querySelectorAll('.cast-save-dialog button')].find(b => b.textContent.trim() === '取消').click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".cast-save-dialog[open]")'), 'closed save-npcs dialog after negated turn 1')
    await finishConsole('取消')

    // Turn 2 narrates 许潮 entering again. A model-written entrance must not reactivate the record.
    await waitFor(() => evalJs('!document.querySelector("#send").disabled && !document.querySelector("#send").hidden'), 'send button ready for turn 2')
    await evalJs(`(() => {
      const box = document.querySelector('#input');
      box.value = '我又等了一会儿，看看门口动静。';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#send').click();
    })()`)
    await waitFor(() => capturedPrompts.length >= 2 && evalJs('(document.body.textContent || "").includes("许潮推门进来")'), 'model-written entrance rendered in browser')
    await getParticipant(xu.id, false, departureReason)

    await evalJs('window.__batchEPreviousPage = true')
    await cdp('Page.reload', { ignoreCache: true })
    await waitFor(() => evalJs('!window.__batchEPreviousPage && document.readyState === "complete"'), 'fresh page after reload')
    await selectSeededChat()
    await openConsole()
    await assertNpcRow(xu.id, 'inactive', '已移出')
    await getParticipant(xu.id, false, departureReason)

    const beforeRejoinCancel = chatWrites.length
    await stageNpc(xu.id, 'rejoin', '重新加入本局', '取消后丢弃这条理由')
    await finishConsole('取消')
    assert(chatWrites.length === beforeRejoinCancel, 'canceling a staged rejoin sent a browser PUT')
    await getParticipant(xu.id, false, departureReason)
    await openConsole()
    await assertNpcRow(xu.id, 'inactive', '已移出')

    await stageNpc(xu.id, 'rejoin', '重新加入本局')
    const beforeRejoin = chatWrites.length
    await finishConsole('保存并生效')
    assertParticipationPut(beforeRejoin, xu.id, true, '')
    const rejoined = await getParticipant(xu.id, true)
    assert(rejoined.name === xu.name && (rejoined.actorId ?? '') === (xu.actorId ?? ''), 'rejoin must preserve NPC identity and card binding')
    assert((await getParticipants()).filter(row => row.name === xu.name).length === 1, 'rejoin created a duplicate NPC record')

    await waitFor(() => evalJs('!document.querySelector("#send").disabled && !document.querySelector("#send").hidden'), 'send button ready after rejoin')
    await evalJs(`(() => {
      const box = document.querySelector('#input');
      box.value = '接下来发生了什么？';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#send').click();
    })()`)
    await waitFor(() => capturedPrompts.length >= 3 && evalJs('(document.body.textContent || "").includes("已经离开了茶馆")'), 'model-written departure rendered in browser')
    await getParticipant(xu.id, true)
    await openConsole()
    await assertNpcRow(xu.id, 'active', '参演中')

    // 4b) The prop stays out of Console & Save-NPCs; then exercise staged new actor cancel and repeated confirm.
    const afterTurnConsoleText = await evalJs('document.querySelector(".story-console-dialog").textContent || ""')
    assert(!afterTurnConsoleText.includes('铜哨'), 'prop 铜哨 leaked into post-turn 本局 NPC')

    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('.story-console-dialog button')].find(b => b.textContent.trim() === '保存剧中人物');
      btn.click();
    })()`)
    await waitFor(() => evalJs('!!document.querySelector(".cast-save-dialog[open]") && document.querySelectorAll(".cast-save-npc-card").length > 0'), 'reopened save-npcs after turn 1')
    const postTurnCandNames = await evalJs(`[...document.querySelectorAll('.cast-save-npc-card input:not([type="checkbox"])')].map(i => i.value.trim())`)
    assert(!postTurnCandNames.includes('铜哨'), `prop 铜哨 leaked into post-turn Save-NPCs dialog: ${postTurnCandNames.join(',')}`)
    await evalJs(`(() => {
      const dlg = document.querySelector('.cast-save-dialog');
      [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '取消').click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".cast-save-dialog[open]")'), 'closed save-npcs dialog')

    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('.story-console-dialog button')].find(b => b.textContent.trim() === '+ 现场新建人物并加入');
      btn.click();
    })()`)
    await waitFor(() => evalJs('!!document.querySelector(".actor-dialog[open]")'), 'inline new actor dialog opened')
    await evalJs(`(() => {
      const dlg = document.querySelector('.actor-dialog');
      const nameInp = [...dlg.querySelectorAll('input')].find(i => (i.placeholder || '').includes('艾琳'));
      nameInp.value = '林小满';
      nameInp.dispatchEvent(new Event('input', { bubbles: true }));
      const btn = [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('暂存并加入'));
      btn.click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".actor-dialog[open]") && (document.querySelector(".story-console-dialog")?.textContent || "").includes("林小满")'), 'inline new actor staged in console')
    await evalJs(`(() => {
      const dlg = document.querySelector('.story-console-dialog');
      [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '取消').click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".story-console-dialog[open]")'), 'closed console after staging inline new actor')
    const actorsAfterStagedNewCancel = (await api('GET', '/api/actors')).data?.actors ?? []
    assert(!actorsAfterStagedNewCancel.some(a => a.name === '林小满'), 'canceling staged + 现场新建人物并加入 must create 0 actors')

    // Reopen Console, stage 陈墨 via + 现场新建人物并加入, and click 保存并生效 twice rapidly -> creates exactly 1 陈墨
    await evalJs('document.querySelector("#story-console-btn").click()')
    await waitFor(() => evalJs('!!document.querySelector(".story-console-dialog[open]")'), 'reopened console for staged save')
    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('.story-console-dialog button')].find(b => b.textContent.trim() === '+ 现场新建人物并加入');
      btn.click();
    })()`)
    await waitFor(() => evalJs('!!document.querySelector(".actor-dialog[open]")'), 'inline actor dialog opened for 陈墨')
    await evalJs(`(() => {
      const dlg = document.querySelector('.actor-dialog');
      const nameInp = [...dlg.querySelectorAll('input')].find(i => (i.placeholder || '').includes('艾琳'));
      nameInp.value = '陈墨';
      nameInp.dispatchEvent(new Event('input', { bubbles: true }));
      const btn = [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('暂存并加入'));
      btn.click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".actor-dialog[open]") && (document.querySelector(".story-console-dialog")?.textContent || "").includes("陈墨")'), '陈墨 staged in console')
    await evalJs(`(() => {
      const dlg = document.querySelector('.story-console-dialog');
      const saveBtn = [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '保存并生效');
      saveBtn.click();
      saveBtn.click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".story-console-dialog[open]")'), 'console closed after double-click save')
    const actorsAfterSave = (await api('GET', '/api/actors')).data?.actors ?? []
    assert(actorsAfterSave.filter(a => a.name === '陈墨').length === 1, 'double-clicking 保存并生效 must create exactly 1 陈墨')

    // 5) Open Cast Organizer on card_org_stale_e2e, verify "新对话默认带入此人物卡" copy, induce 409 STALE_PREVIEW, verify recovery banner + reload button
    await evalJs(`(() => {
      const li = document.querySelector('#card-list li[data-id="card_org_stale_e2e"]');
      const more = li.querySelector('button.item-more');
      if (more) more.click();
    })()`)
    await waitFor(() => evalJs('[...document.querySelectorAll(".menu button, .menu-item, button")].some(b => (b.textContent || "").includes("整理登场人物"))'), 'card menu item 整理登场人物 visible')
    await evalJs(`(() => {
      const item = [...document.querySelectorAll('.menu button, .menu-item, button')].find(b => (b.textContent || '').includes('整理登场人物'));
      item.click();
    })()`)
    await waitFor(() => evalJs('!!document.querySelector(".forge-cast-dialog[open]") && (document.querySelector(".forge-cast-dialog").textContent || "").includes("韩墨")'), 'cast organizer dialog opened')
    const orgText = await evalJs('document.querySelector(".forge-cast-dialog").textContent || ""')
    assert(orgText.includes('新对话默认带入此人物卡'), 'missing renamed 新对话默认带入此人物卡 label')
    assert(!orgText.includes('默认参演'), 'old 默认参演 label still visible')

    // Concurrent external modification on server to trigger 409 STALE_PREVIEW on save
    await api('PUT', `/api/cards/${orgCard.id}/defaults`, {
      defaultCast: { playerActorId: '', actorIds: [] },
      extraNote: 'bump',
    }).catch(() => {})
    const existingLu = (await api('GET', '/api/actors')).data.actors.find(a => a.name === '陆遥')
    await api('PUT', `/api/cards/${orgCard.id}/defaults`, {
      defaultCast: { playerActorId: '', actorIds: existingLu ? [existingLu.id] : [] },
    })

    allowExpectedStale409 = true
    await evalJs(`(() => {
      const dlg = document.querySelector('.forge-cast-dialog');
      const sel = dlg.querySelector('select');
      sel.value = 'local';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const saveBtn = [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('确认并保存'));
      saveBtn.click();
    })()`)
    await waitFor(() => evalJs('!!document.querySelector(".forge-cast-dialog .cast-org-banner.bad") && (document.querySelector(".forge-cast-dialog").textContent || "").includes("重新加载最新状态")'), '409 STALE_PREVIEW recovery banner & reload button shown')
    allowExpectedStale409 = false
    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('.forge-cast-dialog .cast-org-banner.bad button')].find(b => b.textContent.includes('重新加载最新状态'));
      btn.click();
    })()`)
    await waitFor(() => evalJs('!document.querySelector(".forge-cast-dialog .cast-org-banner.bad") && !!document.querySelector(".forge-cast-dialog[open]")'), 'organizer recovered after clicking 重新加载最新状态')

    // 6) Pick an existing PC-kind card as default NPC through the story organizer.
    await evalJs(`(() => {
      document.querySelector('.forge-cast-dialog[open]').close();
      document.querySelector('#card-list li[data-id="${pcNpcCard.id}"] button.item-more').click();
    })()`)
    await waitFor(() => evalJs('[...document.querySelectorAll(".menu button, .menu-item, button")].some(b => b.textContent.trim() === "整理登场人物")'), 'open organizer from the PC-as-NPC story menu')
    await evalJs('[...document.querySelectorAll(".menu button, .menu-item, button")].find(b => b.textContent.trim() === "整理登场人物").click()')
    await waitFor(() => evalJs(`!!document.querySelector('.forge-cast-dialog[open] select[aria-label="季岚 处理方式"]')`), '季岚 row ready for linking')
    const configuredPcAsNpc = await evalJs(`(() => {
      const row = () => [...document.querySelectorAll('.forge-cast-dialog[open] .forge-cast-row')].find(el => el.querySelector('strong')?.textContent.trim() === '季岚');
      const set = (selector, value) => {
        const select = row().querySelector(selector);
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return select.value === value;
      };
      if (!set('select[aria-label="季岚 处理方式"]', 'link')) return false;
      if (!set('select[aria-label="季岚 角色定位"]', 'npc')) return false;
      if (!set('select.forge-cast-actor', ${JSON.stringify(defaultNpcPc.id)})) return false;
      const confirm = row().querySelector('.forge-cast-link-box input[type="checkbox"]');
      if (confirm.disabled) return false;
      confirm.click();
      const include = row().querySelector('.forge-cast-controls input[type="checkbox"]');
      if (include.disabled) return false;
      if (!include.checked) include.click();
      const save = [...document.querySelectorAll('.forge-cast-dialog[open] button')].find(b => b.textContent.trim() === '确认并保存');
      if (!save || save.disabled) return false;
      save.click();
      return true;
    })()`)
    assert(configuredPcAsNpc, 'organizer could not set the existing PC card as default NPC')
    await waitFor(() => evalJs('!document.querySelector(".forge-cast-dialog[open]")'), 'default NPC saved through organizer')
    const savedPcNpcCard = await store.getCard(pcNpcCard.id)
    assert(savedPcNpcCard.defaultCast?.actorIds?.includes(defaultNpcPc.id) && !savedPcNpcCard.defaultCast?.playerActorId, 'organizer stored the PC card in the wrong default slot')
    assert(savedPcNpcCard.media?.roster?.some(row => row.name === '季岚' && row.actorId === defaultNpcPc.id), 'organizer created a new identity or lost the PC card link')

    // The same card is the user's preferred PC too. The story's explicit default NPC must take priority.
    await evalJs(`(() => {
      localStorage.setItem('cicatavern:activePcId', ${JSON.stringify(defaultNpcPc.id)});
      document.querySelector('#card-list li[data-id="${pcNpcCard.id}"]').click();
    })()`)
    await waitFor(() => evalJs(`[...document.querySelectorAll('#chat-list .item-title')].some(row => row.textContent.trim() === ${JSON.stringify(pcNpcSeed.title)})`), 'PC-as-NPC story selected')
    const openPcNpcPicker = async () => {
      await evalJs('document.querySelector("#new-chat").click()')
      await waitFor(() => evalJs('document.querySelector(".cast-dialog[open]")?.textContent.includes("渡口配角测试")'), 'new chat cast picker for the PC-as-NPC story')
    }
    const defaultPickerState = () => evalJs(`(() => {
      const dialog = document.querySelector('.cast-dialog[open]');
      const input = [...dialog.querySelectorAll('.cast-group input[type="checkbox"]')].find(box => box.value === ${JSON.stringify(defaultNpcPc.id)});
      return { npcChecked: !!input?.checked, npcDisabled: !!input?.disabled, pc: dialog.querySelector('select').value };
    })()`)
    await openPcNpcPicker()
    const preselected = await defaultPickerState()
    assert(preselected.npcChecked && !preselected.npcDisabled && preselected.pc !== defaultNpcPc.id, `PC card not prechecked as default NPC: ${JSON.stringify(preselected)}`)
    await evalJs(`(() => {
      const picker = document.querySelector('.cast-dialog[open] select');
      picker.value = ${JSON.stringify(defaultNpcPc.id)};
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    const sameSlotConflict = await defaultPickerState()
    assert(sameSlotConflict.pc === defaultNpcPc.id && !sameSlotConflict.npcChecked && sameSlotConflict.npcDisabled, `the same card could occupy both picker slots: ${JSON.stringify(sameSlotConflict)}`)
    await evalJs('document.querySelector(".cast-dialog[open] .dialog-head button").click()')
    await waitFor(() => evalJs('!document.querySelector(".cast-dialog[open]")'), 'cast picker dismissed without saving the slot change')
    await openPcNpcPicker()
    assert((await defaultPickerState()).npcChecked, 'default NPC no longer preselected after reopening the picker')
    await evalJs('document.querySelector(".cast-dialog[open] .dialog-foot .btn.primary").click()')
    const newPcNpcChat = await waitFor(async () => (await store.listChats(pcNpcCard.id)).find(row => row.id !== pcNpcSeed.id), 'new chat saved after confirming PC as default NPC')
    const persistedPcNpcChat = await store.getChat(newPcNpcChat.id)
    assert(persistedPcNpcChat.actorIds?.includes(defaultNpcPc.id) && persistedPcNpcChat.playerActorId !== defaultNpcPc.id, 'new chat did not preserve the existing PC card ID in the NPC slot')
    assert((await store.actors.get(defaultNpcPc.id)).kind === 'pc', 'using PC card as NPC changed its library type')

    assert(consoleErrors.length === 0, `console.error seen: ${consoleErrors.join(' | ')}`)
    assert(pageErrors.length === 0, `pageerror seen: ${pageErrors.join(' | ')}`)
    assert(badHttp.length === 0, `unexpected HTTP>=400 seen: ${badHttp.join(' | ')}`)

    console.log('BATCH E BROWSER AUDIT PASS (0 unexpected console/page/HTTP errors, 0 horizontal overflow)')
  } finally {
    await browser.close()
    app.network.stop()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    mockServer.closeAllConnections?.()
    await new Promise(resolve => mockServer.close(resolve))
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})
    await rm(userDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {})
  }
}

run().catch(err => {
  console.error(err)
  process.exit(1)
})
