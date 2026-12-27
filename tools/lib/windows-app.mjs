// What the installer tests on GitHub share (update-test-windows, beside-t3-windows, move-faults-windows) and
// native-windows with them: where the old Void Code, the new one and the official T3 Code live on Windows, starting and
// stopping them, and reading what they left behind. Everything here works on the real folders and the real registry of
// the machine, so it refuses to run anywhere but on a throwaway machine of GitHub Actions.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { ask } from './ask.mjs'
import { isThrowaway } from './throwaway.mjs'

export const OLD_GUID = 'e9197887-efb3-55e0-985e-d6d3b5dd594a'
export const OWN_GUID = '633f57b8-10d8-5c85-b265-80b7aef12656'
export const APP_ID = 'dev.vpex.voidcode'
const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'

export function onlyOnGitHub() {
  if (!isThrowaway() || process.platform !== 'win32') {
    throw new Error('Only for GitHub Actions on Windows: this installs, moves and removes the real apps of this machine.')
  }
}

const home = os.homedir()
const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
const roaming = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming')
const startMenu = path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs')

/** The old identity (T3 Code's, shared by Void Code until 0.1.16-void.8) and Void Code's own. */
export const T3 = { home: path.join(home, '.t3'), profile: path.join(roaming, 't3code-v2'), programs: path.join(local, 'Programs', 't3code'), updater: 't3code-updater', guid: OLD_GUID }
export const OWN = { home: path.join(home, '.void'), profile: path.join(roaming, 'void-code'), programs: path.join(local, 'Programs', 'void-code'), updater: 'void-code-updater', guid: OWN_GUID }
export const places = {
  home,
  local,
  roaming,
  ownExe: path.join(OWN.programs, 'Void Code.exe'),
  oldExe: path.join(T3.programs, 'Void Code.exe'),
  startLink: path.join(startMenu, 'Void Code.lnk'),
  desktopLink: path.join(home, 'Desktop', 'Void Code.lnk'),
  moved: path.join(OWN.home, 'void', 'moved-from-t3.json'),
  backups: path.join(local, 'void-code-backup'),
  journal: path.join(local, 'void-code-backup', 't3-move.json'),
}

export const wait = ms => new Promise(r => setTimeout(r, ms))
export async function until(what, fn, ms = 90_000, every = 500) {
  let last = ''
  for (const end = Date.now() + ms; Date.now() < end; await wait(every)) {
    try {
      const v = await fn()
      if (v) return v
    } catch (error) {
      last = ` (${String(error?.message ?? error).slice(0, 200)})`
    }
  }
  throw new Error(`timeout after ${Math.round(ms / 1000)} s: ${what}${last}`)
}

export const readJson = file => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

// ---- results ----

/** Collects checks; `finish` writes them down, prints the failed ones once more and sets the exit code. */
export function report(title, out) {
  fs.mkdirSync(out, { recursive: true })
  const results = []
  const started = Date.now()
  const clock = () => `${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s`
  const check = (name, ok, detail = '') => {
    results.push({ name, ok: Boolean(ok), detail: String(detail) })
    console.log(`${clock()} ${ok ? 'OK  ' : 'FAIL'} ${name}${detail === '' ? '' : `  [${String(detail).slice(0, 600)}]`}`)
    return Boolean(ok)
  }
  return {
    results,
    check,
    info: text => console.log(`${clock()} INFO ${text}`),
    step: text => console.log(`${clock()} ---- ${text}`),
    async finish() {
      const failed = results.filter(r => !r.ok)
      fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2))
      if (failed.length) console.log(`\n${failed.length} of ${results.length} checks failed:`)
      for (const f of failed) {
        console.log(`  - ${f.name}: ${f.detail}`)
        console.log(`::error title=${title}::${`${f.name}: ${f.detail}`.replace(/\r?\n/g, ' ').slice(0, 900)}`)
      }
      if (process.env.GITHUB_STEP_SUMMARY) {
        const lines = [`### ${title}`, '', `${results.length - failed.length} of ${results.length} checks passed.`, ...failed.map(f => `- **${f.name}** ${f.detail.replace(/\r?\n/g, ' ').slice(0, 500)}`), '']
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
      }
      process.exitCode = failed.length || !results.length ? 1 : 0
    },
  }
}

