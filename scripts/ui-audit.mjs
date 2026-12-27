// Automated headless-browser E2E UI & interaction self-audit (CDP over Edge/Chrome).
// Boots CicaTavern against an isolated temp data root, walks real UI flows, and fails on
// any console.error, uncaught exception, HTTP >= 400 response, missing critical UI, or horizontal overflow.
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
    try {
      await access(p)
      return p
    } catch {}
  }
  throw new Error('No headless Edge/Chrome binary found for ui-audit')
}

async function launchCdpBrowser(bin, userDir) {
  const proc = spawn(bin, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1360,900',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })

  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for CDP endpoint')), 12000)
    let buf = ''
    proc.stderr.on('data', chunk => {
      buf += chunk.toString('utf8')
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf)
      if (m) {
        clearTimeout(timer)
        resolve(m[1])
      }
    })
    proc.once('exit', code => {
      clearTimeout(timer)
      reject(new Error(`Browser exited prematurely (${code}): ${buf.slice(0, 300)}`))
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
        if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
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
    ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
  })
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, new Set())
    listeners.get(method).add(fn)
  }

  return {
    send,
    on,
    close: async () => {
      try { ws.close() } catch {}
      try { proc.kill() } catch {}
    },
  }
}

const assert = (cond, msg) => {
  if (!cond) throw new Error(`UI Audit assertion failed: ${msg}`)
}

