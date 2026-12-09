// Starting a packaged Void Code for a test, safely, on a computer where the user's own Void Code may be running.
//
// Rule: a test copy never touches the user's real app. Not its folders, not its services, not its settings.
//   - Folders: home, AppData and T3 home are throwaway folders; T3CODE_*, CLAUDE*, ANTHROPIC*, ELECTRON_* and
//     NODE_OPTIONS of this shell are dropped.
//   - Services: Void Code's local services listen on fixed ports (24860-24863, void/extensions/ports.mjs). Off GitHub
//     the copy always gets its own free block (VOID_PORT_BASE), its window gets that block from its desktop app and
//     cannot reach 24860-24863 at all (void/desktop/ports.cjs). On GitHub nothing else runs, and the copy keeps the
//     standard block, so the release is tested exactly as users get it.
//   - Windows: its own taskbar identity (notifications and taskbar button stay apart), no updates of the app or of
//     the Claude CLI.
//   - Tripwire: realAppState() before and after; realAppChanges() names anything of the real app that changed, and
//     the tools fail the run when it is not empty.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'

export const STANDARD_BASE = 24860
export const onGitHub = process.env.GITHUB_ACTIONS === 'true'

/** Whether something already listens on 127.0.0.1:port, or the port cannot be taken. */
async function portInUse(port) {
  const answers = await new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = value => {
      socket.destroy()
      resolve(value)
    }
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
    socket.setTimeout(1500, () => done(false))
  })
  if (answers) return true
  return new Promise(resolve => {
    const server = net.createServer()
    server.once('error', () => resolve(true))
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => server.close(() => resolve(false)))
  })
}

/** A block of four free ports for the copy's services, never the standard one. */
export async function freePortBlock(start = 34860) {
  for (let base = start; base < 60000; base += 10) {
    if (base === STANDARD_BASE) continue
    const taken = await Promise.all([0, 1, 2, 3].map(i => portInUse(base + i)))
    if (!taken.some(Boolean)) return base
  }
  throw new Error('no free port block for the test copy of Void Code')
}

/** The ports the copy's services use. */
export const servicePorts = base => ({ base, extensions: base, bar: base + 1, computerUse: base + 2, telegram: base + 3 })

/**
 * Throwaway folders under `root` and the environment for the copy. Off GitHub with its own port block; `extra` is
 * added last (e.g. a Claude token for a recording).
 */
export async function isolatedEnv(root, extra = {}) {
  const dir = (...p) => {
    const d = path.join(root, ...p)
    fs.mkdirSync(d, { recursive: true })
    return d
  }
  const home = dir('home')
  const t3 = dir('t3')
  const base = onGitHub ? STANDARD_BASE : await freePortBlock()
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|T3_|ELECTRON_|CLAUDE|ANTHROPIC|NODE_OPTIONS|VOID_)/i.test(k)))
  Object.assign(env, {
    USERPROFILE: home,
    HOME: home,
    APPDATA: dir('home', 'AppData', 'Roaming'),
    LOCALAPPDATA: dir('home', 'AppData', 'Local'),
    T3CODE_HOME: t3,
    T3CODE_TELEMETRY_ENABLED: 'false',
    T3CODE_DISABLE_AUTO_UPDATE: 'true',
    T3CODE_DESKTOP_APP_USER_MODEL_ID: 'VoidCode.TestCopy',
    DISABLE_AUTOUPDATER: '1',
    ...(onGitHub ? {} : { VOID_PORT_BASE: String(base) }),
    ...extra,
  })
  return { env, home, t3, userdata: dir('t3', 'userdata'), ports: servicePorts(base), isolatedPorts: !onGitHub }
}

/** A free block is checked once more right before the start: another program may have taken it meanwhile. */
export async function assertPortsFree(ports) {
  if (onGitHub && ports.base === STANDARD_BASE) return
  const taken = await Promise.all([ports.extensions, ports.bar, ports.computerUse, ports.telegram].map(portInUse))
  if (taken.some(Boolean)) throw new Error(`the test copy's ports ${ports.base}-${ports.base + 3} are no longer free`)
}

// ---- tripwire ----

