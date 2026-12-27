// Architecture boundary check for CicaTavern (zero-dependency, fast).
// Enforces:
// 1. Browser code under web/ never imports node:* built-ins or ../server/ modules.
// 2. Test files under test/ never hardcode the live user save path (data/cica).
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const violations = []

function walk(dir, skipDirs = new Set()) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue
      out.push(...walk(full, skipDirs))
    } else if (entry.isFile() && /\.(mjs|js)$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

const webDir = path.join(ROOT, 'web')
const webFiles = walk(webDir, new Set(['assets']))
const forbiddenWebImport = /(?:from\s+['"](?:node:|(?:\.\.\/)+server\/)|import\s*\(\s*['"](?:node:|(?:\.\.\/)+server\/))/

for (const file of webFiles) {
  const src = readFileSync(file, 'utf8')
  const lines = src.split(/\r?\n/)
  lines.forEach((line, idx) => {
    if (forbiddenWebImport.test(line)) {
      violations.push(`${path.relative(ROOT, file)}:${idx + 1} forbidden server/node import in web/`)
    }
  })
}

const testDir = path.join(ROOT, 'test')
const testFiles = walk(testDir, new Set(['fixtures']))
const liveDataRef = /data[\\/]+cica(?![\w-])/i

for (const file of testFiles) {
  const src = readFileSync(file, 'utf8')
  const lines = src.split(/\r?\n/)
  lines.forEach((line, idx) => {
    if (liveDataRef.test(line)) {
      violations.push(`${path.relative(ROOT, file)}:${idx + 1} hardcoded live data/cica path in test/`)
    }
  })
}

if (violations.length > 0) {
  console.error(`[check-boundaries] Found ${violations.length} boundary violation(s):`)
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

console.log(`[check-boundaries] PASS (${webFiles.length} web files, ${testFiles.length} test files checked)`)
