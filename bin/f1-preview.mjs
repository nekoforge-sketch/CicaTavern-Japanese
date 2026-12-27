#!/usr/bin/env node
// This trial has no install, update, profile migration, discovery or forwarding step.
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.argv.length !== 2) throw new Error('F1 不接受启动参数，请直接启动隔离试用版。')
const marker = 'CicaTavern R2 + v3.1.0 / isolated F1'
if ((await readFile(new URL('../custom-build', import.meta.url), 'utf8')).trim() !== marker) throw new Error('F1 缺少正确的版本标识。')
const container = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
const folder = path.join(container, 'F1-试用数据')
const stamp = path.join(folder, '.cicatavern-f1')
const assertDir = async dir => {
  const stat = await lstat(dir)
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(dir) !== dir) throw new Error('F1 试用目录不能是重定向目录。')
}
try {
  await mkdir(folder, { mode: 0o700 })
  await writeFile(stamp, marker, { flag: 'wx', mode: 0o600 })
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  await assertDir(folder)
  if (!(await lstat(stamp)).isFile() || await readFile(stamp, 'utf8') !== marker) throw new Error('该目录已有其他数据，请把试用包解压到空目录。')
}
const dataRoot = path.join(folder, 'data')
const home = path.join(folder, 'profile')
const tmp = path.join(folder, 'temp')
for (const dir of [dataRoot, home, tmp]) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await assertDir(dir)
}
// Named pipes are released on exit, including a forced close of the console.
if (process.platform === 'win32') {
  const id = createHash('sha256').update(folder.toLowerCase()).digest('hex').slice(0, 32)
  const lock = createServer(socket => socket.destroy())
  await new Promise((resolve, reject) => {
    lock.once('error', error => reject(error.code === 'EADDRINUSE' ? new Error('这份 F1 已在运行。') : error))
    lock.listen('\\\\.\\pipe\\CicaTavern-F1-' + id, resolve)
  })
  lock.unref()
}
// Do this before the server imports its adapters, which read some defaults at module scope.
for (const key of Object.keys(process.env)) {
  if (!/^(?:PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|LANG|LC_ALL|TZ|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(key)) delete process.env[key]
}
Object.assign(process.env, {
  AGENT_TAVERN_HOME: dataRoot, HOME: home, USERPROFILE: home,
  LOCALAPPDATA: path.join(home, 'local'), APPDATA: path.join(home, 'roaming'),
  CODEX_HOME: path.join(home, 'codex'), TEMP: tmp, TMP: tmp, TMPDIR: tmp,
  CICA_LOCAL_ASR_DIR: path.join(home, 'disabled-asr'),
})
const { createApp } = await import('../server/http.mjs')
const app = createApp({
  dataRoot, edition: 'release', isolatedPreview: true, proxy: 'off',
  sync: { timers: false }, workshop: { sources: [] }, onShutdown: () => process.exit(0),
})
app.diagnostics.watchProcess()
await app.listen({ host: '127.0.0.1', port: 0, listen: 'local' })
const { port, mode } = app.bound()
if (mode !== 'local' || app.sync.serverPort() !== null || app.store.dirs.root !== dataRoot) {
  console.error('F1 隔离检查未通过，已停止。')
  process.exit(1)
}
console.log('[CicaTavern F1] 独立试用版  http://127.0.0.1:' + port + '/')
console.log('独立数据目录  ' + dataRoot)
console.log('按 Ctrl+C 停止。不会自动打开浏览器或读取原酒馆存档。')
