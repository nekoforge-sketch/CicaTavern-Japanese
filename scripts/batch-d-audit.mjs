// Headless browser verification suite for Batch D (direct brick editors, trial creation preview, inventory state persistence)
// and Roster Actor Link (valid actorId opens actor dialog & preserves unsaved roster edits; story-only / deleted actorId tags).
import { spawn } from 'node:child_process'
import http from 'node:http'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createApp } from '../server/http.mjs'
import { createStore } from '../server/store.mjs'
import { initTemplates } from '../server/template.mjs'

await initTemplates()

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

const PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

const INITIAL_PLAN = {
  name: '雾钟港异闻',
  summary: '海雾封港的三夜调查。',
  user_role: { identity: '来访调查员' },
  world: {
    kind: '现代悬疑',
    overview: '被海雾封锁的老港口城区',
    rules: ['涨潮后栈桥封闭'],
    places: [{ name: '灯塔站', description: '海岸高处的铁制灯塔' }],
    factions: [],
    history: [],
  },
  characters: [
    {
      name: '林雾',
      kind: 'core',
      gender: '女',
      identity: '值夜员',
      appearance: '黑短发，雨衣',
      personality: { base: '警觉', main: ['沉着', '克制'] },
      relationship: '暂时同行',
    },
  ],
  style: { perspective: '第二人称', tone: '悬疑' },
  play_rules: [],
  tracking: {
    enabled: true,
    title: '灯下手账',
    variables: [
      { path: '林雾.信任', label: '信任', type: 'number', initial: '10', range: '0~100', check: '坦诚相告 +5' },
      { path: '主角.职业', label: '职业', type: 'string', initial: '', range: '', check: '开局设定' },
    ],
  },
  greetings: [
    { title: '初抵码头', start: '夜渡登岸', scene: '旧码头', situation: '路灯忽明忽暗', state: {} },
    { title: '直闯灯塔', start: '风暴夜登塔', scene: '灯塔底座', situation: '门锁已被撬开', state: {} },
  ],
  avatar: { character: '林雾' },
  creation: {
    intro: '进城之前，请先写明你的身份。',
    fields: [
      { label: '职业', kind: 'pick', options: ['记者', '医生'], note: '决定众人看你的方式', target: 'background', path: '主角.职业' },
    ],
  },
  // Deliberately omit random_events initially so the plan page shows BOTH ready ('creation') AND missing ('events')!
}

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

const assert = (cond, msg) => { if (!cond) throw new Error(`Batch D Audit failed: ${msg}`) }

async function waitFor(fn, label, timeoutMs = 10000, diag = null) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val) return val
    await new Promise(r => setTimeout(r, 100))
  }
  const info = diag ? await diag().catch(() => '') : ''
  throw new Error(`Timed out waiting for: ${label}${info ? `\n${info}` : ''}`)
}