const realHome = os.homedir()
const realT3 = process.env.T3CODE_HOME && path.isAbsolute(process.env.T3CODE_HOME) ? process.env.T3CODE_HOME : path.join(realHome, '.t3')
const realClaude = process.env.CLAUDE_CONFIG_DIR && path.isAbsolute(process.env.CLAUDE_CONFIG_DIR) ? process.env.CLAUDE_CONFIG_DIR : path.join(realHome, '.claude')

const hashFile = file => {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16)
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : `unreadable (${error.code})`
  }
}
const readJson = file => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
const query = args => {
  try {
    return execFileSync(args[0], args.slice(1), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

/**
 * What a test copy must never change in the user's real installation: Void Code's switches and settings, the
 * Token Optimizer in the Claude CLI, the dashboard task, the t3code:// link. Things the user's own work changes all
 * the time (threads, Claude's own files) are left out, so a change here means the test reached the real app.
 */
export function realAppState() {
  const settings = readJson(path.join(realClaude, 'settings.json'))
  const installed = readJson(path.join(realClaude, 'plugins', 'installed_plugins.json'))
  const ours = id => id.startsWith('token-optimizer@') || id.startsWith('void-computer@')
  const enabled = Object.fromEntries(Object.entries(settings?.enabledPlugins ?? {}).filter(([id]) => ours(id)))
  const codexHome = process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME) ? process.env.CODEX_HOME : path.join(realHome, '.codex')
  let codexBlock = ''
  try {
    codexBlock = /# >>> Void Code computer use[\s\S]*?# <<< Void Code computer use/.exec(fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8'))?.[0] ?? ''
  } catch {}
  const gemini = file => JSON.stringify(readJson(path.join(realHome, '.gemini', ...file))?.mcpServers?.['void-computer'] ?? null)
  const windows = process.platform === 'win32'
  return {
    'Void Code switches and settings (~/.t3/void/extensions.json)': hashFile(path.join(realT3, 'void', 'extensions.json')),
    '"New in Void Code" seen (~/.t3/void/whats-new-seen.json)': hashFile(path.join(realT3, 'void', 'whats-new-seen.json')),
    'Computer Use launcher (~/.t3/void/computer-use/service.json)': hashFile(path.join(realT3, 'void', 'computer-use', 'service.json')),
    'Void Code plugins on/off in the Claude CLI': JSON.stringify(enabled),
    'Void Code plugins installed in the Claude CLI': JSON.stringify(Object.keys(installed?.plugins ?? {}).filter(ours).sort()),
    'Computer Use in Codex (~/.codex/config.toml)': crypto.createHash('sha256').update(codexBlock).digest('hex').slice(0, 16),
    'Computer Use in the Gemini CLI (~/.gemini/settings.json)': gemini(['settings.json']),
    'Computer Use in Antigravity (~/.gemini/config/mcp_config.json)': gemini(['config', 'mcp_config.json']),
    ...(windows
      ? {
          'Windows task TokenOptimizerDashboard': crypto.createHash('sha256').update(query(['schtasks', '/query', '/tn', 'TokenOptimizerDashboard', '/xml'])).digest('hex').slice(0, 16),
          'Registry HKCU\\Software\\Classes\\t3code': crypto.createHash('sha256').update(query(['reg', 'query', 'HKCU\\Software\\Classes\\t3code', '/s'])).digest('hex').slice(0, 16),
        }
      : {}),
  }
}

const PROTOCOL_KEY = 'Registry HKCU\\Software\\Classes\\t3code'
const NOTHING = crypto.createHash('sha256').update('').digest('hex').slice(0, 16)

/** The entries of realAppState() that differ: empty when the real app was left alone. */
export function realAppChanges(before, after = realAppState()) {
  // On GitHub the test copy runs on the standard ports (isolatedEnv) and claims t3code:// like a first install;
  // a build machine where nothing owned t3code:// before has no app of the user's to protect.
  const unowned = key => onGitHub && key === PROTOCOL_KEY && before[key] === NOTHING
  return Object.keys({ ...before, ...after })
    .filter(key => before[key] !== after[key] && !unowned(key))
    .map(key => `${key}: ${before[key]} -> ${after[key]}`)
}