// ---- PowerShell, processes ----

export function powershell(script, env = {}, timeout = 60_000) {
  const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env: { ...process.env, ...env }, timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`PowerShell ended with ${r.status}: ${(r.stderr || String(r.error ?? '')).trim().slice(0, 400)}`)
  return r.stdout.trim()
}

/** Whether `file` lies in `dir` (or is it). */
export function within(dir, file) {
  const a = path.resolve(dir).toLowerCase(), b = path.resolve(file).toLowerCase()
  return b === a || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep)
}

/** The processes whose program lies in one of the folders. */
export function processesIn(...dirs) {
  const text = powershell(`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | Select-Object ProcessId, ParentProcessId, ExecutablePath, CommandLine) | ConvertTo-Json -Compress`)
  return [JSON.parse(text || '[]')].flat().filter(p => dirs.some(dir => within(dir, p.ExecutablePath)))
}

/** Ends everything that runs from the folders, by path: an app of the same name elsewhere goes on. */
export async function stop(...dirs) {
  onlyOnGitHub()
  for (let i = 0; i < 6; i++) {
    const running = processesIn(...dirs)
    if (!running.length) return
    for (const p of running) spawnSync('taskkill', ['/PID', String(p.ProcessId), '/F', '/T'], { stdio: 'ignore' })
    await wait(1500)
  }
  throw new Error(`still running: ${processesIn(...dirs).map(p => p.ExecutablePath).join(', ')}`)
}
export const stopVoid = () => stop(OWN.programs, OWN.home)
export const stopT3 = () => stop(T3.programs, T3.home)

/** The runner's own environment without anything of either app, plus `extra`. */
export function appEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|T3_|VOID|ELECTRON_|NODE_OPTIONS$|CLAUDE_CONFIG_DIR$|CODEX_HOME$)/i.test(k)))
  return { ...env, T3CODE_TELEMETRY_ENABLED: 'false', ...extra }
}

/** The official T3 Code must not replace itself in the middle of a test. */
export const quietT3 = { T3CODE_DISABLE_AUTO_UPDATE: 'true' }

export function start(exe, port, env = {}) {
  const child = spawn(exe, [`--remote-debugging-port=${port}`], { env: appEnv(env), cwd: home, stdio: 'ignore', detached: true })
  child.on('error', error => console.log(`could not start ${exe}: ${error.message}`))
  child.unref()
  return child
}

/** The move of the data is over: everything that holds it is in the new place, only the tidying up may still run. */
export const moveOver = () => ['committed', 'done'].includes(readJson(places.journal)?.state)

/** Runs a setup and waits for its end. The arguments of the updater are `--updated /S --force-run`. */
export function setup(exe, args = ['/S'], env = {}) {
  onlyOnGitHub()
  const t = Date.now()
  const r = spawnSync(exe, args, { stdio: 'ignore', env: appEnv(env), cwd: home, timeout: 420_000 })
  if (r.error) throw new Error(`${path.basename(exe)} ${args.join(' ')}: ${r.error.message}`)
  return { code: r.status, seconds: Math.round((Date.now() - t) / 1000) }
}
export const AS_UPDATER = ['--updated', '/S', '--force-run']

// ---- the window ----

const pages = async port => ((await ask(`http://127.0.0.1:${port}/json`, {}, 10_000)).body ?? []).filter(t => t.type === 'page')

/** Both apps' windows show t3code://app; the mover's own small window does not, so it never counts as the app. */
export async function connect(port, out, ms = 120_000) {
  const page = await until(`the app's window on port ${port}`, async () => (await pages(port)).find(t => t.url.startsWith('t3code://')), ms)
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('no connection to the window')) })
  let id = 0
  const waiting = new Map()
  ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); waiting.delete(d.id) }
  // A window that goes away answers nothing; without a limit the test would wait forever.
  const cdp = (method, params = {}) => Promise.race([
    new Promise(r => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) }),
    wait(30_000).then(() => null),
  ])
  return {
    cdp,
    js: async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value,
    shot: async name => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); if (r?.data) fs.writeFileSync(path.join(out, name), Buffer.from(r.data, 'base64')) },
    close: () => ws.close(),
  }
}
export const hasThread = title => `[...document.querySelectorAll('li[data-thread-item]')].some(e => e.textContent.includes(${JSON.stringify(title)}))`

