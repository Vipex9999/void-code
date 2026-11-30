// Starts a packaged Void Code on Windows against throwaway folders and checks what a user would see:
// the seeded thread opens, the wordmark and names are ours, and the Token Optimizer bar gets data.
//   node tools/smoke-windows.mjs <exe> <seed statev2.sqlite> <out dir>
// Nothing of the real installation is used: home, AppData and T3 home are temporary, T3CODE_* is dropped.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const [exe, seed, outDir] = process.argv.slice(2, 5).map(p => path.resolve(p))
const LANG = process.argv[5] ?? 'de'
fs.mkdirSync(outDir, { recursive: true })
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-smoke-'))
const dir = (...p) => { const d = path.join(root, ...p); fs.mkdirSync(d, { recursive: true }); return d }
const home = dir('home'), t3 = dir('t3'), userdata = dir('t3', 'userdata')
fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
// Marks first launch as done, so the app never touches the real PATH.
fs.writeFileSync(path.join(userdata, 'cli-command-first-launch'), '')
fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: LANG, onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
// Only the plugin list (paths, no credentials), so the bar can draw its pictures.
const list = path.join(os.homedir(), '.claude', 'plugins', 'installed_plugins.json')
if (fs.existsSync(list)) fs.copyFileSync(list, path.join(dir('home', '.claude', 'plugins'), 'installed_plugins.json'))

const reg = key => { try { return execFileSync('reg', ['query', key, '/s'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return '' } }
const KEYS = ['HKCU\\Software\\Classes\\t3code', 'HKCU\\Environment', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run']
const before = KEYS.map(reg)
fs.writeFileSync(path.join(outDir, 'registry-before.txt'), before.join('\n----\n'))

if (before[0]) execFileSync('reg', ['export', KEYS[0], path.join(outDir, 't3code-protocol.reg'), '/y'], { stdio: 'ignore' })

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|T3_|ELECTRON_|CLAUDE|ANTHROPIC|NODE_OPTIONS)/i.test(k)))
Object.assign(env, { USERPROFILE: home, HOME: home, APPDATA: dir('home', 'AppData', 'Roaming'), LOCALAPPDATA: dir('home', 'AppData', 'Local'), T3CODE_HOME: t3, T3CODE_TELEMETRY_ENABLED: 'false', T3CODE_DISABLE_AUTO_UPDATE: 'true' })
const child = spawn(exe, ['--remote-debugging-port=0'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
for (const s of [child.stdout, child.stderr]) s.on('data', b => { log += b })
const until = async (what, fn, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 400))) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
    if (child.exitCode !== null) throw new Error(`the app exited (${child.exitCode}) while ${what}`)
  }
  throw new Error(`timeout while ${what}`)
}

const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${detail}`) }
let ws
try {
  const port = await until('waiting for DevTools', () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1])
  const page = await until('waiting for the window', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && !t.url.startsWith('devtools')))
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0
  const waiting = new Map()
  ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result) }
  const cdp = (method, params = {}) => new Promise(r => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const js = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value
  const shot = async name => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); if (r?.data) fs.writeFileSync(path.join(outDir, name), Buffer.from(r.data, 'base64')) }
  globalThis.shot = shot
  const thread = `[...document.querySelectorAll('li[data-thread-item]')].find(e => e.textContent.includes('Release launch check'))`
  await until('finding the seeded thread', () => js(`!!${thread}`))
  check('app starts and migrates an older database', true)
  await js(`${thread}.querySelector('a,button,[role=button]')?.click() ?? ${thread}.click()`)
  const opened = await until('opening the thread', () => js(`document.body.innerText.includes('The release opens and shows this thread.')`), 20_000).catch(() => false)
  check('the thread opens', opened)
  await new Promise(r => setTimeout(r, 6000))
  check('wordmark is VOID', await js(`!!document.querySelector('svg[aria-label="Void"]')`))
  // The search field's placeholder; it is not part of innerText.
  const search = LANG === 'de' ? 'Suchen' : 'Search'
  check(`interface language ${LANG}`, await js(`[...document.querySelectorAll('input')].some(i => i.placeholder === ${JSON.stringify(search)})`))
  check('no old wordmark', await js(`!document.querySelector('svg[aria-label="T3"]')`))
  await js(`[...document.querySelectorAll('a,button')].find(e => /^(Einstellungen|Settings)$/.test(e.getAttribute('aria-label') ?? e.textContent.trim()))?.click()`)
  await new Promise(r => setTimeout(r, 2500))
  await shot('settings.png')
  const settingsText = await js(`document.body.innerText`) ?? ''
  await js('history.back()')
  await new Promise(r => setTimeout(r, 2500))
  const text = settingsText + String.fromCharCode(10) + (await js(`document.body.innerText`) ?? '')
  check('no visible "T3 Code"', !/T3 Code/.test(text), (text.match(/.{0,30}T3 Code.{0,30}/) ?? [''])[0])
  const status = await fetch('http://127.0.0.1:24861/status', { headers: { Origin: 't3code://app' } }).then(r => r.json()).catch(e => ({ error: String(e) }))
  check('bar service answers', status.ok, JSON.stringify(status).slice(0, 160))
  const pics = await fetch('http://127.0.0.1:24861/clawd.json', { headers: { Origin: 't3code://app' } }).then(r => r.json()).catch(() => ({}))
  // Build machines have no Token Optimizer plugin; there the bar must simply work without pictures.
  if (fs.existsSync(list)) check('pictures were drawn locally', Object.keys(pics).length > 80, `${Object.keys(pics).length}`)
  check('bar script runs in the window', await js('!!window.__toT3Bar'))
  check('window can read the service', await js(`fetch('http://127.0.0.1:24861/status').then(r => r.ok, () => false)`))
  await shot('window.png')
} catch (error) {
  check('run', false, String(error?.message ?? error))
  await globalThis.shot?.('failure.png').catch(() => {})
} finally {
  ws?.close()
  fs.writeFileSync(path.join(outDir, 'app.log'), log)
  if (fs.existsSync(path.join(userdata, 'logs'))) fs.cpSync(path.join(userdata, 'logs'), path.join(outDir, 'logs'), { recursive: true })
  // Only our own process tree, by PID; the user's running T3 Code has other PIDs.
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  await new Promise(r => setTimeout(r, 2000))
  // The app claims t3code:// for itself on start; give it back to the installed app.
  const restore = path.join(outDir, 't3code-protocol.reg')
  if (before[0] && reg(KEYS[0]) !== before[0]) execFileSync('reg', ['import', restore], { stdio: 'ignore' })
  const after = KEYS.map(reg)
  // On a build machine nothing owned t3code:// before, so there is nothing to protect.
  KEYS.forEach((k, i) => (i > 0 || before[0]) && check(`registry unchanged: ${k}`, before[i] === after[i]))
  fs.writeFileSync(path.join(outDir, 'registry-after.txt'), after.join('\n----\n'))
  // A straggling child can hold a file for a moment; leftovers in Temp never fail the check.
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 1000 }) } catch (e) { console.log(`left behind: ${root} (${e.code})`) }
}
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2))
process.exitCode = results.every(r => r.ok) ? 0 : 1
