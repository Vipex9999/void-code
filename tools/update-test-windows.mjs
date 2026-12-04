// Plays the real update on a throwaway Windows machine: installs an earlier app (the official T3 Code, or the Void Code
// release before this one), points its update source at our build, updates from inside the app and checks that the data survived. NEVER run this on a machine in use:
// it installs into the real program folder. It refuses to run outside GitHub Actions.
//   node tools/update-test-windows.mjs <official installer> <dir with our installer + latest.yml> <seed db> <out dir> <version>
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync, spawnSync } from 'node:child_process'

if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('Only for GitHub Actions: this replaces the installed T3 Code.')
const [official, ours, seed, out] = process.argv.slice(2, 6).map(p => path.resolve(p))
const version = process.argv[6]
fs.mkdirSync(out, { recursive: true })
const wait = ms => new Promise(r => setTimeout(r, ms))
const until = async (what, fn, ms = 90_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
  }
  throw new Error(`timeout: ${what}`)
}
const results = []
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${detail}`) }
const home = os.homedir()
const userdata = path.join(home, '.t3', 'userdata')
const dir = path.join(process.env.LOCALAPPDATA, 'Programs', 't3code')

async function connect(port) {
  const page = await until('window', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page' && !t.url.startsWith('devtools')))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0
  const waiting = new Map()
  ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result) }
  const cdp = (method, params = {}) => new Promise(r => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  return {
    js: async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value,
    shot: async name => { const r = await Promise.race([cdp('Page.captureScreenshot', { format: 'png' }), wait(8000)]); if (r?.data) fs.writeFileSync(path.join(out, name), Buffer.from(r.data, 'base64')) },
    close: () => ws.close(),
  }
}
const start = (exe, port) => spawn(exe, [`--remote-debugging-port=${port}`], { env: { ...process.env, T3CODE_TELEMETRY_ENABLED: 'false' }, stdio: 'ignore', detached: true }).unref()
const hasThread = `[...document.querySelectorAll('li[data-thread-item]')].some(e => e.textContent.includes('Release launch check'))`

// Our files, the way GitHub Releases would hand them out.
const requests = []
const server = http.createServer((req, res) => {
  const name = decodeURIComponent((req.url ?? '/').split('?')[0].slice(1))
  requests.push(`${req.method} ${name}`)
  const file = path.join(ours, path.basename(name))
  if (!name || !fs.existsSync(file)) return res.writeHead(404).end()
  const size = fs.statSync(file).size
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
  if (range && !(req.headers.range ?? '').includes(',')) {
    const a = +range[1], b = range[2] ? +range[2] : size - 1
    res.writeHead(206, { 'Content-Range': `bytes ${a}-${b}/${size}`, 'Content-Length': b - a + 1 })
    return fs.createReadStream(file, { start: a, end: b }).pipe(res)
  }
  res.writeHead(200, { 'Content-Length': size })
  fs.createReadStream(file).pipe(res)
}).listen(8765, '127.0.0.1')

try {
  fs.mkdirSync(userdata, { recursive: true })
  fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
  fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'de', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
  spawnSync(official, ['/S'], { stdio: 'inherit' })
  const exe = await until('install', () => { const n = fs.readdirSync(dir).find(f => /^(T3 Code.*|Void Code)\.exe$/.test(f)); return n && path.join(dir, n) })
  const fromVoid = path.basename(exe) === 'Void Code.exe'
  const archive = () => { const s = fs.statSync(path.join(dir, 'resources', 'app.asar')); return `${s.size} ${s.mtimeMs}` }
  check('earlier app installed', true, path.basename(exe))

  start(exe, 9401)
  let app = await connect(9401)
  await until('official app shows the thread', () => app.js(hasThread))
  const before = await app.js(`window.desktopBridge.getUpdateState().then(s => s.currentVersion)`)
  // Something a user would set, so there is more than defaults to lose.
  await app.js(`(async () => { const s = await window.desktopBridge.getClientSettings(); await window.desktopBridge.setClientSettings({ ...s, wordWrap: false, fontSizeCode: 15, sendShortcut: 'enter' }); return true })()`)
  await wait(1500)
  const settings = () => { const d = JSON.parse(fs.readFileSync(path.join(userdata, 'client-settings.json'), 'utf8')); return d.settings ?? d }
  const settingsBefore = settings()
  const environmentId = fs.readFileSync(path.join(userdata, 'environment-id'), 'utf8')
  await app.shot('1-official.png')
  check('earlier app runs on the data', true, before)
  if (fromVoid) check('the feature is there before the update', await until('bar', () => fetch('http://127.0.0.1:24861/status', { headers: { Origin: 't3code://app' } }).then(r => r.ok), 30_000).catch(() => false))
  app.close()
  // Closing may already have ended it; "not found" is fine here.
  try { execFileSync('taskkill', ['/IM', path.basename(exe), '/F', '/T'], { stdio: 'ignore' }) } catch {}
  await wait(4000)

  // The switch exactly as documented: another source, no publisher name. Here the source is this machine.
  const yml = path.join(dir, 'resources', 'app-update.yml')
  const original = fs.readFileSync(yml, 'utf8')
  fs.writeFileSync(path.join(out, 'app-update.before.yml'), original)
  // Only T3's own builds are signed. Between two Void Code releases nothing but the address differs from daily use.
  check('publisher name only in the official app', /publisherName/.test(original) === !fromVoid)
  const archiveBefore = archive()
  fs.writeFileSync(yml, `provider: generic\nurl: http://127.0.0.1:8765\nupdaterCacheDirName: t3code-updater\n`)

  start(exe, 9402)
  app = await connect(9402)
  await until('app after the switch', () => app.js(hasThread))
  const state = () => app.js(`window.desktopBridge.getUpdateState().then(s => JSON.stringify(s))`).then(s => JSON.parse(s))
  await app.js(`window.desktopBridge.checkForUpdate().then(() => true)`)
  const offered = await until('update offered', async () => { const s = await state(); return (s.availableVersion || s.status === 'error') && s })
  check('Void Code is offered', offered.availableVersion === version, JSON.stringify(offered).slice(0, 300))
  await app.js(`window.desktopBridge.downloadUpdate().then(() => true)`)
  const loaded = await until('download', async () => { const s = await state(); return (s.status === 'downloaded' || s.status === 'error') && s }, 240_000)
  check('download accepted without a signature', loaded.status === 'downloaded', JSON.stringify(loaded).slice(0, 400))
  await app.shot('2-downloaded.png')
  app.js(`window.desktopBridge.installUpdate()`).catch(() => {})
  const voidExe = path.join(dir, 'Void Code.exe')
  await until('installation', () => fs.existsSync(voidExe) && (fromVoid ? archive() !== archiveBefore : !fs.existsSync(exe)), 240_000)
  check('the new version replaced the old one in place', true, fs.readdirSync(dir).filter(f => f.endsWith('.exe')).join(', '))
  const running = await until('restart by itself', () => execFileSync('tasklist', ['/FI', 'IMAGENAME eq Void Code.exe', '/NH'], { encoding: 'utf8' }).includes('Void Code'), 120_000).catch(() => false)
  check('it restarted by itself', running)
  await wait(15_000)
  execFileSync('taskkill', ['/IM', 'Void Code.exe', '/F', '/T'], { stdio: 'ignore' })
  await wait(4000)

  start(voidExe, 9403)
  app = await connect(9403)
  check('the thread is still there', await until('thread after the update', () => app.js(hasThread)).catch(() => false))
  const after = await app.js(`window.desktopBridge.getUpdateState().then(s => s.currentVersion)`)
  check('version', after === version, `${before} -> ${after}`)
  check('same machine identity (phone link)', fs.readFileSync(path.join(userdata, 'environment-id'), 'utf8') === environmentId)
  check('wordmark is VOID', await until('wordmark', () => app.js(`!!document.querySelector('svg[aria-label="Void"]')`), 20_000).catch(() => false))
  check('still in German', await until('German texts', () => app.js(`[...document.querySelectorAll('input')].some(i => i.placeholder === 'Suchen')`), 20_000).catch(() => false))
  const settingsAfter = settings()
  const lost = Object.keys(settingsBefore).filter(k => JSON.stringify(settingsAfter[k]) !== JSON.stringify(settingsBefore[k]))
  check('no setting changed', Object.keys(settingsBefore).length > 2 && lost.length === 0, `${Object.keys(settingsBefore).length} compared ${lost.join(', ')}`)
  const now = fs.readFileSync(yml, 'utf8')
  check('updates come from our repository from now on', /owner: Vipex9999/.test(now) && /repo: void-code/.test(now) && !/publisherName/.test(now), now.replace(/\r?\n/g, ' | '))
  check('bar service answers', await until('bar', () => fetch('http://127.0.0.1:24861/status', { headers: { Origin: 't3code://app' } }).then(r => r.ok), 30_000).catch(() => false))
  check('extension host answers', await until('extensions', () => fetch('http://127.0.0.1:24860/v1/extensions').then(r => r.json()).then(b => b.ok && b.extensions.some(e => e.id === 'token-optimizer')), 60_000).catch(() => false))
  const uninstall = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/f', 'DisplayName'], { encoding: 'utf8' }).stdout
  check('listed once in Windows', (uninstall.match(/Void Code/g) ?? []).length === 1 && !/T3 Code/.test(uninstall))
  await wait(4000)
  await app.shot('3-void.png')
  app.close()
} catch (error) {
  check('run', false, String(error?.message ?? error))
} finally {
  server.close()
  fs.writeFileSync(path.join(out, 'requests.txt'), requests.join('\n'))
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2))
  if (fs.existsSync(path.join(userdata, 'logs'))) fs.cpSync(path.join(userdata, 'logs'), path.join(out, 'logs'), { recursive: true })
  for (const n of ['Void Code.exe', 'T3 Code (Beta).exe']) { try { execFileSync('taskkill', ['/IM', n, '/F', '/T'], { stdio: 'ignore' }) } catch {} }
}
process.exit(results.every(r => r.ok) ? 0 : 1)
