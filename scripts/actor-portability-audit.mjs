// Playwright Chrome audit using two temporary local data directories and isolated browser contexts.
// Set CICA_PLAYWRIGHT_ROOT to an existing Playwright installation when it isn't installed in this project.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createApp } from '../server/http.mjs'
import { createStore } from '../server/store.mjs'

const playwrightRoot = process.env.CICA_PLAYWRIGHT_ROOT
const requirePlaywright = createRequire(playwrightRoot ? path.join(path.resolve(playwrightRoot), 'package.json') : import.meta.url)
const { chromium } = requirePlaywright('playwright')
const pngBytes = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOIaj7xHwAFhQKl2hhAqAAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMwz2v6DwAELgInmzrQ7QAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNIMQr4DwADygHmXzxdpQAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOokNvyHwAEpgJK3kdb0QAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGM46+byHwAFkgJXiwqObAAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMwSlH5DwADQAG66BCibAAAAABJRU5ErkJggg==',
].map(value => Buffer.from(value, 'base64'))
const profileKeys = ['id', 'kind', 'name', 'group', 'aliases', 'summary', 'background', 'personality', 'appearance', 'speechStyle', 'sheets']
const existingGroup = '渡口同行者'
const portableGroup = '档案调查组'

async function startInstance(dataRoot) {
  const store = createStore(dataRoot, { subscription: false, lan: false })
  await store.init()
  await store.saveSettings({ uiLanguage: 'zh' })
  const app = createApp({ dataRoot, store })
  const server = await app.listen({ port: 0, host: '127.0.0.1' })
  return {
    store,
    server,
    url: `http://127.0.0.1:${server.address().port}`,
    async close() {
      if (!server.listening) return
      app.network.stop()
      server.closeAllConnections?.()
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    },
  }
}

async function seedActor(store, { images, ...profile }) {
  let actor = await store.actors.save(null, profile)
  actor = await store.actors.saveAvatar(actor.id, images[0])
  actor = await store.actors.saveSprite(actor.id, 'idle', images[1])
  actor = await store.actors.saveSprite(actor.id, 'walk', images[2])
  return {
    actor,
    images: new Map([
      [actor.avatar, images[0]],
      ...actor.sprites.map((name, index) => [`sprites/${name}`, images[index + 1]]),
    ]),
  }
}

function assertProfile(actual, expected) {
  for (const field of profileKeys) assert.deepEqual(actual[field], expected[field], `actor field ${field} must round-trip`)
}

async function openWorkbench(page, actor) {
  await page.locator('#actor-search').fill(actor.name)
  const row = page.locator('#actor-list .actor-item').filter({ has: page.getByText(actor.name, { exact: true }) })
  await row.click()
  const workbench = page.locator('dialog.actor-dialog[open]')
  await workbench.getByRole('heading', { name: actor.name, exact: true, level: 2 }).waitFor()
  return workbench
}

async function closeWorkbench(workbench) {
  await workbench.locator('.actor-wb-head').getByRole('button', { name: '×', exact: true }).click()
  await workbench.waitFor({ state: 'hidden' })
}

async function setGroup(page, workbench, store, actorId, value, useExisting = false) {
  const groupControl = workbench.locator('[data-actor-group-control]')
  await groupControl.click()
  const dialog = page.locator('[data-actor-group-dialog]')
  const input = dialog.locator('[data-actor-group-value]')
  if (useExisting) {
    await dialog.locator('.combo-arrow').click()
    await dialog.getByRole('option', { name: value, exact: true }).click()
  } else if (value) {
    await input.fill(value)
  } else {
    await dialog.locator('[data-actor-group-clear]').click()
  }
  assert.equal(await input.inputValue(), value, 'group editor did not select the requested value')
  await dialog.locator('[data-actor-group-save]').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await store.actors.get(actorId)).group, value, 'workbench did not persist the group')
  await page.waitForFunction(label =>
    document.querySelector('dialog.actor-dialog[open] [data-actor-group-control]')?.textContent.includes(label),
  value || '未分组')
}

