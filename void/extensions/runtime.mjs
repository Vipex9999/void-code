// What every extension needs from the machine: folders, running programs, finding Python and Claude Code.
// Plain Node, no dependencies; runs inside Void Code's server.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { AsyncLocalStorage } from 'node:async_hooks'
import registrations from './registrations.cjs'
import { note } from './log.mjs'

const absoluteEnv = name => (process.env[name] && path.isAbsolute(process.env[name]) ? process.env[name] : null)

/**
 * Void Code's data folder: VOIDCODE_HOME, else ~/.void. The one place the server's modules get it from; the desktop's
 * main process has the same rule in void/desktop/home.cjs (void/tests/void-home.test.mjs holds the two together).
 * T3CODE_HOME is T3 Code's and never read: a T3 Code next to Void Code keeps its own folder.
 */
export const voidHome = (env = process.env, home = os.homedir()) =>
  env.VOIDCODE_HOME && path.isAbsolute(env.VOIDCODE_HOME) ? env.VOIDCODE_HOME : path.join(home, '.void')

// base: the data folder as the app itself lays it out (userdata, caches, ...); void: the extensions' part of it.
export const paths = {
  home: os.homedir(),
  base: voidHome(),
  claude: absoluteEnv('CLAUDE_CONFIG_DIR') ?? path.join(os.homedir(), '.claude'),
}
paths.void = path.join(paths.base, 'void')

/** Texts the window shows come in English and German; other languages fall back to English. */
export const text = (en, de) => ({ en, de: de ?? en })

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n')
  fs.renameSync(tmp, file)
}

/** Waits of run(), changed only by the tests. */
export const runTimings = {
  // A program that has ended while something it left behind still holds its output: how long that has to stay silent.
  leftoverMs: 5_000,
  // After the time limit: how long ending the programs may take before run() returns without waiting for it.
  endMs: 5_000,
  // After that long a program gets a line in host.log, so a hang can be told from a crash afterwards.
  noteMs: 10_000,
}

const watching = new AsyncLocalStorage()

/**
 * Runs `work` and also says how many programs it started with run() went over their time limit: then a program that
 * "is missing" may just have been too slow. Resolves to { value, timedOut }.
 */
export async function watchPrograms(work) {
  const seen = { timedOut: 0 }
  const value = await watching.run(seen, work)
  return { value, timedOut: seen.timedOut }
}

/** A program for the log: its name and what it was asked to do, without paths or longer texts. */
const forLog = (command, args) => [path.basename(command), ...args.map(String).filter(arg => arg.length <= 40 && !/[\\/]/.test(arg)).slice(0, 4)].join(' ')

/**
 * Runs a program without a shell and collects its output. Never throws: a missing program is
 * `{ code: null, missing: true }`. `onLine` sees each output line as it arrives.
 *
 * It always comes back. "close" alone is not enough for that: it only comes once nobody holds the output any more, and
 * that can be a program the started one started itself (behind a .cmd, for example). So after timeoutMs the program and
 * all it started are ended and the answer is `{ code: null, timedOut: true }`; and when a program has ended but something
 * it left running keeps the output open, its result counts after a short silence, and what it left goes on.
 */
