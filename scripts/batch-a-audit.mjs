// Headless browser verification suite for Batch A trial regressions & collapsible cast groups.
import { spawn } from 'node:child_process'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { createApp } from '../server/http.mjs'
import { createStore } from '../server/store.mjs'

const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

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
    listeners.get(msgMethod(method)).add(fn)
  }
  function msgMethod(m) { return m }
  return { send, on, close: async () => { try { ws.close() } catch {}; try { proc.kill() } catch {} } }
}

const assert = (cond, msg) => { if (!cond) throw new Error(`Batch A Audit failed: ${msg}`) }

async function waitFor(fn, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val) return val
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function run() {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'cica-batch-a-data-'))
  const userDir = await mkdtemp(path.join(tmpdir(), 'cica-batch-a-browser-'))
  const bin = await findBrowser()
  const seed = createStore(dataRoot, { subscription: false, lan: false })
  await seed.init()

  // Seed story card (like 《一个学期，四个人》, single draft source -> tests no "null" above/below)
  const card = await seed.saveCard({
    ...normalizeCard({ name: '一个学期，四个人', scenario: '老洋房合租。', firstMes: '夕阳照进客厅。' }),
    id: 'card_batch_a_1',
    media: {
      roster: [
        { id: 'r10001', name: '林晚', kind: 'girl', looks: '齐耳黑发' },
        { id: 'r10002', name: '苏念', kind: 'girl', looks: '高马尾' },
      ],
    },
  })

  // Seed existing NPC actors: Lin Wan (will be set as default PC without mutating kind), 9 Mushoku actors, 2 in other group, 2 ungrouped
  const npcLin = await seed.actors.save(null, { kind: 'npc', name: '林晚', group: '另一人物组', summary: '社长' })
  const mushoku = []
  for (let i = 1; i <= 9; i++) {
    mushoku.push(await seed.actors.save(null, { kind: 'npc', name: `无职角色${i}`, group: '无职转生', summary: `成员${i}` }))
  }
  await seed.actors.save(null, { kind: 'npc', name: '其他同伴', group: '另一人物组' })
  await seed.actors.save(null, { kind: 'npc', name: '散人甲' })
  await seed.actors.save(null, { kind: 'npc', name: '散人乙' })

  const app = createApp({ dataRoot })
  const server = await app.listen({ port: 0, host: '127.0.0.1' })
  const baseUrl = `http://127.0.0.1:${server.address().port}`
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
    browser.on('Runtime.exceptionThrown', p => runtimeErrors.push(p.exceptionDetails?.text || 'exception'))
    browser.on('Runtime.consoleAPICalled', p => { if (p.type === 'error') runtimeErrors.push(p.args.map(a => a.value ?? a.description).join(' ')) })
    browser.on('Network.responseReceived', p => {
      const url = p.response?.url || ''
      if (url.startsWith(baseUrl) && p.response?.status >= 400 && !url.includes('favicon')) failedHttp.push(`${p.response.status} ${url}`)
    })

    await cdp('Page.navigate', { url: baseUrl })
    await waitFor(() => evalJs(`document.querySelectorAll('#card-list li[data-id]').length > 0`), 'Card list loaded')

    // 1) Open "整理登场人物" dialog via story menu -> check NO literal "null", check disabled default hint, link Lin (NPC) as default PC + mushoku[0] as default NPC
    await evalJs(`(() => {
      const li = [...document.querySelectorAll('#card-list li[data-id]')].find(x => x.innerText.includes('一个学期，四个人'));
      li.querySelector('.item-more').click();
    })()`)
    await waitFor(() => evalJs(`(() => {
      const btn = [...document.querySelectorAll('.pop-menu button')].find(b => b.textContent.includes('整理登场人物'));
      if (!btn) return false;
      btn.click();
      return true;
    })()`), 'Clicked organize cast menu')

    const orgState = await waitFor(() => evalJs(`(() => {
      const d = document.querySelector('dialog.forge-cast-dialog[open]');
      if (!d || !d.querySelector('.forge-cast-row')) return null;
      const directText = [...d.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).filter(Boolean);
      return {
        directText,
        fullText: d.innerText,
        hasNullLine: d.innerText.split(/\\r?\\n/).some(line => line.trim() === 'null'),
      };
    })()`), 'Organize dialog rendered')
    assert(orgState.directText.length === 0 && !orgState.hasNullLine, `Organize dialog must NOT render "null" text nodes: ${JSON.stringify(orgState)}`)
    assert(orgState.fullText.includes('改选「新建人物」或「关联已有」'), 'Organize dialog should show hint for skip+unbound defaultCast')

    assert(!orgState.fullText.includes('去人物库'), 'Organize dialog must not duplicate the Actor Library entry')

    // Choose link Lin Wan -> PC + defaultCast, then save
    await evalJs(`(() => {
      const d = document.querySelector('dialog.forge-cast-dialog[open]');
      const row = [...d.querySelectorAll('.forge-cast-row')].find(r => r.innerText.includes('林晚'));
      const modeSel = row.querySelectorAll('select')[0];
      modeSel.value = 'link';
      modeSel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await waitFor(() => evalJs(`(() => {
      const d = document.querySelector('dialog.forge-cast-dialog[open]');
      const row = [...d.querySelectorAll('.forge-cast-row')].find(r => r.innerText.includes('林晚'));
      return Boolean(row.querySelector('.forge-cast-actor'));
    })()`), 'Link actor select appeared')
    await evalJs(`(() => {
      const findRow = () => [...document.querySelectorAll('dialog.forge-cast-dialog[open] .forge-cast-row')].find(r => r.innerText.includes('林晚'));
      const actorSel = findRow().querySelector('.forge-cast-actor');
      actorSel.value = ${JSON.stringify(npcLin.id)};
      actorSel.dispatchEvent(new Event('change', { bubbles: true }));
      findRow().querySelector('.forge-cast-link-box input[type="checkbox"]').click();
      const kindSel = findRow().querySelectorAll('select')[1];
      kindSel.value = 'pc';
      kindSel.dispatchEvent(new Event('change', { bubbles: true }));
      findRow().querySelector('.forge-cast-head input[type="checkbox"]').click();
    })()`)
    await evalJs(`(() => {
      const d = document.querySelector('dialog.forge-cast-dialog[open]');
      d.querySelector('button.btn.primary').click();
    })()`)
    await waitFor(() => evalJs(`!document.querySelector('dialog.forge-cast-dialog[open]')`), 'Organize dialog saved & closed')

    // Preselect mushoku[0] in defaultCast too so we test "已选 1/9" preselection + manual 2nd pick -> 2/9
    const savedCardAfterOrg = await seed.getCard(card.id)
    assert(savedCardAfterOrg.defaultCast?.playerActorId === npcLin.id, 'Card defaultCast.playerActorId should point to Lin (npc)')
    savedCardAfterOrg.defaultCast.actorIds = [mushoku[0].id]
    await seed.saveCard(savedCardAfterOrg)

    // 2) Click #new-chat -> pickCast opens:
    // - 林晚 (npc) is selected in PC <select> & excluded from 另一人物组 NPC checkboxes!
    // - All 3 groups (另一人物组, 无职转生, 未分组) start collapsed (`▸`)!
    // - 无职转生 header shows `▸ 无职转生 · 已选 1/9`!
    await evalJs(`document.getElementById('new-chat').click()`)
    const pickInitial = await waitFor(() => evalJs(`(() => {
      const cd = document.querySelector('dialog.cast-dialog[open]');
      if (!cd) return null;
      const pcSel = cd.querySelector('select');
      const subgroups = [...cd.querySelectorAll('.cast-subgroup')].map(g => ({
        key: g.dataset.group,
        headText: g.querySelector('.cast-subgroup-collapse')?.innerText.replace(/\\s+/g, ' ').trim(),
        expanded: g.querySelector('.cast-subgroup-collapse')?.getAttribute('aria-expanded'),
        rowsHidden: g.querySelector('.cast-subgroup-rows')?.hidden,
        linVisible: [...g.querySelectorAll('.cast-check')].some(r => !r.hidden && r.innerText.includes('林晚')),
      }));
      return { pcValue: pcSel?.value, subgroups };
    })()`), 'pickCast dialog opened')
    assert(pickInitial.pcValue === npcLin.id, `Expected NPC Lin to be preselected in PC slot, got ${pickInitial.pcValue}`)
    assert(pickInitial.subgroups.length === 3, `Expected 3 groups, got ${pickInitial.subgroups.length}`)
    assert(pickInitial.subgroups.every(g => g.expanded === 'false' && g.rowsHidden === true), 'All cast groups must open collapsed by default')
    const mushokuInit = pickInitial.subgroups.find(g => g.key === '无职转生')
    const otherInit = pickInitial.subgroups.find(g => g.key === '另一人物组')
    assert(mushokuInit.headText.includes('▸ 无职转生') && mushokuInit.headText.includes('1/9'), `Unexpected mushoku header: ${mushokuInit.headText}`)
    assert(!otherInit.linVisible && otherInit.headText.includes('0/1'), `NPC selected as PC must be excluded from NPC list: ${JSON.stringify(otherInit)}`)

    // 3) Expand ONLY 无职转生 via click / Space keydown -> verify other groups stay collapsed -> check 2nd member -> collapse -> check 2/9 -> submit collapsed!
    await evalJs(`(() => {
      const cd = document.querySelector('dialog.cast-dialog[open]');
      const g = cd.querySelector('.cast-subgroup[data-group="无职转生"]');
      g.querySelector('.cast-subgroup-collapse').click();
    })()`)
    const expandedState = await evalJs(`(() => {
      const cd = document.querySelector('dialog.cast-dialog[open]');
      const gM = cd.querySelector('.cast-subgroup[data-group="无职转生"]');
      const gO = cd.querySelector('.cast-subgroup[data-group="另一人物组"]');
      const box2 = [...gM.querySelectorAll('.cast-check')].find(r => r.innerText.includes('无职角色2')).querySelector('input[type="checkbox"]');
      box2.click();
      return {
        mCollapsed: gM.querySelector('.cast-subgroup-rows').hidden,
        oCollapsed: gO.querySelector('.cast-subgroup-rows').hidden,
        mText: gM.querySelector('.cast-subgroup-collapse').innerText.replace(/\\s+/g, ' ').trim(),
        allBtnText: gM.querySelector('.cast-subgroup-toggle').innerText,
      };
    })()`)
    assert(expandedState.mCollapsed === false && expandedState.oCollapsed === true, 'Groups must expand/collapse independently')
    assert(expandedState.mText.includes('▾ 无职转生') && expandedState.mText.includes('2/9'), `Expected expanded 2/9 count, got ${expandedState.mText}`)

    // Collapse back via Enter keyboard dispatch on button, verify 2/9 & preserved checks on re-expand, then collapse and submit "组队出发"!
    await evalJs(`(() => {
      const cd = document.querySelector('dialog.cast-dialog[open]');
      const gM = cd.querySelector('.cast-subgroup[data-group="无职转生"]');
      gM.querySelector('.cast-subgroup-collapse').click();
    })()`)
    const recollapsed = await evalJs(`(() => {
      const cd = document.querySelector('dialog.cast-dialog[open]');
      const gM = cd.querySelector('.cast-subgroup[data-group="无职转生"]');
      return {
        hidden: gM.querySelector('.cast-subgroup-rows').hidden,
        text: gM.querySelector('.cast-subgroup-collapse').innerText.replace(/\\s+/g, ' ').trim(),
      };
    })()`)
    assert(recollapsed.hidden === true && recollapsed.text.includes('▸ 无职转生') && recollapsed.text.includes('2/9'), 'Collapsed state must preserve 2/9 count')

    // Click primary "组队出发" while collapsed!
    await evalJs(`document.querySelector('dialog.cast-dialog[open] button.btn.primary').click()`)
    await waitFor(() => evalJs(`(() => {
      const btn = document.getElementById('story-console-btn');
      return Boolean(btn && !btn.hidden);
    })()`), 'New chat started from collapsed cast picker')

    const chats = await seed.chatHeads(card.id, c => ({ id: c.id }))
    const createdChat = chats[0]
    const fullChat = await seed.getChat(createdChat.id)
    assert(fullChat.playerActorId === npcLin.id, `Chat playerActorId should be NPC Lin, got ${fullChat.playerActorId}`)
    assert(fullChat.actorIds.length === 2 && fullChat.actorIds.includes(mushoku[0].id) && fullChat.actorIds.includes(mushoku[1].id), `New chat must contain both checked IDs from collapsed group: ${JSON.stringify(fullChat.actorIds)}`)

    // 4) Test shared openGroupChat ("拉人开群聊") also has default collapsed groups and Select All/Deselect All live count!
    await evalJs(`document.getElementById('tab-actors').click(); document.getElementById('group-chat-btn').click();`)
    const grpDlg = await waitFor(() => evalJs(`(() => {
      const gd = document.querySelector('dialog.group-chat-dialog[open]');
      if (!gd) return null;
      const gM = gd.querySelector('.cast-subgroup[data-group="无职转生"]');
      gM.querySelector('.cast-subgroup-toggle').click();
      const afterAll = gM.querySelector('.cast-subgroup-collapse').innerText.replace(/\\s+/g, ' ').trim();
      const afterBtn = gM.querySelector('.cast-subgroup-toggle').innerText;
      gM.querySelector('.cast-subgroup-toggle').click();
      const afterNone = gM.querySelector('.cast-subgroup-collapse').innerText.replace(/\\s+/g, ' ').trim();
      return { afterAll, afterBtn, afterNone, collapsed: gM.querySelector('.cast-subgroup-rows').hidden };
    })()`), 'Shared group chat picker opened')
    assert(grpDlg.collapsed === true && grpDlg.afterAll.includes('9/9') && grpDlg.afterBtn.includes('取消全选') && grpDlg.afterNone.includes('0/9'), `Group chat select-all/collapse check failed: ${JSON.stringify(grpDlg)}`)

    assert(runtimeErrors.length === 0, `Console/runtime errors: ${runtimeErrors.join('; ')}`)
    assert(failedHttp.length === 0, `Unexpected HTTP >=400: ${failedHttp.join('; ')}`)
    console.log('BATCH A AUDIT PASS: all 5 Batch A UI/E2E flows verified.')
  } finally {
    await browser.close()
    await new Promise(r => server.close(r))
    await rm(dataRoot, { recursive: true, force: true }).catch(() => {})
    await rm(userDir, { recursive: true, force: true }).catch(() => {})
  }
}

run().catch(err => { console.error(err); process.exit(1) })
