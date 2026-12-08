// Runs a packaged Void Code isolated (like smoke-windows.mjs, tools/lib/isolated-app.mjs: own folders and, off GitHub,
// own ports) and keeps it up for a manual test, e.g. pairing a phone. Safe next to the user's own Void Code.
//   node tools/host-windows.mjs <exe> <seed statev2.sqlite> <work dir>      stop: create <work dir>/stop
import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { isolatedEnv, assertPortsFree, realAppState, realAppChanges } from './lib/isolated-app.mjs'

const [exe, seed, work] = process.argv.slice(2, 5).map(p => path.resolve(p))
const root = path.join(work, 'sandbox')
const realBefore = realAppState()
const { env, userdata, ports } = await isolatedEnv(root)
console.log(`services of the test copy: ${ports.base}-${ports.base + 2}`)
fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
fs.writeFileSync(path.join(userdata, 'cli-command-first-launch'), '')
fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'de', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
const KEY = 'HKCU\\Software\\Classes\\t3code', save = path.join(work, 't3code-protocol.reg')
execFileSync('reg', ['export', KEY, save, '/y'], { stdio: 'ignore' })
await assertPortsFree(ports)
const child = spawn(exe, [], { env, stdio: 'ignore' })
const stop = path.join(work, 'stop')
fs.rmSync(stop, { force: true })
const restore = () => execFileSync('reg', ['import', save], { stdio: 'ignore' })
const timer = setInterval(() => {
  restore()
  if (!fs.existsSync(stop) && child.exitCode === null) return
  clearInterval(timer)
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  restore()
  const changed = realAppChanges(realBefore)
  console.log(changed.length ? `stopped. THE REAL VOID CODE CHANGED: ${changed.join(' | ')}` : 'stopped; the real Void Code is untouched')
  if (changed.length) process.exitCode = 1
}, 2000)
