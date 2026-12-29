// Install kimi-smooth-stream into Kimi Code desktop's boot.js (marked block, backed up).
// Usage: node install.mjs [--dry-run]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const START = '/*==kimi-smooth-stream:start==*/'
const END = '/*==kimi-smooth-stream:end==*/'
const DRY = process.argv.includes('--dry-run')

function findDist() {
  if (process.env.KIMI_DESKTOP_DIST) return process.env.KIMI_DESKTOP_DIST
  const candidates = [
    'D:/Agents/Kimi Code/resources/desktop-dist',
    'C:/Agents/Kimi Code/resources/desktop-dist',
    'D:/Kimi Code/resources/desktop-dist',
    'C:/Kimi Code/resources/desktop-dist',
    'E:/Kimi Code/resources/desktop-dist',
    'F:/Kimi Code/resources/desktop-dist',
    path.join(process.env.LOCALAPPDATA || '', 'Programs/Kimi Code/resources/desktop-dist'),
    path.join(process.env.ProgramFiles || 'C:/Program Files', 'Kimi Code/resources/desktop-dist'),
  ].filter(Boolean)
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'boot.js'))) return c
  }
  throw new Error('找不到 Kimi Code 的 resources/desktop-dist，请设置环境变量 KIMI_DESKTOP_DIST')
}

const dist = findDist()
const bootPath = path.join(dist, 'boot.js')
const backupDir = path.join(os.homedir(), '.kimi-code', 'kimi-smooth-stream-backup')
const backupBoot = path.join(backupDir, 'boot.js')
const backupMeta = path.join(backupDir, 'backup.json')

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex')
const original = fs.readFileSync(bootPath, 'utf8')
const snippet = fs.readFileSync(path.join(HERE, 'src/smooth-stream.js'), 'utf8')

const block = `\n${START}\n${snippet.trimEnd()}\n${END}\n`
const stripped = (() => {
  const i = original.indexOf(START)
  if (i < 0) return original
  const j = original.indexOf(END, i)
  if (j < 0) return original
  return original.slice(0, i) + original.slice(j + END.length)
})()
const next = stripped.replace(/\s*$/, '\n') + block

// Syntax check before touching the real file.
const tmp = path.join(os.tmpdir(), `kimi-smooth-stream-check-${process.pid}.js`)
fs.writeFileSync(tmp, next, 'utf8')
try {
  execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' })
} catch (e) {
  fs.rmSync(tmp, { force: true })
  console.error('语法校验失败，未修改 boot.js：')
  console.error(String(e.stderr || e.message))
  process.exit(1)
}
fs.rmSync(tmp, { force: true })

if (DRY) {
  console.log(JSON.stringify({ dist, bootPath, bytesBefore: original.length, bytesAfter: next.length, changed: original !== next }, null, 2))
  process.exit(0)
}

if (!fs.existsSync(backupBoot) && original.indexOf(START) < 0) {
  fs.mkdirSync(backupDir, { recursive: true })
  fs.writeFileSync(backupBoot, original, 'utf8')
  fs.writeFileSync(backupMeta, JSON.stringify({
    sourcePath: bootPath,
    sha256: sha256(original),
    backedUpAt: new Date().toISOString(),
  }, null, 2), 'utf8')
}

fs.writeFileSync(bootPath, next, 'utf8')

console.log(JSON.stringify({
  ok: true,
  dist,
  bootPath,
  bytesBefore: original.length,
  bytesAfter: next.length,
  backup: fs.existsSync(backupBoot) ? backupBoot : null,
  sha256After: sha256(next),
}, null, 2))
