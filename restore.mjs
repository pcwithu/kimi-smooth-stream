// Remove the kimi-smooth-stream marked block from boot.js (or restore the backup).
// Usage: node restore.mjs [--from-backup]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const START = '/*==kimi-smooth-stream:start==*/'
const END = '/*==kimi-smooth-stream:end==*/'
const FROM_BACKUP = process.argv.includes('--from-backup')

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

const bootPath = path.join(findDist(), 'boot.js')
const backupBoot = path.join(os.homedir(), '.kimi-code', 'kimi-smooth-stream-backup', 'boot.js')
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex')

let next
if (FROM_BACKUP) {
  if (!fs.existsSync(backupBoot)) {
    console.error('没有备份文件：' + backupBoot)
    process.exit(1)
  }
  next = fs.readFileSync(backupBoot, 'utf8')
} else {
  const cur = fs.readFileSync(bootPath, 'utf8')
  const i = cur.indexOf(START)
  if (i < 0) {
    console.log('boot.js 中没有 kimi-smooth-stream 标记块，无需处理')
    process.exit(0)
  }
  const j = cur.indexOf(END, i)
  if (j < 0) {
    console.error('标记块不完整，请改用 --from-backup')
    process.exit(1)
  }
  next = cur.slice(0, i) + cur.slice(j + END.length)
  next = next.replace(/\n{2,}$/, '\n')
}

fs.writeFileSync(bootPath, next, 'utf8')
console.log(JSON.stringify({ ok: true, bootPath, bytesAfter: next.length, sha256After: sha256(next), fromBackup: FROM_BACKUP }, null, 2))