async function downloadActor(page, workbench, tmp, fixture, includeHistory) {
  await workbench.locator('[data-actor-export]').click()
  const dialog = page.locator('[data-actor-export-dialog]')
  const history = dialog.locator('[data-actor-export-history]')
  assert.equal(await history.isChecked(), false, 'history must be opt-in for each export')
  if (includeHistory) await history.check()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.locator('[data-actor-export-download]').click(),
  ])
  const exported = new URL(download.url())
  assert.equal(exported.pathname, `/api/actors/${fixture.actor.id}/export`)
  assert.equal(exported.searchParams.get('includeHistory') === '1', includeHistory)
  assert.equal(await download.failure(), null, 'export download failed')
  assert.match(download.suggestedFilename(), /\.tavernactor$/i)
  const file = path.join(tmp, `${fixture.actor.kind}-${includeHistory ? 'with' : 'without'}-history.tavernactor`)
  await download.saveAs(file)
  await dialog.waitFor({ state: 'hidden' })
  const archive = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(archive.format, 'cicatavern-actor')
  assert.equal(archive.version, 1)
  assertProfile(archive.actor, fixture.actor)
  for (const field of ['chronicle', 'relations']) {
    if (includeHistory) assert.deepEqual(archive.actor[field], fixture.actor[field])
    else assert.equal(Object.hasOwn(archive.actor, field), false, `${field} must be omitted when not opted in`)
  }
  assert.deepEqual(Object.keys(archive.assets).sort(), [...fixture.images.keys()].sort())
  for (const [fileName, bytes] of fixture.images) assert.deepEqual(Buffer.from(archive.assets[fileName], 'base64'), bytes)
  return { file, archive }
}

const waitForImport = page => page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/actors/import')

async function uploadActor(page, file) {
  const [response] = await Promise.all([
    waitForImport(page),
    (async () => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#actor-import-btn').click()])
      await chooser.setFiles(file)
    })(),
  ])
  return response
}

async function resolveConflict(page, file, action) {
  const initial = await uploadActor(page, file)
  assert.equal(initial.status(), 409, 'a conflicting import must display a decision')
  assert.equal((await initial.json()).code, 'ACTOR_IMPORT_CONFLICT')
  const dialog = page.locator('[data-actor-import-conflict]')
  await dialog.waitFor()
  assert.equal(await dialog.locator('[data-actor-import-skip]').isVisible(), true)
  assert.equal(await dialog.locator('[data-actor-import-copy]').isVisible(), true)
  if (action === 'skip') {
    await dialog.locator('[data-actor-import-skip]').click()
    await dialog.waitFor({ state: 'hidden' })
    return
  }
  const [response] = await Promise.all([waitForImport(page), dialog.locator(`[data-actor-import-${action}]`).click()])
  assert.equal(response.request().postDataJSON().onConflict, action)
  assert.equal(response.ok(), true, `conflict resolution failed: ${await response.text()}`)
  await dialog.waitFor({ state: 'hidden' })
  return response.json()
}

async function assertAssetBytes(page, origin, actorId, assets) {
  for (const [relative, expected] of assets) {
    const assetPath = relative.split('/').map(encodeURIComponent).join('/')
    const url = `${origin}/api/actors/${encodeURIComponent(actorId)}/files/${assetPath}`
    const response = await page.request.get(url)
    try {
      assert.equal(response.status(), 200, url)
      assert.match(response.headers()['content-type'], /^image\/png\b/)
      assert.deepEqual(await response.body(), expected, url)
    } finally {
      await response.dispose()
    }
  }
}