async function waitFor(fn, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const val = await fn()
    if (val) return val
    await new Promise(r => setTimeout(r, 120))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function runAudit() {
  const dataRoot = await mkdtemp(path.join(tmpdir(), 'cica-ui-audit-data-'))
  const userDir = await mkdtemp(path.join(tmpdir(), 'cica-ui-audit-browser-'))
  const bin = await findBrowser()

  // Seed realistic edge case matching user workspace: 0 PCs, 1 existing NPC, 1 story card with roster, 1 worldbook
  const seed = createStore(dataRoot, { subscription: false, lan: false })
  await seed.init()
  const card = await seed.saveCard({
    ...normalizeCard({
      name: '雾钟旅舍·审计卡',
      scenario: '暴雨封路的深山旅舍。',
      firstMes: '壁炉的余烬发出轻微的噼啪声。',
      character_book: {
        name: '雾钟暗录',
        entries: [{ comment: '钟楼停摆时间', keys: ['钟楼'], content: '三楼钟摆停在零点。', enabled: true }],
      },
    }),
    id: 'card_audit_1',
    media: { roster: [{ name: '旅舍店主', role: '收银与看门人', appearance: '披着褪色毛呢斗篷' }] },
  })
  await seed.saveBook({
    id: 'book_audit_1',
    name: '雾钟规则补丁',
    entries: [{ id: 'e1', keys: ['钟声'], content: '午夜钟声响三次后一楼大厅门自动锁闭。', enabled: true }],
  })
  const existingNpc = await seed.actors.save(null, {
    kind: 'npc',
    name: '顾清寒',
    summary: '随行法医与秘术学者',
    appearance: '银边眼镜与深蓝风衣',
  })
  // 1x1 PNG so actor sprite bridging hits /api/actors/:id/files/sprites/... with HTTP 200 during VN audit
  const miniPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
  await seed.actors.saveSprite(existingNpc.id, 'stand', miniPng, 'image/png')

  const app = createApp({ dataRoot, proxy: 'off', sync: { timers: false }, workshop: { sources: [] }, update: { features: { updates: null } } })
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
      if (res.exceptionDetails) {
        throw new Error(`Page eval error: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ''}`)
      }
      return res.result?.value
    }

    await cdp('Page.enable')
    await cdp('Runtime.enable')
    await cdp('Network.enable')
    await cdp('Log.enable')

    browser.on('Runtime.exceptionThrown', params => {
      runtimeErrors.push(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || 'Runtime exception')
    })
    browser.on('Runtime.consoleAPICalled', params => {
      if (params.type === 'error') {
        runtimeErrors.push(params.args.map(a => a.value ?? a.description).join(' '))
      }
    })
    const reqUrls = new Map()
    browser.on('Network.requestWillBeSent', params => {
      if (params.requestId && params.request?.url) reqUrls.set(params.requestId, params.request.url)
    })
    browser.on('Network.loadingFailed', params => {
      if (params.errorText && params.errorText !== 'net::ERR_ABORTED') {
        failedHttp.push(`${params.errorText} ${reqUrls.get(params.requestId) || ''}`)
      }
    })
    browser.on('Log.entryAdded', params => {
      if (params.entry?.level === 'error') runtimeErrors.push(`${params.entry.text} (${params.entry.url || ''})`)
    })
    browser.on('Network.responseReceived', params => {
      const url = params.response?.url || ''
      const status = params.response?.status || 0
      if (url.startsWith(baseUrl) && status >= 400 && !url.includes('favicon')) {
        failedHttp.push(`${status} ${url}`)
      }
    })

    await cdp('Page.navigate', { url: baseUrl })
    await waitFor(() => evalJs(`Boolean(document.getElementById('forge-open') && document.getElementById('card-list')?.children.length)`), 'app hydration')
    await evalJs(`document.querySelector('dialog.whatsnew[open]')?.close()`)

    // Step 0: Initial left-pane geometry check (no .brand overflow, 2-row .pane-actions, no direct-chat fallback)
    const emptyStageState = await evalJs(`(() => {
      const left = document.getElementById('left');
      const brand = left?.querySelector('.brand');
      const brandItems = [...(brand?.querySelectorAll('.brand-line > *, .pane-fold') || [])];
      const leftRect = left?.getBoundingClientRect();
      const brandOverflow = brandItems.some(el => el.getBoundingClientRect().right > leftRect.right + 1);
      const butlerBtn = document.getElementById('butler-open');
      const forgeBtn = document.getElementById('forge-open');
      const importLbl = document.querySelector('.pane-actions-row label.import');
      return {
        chatTitle: document.getElementById('chat-title')?.innerText?.trim() || '',
        directTipHidden: Boolean(document.getElementById('direct-tip')?.hidden),
        directBodyClass: document.body.classList.contains('direct-chat'),
        leftOverflowX: Boolean(left && left.scrollWidth > left.clientWidth + 1),
        brandOverflow,
        butlerInActions: Boolean(butlerBtn?.closest('.pane-actions') && !butlerBtn?.closest('.brand')),
        butlerText: butlerBtn?.innerText?.trim() || '',
        rowEqual: Boolean(forgeBtn && importLbl && Math.abs(forgeBtn.getBoundingClientRect().top - importLbl.getBoundingClientRect().top) < 2),
        importText: [...(importLbl?.querySelectorAll('span') || [])].filter(s => getComputedStyle(s).display !== 'none').map(s => s.innerText.trim()).join(' '),
      };
    })()`)
    assert(emptyStageState.chatTitle === '点「新对话」开始', `Initial unstarted card #chat-title must be 点「新对话」开始, got: ${emptyStageState.chatTitle}`)
    assert(emptyStageState.directTipHidden, '#direct-tip must stay hidden when no direct chat is active')
    assert(!emptyStageState.directBodyClass, 'body must not enter direct-chat class when a story card is selected')
    assert(!emptyStageState.leftOverflowX && !emptyStageState.brandOverflow, `Left pane / .brand must not overflow: ${JSON.stringify(emptyStageState)}`)
    assert(emptyStageState.butlerInActions && emptyStageState.butlerText.includes('AI 管家 · 系统答疑与修改'), `Unexpected butler entry: ${JSON.stringify(emptyStageState)}`)
    assert(emptyStageState.rowEqual && emptyStageState.importText === '导入', `Second row in .pane-actions must align 创建故事 | 导入: ${JSON.stringify(emptyStageState)}`)

    // Step 1: Open Forge (创建故事) with 0 PCs in store -> verify PC selector is STILL visible, clear terminology, no overflow
    await evalJs(`document.getElementById('forge-open').click()`)
    const forgeState = await waitFor(() => evalJs(`(() => {
      const dlg = document.getElementById('forge-dialog');
      if (!dlg?.open) return null;
      const text = dlg.innerText || '';
      const addPcBtn = [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('新建主角卡'));
      const defaultPcChip = [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('默认身份'));
      const npcChip = [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '顾清寒');
      if (!addPcBtn || !defaultPcChip || !npcChip) return null;
      return {
        text,
        addPcVisible: addPcBtn.offsetHeight > 0 && addPcBtn.offsetWidth > 0,
        defaultPcPressed: defaultPcChip.classList.contains('on'),
        overflowX: dlg.scrollWidth > dlg.clientWidth + 4,
      };
    })()`), 'Forge home view render')

    assert(forgeState.addPcVisible, 'Expected "+ 新建主角卡" button to be visible even when 0 PCs exist')
    assert(forgeState.defaultPcPressed, 'Expected default PC chip selected initially')
    assert(!forgeState.overflowX, 'Expected no horizontal overflow inside forge-dialog')
    assert(forgeState.text.includes('我扮演谁（主角 PC）'), `Expected clear PC label, got text tail: ${JSON.stringify(forgeState.text.slice(-900))}`)
    assert(forgeState.text.includes('故事核心角色') && !forgeState.text.includes('一个主角'), 'Expected disambiguated core cast wording')
    assert(forgeState.text.includes('进阶剧作与制卡积木'), 'Expected simplified advanced section title')
    assert(forgeState.text.includes('用已有的世界书'), 'Expected the home page worldbook chooser')

    const forgeWbState = await evalJs(`(async () => {
      const dlg = document.getElementById('forge-dialog')
      const book = '雾钟规则补丁'
      const tile = () => [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('用已有的世界书'))
      const row = () => [...dlg.querySelectorAll('.forge-attach-row')].find(div => div.querySelector('label')?.textContent.includes(book))
      const confirm = async r => {
        r.closest('.forge-cast').querySelector('button.primary').click()
        await new Promise(resolve => requestAnimationFrame(resolve))
      }
      tile().click()
      let r = row()
      if (!r) return { found: false }
      r.querySelector('input[type=checkbox]').click()
      const mode = r.querySelector('select')
      const enabled = !mode.disabled && !mode.hidden && mode.value === 'mount'
      const overflowX = dlg.scrollWidth > dlg.clientWidth + 4
      await confirm(r)
      const mounted = dlg.innerText.includes('随故事挂载：' + book)
      tile().click()
      r = row()
      const selected = r.querySelector('input').checked
      const swap = r.querySelector('select')
      swap.value = 'reference'
      swap.dispatchEvent(new Event('change', { bubbles: true }))
      await confirm(r)
      const reference = dlg.innerText.includes('仅供创作参考：' + book) && !dlg.innerText.includes('随故事挂载：' + book)
      tile().click()
      r = row()
      const restored = r.querySelector('select').value === 'reference'
      r.querySelector('input').click()
      await confirm(r)
      return { found: true, enabled, selected, mounted, reference, restored, cleared: !dlg.innerText.includes(book), overflowX }
    })()`)
    assert(forgeWbState.found && forgeWbState.enabled && forgeWbState.selected, 'Worldbook picker must open, enable modes and preserve selection')
    assert(forgeWbState.mounted && forgeWbState.reference && forgeWbState.restored && forgeWbState.cleared, `Worldbook mode or selection mismatch: ${JSON.stringify(forgeWbState)}`)
    assert(!forgeWbState.overflowX, 'Forge worldbook picker must not cause horizontal overflow')

    // Step 2: Click "+ 新建主角卡" inside Forge, create a PC actor '沈砚', verify live binding & mutual exclusion with 'creation' brick
    await evalJs(`(() => {
      const dlg = document.getElementById('forge-dialog');
      [...dlg.querySelectorAll('button')].find(b => b.textContent.includes('新建主角卡')).click();
    })()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('dialog.actor-dialog[open]'))`), 'Actor workbench opened from Forge')

    await evalJs(`(() => {
      const ad = document.querySelector('dialog.actor-dialog[open]');
      const nameInput = ad.querySelector('input[placeholder*="艾琳"]');
      nameInput.value = '沈砚';
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      const saveBtn = [...ad.querySelectorAll('button')].find(b => b.textContent.includes('创建人物卡'));
      saveBtn.click();
    })()`)
    await waitFor(() => evalJs(`!document.querySelector('dialog.actor-dialog[open]')`), 'Actor workbench closed after save')

    // Verify '沈砚' is auto-selected in Forge and opening '进阶剧作与制卡积木' disables '开局捏人问卷' (creation)
    const afterPcCreate = await waitFor(() => evalJs(`(() => {
      const dlg = document.getElementById('forge-dialog');
      const pcChip = [...dlg.querySelectorAll('button')].find(b => b.textContent.trim() === '沈砚');
      if (!pcChip || !pcChip.classList.contains('on')) return null;
      const adv = dlg.querySelector('details.forge-advanced');
      if (adv && !adv.open) adv.open = true;
      const creationBtn = [...dlg.querySelectorAll('button.forge-brick')].find(b => b.textContent.includes('开局捏人问卷'));
      return {
        pcSelected: pcChip.classList.contains('on'),
        creationDisabled: Boolean(creationBtn?.disabled),
      };
    })()`), 'PC chip selected and creation brick disabled')
    assert(afterPcCreate.pcSelected, 'Newly created PC "沈砚" should be selected automatically in Forge')
    assert(afterPcCreate.creationDisabled, 'Opening creation questionnaire should be disabled when standalone PC is bound')

    // Close Forge dialog
    await evalJs(`document.getElementById('forge-dialog').close()`)

    // Step 3: Start a chat with seeded story card -> confirm cast modal -> open "本局设定与人物" Console -> modify NPC, PC & worldbook -> Save
    await evalJs(`(() => {
      const card = [...document.querySelectorAll('#card-list li[data-id]')].find(el => el.innerText.includes('雾钟旅舍·审计卡'));
      if (!card) throw new Error('Seeded card not found in #card-list');
      if (!card.classList.contains('active')) card.click();
      document.getElementById('new-chat').click();
    })()`)
    await waitFor(() => evalJs(`(() => {
      const btn = document.getElementById('story-console-btn');
      if (btn && !btn.hidden) return true;
      const castConfirm = document.querySelector('dialog.cast-dialog[open] button.btn.primary');
      if (castConfirm) { castConfirm.click(); return false; }
      const yes = document.querySelector('#start-dialog[open] button[value="yes"]');
      if (yes) { yes.click(); return false; }
      return false;
    })()`), 'Active story chat opened')

    await evalJs(`document.getElementById('story-console-btn').click()`)
    const consoleLoaded = await waitFor(() => evalJs(`(() => {
      const d = document.querySelector('dialog.story-console-dialog[open]');
      const group = d?.querySelector('[data-console-section="library-pool"] .cast-subgroup[data-group="__ungrouped__"]');
      const toggle = group?.querySelector('.cast-subgroup-collapse');
      const rows = group?.querySelector('.cast-subgroup-rows');
      if (!toggle || !rows) return null;
      return {
        text: d.innerText,
        poolCollapsed: toggle.getAttribute('aria-expanded') === 'false' && rows.hidden,
        overflowX: d.scrollWidth > d.clientWidth + 4,
      };
    })()`), 'Story console dialog opened')
    assert(!consoleLoaded.overflowX, 'Story console dialog must not overflow horizontally')
    assert(consoleLoaded.poolCollapsed && !consoleLoaded.text.includes('顾清寒'), 'Story console library pool should start collapsed')
    assert(consoleLoaded.text.includes('旅舍店主'), 'Story console should list built-in roster')

    // Add 顾清寒 from pool -> switch PC to 沈砚 -> check 世界书 tab -> check 进度 tab -> Save
    const addedPoolNpc = await evalJs(`(() => {
      const group = () => document.querySelector('dialog.story-console-dialog[open] [data-console-section="library-pool"] .cast-subgroup[data-group="__ungrouped__"]');
      group().querySelector('.cast-subgroup-collapse').click();
      if (group()?.querySelector('.cast-subgroup-collapse')?.getAttribute('aria-expanded') !== 'true') return false;
      const rows = group()?.querySelector('.cast-subgroup-rows:not([hidden])');
      const row = [...(rows?.querySelectorAll('.story-console-row') ?? [])].find(el => el.innerText.includes('顾清寒'));
      const addBtn = [...(row?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === '+ 加入本局');
      if (!addBtn?.getClientRects().length) return false;
      addBtn.click();
      return true;
    })()`)
    assert(addedPoolNpc, 'Story console should offer to add 顾清寒 after expanding the ungrouped library pool')
    await waitFor(() => evalJs(`(() => {
      const d = document.querySelector('dialog.story-console-dialog[open]');
      return d && d.innerText.includes('本局已带入 NPC 人物卡（1）');
    })()`), 'NPC added to story cast in console')

    await evalJs(`(() => {
      const d = document.querySelector('dialog.story-console-dialog[open]');
      const sel = d.querySelector('select');
      const opt = [...sel.options].find(o => o.value && o.textContent.trim() === '沈砚');
      if (!opt) throw new Error('PC option 沈砚 not found in console select: ' + [...sel.options].map(o => o.textContent + ':' + o.value).join(','));
      sel.value = '';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const worldTab = [...d.querySelectorAll('.actor-sheet-tabs button')].find(b => b.textContent.includes('剧本设定与世界书'));
      worldTab.click();
    })()`)
    const worldPanelCheck = await waitFor(() => evalJs(`(() => {
      const d = document.querySelector('dialog.story-console-dialog[open]');
      const bookLabel = [...d.querySelectorAll('label')].find(l => l.textContent.includes('雾钟规则补丁'));
      const cb = bookLabel?.querySelector('input[type="checkbox"]:not(:disabled)');
      if (!cb) return false;
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      const embedDet = [...d.querySelectorAll('details')].find(el => el.textContent.includes('剧本内嵌词条预览'));
      let hasEmbedEntry = false;
      if (embedDet) {
        embedDet.open = true;
        hasEmbedEntry = embedDet.innerText.includes('钟楼停摆时间') && embedDet.innerText.includes('钟楼');
      }
      const syncLabel = [...d.querySelectorAll('label')].find(l => l.textContent.includes('同时存为该剧本卡默认班底'));
      const syncCb = syncLabel?.querySelector('input[type="checkbox"]');
      if (syncCb) {
        syncCb.checked = true;
        syncCb.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const hasWorldLibraryBtn = [...d.querySelectorAll('button')].some(b => b.textContent.includes('去世界书库'));
      const progTab = [...d.querySelectorAll('.actor-sheet-tabs button')].find(b => b.textContent.includes('进行情况与记忆'));
      progTab.click();
      return { hasEmbedDet: Boolean(embedDet), hasEmbedEntry, hasSyncDefaults: Boolean(syncCb), hasWorldLibraryBtn };
    })()`), 'Worldbook checked, embedded preview verified, and progress tab opened')
    assert(worldPanelCheck.hasEmbedDet && worldPanelCheck.hasEmbedEntry, 'Story Console World tab should render collapsible preview of card embedded worldbook entries')
    assert(worldPanelCheck.hasSyncDefaults && worldPanelCheck.hasWorldLibraryBtn, 'Story Console footer should render defaultCast sync & worldbook library jump')

    await evalJs(`(() => {
      const d = document.querySelector('dialog.story-console-dialog[open]');
      const save = [...d.querySelectorAll('button')].find(b => b.textContent.includes('保存并生效'));
      save.click();
    })()`)
    await waitFor(() => evalJs(`!document.querySelector('dialog.story-console-dialog[open]')`), 'Story console saved and closed')

    // Confirm persisted chat has updated cast & worldbook via API
    const chats = await (await fetch(`${baseUrl}/api/chats`)).json()
    assert(chats.length >= 1, 'Expected at least 1 persisted chat')
    const raw = await seed.getChat(chats[0].id)
    const rawInfo = JSON.stringify({ id: raw.id, actorIds: raw.actorIds, playerActorId: raw.playerActorId, extraBookIds: raw.extraBookIds, bookIds: raw.bookIds })
    assert(raw.actorIds?.includes(existingNpc.id), `Persisted chat should include added NPC: ${rawInfo}`)
    assert(Boolean(raw.playerActorId), `Persisted chat should have playerActorId bound: ${rawInfo}`)
    assert(raw.bookIds?.includes('book_audit_1'), `Persisted chat should include attached extra worldbook: ${rawInfo}`)
    assert(raw.systemPrompt.includes('银边眼镜与深蓝风衣'), 'Rebuilt systemPrompt should inject newly added NPC appearance')

    // Batch 2: verify card defaultCast persisted and pre-selects original cast in pickCast on subsequent new chat
    const updatedCard = await seed.getCard('card_audit_1')
    assert(updatedCard.defaultCast?.playerActorId === raw.playerActorId, 'Story card should sync defaultCast.playerActorId')
    assert(updatedCard.defaultCast?.actorIds?.includes(existingNpc.id), 'Story card should sync defaultCast.actorIds')
    await evalJs(`document.getElementById('new-chat').click()`)
    const defaultCastDialog = await waitFor(() => evalJs(`(() => {
      const cd = document.querySelector('dialog.cast-dialog[open]');
      if (!cd) return null;
      const sel = cd.querySelector('select');
      const npcLabel = [...cd.querySelectorAll('label.cast-check')].find(l => l.textContent.includes('顾清寒'));
      const npcBox = npcLabel?.querySelector('input[type="checkbox"]');
      const h2Rect = cd.querySelector('.dialog-head h2')?.getBoundingClientRect();
      const closeBtn = cd.querySelector('.dialog-head button.ghost');
      const closeRect = closeBtn?.getBoundingClientRect();
      const checkStyle = npcLabel ? getComputedStyle(npcLabel) : null;
      const boxRect = npcBox?.getBoundingClientRect();
      const result = {
        text: cd.innerText,
        pcSelected: Boolean(sel?.value),
        npcSelected: Boolean(npcBox?.checked),
        headAligned: Boolean(h2Rect && closeRect && Math.abs(h2Rect.top - closeRect.top) < 18),
        rowAligned: checkStyle?.flexDirection === 'row' && Boolean(boxRect && boxRect.width <= 24),
      };
      closeBtn?.click();
      return result;
    })()`), 'pickCast dialog pre-selected defaultCast')
    assert(defaultCastDialog.text.includes('已自动预选上次/创作时绑定的原班人马'), 'pickCast should display defaultCast preselection hint')
    assert(defaultCastDialog.pcSelected && defaultCastDialog.npcSelected, 'pickCast should automatically preselect saved PC & NPC from defaultCast')
    assert(defaultCastDialog.headAligned && defaultCastDialog.rowAligned, `cast-dialog layout misaligned: ${JSON.stringify(defaultCastDialog)}`)

    // Batch 3: verify #settle-chat opens settle-dialog with actor cards AND worldbook event writeback
    await evalJs(`document.getElementById('settle-chat').click()`)
    const settleDialogState = await waitFor(() => evalJs(`(() => {
      const sd = document.querySelector('dialog.settle-dialog[open]');
      if (!sd) return null;
      return {
        text: sd.innerText,
        overflowX: sd.scrollWidth > sd.clientWidth + 4,
      };
    })()`), 'Adventure settlement dialog opened')
    assert(!settleDialogState.overflowX, 'Settlement dialog must not overflow horizontally')
    assert(settleDialogState.text.includes('顾清寒') && settleDialogState.text.includes('世界书事件写回'), 'Settlement dialog should render both actor settlement cards and worldbook writeback panel')
    await evalJs(`(() => {
      const sd = document.querySelector('dialog.settle-dialog[open]');
      const npc = [...sd.querySelectorAll('.settle-card')].find(card => card.querySelector('strong')?.textContent.includes('顾清寒'))
      const summary = npc?.querySelector('textarea')
      if (!summary || summary.value.trim()) throw Error('An unevidenced NPC must start with an empty settlement summary')
      summary.value = '顾清寒在雾钟旅舍见证钟摆重启。'
      summary.dispatchEvent(new Event('input', { bubbles: true }))
      const addWorldBtn = [...sd.querySelectorAll('button')].find(b => b.textContent.includes('补充一条世界事纪'));
      addWorldBtn.click();
      const titleInput = [...sd.querySelectorAll('input')].find(i => i.placeholder?.includes('雾钟旅舍暗门'));
      titleInput.value = '钟楼钟摆重启';
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      const contentBox = [...sd.querySelectorAll('textarea')].find(t => t.placeholder?.includes('写回世界书'));
      contentBox.value = '零点钟摆再次运转，大厅暗门随之开启。';
      contentBox.dispatchEvent(new Event('input', { bubbles: true }));
      const sel = sd.querySelector('select');
      if ([...sel.options].some(o => o.value === 'book_audit_1')) {
        sel.value = 'book_audit_1';
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const applyBtn = [...sd.querySelectorAll('button')].find(b => b.textContent.includes('确认写回'));
      applyBtn.click();
    })()`)
    await waitFor(() => evalJs(`!document.querySelector('dialog.settle-dialog[open]')`), 'Settlement dialog applied and closed')
    const settledBook = await seed.getBook('book_audit_1')
    assert(settledBook.entries.some(e => e.comment === '钟楼钟摆重启'), 'Settlement worldbook event should persist into book_audit_1')
    const reopenedAfterSettlement = createStore(dataRoot, { subscription: false, lan: false })
    await reopenedAfterSettlement.init()
    const settledNpcAfter = await reopenedAfterSettlement.actors.get(existingNpc.id)
    assert(settledNpcAfter.chronicle?.some(row => row.summary === '顾清寒在雾钟旅舍见证钟摆重启。'), 'Settlement should preserve the confirmed NPC chronicle after reopening')

    // Step 4: Switch to left Actors tab -> verify reverse story/chat links & edit multi-target relation on 顾清寒 -> start 1v1 private chat & verify opening greeting renders in story mode
    await evalJs(`document.getElementById('tab-actors').click()`)
    await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('#actor-list .actor-item')].find(li => li.innerText.includes('顾清寒')))`), 'Actors list rendered')
    await evalJs(`([...document.querySelectorAll('#actor-list .actor-item')].find(li => li.innerText.includes('顾清寒'))).click()`)
    await waitFor(() => evalJs(`(() => {
      const ad = document.querySelector('dialog.actor-dialog[open]');
      if (!ad) return null;
      return ad.innerText.includes('剧本：雾钟旅舍·审计卡') && ad.innerText.includes('会话：');
    })()`), 'Actor detail dialog rendered reverse story card & chat appearance chips')
    await evalJs(`(() => {
      const ad = document.querySelector('dialog.actor-dialog[open]');
      const editBtn = [...ad.querySelectorAll('button')].find(b => b.textContent.includes('编辑档案'));
      if (editBtn) editBtn.click();
      const memTab = [...ad.querySelectorAll('.actor-main-tabs button')].find(b => b.textContent.includes('记忆与关系'));
      memTab.click();
    })()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('dialog.actor-dialog[open] select'))`), 'Multi-relation target selector rendered')
    await evalJs(`(() => {
      const ad = document.querySelector('dialog.actor-dialog[open]');
      const sel = [...ad.querySelectorAll('select')].find(s => [...s.options].some(o => o.textContent.includes('沈砚')));
      const opt = [...sel.options].find(o => o.textContent.includes('沈砚'));
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`)
    await waitFor(() => evalJs(`(() => {
      const ad = document.querySelector('dialog.actor-dialog[open]');
      const bond = ad.querySelector('input[placeholder*="患难搭档"]');
      if (!bond) return false;
      bond.value = '夜班搭档';
      bond.dispatchEvent(new Event('input', { bubbles: true }));
      const saveBtn = [...ad.querySelectorAll('button')].find(b => b.textContent.includes('保存改动'));
      saveBtn.click();
      return true;
    })()`), 'Multi-relation edit saved')
    await waitFor(() => evalJs(`!document.querySelector('dialog.actor-dialog[open]')`), 'Actor editor closed after relation edit')
    const savedNpc = await seed.actors.get(existingNpc.id)
    assert(Object.values(savedNpc.relations ?? {}).some(r => r.bond === '夜班搭档'), 'Actor multi-target relation should persist on NPC')

    // Lossless NPC <-> PC switch: set speechStyle & voice, toggle NPC -> PC & save, verify NPC-only data preserved, toggle back PC -> NPC
    await seed.actors.save(existingNpc.id, { ...savedNpc, speechStyle: '沉稳少言，惯用冷幽默', voice: 'browser:audit-voice' })
    await cdp('Page.navigate', { url: baseUrl })
    await waitFor(() => evalJs(`Boolean(document.getElementById('tab-actors'))`), 'reload before lossless switch check')
    await evalJs(`document.getElementById('tab-actors').click()`)
    await waitFor(() => evalJs(`Boolean([...document.querySelectorAll('#actor-list .actor-item')].find(li => li.innerText.includes('顾清寒')))`), 'Actors list rendered for switch test')
    await evalJs(`([...document.querySelectorAll('#actor-list .actor-item')].find(li => li.innerText.includes('顾清寒'))).click()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('dialog.actor-dialog[open]'))`), 'Actor workbench opened for switch test')
    await evalJs(`(() => {
      const ad = document.querySelector('dialog.actor-dialog[open]');
      const editBtn = [...ad.querySelectorAll('button')].find(b => b.textContent.includes('编辑档案'));
      if (editBtn) editBtn.click();
      const pcPill = [...ad.querySelectorAll('.actor-kind-pill')].find(b => b.textContent.includes('我的角色'));
      pcPill.click();
      const saveBtn = [...ad.querySelectorAll('button')].find(b => b.textContent.includes('保存改动'));
      saveBtn.click();
    })()`)
    await waitFor(() => evalJs(`!document.querySelector('dialog.actor-dialog[open]')`), 'Actor workbench closed after NPC->PC save')
    const toggledPc = await seed.actors.get(existingNpc.id)
    assert(toggledPc.kind === 'pc', 'Actor kind should switch to pc')
    assert(toggledPc.speechStyle === '沉稳少言，惯用冷幽默', 'Switching NPC->PC must preserve speechStyle')
    assert(toggledPc.voice === 'browser:audit-voice', 'Switching NPC->PC must preserve voice')
    assert(Object.values(toggledPc.relations ?? {}).some(r => r.bond === '夜班搭档'), 'Switching NPC->PC must preserve relations')

    await evalJs(`([...document.querySelectorAll('#actor-list .actor-item')].find(li => li.innerText.includes('顾清寒'))).click()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('dialog.actor-dialog[open]'))`), 'Actor workbench reopened to switch back PC->NPC')
    await evalJs(`(() => {
      const ad = document.querySelector('dialog.actor-dialog[open]');
      const editBtn = [...ad.querySelectorAll('button')].find(b => b.textContent.includes('编辑档案'));
      if (editBtn) editBtn.click();
      const npcPill = [...ad.querySelectorAll('.actor-kind-pill')].find(b => b.textContent.trim() === 'NPC');
      npcPill.click();
      const saveBtn = [...ad.querySelectorAll('button')].find(b => b.textContent.includes('保存改动'));
      saveBtn.click();
    })()`)
    await waitFor(() => evalJs(`!document.querySelector('dialog.actor-dialog[open]')`), 'Actor workbench closed after PC->NPC restore')
    const restoredNpc = await seed.actors.get(existingNpc.id)
    assert(restoredNpc.kind === 'npc' && restoredNpc.speechStyle === '沉稳少言，惯用冷幽默' && restoredNpc.voice === 'browser:audit-voice', 'Restoring PC->NPC must keep all NPC attributes lossless')

    await evalJs(`(() => {
      const row = [...document.querySelectorAll('#actor-list .actor-item')].find(li => li.innerText.includes('顾清寒'));
      const chatBtn = row.querySelector('.actor-chat-btn');
      chatBtn.click();
    })()`)
    const actorChatOk = await waitFor(() => evalJs(`(() => {
      const t = document.getElementById('transcript');
      if (!t || !t.innerText.includes('顾清寒出现在你面前')) return null;
      return {
        hasDirectText: Boolean(t.querySelector('.story.direct-text')),
        hasStoryMsg: Boolean(t.querySelector('article.msg.assistant .story')),
      };
    })()`), '1v1 actor chat opened with visible story greeting')
    assert(actorChatOk.hasStoryMsg && !actorChatOk.hasDirectText, '1v1 actor chat should render as story prose rather than direct Q&A answer')

    // Batch 3: verify VN mode loads cleanly with standalone actor cast & sprite fallback without console/HTTP errors
    await evalJs(`document.getElementById('vn-toggle').click()`)
    const vnActive = await waitFor(() => evalJs(`(() => {
      const vn = document.getElementById('vn');
      if (!vn || vn.hidden) return null;
      return { text: vn.innerText };
    })()`), 'VN mode rendered cleanly on 1v1 actor chat')
    assert(vnActive.text.includes('顾清寒出现在你面前'), 'VN textbox should display standalone actor line cleanly')
    await evalJs(`document.getElementById('vn-toggle').click()`)

    // Step 4b: Freeform Group Chat (#group-chat-btn) -> pull actors + standalone worldbook + scenario without story card
    await evalJs(`document.getElementById('group-chat-btn').click()`)
    const groupDlgState = await waitFor(() => evalJs(`(() => {
      const gd = document.querySelector('dialog.group-chat-dialog[open]');
      if (!gd) return null;
      const bodyChecks = [...gd.querySelectorAll('.cast-group .cast-check')];
      const actorBoxes = gd.querySelectorAll('.cast-group:first-of-type input[type="checkbox"]');
      const bookBox = [...gd.querySelectorAll('.cast-group .cast-check')].find(r => r.innerText.includes('雾钟规则补丁'))?.querySelector('input');
      const scenarioInp = gd.querySelector('input[placeholder*="深夜"]');
      const overflowX = gd.scrollWidth > gd.clientWidth + 4;
      return {
        hasActorChecks: actorBoxes.length > 0,
        hasBook: Boolean(bookBox),
        hasScenario: Boolean(scenarioInp),
        overflowX,
        checkCount: bodyChecks.length,
      };
    })()`), 'Group chat dialog opened cleanly')
    assert(groupDlgState.hasActorChecks && groupDlgState.hasBook && groupDlgState.hasScenario, `Group chat dialog must show participants, worldbooks, and scenario; got ${JSON.stringify(groupDlgState)}`)
    assert(!groupDlgState.overflowX, 'Group chat dialog must not overflow horizontally')

    await evalJs(`(() => {
      const gd = document.querySelector('dialog.group-chat-dialog[open]');
      const guRow = [...gd.querySelectorAll('.cast-group .cast-check')].find(r => r.innerText.includes('顾清寒'));
      const guBox = guRow?.querySelector('input');
      if (guBox && !guBox.checked) guBox.click();
      const wbRow = [...gd.querySelectorAll('.cast-group .cast-check')].find(r => r.innerText.includes('雾钟规则补丁'));
      const wbBox = wbRow?.querySelector('input');
      if (wbBox && !wbBox.checked) wbBox.click();
      const scenarioInp = gd.querySelector('input[placeholder*="深夜"]');
      scenarioInp.value = '暴雨夜雾钟大厅对质';
      scenarioInp.dispatchEvent(new Event('input', { bubbles: true }));
      const startBtn = [...gd.querySelectorAll('button')].find(b => b.textContent.includes('开始群聊'));
      startBtn.click();
    })()`)
    await waitFor(() => evalJs(`(() => {
      const t = document.getElementById('transcript');
      return !document.querySelector('dialog.group-chat-dialog[open]') && Boolean(t && t.innerText.includes('暴雨夜雾钟大厅对质'));
    })()`), 'Group chat launched with custom scenario & participants')
    assert(!await evalJs(`document.body.classList.contains('direct-chat')`), 'Group chat must not be locked into direct-chat Q&A mode')
    assert(!await evalJs(`document.getElementById('story-console-btn').hidden`), 'Group chat must expose Story Console button')

    // Step 5 (Batch 2 edge case): 0 actors + existing standalone worldbook -> pickCast & group-chat empty state both work cleanly
    for (const a of await seed.actors.list()) await seed.actors.remove(a.id)
    await cdp('Page.navigate', { url: baseUrl })
    await waitFor(() => evalJs(`Boolean(document.getElementById('new-chat') && document.getElementById('card-list')?.children.length)`), 'app reload after deleting all actors')
    await evalJs(`document.getElementById('tab-actors').click()`)
    await evalJs(`document.getElementById('group-chat-btn').click()`)
    const emptyGroupDlg = await waitFor(() => evalJs(`(() => {
      const gd = document.querySelector('dialog.group-chat-dialog[open]');
      if (!gd) return null;
      const text = gd.innerText;
      gd.querySelector('.dialog-head button.ghost')?.click();
      return text;
    })()`), 'Group chat empty state opens with clear guidance when 0 actors exist')
    assert(emptyGroupDlg.includes('新建人物卡'), 'Empty group chat dialog must offer quick character creation action')
    await evalJs(`document.getElementById('tab-stories').click()`)
    await evalJs(`(() => {
      const card = [...document.querySelectorAll('#card-list li[data-id]')].find(el => el.innerText.includes('雾钟旅舍·审计卡'));
      if (card && !card.classList.contains('active')) card.click();
      document.getElementById('new-chat').click();
    })()`)
    const emptyActorCastDlg = await waitFor(() => evalJs(`(() => {
      const cd = document.querySelector('dialog.cast-dialog[open]');
      if (!cd) return null;
      const text = cd.innerText;
      const closeBtn = cd.querySelector('.dialog-head button.ghost');
      closeBtn?.click();
      return text;
    })()`), 'pickCast opens when 0 actors exist as long as standalone worldbooks exist')
    assert(emptyActorCastDlg.includes('雾钟规则补丁'), 'pickCast must display standalone worldbook options even with 0 actors')

    // Verify GET /api/cards/direct carries direct: true and Global AI Butler is integrated into #right ([ 状态 | ✦ AI 管家 ])
    const directSummary = await (await fetch(`${baseUrl}/api/cards/direct`)).json()
    assert(directSummary.direct === true, '/api/cards/direct summary must preserve direct: true')
    const butlerEntryState = await evalJs(`(() => {
      const btn = document.getElementById('butler-open');
      const right = document.getElementById('right');
      const drawer = document.getElementById('butler-drawer');
      const statePane = document.getElementById('right-state-pane');
      const tabState = document.getElementById('right-tab-state');
      const tabButler = document.getElementById('right-tab-butler');
      const foldRight = document.getElementById('fold-right');
      const hasDirectItem = Boolean(document.querySelector('#card-list .direct-item'));
      const topAligned = Boolean(
        tabState && tabButler && foldRight
        && Math.abs(tabState.getBoundingClientRect().top - tabButler.getBoundingClientRect().top) < 2
        && Math.abs(tabButler.getBoundingClientRect().top - foldRight.getBoundingClientRect().top) < 8
      );
      return {
        btnVisible: Boolean(btn && btn.offsetWidth > 0 && btn.offsetHeight > 0 && btn.closest('.pane-actions')),
        insideRight: Boolean(right && drawer && right.contains(drawer) && statePane && right.contains(statePane)),
        topAligned,
        initialStateActive: Boolean(tabState?.classList.contains('active') && !statePane?.hidden && drawer?.hidden),
        hasDirectItem,
        activeCardTitle: document.getElementById('chat-title')?.innerText || '',
      };
    })()`)
    assert(butlerEntryState.btnVisible, 'Top-left #butler-open button must be visible inside .pane-actions')
    assert(butlerEntryState.insideRight && butlerEntryState.topAligned && butlerEntryState.initialStateActive, `Unified right pane tabs must align cleanly: ${JSON.stringify(butlerEntryState)}`)
    assert(!butlerEntryState.hasDirectItem, 'Direct chat item must be removed from #card-list')

    // Click #butler-open -> switches #right to ✦ AI 管家 tab and highlights #butler-open
    await evalJs(`document.getElementById('butler-open').click()`)
    const butlerTabOpen = await waitFor(() => evalJs(`(() => {
      const right = document.getElementById('right');
      const d = document.getElementById('butler-drawer');
      const s = document.getElementById('right-state-pane');
      const btn = document.getElementById('butler-open');
      const tabButler = document.getElementById('right-tab-butler');
      if (!d || d.hidden || !s?.hidden) return null;
      return {
        overflowX: d.scrollWidth > d.clientWidth + 4 || document.documentElement.scrollWidth > document.documentElement.clientWidth + 4,
        activeCardTitle: document.getElementById('chat-title')?.innerText || '',
        btnActive: Boolean(btn?.classList.contains('is-active') && btn?.getAttribute('aria-expanded') === 'true'),
        rightExpanded: !document.documentElement.hasAttribute('data-fold-right'),
        butlerMode: Boolean(right?.classList.contains('is-butler-mode') && tabButler?.classList.contains('active')),
      };
    })()`), 'Butler tab opened cleanly inside #right')
    assert(!butlerTabOpen.overflowX, 'Butler pane must not cause horizontal overflow')
    assert(butlerTabOpen.btnActive && butlerTabOpen.rightExpanded && butlerTabOpen.butlerMode, `Expected #butler-open active and #right in butler mode: ${JSON.stringify(butlerTabOpen)}`)
    assert(butlerTabOpen.activeCardTitle === butlerEntryState.activeCardTitle, 'Opening butler tab must not disturb the main stage chat')

    // Switch to 状态 tab via #right-tab-state -> #butler-open loses .is-active
    await evalJs(`document.getElementById('right-tab-state').click()`)
    const stateTabBack = await waitFor(() => evalJs(`(() => {
      const d = document.getElementById('butler-drawer');
      const s = document.getElementById('right-state-pane');
      const btn = document.getElementById('butler-open');
      if (!d?.hidden || s?.hidden) return null;
      return {
        btnActive: Boolean(btn?.classList.contains('is-active')),
        ariaExpanded: btn?.getAttribute('aria-expanded'),
      };
    })()`), 'Switched back to 状态 tab')
    assert(!stateTabBack.btnActive && stateTabBack.ariaExpanded === 'false', '#butler-open must deactivate when switching to 状态 tab')

    // Click #butler-open -> enters butler tab; click #butler-open again -> folds #right; click again -> unfolds #right in butler tab
    await evalJs(`document.getElementById('butler-open').click()`)
    await waitFor(() => evalJs(`Boolean(!document.getElementById('butler-drawer')?.hidden && document.getElementById('butler-open')?.classList.contains('is-active'))`), 'Butler tab re-activated from 状态 tab')
    await evalJs(`document.getElementById('butler-open').click()`)
    await waitFor(() => evalJs(`Boolean(document.documentElement.hasAttribute('data-fold-right') && !document.getElementById('butler-open')?.classList.contains('is-active'))`), 'Clicking #butler-open while in butler tab folds #right')
    await evalJs(`document.getElementById('butler-open').click()`)
    await waitFor(() => evalJs(`Boolean(!document.documentElement.hasAttribute('data-fold-right') && !document.getElementById('butler-drawer')?.hidden && document.getElementById('butler-open')?.classList.contains('is-active'))`), 'Clicking #butler-open while folded expands #right in butler tab')

    // Trigger a quick action / proposal inside Butler -> render .butler-action-card -> click .butler-apply-btn
    await evalJs(`(() => {
      const chip = [...document.querySelectorAll('#butler-quick .butler-chip')].find(b => b.textContent.includes('调整每轮字数'));
      chip.click();
    })()`)
    const butlerActionRendered = await waitFor(() => evalJs(`(() => {
      const card = document.querySelector('#butler-messages .butler-action-card');
      const btn = card?.querySelector('.butler-apply-btn');
      if (!card || !btn) return null;
      return { title: card.innerText, btnText: btn.innerText };
    })()`), 'Butler action preview card rendered')
    assert(butlerActionRendered.title.includes('300') && butlerActionRendered.btnText.includes('确认应用'), 'Butler preview card must show proposed changes and confirm button')

    await evalJs(`document.querySelector('#butler-messages .butler-action-card .butler-apply-btn').click()`)
    await waitFor(() => evalJs(`Boolean(document.querySelector('#butler-messages .butler-action-card.is-applied'))`), 'Butler action card applied')
    const settingsAfterButler = await seed.getSettings()
    assert(settingsAfterButler.basic.lengthMin === 300 && settingsAfterButler.basic.lengthMax === 600, 'Applied butler action must persist updated settings in store')
    await evalJs(`document.getElementById('fold-right').click()`)
    await waitFor(() => evalJs(`Boolean(document.documentElement.hasAttribute('data-fold-right') && !document.getElementById('butler-open')?.classList.contains('is-active'))`), 'Right pane folded via #fold-right')

    // Verify 0-story-card state does NOT fall back to DIRECT_CARD / 直连对话
    const allCards = await (await fetch(`${baseUrl}/api/cards`)).json()
    for (const c of allCards) {
      await fetch(`${baseUrl}/api/cards/${encodeURIComponent(c.id)}`, { method: 'DELETE', headers: { 'x-agent-tavern': '1' } })
    }
    await cdp('Page.reload', { ignoreCache: true })
    const zeroCardState = await waitFor(() => evalJs(`(() => {
      const list = document.getElementById('card-list');
      if (!list || !list.innerText.includes('还没有故事')) return null;
      return {
        chatTitle: document.getElementById('chat-title')?.innerText?.trim() || '',
        directTipHidden: Boolean(document.getElementById('direct-tip')?.hidden),
        directBodyClass: document.body.classList.contains('direct-chat'),
        emptyTitle: document.querySelector('#empty .empty-title')?.innerText?.trim() || '',
      };
    })()`), '0-card clean empty stage after reload')
    assert(zeroCardState.chatTitle === '选择一个故事开始', `0-card #chat-title must be 选择一个故事开始, got: ${zeroCardState.chatTitle}`)
    assert(zeroCardState.directTipHidden, '#direct-tip must stay hidden with 0 cards')
    assert(!zeroCardState.directBodyClass, 'body must not enter direct-chat class with 0 cards')
    assert(zeroCardState.emptyTitle.includes('导入或创建一个故事'), `0-card empty stage must show story import guidance, got: ${zeroCardState.emptyTitle}`)

    assert(runtimeErrors.length === 0, `Browser runtime/console errors: ${runtimeErrors.join(' | ')}`)
    assert(failedHttp.length === 0, `Unexpected HTTP >= 400 responses: ${failedHttp.join(' | ')}`)
    console.log('UI AUDIT PASS: 0 console errors, 0 HTTP errors, Forge/PC/Console/Worldbook/defaultCast/Relations/1v1-Actor flows verified end-to-end.')
  } finally {
    if (runtimeErrors.length || failedHttp.length) {
      console.error('Captured audit errors:', { runtimeErrors, failedHttp })
    }
    await browser.close()
    await new Promise(r => server.close(r))
    await rm(dataRoot, { recursive: true, force: true }).catch(() => {})
    await rm(userDir, { recursive: true, force: true }).catch(() => {})
  }
}

runAudit().catch(err => {
  console.error('UI AUDIT FAILED:', err)
  process.exitCode = 1
})