async function run() {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'cica-batch-d-data-'))
  const userDir = await mkdtemp(path.join(tmpdir(), 'cica-batch-d-browser-'))
  const bin = await findBrowser()
  const seed = createStore(dataRoot, { subscription: false, lan: false })
  await seed.init()

  const llmCalls = []
  let skipAutoFill = true
  const mockServer = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const rawBody = Buffer.concat(chunks).toString('utf8')
    const json = rawBody ? JSON.parse(rawBody) : {}
    const system = json.messages?.[0]?.content ?? ''
    const asked = json.messages?.at(-1)?.content ?? ''
    llmCalls.push({ system: system.slice(0, 80), asked: asked.slice(0, 80) })

    let content = '{}'
    if (system.includes('你是故事梳理助手')) {
      content = JSON.stringify({ title: '雾钟港异闻', points: ['海雾封港调查'] })
    } else if (system.includes('审稿人')) {
      content = '<issues>[]</issues>'
    } else if (system.includes('开场白作者')) {
      const indexes = [...asked.matchAll(/^- 开场 (\d+)「/gm)].map(m => m[1])
      content = indexes.map(i => `<greeting index="${i}">\n海雾弥漫码头。<user>（{{getvar::主角.职业}}）检查起随身行囊。\n</greeting>`).join('\n')
    } else if (asked.includes('这次要写下面这些条目：')) {
      const wanted = asked.split('这次要写下面这些条目：')[1] ?? ''
      const names = [...wanted.matchAll(/^- (.+?)：/gm)].map(m => m[1])
      content = names.map(n => `<entry name="${n}">\n${n}的设定内容。\n</entry>`).join('\n')
    } else if (system.includes('只有部分玩法积木还没写全')) {
      content = skipAutoFill ? '<bricks>{}</bricks>' : `<bricks>${JSON.stringify({ random_events: { rate: 'normal', groups: [{ when: '', items: ['a', 'b'] }] } })}</bricks>`
    } else if (system.includes('你是角色卡策划')) {
      content = `<plan>${JSON.stringify(INITIAL_PLAN)}</plan>`
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ model: json.model || 'mock-model', choices: [{ message: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 20 } }))
  })
  await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve))
  const mockBase = `http://127.0.0.1:${mockServer.address().port}/v1`

  const app = createApp({ dataRoot })
  const server = await app.listen({ port: 0, host: '127.0.0.1' })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const api = async (method, url, body) => {
    const r = await fetch(`${baseUrl}${url}`, {
      method,
      headers: { 'x-agent-tavern': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const txt = await r.text()
    return { status: r.status, data: txt ? JSON.parse(txt) : null }
  }
  const settled = async id => {
    for (let i = 0; i < 120; i++) {
      const d = (await api('GET', `/api/forge/${id}`)).data
      if (d && !d.job) return d
      await new Promise(r => setTimeout(r, 25))
    }
    throw new Error(`Draft ${id} did not settle`)
  }

  // Configure mock provider + seed draft onto Plan page (with creation ready & events missing)
  const pRes = await api('POST', '/api/providers', {
    name: 'MockBatchD',
    api: 'openai-completions',
    baseURL: mockBase,
    apiKey: 'k-d',
    models: ['mock-d'],
  })
  assert(pRes.status === 200, 'Provider setup should succeed')
  await api('PUT', '/api/settings', { model: `${pRes.data.id}/mock-d` })

  const draftRes = await api('POST', '/api/forge', {
    text: '海雾封锁港口，玩家携带记者证与笔记本电脑登岸调查。',
    options: { bricks: ['creation', 'events'], format: 'mvu-ui' },
  })
  const draftId = draftRes.data.id
  await settled(draftId)
  await api('POST', `/api/forge/${draftId}/plan`, {})
  const plannedDraft = await settled(draftId)
  assert(plannedDraft.missingBricks?.includes('events'), `Expected events initially missing, got ${JSON.stringify(plannedDraft.missingBricks)}`)

  const browser = await launchCdpBrowser(bin, userDir)
  const runtimeErrors = []
  const failedHttp = []

  try {
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
    const cdp = (method, params = {}) => browser.send(method, params, sessionId)
    const evalJs = async expr => {
      const res = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
      if (res.exceptionDetails) throw new Error(`Page eval error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`)
      return res.result?.value
    }
    await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable')
    browser.on('Runtime.exceptionThrown', p => runtimeErrors.push(`${p.exceptionDetails?.text || 'exception'} ${p.exceptionDetails?.exception?.description || ''} @ ${p.exceptionDetails?.url || ''}:${p.exceptionDetails?.lineNumber ?? ''}`))
    browser.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') runtimeErrors.push(p.args.map(a => a.value ?? a.description).join(' ')) })
    browser.on('Network.responseReceived', p => {
      const url = p.response?.url || ''
      if (url.startsWith(baseUrl) && p.response?.status >= 400 && !url.includes('favicon')) failedHttp.push(`${p.response.status} ${url}`)
    })

    // 1) Navigate to app, wait until app boot attaches listeners so #forge-open opens #forge-dialog, then open our draft -> plan page
    await cdp('Page.navigate', { url: baseUrl })
    const diagState = () => evalJs(`JSON.stringify({
      forgeOpen: document.getElementById('forge-dialog')?.open,
      forgeLen: document.getElementById('forge-dialog')?.innerHTML?.length,
      forgeHead: document.getElementById('forge-dialog')?.innerText?.slice(0, 200),
      openDialogs: [...document.querySelectorAll('dialog[open]')].map(d => d.id || d.className),
    })`).then(s => `${s}\nerrors=${runtimeErrors.join('; ')}\nhttp=${failedHttp.join('; ')}`)
    const openForgeAndPickDraft = async label => {
      await waitFor(() => evalJs(`(() => {
        const dlg = document.getElementById('forge-dialog');
        if (!dlg?.open) document.getElementById('forge-open')?.click();
        const target = document.querySelector('#forge-dialog .forge-drafts li');
        if (!target) return false;
        target.click();
        return true;
      })()`), label, 10000, diagState)
    }
    await openForgeAndPickDraft('Draft item clicked in Forge')

    const planInit = await waitFor(() => evalJs(`(() => {
      const sec = document.querySelector('[data-forge-section="bricks"]');
      if (!sec) return null;
      const cStatus = sec.querySelector('[data-brick="creation"] [data-brick-status]')?.getAttribute('data-brick-status');
      const eStatus = sec.querySelector('[data-brick="events"] [data-brick-status]')?.getAttribute('data-brick-status');
      const reviseBtn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '让 AI 修改');
      const oldRevise = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '按意见修改方案');
      return { cStatus, eStatus, hasNewRevise: Boolean(reviseBtn), hasOldRevise: Boolean(oldRevise) };
    })()`), 'Plan page brick section rendered')
    assert(planInit.cStatus === 'ready' && planInit.eStatus === 'missing', `Expected creation=ready & events=missing, got ${JSON.stringify(planInit)}`)
    assert(planInit.hasNewRevise && !planInit.hasOldRevise, `Expected revise button renamed to 让 AI 修改: ${JSON.stringify(planInit)}`)

    // 2) Record LLM count, then directly edit creation (add 随身物品 -> inventory -> 主角.背包) & events (add 1 group w/ 2 items)
    const llmCountBeforeDirectEdits = llmCalls.length
    await evalJs(`document.querySelector('[data-forge-section="bricks"] button[data-action="edit-creation-brick"]').click()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('[data-brick-editor="creation"]'))`), 'Creation editor opened')

    await evalJs(`document.querySelector('[data-brick-editor="creation"] button[data-action="add-creation-field"]').click()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('[data-creation-field-row="1"]'))`), 'Second creation field row added')
    await evalJs(`(() => {
      const row = document.querySelector('[data-creation-field-row="1"]');
      const labelIn = row.querySelector('input');
      labelIn.value = '随身物品';
      labelIn.dispatchEvent(new Event('input', { bubbles: true }));
      const optsIn = row.querySelector('input[aria-label="选项列表"]');
      optsIn.value = '笔记本电脑、胶片相机';
      optsIn.dispatchEvent(new Event('input', { bubbles: true }));
      const targetSel = row.querySelector('select[aria-label="答案写入位置"]');
      targetSel.value = 'inventory';
      targetSel.dispatchEvent(new Event('change', { bubbles: true }));
      const pathIn = row.querySelector('input[aria-label="变量路径"]');
      pathIn.value = '主角.背包';
      pathIn.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await evalJs(`document.querySelector('[data-brick-editor="creation"] button[data-action="save-creation-brick"]').click()`)
    await waitFor(() => evalJs(`!document.querySelector('[data-brick-editor="creation"]') && document.querySelector('[data-brick="creation"]')?.innerText.includes('随身物品')`), 'Creation editor saved')

    // Now edit random_events directly
    await evalJs(`document.querySelector('[data-forge-section="bricks"] button[data-action="edit-events-brick"]').click()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('[data-brick-editor="events"]'))`), 'Events editor opened')
    await evalJs(`document.querySelector('[data-brick-editor="events"] button[data-action="add-event-group"]').click()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('[data-event-group-row="0"]'))`), 'Event group added')
    await evalJs(`(() => {
      const row = document.querySelector('[data-event-group-row="0"]');
      const whenIn = row.querySelector('input[aria-label="触发场合"]');
      whenIn.value = '码头巡逻';
      whenIn.dispatchEvent(new Event('input', { bubbles: true }));
      const area = row.querySelector('textarea[aria-label="事件条目"]');
      area.value = '雾钟提前十秒自行敲响\\n码头路灯同时熄灭三秒';
      area.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await evalJs(`document.querySelector('[data-brick-editor="events"] button[data-action="save-events-brick"]').click()`)
    await waitFor(() => evalJs(`!document.querySelector('[data-brick-editor="events"]') && document.querySelector('[data-brick="events"] [data-brick-status]')?.getAttribute('data-brick-status') === 'ready'`), 'Events editor saved as ready')
    assert(llmCalls.length === llmCountBeforeDirectEdits, `Direct brick edits triggered unexpected LLM calls: ${llmCalls.length - llmCountBeforeDirectEdits}`)

    // Reload browser and confirm persisted plan shows both ready & inventory field!
    await cdp('Page.reload')
    await openForgeAndPickDraft('Draft clicked after reload')
    const afterReload = await waitFor(() => evalJs(`(() => {
      const sec = document.querySelector('[data-forge-section="bricks"]');
      if (!sec) return null;
      return {
        cStatus: sec.querySelector('[data-brick="creation"] [data-brick-status]')?.getAttribute('data-brick-status'),
        eStatus: sec.querySelector('[data-brick="events"] [data-brick-status]')?.getAttribute('data-brick-status'),
        text: sec.innerText,
      };
    })()`), 'Bricks persisted across reload')
    assert(afterReload.cStatus === 'ready' && afterReload.eStatus === 'ready', 'Both bricks stay ready after reload')
    assert(afterReload.text.includes('随身物品') && afterReload.text.includes('加入开局背包'), 'Inventory target badge persisted')

    // 3) Open 「预览开局问卷」 -> pick 记者 + 笔记本电脑 -> inspect live preview -> submit trial -> assert 0 real chats created!
    await evalJs(`document.querySelector('[data-forge-section="bricks"] button[data-action="preview-creation-brick"]').click()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('.cr-modal-box'))`), 'Trial preview modal opened')
    await evalJs(`(() => {
      const f1 = [...document.querySelectorAll('.cr-modal-field[data-field="职业"] .cr-modal-opt')].find(b => b.textContent.trim() === '记者');
      f1.click();
      const f2 = [...document.querySelectorAll('.cr-modal-field[data-field="随身物品"] .cr-modal-opt')].find(b => b.textContent.trim() === '笔记本电脑');
      f2.click();
    })()`)
    const previewState = await waitFor(() => evalJs(`(() => {
      const p = document.querySelector('.cr-modal-box .cr-modal-preview');
      if (!p) return null;
      return p.innerText;
    })()`), 'Preview panel rendered live write destinations')
    assert(previewState.includes('记者') && previewState.includes('笔记本电脑 × 1'), `Unexpected modal preview text: ${previewState}`)
    assert(previewState.includes('写入开局背包（主角.背包）：笔记本电脑 × 1'), `Modal preview should label inventory destination: ${previewState}`)
    const invChipText = await evalJs(`document.querySelector('.cr-modal-field[data-field="随身物品"]')?.innerText`)
    assert(invChipText.includes('加入开局背包'), 'Inventory field head should show 加入开局背包 chip')

    await evalJs(`document.querySelector('.cr-modal-box .cr-modal-submit').click()`)
    await waitFor(() => evalJs(`!document.querySelector('.cr-modal-box')`), 'Trial preview modal closed')
    const inlinePreview = await waitFor(() => evalJs(`document.querySelector('[data-creation-preview-result="1"]')?.innerText`), 'Inline trial result rendered')
    assert(inlinePreview.includes('"笔记本电脑"') && inlinePreview.includes('"数量": 1') && inlinePreview.includes('"职业": "记者"'), `Expected inline preview summary, got ${inlinePreview}`)
    assert((await seed.listCards()).length === 0, 'Preview trial should not save card or create chats')

    // 4) Complete write & save card via API, create real chat via UI questionnaire modal, and verify backpack state
    await api('POST', `/api/forge/${draftId}/write`, {})
    await settled(draftId)
    const saveRes = await api('POST', `/api/forge/${draftId}/save`, { avatar: PNG_DATA_URL })
    assert(saveRes.status === 200, `Save forged card failed: ${JSON.stringify(saveRes.data)}`)
    const cardId = saveRes.data.card.id
    assert((await seed.chatHeads(cardId, c => ({ id: c.id }))).length === 0, 'Before starting real chat, 0 chats exist')

    // Seed two real actors (1 kept, 1 deleted) + story-only entry onto card.media.roster so we audit all 3 roster cases
    const actorValid = await seed.actors.save(null, { kind: 'npc', name: '林雾', summary: '港口值夜员' })
    const actorGone = await seed.actors.save(null, { kind: 'npc', name: '陈旧联系人', summary: '已删测试人物' })
    await seed.actors.remove(actorGone.id)
    const savedCard = await seed.getCard(cardId)
    savedCard.media = {
      ...(savedCard.media ?? {}),
      roster: [
        { id: 'rost_valid', actorId: actorValid.id, name: '林雾', kind: 'girl', looks: '齐耳黑发' },
        { id: 'rost_story_only', name: '码头无名水手', kind: 'boy', looks: '旧水手服' },
        { id: 'rost_deleted', actorId: actorGone.id, name: '陈旧联系人', kind: 'girl', looks: '风衣' },
      ],
    }
    await seed.saveCard(savedCard)

    // Reload to list saved card in sidebar -> start real chat via questionnaire modal!
    await cdp('Page.reload')
    await waitFor(() => evalJs(`(() => {
      const li = [...document.querySelectorAll('#card-list li[data-id]')].find(x => x.innerText.includes('雾钟港异闻'));
      if (!li) return false;
      li.click();
      return true;
    })()`), 'Saved card appeared in sidebar and clicked')
    await evalJs(`document.getElementById('new-chat').click()`)
    await waitFor(() => evalJs(`(() => {
      const gd = document.getElementById('greeting-dialog');
      if (gd?.open) gd.querySelector('button.greeting-use')?.click();
      const cd = document.querySelector('dialog.cast-dialog[open]');
      if (cd) cd.querySelector('button.btn.primary')?.click();
      return Boolean(document.querySelector('.cr-modal-box'));
    })()`), 'Real chat creation modal opened', 10000, diagState)
    await evalJs(`(() => {
      [...document.querySelectorAll('.cr-modal-field[data-field="职业"] .cr-modal-opt')].find(b => b.textContent.trim() === '记者').click();
      [...document.querySelectorAll('.cr-modal-field[data-field="随身物品"] .cr-modal-opt')].find(b => b.textContent.trim() === '笔记本电脑').click();
      document.querySelector('.cr-modal-box .cr-modal-submit').click();
    })()`)
    await waitFor(() => evalJs(`!document.querySelector('.cr-modal-box') && document.getElementById('transcript')?.innerText.includes('记者')`), 'Real chat created and rendered opening')

    const chats = await seed.chatHeads(cardId, c => ({ id: c.id }))
    assert(chats.length === 1, `Expected 1 real chat created, got ${chats.length}`)
    const realChat = await seed.getChat(chats[0].id)
    assert(realChat.nodes.root.state['主角']['职业'] === '记者', 'Real chat persisted background answer')
    assert(realChat.nodes.root.state['主角']['背包']?.['笔记本电脑']?.['数量'] === 1, `Expected 主角.背包.笔记本电脑.数量===1, got ${JSON.stringify(realChat.nodes.root.state)}`)

    // 5) Roster Actor Link in 配图设置 -> 角色名册
    await evalJs(`(() => {
      const li = [...document.querySelectorAll('#card-list li[data-id]')].find(x => x.innerText.includes('雾钟港异闻'));
      li.querySelector('.item-more').click();
    })()`)
    await waitFor(() => evalJs(`(() => {
      const btn = [...document.querySelectorAll('.pop-menu button')].find(b => b.textContent.includes('配图设置'));
      if (!btn) return false;
      btn.click();
      return true;
    })()`), 'Clicked 配图设置 in card menu')
    const rosterCheck = await waitFor(() => evalJs(`(() => {
      const dlg = document.getElementById('media-dialog');
      if (!dlg?.open) return null;
      const entries = [...dlg.querySelectorAll('.roster-entry')];
      if (entries.length < 3) return null;
      return entries.map(e => ({
        text: e.innerText,
        actorId: e.getAttribute('data-actor-id') || '',
        hasOpenBtn: Boolean(e.querySelector('button[data-action="open-actor-card"]')),
        hasUnlinkedTag: Boolean(e.querySelector('[data-roster-unlinked="1"]')),
      }));
    })()`), 'Roster entries rendered inside 配图设置')

    const validEntry = rosterCheck.find(r => r.actorId === actorValid.id)
    const storyOnlyEntry = rosterCheck.find(r => r.text.includes('码头无名水手'))
    const deletedEntry = rosterCheck.find(r => r.actorId === actorGone.id)
    assert(validEntry?.hasOpenBtn && !validEntry?.hasUnlinkedTag, `Valid actorId roster entry should show 打开人物卡: ${JSON.stringify(validEntry)}`)
    assert(!storyOnlyEntry?.hasOpenBtn && !storyOnlyEntry?.hasUnlinkedTag, `Story-only entry should show neither button nor tag: ${JSON.stringify(storyOnlyEntry)}`)
    assert(!deletedEntry?.hasOpenBtn && deletedEntry?.hasUnlinkedTag, `Deleted actorId entry should show 待关联 tag only: ${JSON.stringify(deletedEntry)}`)

    // Make an unsaved edit to looks input on valid entry BEFORE clicking 打开人物卡
    await evalJs(`(() => {
      const row = document.querySelector('#media-dialog .roster-entry[data-actor-id="${actorValid.id}"]');
      const inp = [...row.querySelectorAll('input, textarea')].find(x => String(x.value).includes('齐耳黑发'));
      inp.value = '齐耳黑发 · 未保存草稿';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      row.querySelector('button[data-action="open-actor-card"]').click();
    })()`)

    const actorDlgInfo = await waitFor(() => evalJs(`(() => {
      const ad = document.querySelector('dialog.actor-dialog[open]');
      if (!ad) return null;
      return { text: ad.innerText };
    })()`), 'Opened actor workbench dialog from roster button')
    assert(actorDlgInfo.text.includes('林雾'), `Actor dialog should display 林雾: ${actorDlgInfo.text.slice(0, 120)}`)

    // Close actor dialog and verify unsaved roster edit is still intact!
    await evalJs(`document.querySelector('dialog.actor-dialog[open]')?.querySelector('.dialog-close, button[data-action="close"], .dlg-close')?.click() || document.querySelector('dialog.actor-dialog[open]')?.close()`)
    await waitFor(() => evalJs(`!document.querySelector('dialog.actor-dialog[open]')`), 'Closed actor dialog')
    const draftAfterReturn = await evalJs(`(() => {
      const dlg = document.getElementById('media-dialog');
      const row = dlg.querySelector('.roster-entry[data-actor-id="${actorValid.id}"]');
      const inp = [...row.querySelectorAll('input, textarea')].find(x => String(x.value).includes('未保存草稿'));
      return { mediaOpen: Boolean(dlg?.open), keptValue: inp?.value || '' };
    })()`)
    assert(draftAfterReturn.mediaOpen && draftAfterReturn.keptValue === '齐耳黑发 · 未保存草稿', `Expected media dialog & unsaved roster edit intact: ${JSON.stringify(draftAfterReturn)}`)

    const overflow = await evalJs(`document.documentElement.scrollWidth > window.innerWidth`)
    assert(!overflow, 'Horizontal overflow detected')
    assert(runtimeErrors.length === 0, `Runtime/console errors: ${runtimeErrors.join('; ')}`)
    assert(failedHttp.length === 0, `Unexpected HTTP >= 400: ${failedHttp.join('; ')}`)
    console.log('BATCH D AUDIT PASS: plan brick direct editors (0 LLM), trial preview, inventory state x1, and roster actor link verified.')
  } finally {
    await browser.close()
    await new Promise(r => server.close(r))
    mockServer.close()
    await rm(dataRoot, { recursive: true, force: true }).catch(() => {})
    await rm(userDir, { recursive: true, force: true }).catch(() => {})
  }
}

run().catch(err => { console.error(err); process.exit(1) })
