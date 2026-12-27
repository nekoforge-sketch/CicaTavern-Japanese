// Chrome regression for story-level worldbook mounts. CICA_PLAYWRIGHT_ROOT can point to an existing Playwright installation.
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { normalizeCard } from '../server/cards.mjs'
import { createChat } from '../server/chats.mjs'
import { createApp } from '../server/http.mjs'
import { normalizeBook } from '../server/worldbook.mjs'

const tooling = process.env.CICA_PLAYWRIGHT_ROOT
const require = createRequire(tooling ? path.resolve(tooling, 'package.json') : import.meta.url)
const { chromium } = require('playwright')
const root = await mkdtemp(path.join(tmpdir(), 'cica-card-mounts-audit-'))
let app, server, browser
try {
  app = createApp({ dataRoot: root, edition: 'release', proxy: 'off', update: { autoCheck: false } })
  server = await app.listen({ port: 0, host: '127.0.0.1' })
  await app.store.saveSettings({ uiLanguage: 'zh', privacyNotice: 100, webFonts: false, cdnLibraries: false })
  const book = await app.store.saveBook(normalizeBook({ entries: [{ keys: ['渡口'], content: '渡口要登记。' }] }, '渡口补充设定'))
  const other = await app.store.saveBook(normalizeBook({ entries: [{ keys: ['潮汐'], content: '夜里涨潮。' }] }, '潮汐规则'))
  await app.store.saveSettings({ globalBookIds: [other.id] })
  const active = await app.store.saveCard(normalizeCard({ name: '甲故事', first_mes: '故事甲。' }))
  await createChat(app.store, active.id)
  const edited = await app.store.saveCard({
    ...normalizeCard({ name: '乙故事', first_mes: '故事乙。', character_book: { entries: [{ keys: ['店门'], content: '店门虚掩。' }] } }),
    worldbookIds: [book.id],
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 840 } })
  await context.addInitScript(() => localStorage.setItem('cicatavern.seenVersion', JSON.stringify('2.6.1')))
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', response => { if (response.status() >= 400) errors.push(response.status() + ' ' + new URL(response.url()).pathname) })
  await page.goto(origin)

  const row = id => page.locator(`#card-list li[data-id="${id}"]`)
  const editor = page.locator('#card-edit-dialog')
  const section = editor.locator('section').filter({ has: page.getByRole('heading', { name: '世界书', exact: true }) })
  const mount = section.getByRole('button', { name: '管理挂载', exact: true })
  const panel = page.getByRole('dialog', { name: '挂载的世界书', exact: true })
  const choice = panel.getByRole('checkbox', { name: book.name, exact: true })
  const openEditor = async () => {
    await row(edited.id).locator('button.item-more').click()
    await page.getByRole('menuitem', { name: '编辑故事', exact: true }).click()
    await section.getByText('已挂载世界书', { exact: true }).waitFor()
  }
  await row(active.id).locator('.item-name').click()
  await openEditor()
  await section.getByText(book.name, { exact: true }).waitFor()
  await section.getByText(/卡里自带 1 条/).waitFor()
  assert.equal(await section.getByText(other.name, { exact: true }).count(), 0)
  await mount.click()
  assert.equal(await choice.isChecked(), true)
  assert.equal(await panel.getByRole('checkbox', { name: /潮汐规则/ }).isDisabled(), true)
  await choice.uncheck()
  await panel.getByRole('button', { name: '取消', exact: true }).click()
  assert.deepEqual((await app.store.getCard(edited.id)).worldbookIds, [book.id])
  await mount.click()
  await choice.uncheck()
  await panel.getByRole('button', { name: '保存', exact: true }).click()
  await section.getByText('未挂载独立世界书', { exact: true }).waitFor()
  assert.deepEqual((await app.store.getCard(edited.id)).worldbookIds, [])
  assert.deepEqual((await app.store.getCard(active.id)).worldbookIds, [])
  assert.equal((await app.store.getCard(edited.id)).book.entries.length, 1)
  await mount.click()
  await choice.check()
  await panel.getByRole('button', { name: '保存', exact: true }).click()
  await section.getByText(book.name, { exact: true }).waitFor()
  await page.reload()
  await openEditor()
  await section.getByText(book.name, { exact: true }).waitFor()
  assert.deepEqual((await app.store.getCard(edited.id)).worldbookIds, [book.id])
  assert.deepEqual(errors, [])
  console.log('Story editor mounts passed: names, cancellation, removal, reattachment and reload against an isolated store.')
} finally {
  await browser?.close()
  if (server) {
    app.network.stop()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  if (path.dirname(path.resolve(root)) === path.resolve(tmpdir()) && path.basename(root).startsWith('cica-card-mounts-audit-')) {
    await rm(root, { recursive: true, force: true })
  }
}
