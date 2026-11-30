// Runs a packaged Void Code isolated (like smoke-windows.mjs) and keeps it up for a manual test, e.g. pairing a phone.
//   node tools/host-windows.mjs <exe> <seed statev2.sqlite> <work dir>      stop: create <work dir>/stop
import fs from 'node:fs'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const [exe, seed, work] = process.argv.slice(2, 5).map(p => path.resolve(p))
const root = path.join(work, 'sandbox')
const dir = (...p) => { const d = path.join(root, ...p); fs.mkdirSync(d, { recursive: true }); return d }
const home = dir('home'), t3 = dir('t3'), userdata = dir('t3', 'userdata')
fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
fs.writeFileSync(path.join(userdata, 'cli-command-first-launch'), '')
fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'de', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
const KEY = 'HKCU\\Software\\Classes\\t3code', save = path.join(work, 't3code-protocol.reg')
execFileSync('reg', ['export', KEY, save, '/y'], { stdio: 'ignore' })
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|T3_|ELECTRON_|CLAUDE|ANTHROPIC|NODE_OPTIONS)/i.test(k)))
Object.assign(env, { USERPROFILE: home, HOME: home, APPDATA: dir('home', 'AppData', 'Roaming'), LOCALAPPDATA: dir('home', 'AppData', 'Local'), T3CODE_HOME: t3, T3CODE_TELEMETRY_ENABLED: 'false', T3CODE_DISABLE_AUTO_UPDATE: 'true' })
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
  console.log('stopped')
}, 2000)