export function run(command, args = [], { cwd, env, timeoutMs = 120_000, onLine } = {}) {
  const watch = watching.getStore()
  return new Promise(resolve => {
    // npm puts .cmd wrappers on PATH; Node only starts those through cmd.exe.
    const viaCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
    const startedAt = Date.now()
    let child
    try {
      child = viaCmd
        ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', cmdLine(command, args)], { cwd, env: { ...process.env, ...env }, windowsHide: true, windowsVerbatimArguments: true })
        : spawn(command, args, { cwd, env: { ...process.env, ...env }, windowsHide: true })
    } catch (error) {
      resolve({ code: null, missing: true, timedOut: false, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let pending = ''
    let settled = false
    let ended = null // { code } once the program itself has ended
    let timedOut = false
    let noted = false
    let leftover = null
    const say = what => note(`${forLog(command, args)} (pid ${child.pid}): ${what}`)
    const seconds = () => `${Math.round((Date.now() - startedAt) / 1000)} s`

    const finish = result => {
      if (settled) return
      settled = true
      for (const timer of [limit, slow, leftover]) clearTimeout(timer)
      if (onLine && pending.trim()) onLine(pending)
      if (noted) say(`${timedOut ? 'given up' : `ended with ${result.code}`} after ${seconds()}`)
      resolve({ missing: false, timedOut, stdout, stderr, ...result })
    }
    const feed = chunk => {
      // Still quiet after its end? Counted anew from here.
      if (ended && !timedOut) waitForLeftover()
      if (!onLine || settled) return
      pending += chunk
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) onLine(line)
    }
    const waitForLeftover = () => {
      clearTimeout(leftover)
      if (settled) return
      leftover = setTimeout(() => {
        // A server that was busy (or a PC that slept) comes here late, before it has read what waits in the pipe: once
        // around for that. New output starts the wait again, and "close" may come after all.
        leftover = setTimeout(leaveIt, 50)
      }, runTimings.leftoverMs)
    }
    const leaveIt = () => {
      noted = true
      say('something it left running holds its output')
      finish({ code: ended.code })
      // Read on and thrown away: what was left running may still write, and must not keep this server alive.
      for (const stream of [child.stdout, child.stderr]) stream.unref?.()
    }
    child.stdout.on('data', d => {
      if (!settled) stdout += d
      feed(String(d))
    })
    child.stderr.on('data', d => {
      if (!settled) stderr += d
      feed(String(d))
    })
    const slow = setTimeout(() => {
      noted = true
      say(`still running after ${seconds()}`)
    }, runTimings.noteMs)
    const giveUp = async () => {
      // It ended itself: only its output is not quiet yet, or never will be.
      if (ended) {
        limit = setTimeout(leaveIt, runTimings.leftoverMs)
        return
      }
      timedOut = noted = true
      if (watch) watch.timedOut++
      say(`no answer within ${seconds()}, being ended`)
      await Promise.race([endTree(child), new Promise(done => setTimeout(done, runTimings.endMs))])
      finish({ code: null, stderr: stderr || `no answer within ${Math.round(timeoutMs / 1000)} s` })
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.destroy()
      child.unref()
    }
    // Here too: a server that was busy first hears whether the program has ended meanwhile.
    let limit = setTimeout(() => {
      limit = setTimeout(giveUp, 50)
    }, timeoutMs)
    child.on('error', error => {
      // Also when it could not be ended; then the time limit goes on.
      if (child.pid === undefined) finish({ code: null, missing: error?.code === 'ENOENT', stderr: stderr || String(error?.message ?? error) })
    })
    child.on('exit', code => {
      ended = { code }
      if (!timedOut) waitForLeftover()
    })
    child.on('close', code => {
      if (!timedOut) finish({ code })
    })
  })
}

// The program and everything below it, by process id. A process keeps the number of a parent that ended long ago, and
// Windows gives numbers out again; so only what is younger than its parent is one of ours. `taskkill /T` does not look at
// that and could end a program of the user's. The program itself was there at NOW, so it is not a later one that got its
// number. Nothing is ended by its number alone: Stop-Ours opens the process, compares when it started with the list, and
// ends what it holds. As long as it is held, Windows gives its number to nobody else, so the later rounds can trust it; one
// that could not be opened counts for the list it is in only. Parents first: a .cmd whose program ends goes on with its
// next line.
const END_TREE = `
$now = [DateTimeOffset]::FromUnixTimeMilliseconds(NOW).LocalDateTime
$held = New-Object System.Collections.ArrayList
function Stop-Ours($p) {
  try {
    $process = [Diagnostics.Process]::GetProcessById($p.ProcessId)
    if ($process.Handle -and [Math]::Abs(($process.StartTime - $p.CreationDate).TotalMilliseconds) -lt 5) {
      [void]$held.Add($process)
      $kept[[string]$p.ProcessId] = $p.CreationDate
      $process.Kill()
    }
  } catch {}
}
$kept = @{}
for ($i = 0; $i -lt 3; $i++) {
  $all = @(Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate)
  $own = $kept.Clone()
  if ($i -eq 0) { foreach ($p in $all) { if ($p.ProcessId -eq ROOT -and $p.CreationDate -le $now) { $own[[string]$p.ProcessId] = $p.CreationDate; Stop-Ours $p } } }
  $found = $false
  do {
    $more = $false
    foreach ($p in $all) {
      $parent = [string]$p.ParentProcessId
      if ($own.ContainsKey($parent) -and -not $own.ContainsKey([string]$p.ProcessId) -and $p.CreationDate -ge $own[$parent]) {
        $own[[string]$p.ProcessId] = $p.CreationDate
        Stop-Ours $p
        $more = $found = $true
      }
    }
  } while ($more)
  if (-not $found) { break }
}`

const alive = child => child.pid !== undefined && child.exitCode === null && child.signalCode === null

/** Ends a child of ours that still runs, on Windows with everything it started. Resolves when that is done; never throws. */
export function endTree(child) {
  return new Promise(resolve => {
    // Once it has ended, its number can belong to somebody else.
    if (!alive(child)) return resolve()
    if (process.platform !== 'win32') {
      child.kill()
      const hard = setTimeout(() => {
        if (alive(child)) child.kill('SIGKILL')
        resolve()
      }, 2_000)
      child.once('exit', () => {
        clearTimeout(hard)
        resolve()
      })
      return
    }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(limit)
      // PowerShell blocked or too slow: at least the program itself.
      if (alive(child)) child.kill()
      resolve()
    }
    const limit = setTimeout(() => {
      try {
        helper?.kill()
      } catch {}
      finish()
    }, 30_000)
    limit.unref()
    let helper
    try {
      const windows = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
      // Without a PSModulePath of PowerShell 7, whose modules this one cannot load.
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'psmodulepath'))
      const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', END_TREE.replace('ROOT', String(child.pid)).replace('NOW', String(Date.now()))]
      helper = spawn(path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args, { env, stdio: 'ignore', windowsHide: true })
      helper.once('error', finish)
      helper.once('exit', finish)
    } catch {
      finish()
    }
  })
}

