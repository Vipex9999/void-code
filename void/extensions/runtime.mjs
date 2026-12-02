// What every extension needs from the machine: folders, running programs, finding Python and Claude Code.
// Plain Node, no dependencies; runs inside Void Code's server.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const absoluteEnv = name => (process.env[name] && path.isAbsolute(process.env[name]) ? process.env[name] : null)

export const paths = {
  home: os.homedir(),
  t3: absoluteEnv('T3CODE_HOME') ?? path.join(os.homedir(), '.t3'),
  claude: absoluteEnv('CLAUDE_CONFIG_DIR') ?? path.join(os.homedir(), '.claude'),
}
paths.void = path.join(paths.t3, 'void')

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

/**
 * Runs a program without a shell and collects its output. Never throws: a missing program is
 * `{ code: null, missing: true }`. `onLine` sees each output line as it arrives.
 */
export function run(command, args = [], { cwd, env, timeoutMs = 120_000, onLine } = {}) {
  return new Promise(resolve => {
    // npm puts .cmd wrappers on PATH; Node only starts those through cmd.exe.
    const viaCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
    let child
    try {
      child = viaCmd
        ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', [command, ...args].map(quoteForCmd).join(' ')], { cwd, env: { ...process.env, ...env }, windowsHide: true, windowsVerbatimArguments: true })
        : spawn(command, args, { cwd, env: { ...process.env, ...env }, windowsHide: true })
    } catch (error) {
      resolve({ code: null, missing: true, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let pending = ''
    const feed = chunk => {
      if (!onLine) return
      pending += chunk
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) onLine(line)
    }
    child.stdout.on('data', d => { stdout += d; feed(String(d)) })
    child.stderr.on('data', d => { stderr += d; feed(String(d)) })
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ code: null, missing: error?.code === 'ENOENT', stdout, stderr: stderr || String(error?.message ?? error) })
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (onLine && pending.trim()) onLine(pending)
      resolve({ code, missing: false, stdout, stderr })
    })
  })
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
  const settings = readJson(path.join(paths.t3, 'userdata', 'settings.json'), {})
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
