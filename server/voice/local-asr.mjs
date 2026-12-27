// Manages the local faster-whisper ASR service on 127.0.0.1:18766:
// health check, one-click start from settings, and automatic lazy-start on first use.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

// A local worker can run code. Only use an explicitly configured absolute directory.
const DEFAULT_ASR_DIR = process.env.CICA_LOCAL_ASR_DIR || ''
const PYTHON_EXE = () => {
  const pythonw = path.join(DEFAULT_ASR_DIR, '.venv', 'Scripts', 'pythonw.exe')
  return existsSync(pythonw) ? pythonw : path.join(DEFAULT_ASR_DIR, '.venv', 'Scripts', 'python.exe')
}
const SERVER_PY = () => path.join(DEFAULT_ASR_DIR, 'server.py')

export function isLocalAsrUrl(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost):18766(\/|$)/i.test(String(url ?? '').trim())
}

export function localAsrAvailable() {
  return process.platform === 'win32' && path.isAbsolute(DEFAULT_ASR_DIR) && existsSync(PYTHON_EXE()) && existsSync(SERVER_PY())
}

async function fetchHealth(url = 'http://127.0.0.1:18766/health', timeoutMs = 1500) {
  let target
  try {
    target = `${new URL(url).origin}/health`
  } catch {
    target = 'http://127.0.0.1:18766/health'
  }
  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    const data = await res.json()
    return data && data.status === 'ok' ? data : null
  } catch {
    return null
  }
}

export async function localAsrStatus(url) {
  const available = localAsrAvailable()
  const health = await fetchHealth(url)
  return {
    available,
    running: Boolean(health),
    model: health?.worker?.model || health?.default_model || '',
    device: health?.worker?.device || '',
  }
}

let starting = null

export async function ensureLocalAsr(url, signal) {
  const existing = await fetchHealth(url)
  if (existing) return { available: true, running: true, model: existing.worker?.model || existing.default_model || '' }
  if (!localAsrAvailable()) throw new Error('未找到本机 Whisper 启动脚本')
  if (!starting) {
    starting = (async () => {
      const child = spawn(PYTHON_EXE(), [SERVER_PY()], {
        cwd: DEFAULT_ASR_DIR,
        windowsHide: true,
        detached: true,
        stdio: 'ignore',
      })
      child.unref()
      const deadline = Date.now() + 45_000
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 600))
        const health = await fetchHealth(url, 1500)
        if (health) return { available: true, running: true, model: health.worker?.model || health.default_model || '' }
      }
      throw new Error('本机 Whisper 服务启动超时')
    })().finally(() => {
      starting = null
    })
  }
  if (!signal) return starting
  return Promise.race([
    starting,
    new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason || new Error('aborted'))
      else signal.addEventListener('abort', () => reject(signal.reason || new Error('aborted')), { once: true })
    }),
  ])
}