/**
 * The line after `cmd /d /s /c`. With /s, cmd drops the first and the last quote of that line, so the whole line gets
 * one more pair of quotes (as Node does with shell: true). Without them a program path with a space, such as
 * C:\Users\John Doe\AppData\Roaming\npm\claude.cmd, would be cut at the space.
 */
export function cmdLine(command, args = []) {
  return `"${[command, ...args].map(quoteForCmd).join(' ')}"`
}

function quoteForCmd(arg) {
  return /^[\w.:\\/=@-]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '""')}"`
}

/** Full paths of a program on PATH, in PATH order (Windows: with each PATHEXT ending). */
export function onPath(name) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean) : ['']
  const found = []
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const file = path.join(dir, name + ext.toLowerCase())
      try {
        if (fs.statSync(file).isFile()) found.push(file)
      } catch {}
    }
  }
  return found
}

/** Puts a folder in front of PATH for this server and every program it starts from now on. */
export function addToPath(dir) {
  const key = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'
  const parts = (process.env[key] ?? '').split(path.delimiter)
  if (!parts.some(p => path.resolve(p || '.').toLowerCase() === path.resolve(dir).toLowerCase())) process.env[key] = [dir, ...parts].join(path.delimiter)
}

// ---- Python ----

const PROBE = 'import sys;print("%d.%d.%d" % sys.version_info[:3]);print(sys.executable)'

function pythonCandidates() {
  const list = []
  if (process.platform === 'win32') {
    // Folders the python.org and winget installers use; PATH of an already running app misses a new install.
    const local = process.env.LOCALAPPDATA ?? path.join(paths.home, 'AppData', 'Local')
    for (const base of [path.join(local, 'Programs', 'Python'), process.env.ProgramFiles ?? 'C:\\Program Files']) {
      let names = []
      try {
        names = fs.readdirSync(base).filter(n => /^Python3\d+$/i.test(n)).sort((a, b) => Number(b.slice(7)) - Number(a.slice(7)))
      } catch {}
      for (const n of names) list.push([path.join(base, n, 'python.exe')])
    }
    list.push(['py', '-3'])
  }
  // The Microsoft Store stub in WindowsApps only opens the Store; skip it.
  for (const file of [...onPath('python3'), ...onPath('python')]) if (!/WindowsApps/i.test(file)) list.push([file])
  return list
}