async function assertRestoredWorkbench(page, origin, fixture, showHistory) {
  const { actor, images } = fixture
  const workbench = await openWorkbench(page, actor)
  await workbench.getByText(actor.summary, { exact: true }).waitFor()
  assert.match(await workbench.locator('.actor-kind-pill.active').innerText(), actor.kind === 'pc' ? /\bPC\b/ : /\bNPC\b/)
  assert.ok((await workbench.locator('[data-actor-group-control]').innerText()).includes(actor.group))
  const avatar = workbench.locator('img.actor-portrait')
  await avatar.waitFor()
  const shownImages = [avatar]
  if (actor.kind === 'npc') {
    const sprites = workbench.locator('.actor-sprites img')
    assert.equal(await sprites.count(), actor.sprites.length)
    for (const sprite of await sprites.all()) shownImages.push(sprite)
  }
  const decodedPaths = []
  for (const image of shownImages) {
    decodedPaths.push(await image.evaluate(async img => {
      await img.decode()
      return { url: img.currentSrc, width: img.naturalWidth }
    }))
  }
  const visibleFiles = actor.kind === 'npc' ? [...images.keys()] : [actor.avatar]
  assert.deepEqual(
    decodedPaths.map(({ url, width }) => [url, width]).sort(),
    visibleFiles.map(file => [`${origin}/api/actors/${actor.id}/files/${file}`, 1]).sort(),
  )
  await assertAssetBytes(page, origin, actor.id, images)
  await workbench.getByRole('button', { name: '规则属性', exact: true }).click()
  if (actor.kind === 'pc') {
    await workbench.getByRole('button', { name: /CoC 7版/ }).click()
    await workbench.getByText('图书馆使用 65%', { exact: true }).waitFor()
  } else {
    await workbench.getByRole('button', { name: /原生 RPG/ }).click()
    await workbench.getByText('渡口领航员', { exact: true }).waitFor()
  }
  await workbench.getByRole('button', { name: actor.kind === 'pc' ? '冒险履历' : '记忆与关系', exact: true }).click()
  if (showHistory) await workbench.getByText(actor.chronicle[0].summary, { exact: true }).waitFor()
  else await workbench.getByText(/还没有冒险经历记录/).waitFor()
  await closeWorkbench(workbench)
}