/** What is on the screen, for a failure: also the mover's window, a question of it or an installer's message. */
export function desktopShot(file) {
  try {
    powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [System.Windows.Forms.SystemInformation]::VirtualScreen; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height; $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); $i.Save($env:SHOT)`, { SHOT: file })
  } catch (error) {
    console.log(`no picture of the desktop: ${error.message}`)
  }
}

// Each try has a limit, so until() asks again and says so when the service took the request and never answered.
export const extensionHost = async () => {
  const { body } = await ask('http://127.0.0.1:24860/v1/extensions')
  return Boolean(body?.ok && body.extensions.some(e => e.id === 'token-optimizer'))
}
export const barService = async () => (await ask('http://127.0.0.1:24861/status', { headers: { Origin: 't3code://app' } })).ok

// ---- registry, links ----

const reg = args => {
  const r = spawnSync('reg', args, { encoding: 'utf8', windowsHide: true })
  return r.status === 0 ? r.stdout : ''
}
/** One value as it stands in the registry (nothing expanded), null when it is missing. `name` '' is the default value. */
export function regValue(key, name) {
  const text = reg(['query', key, ...(name ? ['/v', name] : ['/ve'])])
  return /\sREG_\w+[ ]{2,}(.*?)\r?\n/.exec(text)?.[1] ?? null
}
export const regTree = key => reg(['query', key, '/s']).trim()
export const regDelete = (key, name) => { reg(['delete', key, ...(name ? ['/v', name] : []), '/f']) }
/** Without a name it is the key's default value. */
export function regWrite(key, name, type, value) {
  execFileSync('reg', ['add', key, ...(name ? ['/v', name] : ['/ve']), '/t', type, '/d', value, '/f'], { stdio: 'ignore' })
}

/** The user's PATH, entry by entry, as it stands in the registry. */
export const userPath = () => (regValue('HKCU\\Environment', 'Path') ?? '').split(';')
/** How often a folder is on the user's PATH. */
export const onPath = dir => userPath().filter(e => e.replace(/[\\/]+$/, '').toLowerCase() === dir.toLowerCase()).length
/** The first start of a new app puts its command on PATH by itself; this only fills in what is missing. */
export function commandOnPath(app) {
  const bin = path.join(app.home, 'bin'), note = path.join(app.home, 'userdata', 'cli-command-path-entry')
  if (!onPath(bin)) regWrite('HKCU\\Environment', 'Path', 'REG_EXPAND_SZ', [...userPath().filter(Boolean), bin].join(';'))
  if (!fs.existsSync(note)) fs.writeFileSync(note, `${bin}\n`)
  return bin
}
/** The environment a program started now from the Start menu would get: PATH fresh from the registry. */
export function freshEnv() {
  const machine = regValue('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'Path') ?? ''
  const expand = text => text.replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all)
  const env = appEnv()
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key]
  return { ...env, Path: expand([machine, userPath().join(';')].filter(Boolean).join(';')) }
}
/** Runs a command by name, as somebody typing it into a new terminal would. */
export function inNewTerminal(command) {
  const r = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], { encoding: 'utf8', env: freshEnv(), cwd: home, timeout: 60_000, windowsVerbatimArguments: true })
  return { code: r.status, text: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() }
}

/** The entries in Windows' list of apps that belong to Void Code or T3 Code. */
export function windowsEntries() {
  return reg(['query', UNINSTALL]).split(/\r?\n/).filter(l => l.startsWith('HKEY')).map(key => ({ guid: key.split('\\').pop(), name: regValue(key, 'DisplayName') ?? '' }))
    .filter(e => /^(Void Code|T3 Code)/.test(e.name))
}
export const linkCommand = scheme => regValue(`HKCU\\Software\\Classes\\${scheme}\\shell\\open\\command`, '')

/** Where a .lnk points and which taskbar identity it carries, null when it is missing. */
export function shortcut(file) {
  if (!fs.existsSync(file)) return null
  return JSON.parse(powershell(`$t = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK).TargetPath; $f = (New-Object -ComObject Shell.Application).Namespace((Split-Path $env:LNK)).ParseName((Split-Path $env:LNK -Leaf)); [pscustomobject]@{ target = $t; appId = [string]$f.ExtendedProperty('System.AppUserModel.ID') } | ConvertTo-Json -Compress`, { LNK: file }))
}

// ---- files ----

/** Every file below `dir` with its content's hash (a link counts as itself and is never followed). */
export function hashTree(dir) {
  const files = {}
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const file = path.join(d, e.name), name = path.relative(dir, file)
      if (e.isSymbolicLink()) files[name] = `link ${fs.readlinkSync(file)}`
      else if (e.isDirectory()) { files[name + path.sep] = 'folder'; walk(file) }
      else files[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  return files
}
/** What changed between two hashTree() results, one line each. */
export function differences(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()
    .filter(name => before[name] !== after[name])
    .map(name => `${name}: ${before[name] === undefined ? 'new' : after[name] === undefined ? 'gone' : 'changed'}`)
}

/** Our build, the way GitHub Releases would hand it out. */
export function feed(dir, port = 8765) {
  const requests = []
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').split('?')[0].slice(1))
    requests.push(`${req.method} ${name}`)
    const file = path.join(dir, path.basename(name))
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
  }).listen(port, '127.0.0.1')
  return { requests, close: () => server.close() }
}

/** Everything a failure needs: logs of both apps, the move's journal, the list of files and what runs. Never throws. */
export function saveEvidence(out, name = 'evidence') {
  const dir = path.join(out, name)
  const keep = (what, fn) => { try { fn() } catch (error) { console.log(`evidence, ${what}: ${error.message}`) } }
  fs.mkdirSync(dir, { recursive: true })
  for (const [label, app] of [['t3', T3], ['void', OWN]]) {
    keep(`${label} logs`, () => { const logs = path.join(app.home, 'userdata', 'logs'); if (fs.existsSync(logs)) fs.cpSync(logs, path.join(dir, `${label}-logs`), { recursive: true }) })
    // What the extension host noted: what it started, what took long, which program did not answer (extensions/log.mjs).
    keep(`${label} service log`, () => { const log = path.join(app.home, 'void', 'host.log'); if (fs.existsSync(log)) fs.copyFileSync(log, path.join(dir, `${label}-host.log`)) })
    keep(`${label} files`, () => fs.writeFileSync(path.join(dir, `${label}-files.txt`), listing(app.home).join('\n')))
  }
  keep('mark', () => { if (fs.existsSync(places.moved)) fs.copyFileSync(places.moved, path.join(dir, 'moved-from-t3.json')) })
  // Journals and plans only: the backups themselves hold copies of the data and the sign-ins.
  keep('journal', () => {
    for (const file of listing(places.backups).filter(f => /\.(json|ndjson|log|txt)$/i.test(f) && f.split(/[\\/]/).length <= 2)) {
      fs.mkdirSync(path.dirname(path.join(dir, 'journal', file)), { recursive: true })
      fs.copyFileSync(path.join(places.backups, file), path.join(dir, 'journal', file))
    }
  })
  keep('state', () => fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
    windows: windowsEntries(),
    replacedInstall: regValue('HKCU\\Software\\Void Code', 'ReplacedInstall'),
    path: userPath(),
    voidLink: linkCommand('voidcode'),
    t3Link: linkCommand('t3code'),
    startLink: shortcut(places.startLink),
    desktopLink: shortcut(places.desktopLink),
    processes: processesIn(OWN.programs, T3.programs, OWN.home, T3.home).map(p => p.CommandLine ?? p.ExecutablePath),
  }, null, 2)))
  desktopShot(path.join(dir, 'desktop.png'))
}
function listing(dir, base = dir, depth = 0) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const file = path.join(dir, e.name)
    return e.isDirectory() && depth < 5 ? listing(file, base, depth + 1) : [path.relative(base, file)]
  })
}