/** The newest Python 3.9+ this machine has: `{ version, executable }`, or null. */
export async function findPython() {
  let best = null
  for (const [command, ...pre] of pythonCandidates()) {
    if (path.isAbsolute(command) && !fs.existsSync(command)) continue
    const r = await run(command, [...pre, '-c', PROBE], { timeoutMs: 15_000 })
    if (r.code !== 0) continue
    const [version, executable] = r.stdout.trim().split(/\r?\n/)
    const [major, minor] = version.split('.').map(Number)
    if (major !== 3 || minor < 9) continue
    if (!best || compareVersions(version, best.version) > 0) best = { version, executable: executable?.trim() || command }
  }
  return best
}

export function compareVersions(a, b) {
  const pa = String(a).split(/[.-]/).map(n => Number(n) || 0)
  const pb = String(b).split(/[.-]/).map(n => Number(n) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

// ---- Claude Code ----

/** The Claude Code program Void Code's Claude threads use: the binary path set in Void Code, else PATH. */
export function findClaude() {
  const settings = readJson(path.join(paths.base, 'userdata', 'settings.json'), {})
  for (const instance of Object.values(settings?.providerInstances ?? {})) {
    const driver = instance?.driver ?? instance?.kind ?? ''
    const binary = instance?.config?.binaryPath
    if (/claude/i.test(String(driver)) && typeof binary === 'string' && binary.trim() && fs.existsSync(binary.trim())) return binary.trim()
  }
  const local = path.join(paths.home, '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude')
  return onPath('claude')[0] ?? (fs.existsSync(local) ? local : null)
}

/** Copies a folder; works out of Electron's asar archive, where fs.cp does not. */
export function copyFolder(from, to) {
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name)
    const b = path.join(to, entry.name)
    if (entry.isDirectory()) copyFolder(a, b)
    else fs.writeFileSync(b, fs.readFileSync(a))
  }
}

// ---- Void Code's own Claude Code marketplace ----
// ~/.void/void/marketplace holds the Claude Code plugins that ship with Void Code. Several extensions add to
// it, so each one replaces only its own entry in marketplace.json.

export const MARKETPLACE = 'void-code'
export const marketplaceRoot = () => path.join(paths.void, 'marketplace')

/** Adds or replaces one plugin entry; the plugin's files go to `<root>/plugins/<name>` (the caller writes them). */
export function putMarketplacePlugin(entry) {
  const root = marketplaceRoot()
  const file = path.join(root, '.claude-plugin', 'marketplace.json')
  const current = readJson(file, null)
  const plugins = Array.isArray(current?.plugins) ? current.plugins.filter(p => p?.name !== entry.name) : []
  writeJson(file, {
    name: MARKETPLACE,
    owner: { name: 'Void Code' },
    metadata: { description: 'Extensions that ship with Void Code' },
    plugins: [...plugins, entry].sort((a, b) => String(a.name).localeCompare(String(b.name))),
  })
  return root
}

const userError = (en, de) => Object.assign(new Error(en), { userMessage: { en, de } })

/** Runs `claude <args> --json`; throws a message for the window when it fails. */
export async function claudeJson(claude, args, onLine) {
  const r = await run(claude, [...args, '--json'], { timeoutMs: 180_000, onLine })
  let out = null
  for (const line of r.stdout.trim().split(/\r?\n/).reverse()) {
    try {
      out = JSON.parse(line)
      break
    } catch {}
  }
  if (r.code !== 0 || (out && out.outcome && out.outcome !== 'ok')) {
    const why = out?.message ?? (r.stderr.trim() || `exit ${r.code}`)
    throw userError(`claude ${args.join(' ')} failed: ${why}`, `claude ${args.join(' ')} ist fehlgeschlagen: ${why}`)
  }
  return out
}