async function run() {
  const temp = await realpath(tmpdir())
  const root = await realpath(await mkdtemp(path.join(temp, 'cica-actor-portability-')))
  assert.match(path.relative(temp, root), /^cica-actor-portability-[A-Za-z0-9]+$/)
  let browser
  let source
  let target
  const pageErrors = []
  const openSession = async url => {
    const context = await browser.newContext({ acceptDownloads: true, locale: 'zh-CN', viewport: { width: 1280, height: 900 } })
    const page = await context.newPage()
    page.on('pageerror', error => pageErrors.push(error.message))
    await page.goto(url)
    await page.locator('#tab-actors').click()
    await page.locator('#actor-panel').waitFor()
    return { context, page }
  }
  try {
    source = await startInstance(path.join(root, 'source'))
    const pc = await seedActor(source.store, {
      id: 'actor_portability_pc', kind: 'pc', name: '林蓝', group: '原始组',
      aliases: ['阿蓝'], summary: '收集水文档案的调查员', background: '来自北镇防汛站',
      personality: '认真谨慎', appearance: '墨绿色便帽', speechStyle: '语速平缓',
      sheets: { coc7: { attributes: { int: 75 }, skills: { 图书馆使用: 65 }, hp: 12, items: ['水文日志'] } },
      chronicle: [{ summary: '核对了暴雨前的船票存根。', storyTitle: '河口旧档' }],
      relations: { npc_guide: { label: '阿槐', bond: '同行者', impression: '答应带路' } },
      images: pngBytes.slice(0, 3),
    })
    const npc = await seedActor(source.store, {
      id: 'actor_portability_npc', kind: 'npc', name: '阿槐', group: existingGroup,
      aliases: ['槐船长'], summary: '会识读水标的船工', background: '熟悉西边的浅滩',
      personality: '话少但直接', appearance: '褐色雨衣', speechStyle: '先说地点再说时间',
      sheets: { native: { rank: '渡口领航员', skills: ['辨识水标'], items: ['摆渡木牌'] } },
      chronicle: [{ summary: '在雨停前修好了木船。', storyTitle: '渡口急雨' }],
      relations: { player: { bond: '熟识', impression: '愿意在南岸等你' } },
      images: pngBytes.slice(3),
    })
    browser = await chromium.launch({ channel: 'chrome', headless: true })
    const from = await openSession(source.url)
    let workbench = await openWorkbench(from.page, pc.actor)
    for (const [value, useExisting] of [[existingGroup, true], [portableGroup, false], ['', false], [portableGroup, false]]) {
      await setGroup(from.page, workbench, source.store, pc.actor.id, value, useExisting)
      assert.deepEqual(await source.store.actors.get(npc.actor.id), npc.actor, 'solo grouping changed another card')
    }
    pc.actor = await source.store.actors.get(pc.actor.id)
    const pcWith = await downloadActor(from.page, workbench, root, pc, true)
    await downloadActor(from.page, workbench, root, pc, false)
    await closeWorkbench(workbench)
    workbench = await openWorkbench(from.page, npc.actor)
    const npcWithout = await downloadActor(from.page, workbench, root, npc, false)
    const npcWith = await downloadActor(from.page, workbench, root, npc, true)
    await from.context.close()
    await source.close()
    assert.equal(source.server.listening, false)

    target = await startInstance(path.join(root, 'target'))
    assert.notEqual(target.url, source.url, 'source and target HTTP listeners must be distinct')
    assert.deepEqual(await target.store.actors.list(), [])
    const to = await openSession(target.url)
    for (const [bundle, fixture, withHistory] of [[pcWith, pc, true], [npcWithout, npc, false]]) {
      const response = await uploadActor(to.page, bundle.file)
      assert.equal(response.ok(), true, `could not import actor: ${await response.text()}`)
      assert.equal((await response.json()).actor.id, fixture.actor.id)
      const restored = await target.store.actors.get(fixture.actor.id)
      assertProfile(restored, fixture.actor)
      assert.deepEqual(restored.chronicle, withHistory ? fixture.actor.chronicle : [])
      assert.deepEqual(restored.relations, withHistory ? fixture.actor.relations : {})
      await assertRestoredWorkbench(to.page, target.url, fixture, withHistory)
    }

    const originalPc = await target.store.actors.get(pc.actor.id)
    const originalNpc = await target.store.actors.get(npc.actor.id)
    const sameId = path.join(root, 'same-id.tavernactor')
    await writeFile(sameId, JSON.stringify({ ...pcWith.archive, actor: { ...pcWith.archive.actor, name: '同编号异名主角', summary: '不能覆盖现有人物' } }))
    await resolveConflict(to.page, sameId, 'skip')
    assert.equal((await target.store.actors.list()).length, 2)
    assert.deepEqual(await target.store.actors.get(pc.actor.id), originalPc)

    const differentId = 'actor_portability_same_name'
    const sameName = path.join(root, 'same-name.tavernactor')
    const copyProfile = { ...npcWith.archive.actor, id: differentId, summary: '同名人物的另一份档案' }
    await writeFile(sameName, JSON.stringify({ ...npcWith.archive, actor: copyProfile }))
    const copy = (await resolveConflict(to.page, sameName, 'copy')).actor
    assert.notEqual(copy.id, npc.actor.id)
    assert.notEqual(copy.id, differentId)
    assert.equal((await target.store.actors.list()).length, 3)
    const persistedCopy = await target.store.actors.get(copy.id)
    assertProfile(persistedCopy, { ...copyProfile, id: copy.id })
    assert.deepEqual(persistedCopy.chronicle, npc.actor.chronicle)
    assert.deepEqual(persistedCopy.relations, npc.actor.relations)
    assert.deepEqual(await target.store.actors.get(pc.actor.id), originalPc)
    assert.deepEqual(await target.store.actors.get(npc.actor.id), originalNpc)
    await assertAssetBytes(to.page, target.url, npc.actor.id, npc.images)
    await assertAssetBytes(to.page, target.url, copy.id, npc.images)
    await to.context.close()
    assert.deepEqual(pageErrors, [])
    console.log('ACTOR PORTABILITY AUDIT PASS: direct grouping, four archive downloads, two-instance restore and image bytes, both conflict decisions')
  } finally {
    await browser?.close()
    await target?.close()
    await source?.close()
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

await run()