async function knownMarketplace(claude) {
  const listed = await run(claude, ['plugin', 'marketplace', 'list', '--json'], { timeoutMs: 60_000 })
  try {
    const known = JSON.parse(listed.stdout)
    return Array.isArray(known) ? known.find(m => m?.name === MARKETPLACE) ?? null : null
  } catch {
    return null
  }
}

/**
 * Makes sure the Claude CLI knows the marketplace at its current folder and has read its newest list. When it knows it
 * at another folder (Void Code's data moved), the path is changed in the CLI's own files: `marketplace remove` would
 * uninstall every plugin from it and delete their data, Token Optimizer's whole history included.
 */
export async function ensureClaudeMarketplace(claude, onLine) {
  const root = marketplaceRoot()
  const here = entry => {
    const folder = entry.path ?? entry.source?.path ?? entry.installLocation
    return typeof folder === 'string' && sameFolder(folder, root)
  }
  let ours = await knownMarketplace(claude)
  if (ours && !here(ours)) {
    registrations.rewriteRegistrations({ home: paths.home, to: paths.base, env: { ...process.env, CLAUDE_CONFIG_DIR: paths.claude }, log: line => onLine?.(line), only: ['marketplace'] })
    ours = await knownMarketplace(claude)
    if (ours && !here(ours)) {
      const folder = ours.path ?? ours.source?.path ?? ours.installLocation ?? '?'
      throw userError(
        `The Claude CLI already has a marketplace "${MARKETPLACE}" from somewhere else (${folder}), so Void Code leaves it alone.`,
        `Die Claude-CLI hat schon einen Marktplatz „${MARKETPLACE}“ von anderswo (${folder}), darum lässt Void Code ihn in Ruhe.`,
      )
    }
  }
  await claudeJson(claude, ['plugin', 'marketplace', ...(ours ? ['update', MARKETPLACE] : ['add', root])], onLine)
  return root
}

function sameFolder(a, b) {
  const norm = folder => (process.platform === 'win32' ? path.resolve(folder).toLowerCase() : path.resolve(folder))
  return norm(a) === norm(b)
}

/** This program, when it is the installed app: a server started with plain Node from the source is nothing to register. */
const ownExe = () => (process.platform === 'win32' && path.basename(process.execPath).toLowerCase() === 'void code.exe' ? process.execPath : null)

/**
 * At every start: the registrations of Void Code in other programs (Claude CLI, Codex, Gemini CLI, Antigravity) name
 * this program and this data folder, also after an update to another folder or when the move could not finish them.
 * Only what is registered already changes, and only when it names something else. Never in a test copy
 * (VOID_PORT_BASE): its folders and its executable are not the user's.
 */
export function refreshRegistrations({ env = process.env, exe = ownExe(), log = line => console.log(`[void] registrations: ${line}`) } = {}) {
  if (env.VOID_PORT_BASE) return { changed: [] }
  try {
    const result = registrations.rewriteRegistrations({ home: paths.home, to: paths.base, newExe: exe, env, log })
    for (const file of result.changed) log(`${file}: up to date`)
    return result
  } catch (error) {
    log(`not refreshed: ${error?.message ?? error}`)
    return { changed: [] }
  }
}

/** One plugin from `claude plugin list --json`, or from the registry files if that fails. */
export async function claudePlugin(claude, id) {
  const r = await run(claude, ['plugin', 'list', '--json'], { timeoutMs: 60_000 })
  try {
    const list = JSON.parse(r.stdout)
    if (Array.isArray(list)) return list.find(p => p?.id === id) ?? null
  } catch {}
  const registry = readJson(path.join(paths.claude, 'plugins', 'installed_plugins.json'), {})
  const settings = readJson(path.join(paths.claude, 'settings.json'), {})
  const e = registry?.plugins?.[id]?.[0]
  return e ? { id, version: e.version, installPath: e.installPath, enabled: settings?.enabledPlugins?.[id] !== false } : null
}
