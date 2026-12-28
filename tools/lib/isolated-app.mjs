// Starting a packaged Void Code for a test, safely, on a computer where the user's own Void Code may be running.
//
// Rule: a test copy never touches the user's real app. Not its folders, not its services, not its settings.
//   - Folders: home, AppData, Void Code's data folder and the agents' folders are throwaway ones; VOID*, T3CODE_*,
//     CLAUDE*, ANTHROPIC*, CODEX_*, GEMINI_*, OPENCODE_*, ELECTRON_* and NODE_OPTIONS of this shell are dropped. Off GitHub its
//     window profile has another name too: Windows names the real AppData to a program that does not ask the
//     environment.
//   - Services: Void Code's local services listen on fixed ports (24860-24864, void/extensions/ports.mjs). Off GitHub
//     the copy always gets its own free block (VOID_PORT_BASE), its window gets that block from its desktop app and
//     cannot reach 24860-24864 at all (void/desktop/ports.cjs). On GitHub nothing else runs, and the copy keeps the
//     standard block, so the release is tested exactly as users get it.
//   - Links: a copy with its own ports claims neither voidcode:// nor t3code:// (void/desktop/links.cjs, ports.cjs).
//   - Windows: its own taskbar identity (notifications and taskbar button stay apart), no updates of the app or of
//     the Claude CLI.
//   - Tripwire: realAppState() before and after; realAppChanges() names anything of the real app that changed, and
//     the tools fail the run when it is not empty. The real app may be this Void Code (~/.void), one that did not
//     move yet, or T3 Code itself (both ~/.t3): all of it is watched.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isThrowaway } from './throwaway.mjs'

export const STANDARD_BASE = 24860
export const onGitHub = isThrowaway()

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

/** A block of five free ports for the copy's services, never the standard one. */
export async function freePortBlock(start = 34860) {
  for (let base = start; base < 60000; base += 10) {
    if (base === STANDARD_BASE) continue
    const taken = await Promise.all([0, 1, 2, 3, 4].map(i => portInUse(base + i)))
    if (!taken.some(Boolean)) return base
  }
  throw new Error('no free port block for the test copy of Void Code')
}

/** The ports the copy's services use. */
export const servicePorts = base => ({ base, extensions: base, bar: base + 1, computerUse: base + 2, telegram: base + 3, cloudSync: base + 4 })

/**
 * Throwaway folders under `root` and the environment for the copy. Off GitHub with its own port block; `extra` is
 * added last (e.g. a Claude token for a recording). `own`: on GitHub too, with this name for its window profile, so that
 * two copies can run beside each other (tools/cloud-sync-two-pcs.mjs), each with its ports from another place on.
 */
export async function isolatedEnv(root, extra = {}, { own = null, from } = {}) {
  const dir = (...p) => {
    const d = path.join(root, ...p)
    fs.mkdirSync(d, { recursive: true })
    return d
  }
  const home = dir('home')
  const voidHome = dir('void')
  const isolatedPorts = !onGitHub || own !== null
  const base = isolatedPorts ? await freePortBlock(from) : STANDARD_BASE
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|T3_|ELECTRON_|CLAUDE|ANTHROPIC|NODE_OPTIONS|VOID_|VOIDCODE_|CODEX_|GEMINI_|OPENCODE_)/i.test(k)))
  Object.assign(env, {
    USERPROFILE: home,
    HOME: home,
    APPDATA: dir('home', 'AppData', 'Roaming'),
    LOCALAPPDATA: dir('home', 'AppData', 'Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    VOIDCODE_HOME: voidHome,
    CLAUDE_CONFIG_DIR: dir('home', '.claude'),
    CODEX_HOME: path.join(home, '.codex'),
    GEMINI_CLI_HOME: home,
    T3CODE_TELEMETRY_ENABLED: 'false',
    VOIDCODE_DISABLE_AUTO_UPDATE: 'true',
    VOIDCODE_DESKTOP_APP_USER_MODEL_ID: 'VoidCode.TestCopy',
    // The names an app from before Void Code's own identity reads.
    T3CODE_DISABLE_AUTO_UPDATE: 'true',
    T3CODE_DESKTOP_APP_USER_MODEL_ID: 'VoidCode.TestCopy',
    DISABLE_AUTOUPDATER: '1',
    ...(isolatedPorts ? { VOID_PORT_BASE: String(base), VOIDCODE_PROFILE: own ?? 'void-code-test-copy' } : {}),
    ...extra,
  })
  // legacyT3: nothing may ever appear there; Void Code no longer knows T3 Code's folder as its own.
  return { env, home, voidHome, legacyT3: path.join(home, '.t3'), userdata: dir('void', 'userdata'), ports: servicePorts(base), isolatedPorts }
}

/** A free block is checked once more right before the start: another program may have taken it meanwhile. */
export async function assertPortsFree(ports) {
  if (onGitHub && ports.base === STANDARD_BASE) return
  const taken = await Promise.all([ports.extensions, ports.bar, ports.computerUse, ports.telegram, ports.cloudSync].map(portInUse))
  if (taken.some(Boolean)) throw new Error(`the test copy's ports ${ports.base}-${ports.base + 4} are no longer free`)
}

// ---- tripwire ----

const absolute = name => (process.env[name] && path.isAbsolute(process.env[name]) ? process.env[name] : null)
const realHome = os.homedir()
const realHomes = { '~/.void': absolute('VOIDCODE_HOME') ?? path.join(realHome, '.void'), '~/.t3': absolute('T3CODE_HOME') ?? path.join(realHome, '.t3') }
const realClaude = absolute('CLAUDE_CONFIG_DIR') ?? path.join(realHome, '.claude')
const realCodex = absolute('CODEX_HOME') ?? path.join(realHome, '.codex')
const realAppData = absolute('APPDATA') ?? path.join(realHome, 'AppData', 'Roaming')
const realLocalAppData = absolute('LOCALAPPDATA') ?? path.join(realHome, 'AppData', 'Local')
export const LINKS = ['voidcode', 't3code']
const linkKey = scheme => `HKCU\\Software\\Classes\\${scheme}`

const shortHash = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)
const hashFile = file => {
  try {
    return shortHash(fs.readFileSync(file))
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'missing' : `unreadable (${error.code})`
  }
}
const readJson = file => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
const names = dir => {
  try {
    return fs.readdirSync(dir).sort()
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

/** A window profile: whether it is there, and the key that protects its sign-ins (the rest changes all the time). */
function profileState(name) {
  const folder = path.join(realAppData, name)
  if (!fs.existsSync(folder)) return 'missing'
  return shortHash(String(readJson(path.join(folder, 'Local State'))?.os_crypt?.encrypted_key ?? 'no key'))
}

/**
 * Every skill in the user's own skill folders, one entry each: whether it is a folder or a link (and where that leads)
 * and its SKILL.md. Not the copies of claude.ai's skills ("synced") and ".trash": Claude renews those itself.
 */
function skillsState() {
  const state = {}
  for (const [name, folder] of [['~/.agents/skills', path.join(realHome, '.agents', 'skills')], ['~/.claude/skills', path.join(realClaude, 'skills')]]) {
    state[`Skill folder ${name}`] = fs.existsSync(folder) ? 'there' : 'missing'
    for (const skill of names(folder) ?? []) {
      if (name === '~/.claude/skills' && (skill === 'synced' || skill === '.trash')) continue
      const place = path.join(folder, skill)
      let link = ''
      try {
        link = fs.readlinkSync(place)
      } catch {}
      state[`Skill ${name}/${skill}`] = `${link ? `link to ${link}` : 'folder'}, SKILL.md ${hashFile(path.join(place, 'SKILL.md'))}`
    }
  }
  return state
}

/**
 * What a test copy must never change in the user's real installation: Void Code's switches and settings, the
 * Token Optimizer and Computer Use in the agents' configurations with the folders they name, the user's skills and
 * which skills and plugins are on, the window profiles, the dashboard task, the voidcode:// and t3code:// links, and
 * that nothing moves or creates a data folder. Things the user's own work changes all the time (threads, Claude's own
 * files) are left out, so a change here means the test reached the real app.
 */
export function realAppState() {
  const settings = readJson(path.join(realClaude, 'settings.json'))
  const installed = readJson(path.join(realClaude, 'plugins', 'installed_plugins.json'))
  const ours = id => id.startsWith('token-optimizer@') || id.startsWith('void-computer@')
  // Sorted: Claude may write the same switches in another order.
  const sorted = value => JSON.stringify(Object.entries(value ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)))
  const known = readJson(path.join(realClaude, 'plugins', 'known_marketplaces.json'))?.['void-code']
  // Without lastUpdated: Claude renews that on its own.
  const marketplace = { known: known ? { source: known.source, installLocation: known.installLocation } : null, settings: settings?.extraKnownMarketplaces?.['void-code'] ?? null }
  const cached = path.join(realClaude, 'plugins', 'cache', 'void-code', 'void-computer')
  let codexBlock = ''
  try {
    codexBlock = /# >>> Void Code computer use[\s\S]*?# <<< Void Code computer use/.exec(fs.readFileSync(path.join(realCodex, 'config.toml'), 'utf8'))?.[0] ?? ''
  } catch {}
  const gemini = file => JSON.stringify(readJson(path.join(realHome, '.gemini', ...file))?.mcpServers?.['void-computer'] ?? null)
  const state = {}
  for (const [name, folder] of Object.entries(realHomes)) {
    state[`Data folder ${name}`] = fs.existsSync(folder) ? 'there' : 'missing'
    state[`Void Code switches and settings (${name}/void/extensions.json)`] = hashFile(path.join(folder, 'void', 'extensions.json'))
    state[`"New in Void Code" seen (${name}/void/whats-new-seen.json)`] = hashFile(path.join(folder, 'void', 'whats-new-seen.json'))
    state[`Computer Use launcher (${name}/void/computer-use/service.json)`] = hashFile(path.join(folder, 'void', 'computer-use', 'service.json'))
    state[`Void Code's marketplace (${name}/void/marketplace)`] = [['.claude-plugin', 'marketplace.json'], ['plugins', 'void-computer', '.mcp.json']].map(file => hashFile(path.join(folder, 'void', 'marketplace', ...file))).join(' ')
    state[`Moved from T3 Code (${name}/void/moved-from-t3.json)`] = fs.existsSync(path.join(folder, 'void', 'moved-from-t3.json')) ? 'yes' : 'no'
  }
  Object.assign(state, {
    ...skillsState(),
    'Plugins on/off in the Claude CLI (enabledPlugins)': sorted(settings?.enabledPlugins),
    'Skills on/off in the Claude CLI (skillOverrides)': sorted(settings?.skillOverrides),
    'Skills of Antigravity (~/.gemini/config/skills.json)': hashFile(path.join(realHome, '.gemini', 'config', 'skills.json')),
    'Void Code plugins installed in the Claude CLI': JSON.stringify(Object.keys(installed?.plugins ?? {}).filter(ours).sort()),
    "Void Code's marketplace in the Claude CLI": JSON.stringify(marketplace),
    'Computer Use plugin of the Claude CLI (.mcp.json)': (names(cached) ?? []).map(version => `${version}:${hashFile(path.join(cached, version, '.mcp.json'))}`).join(' '),
    'Token Optimizer data in the Claude CLI': fs.existsSync(path.join(realClaude, 'plugins', 'data', 'token-optimizer-void-code')) ? 'there' : 'missing',
    'Computer Use in Codex (~/.codex/config.toml)': shortHash(codexBlock),
    'Computer Use in the Gemini CLI (~/.gemini/settings.json)': gemini(['settings.json']),
    'Computer Use in Antigravity (~/.gemini/config/mcp_config.json)': gemini(['config', 'mcp_config.json']),
  })
  if (process.platform !== 'win32') return state
  return {
    ...state,
    'Window profile %APPDATA%\\void-code': profileState('void-code'),
    'Window profile %APPDATA%\\t3code-v2': profileState('t3code-v2'),
    'Backups of a move (%LOCALAPPDATA%\\void-code-backup)': JSON.stringify(names(path.join(realLocalAppData, 'void-code-backup'))),
    'Windows task TokenOptimizerDashboard': shortHash(query(['schtasks', '/query', '/tn', 'TokenOptimizerDashboard', '/xml'])),
    'Registry HKCU\\Environment VOIDCODE_HOME': query(['reg', 'query', 'HKCU\\Environment', '/v', 'VOIDCODE_HOME']),
    'Registry HKCU\\Software\\Void Code': shortHash(query(['reg', 'query', 'HKCU\\Software\\Void Code', '/s'])),
    ...Object.fromEntries(LINKS.map(scheme => [`Registry ${linkKey(scheme)}`, shortHash(query(['reg', 'query', linkKey(scheme), '/s']))])),
  }
}

const NOTHING = shortHash('')

/** The entries of realAppState() that differ: empty when the real app was left alone. */
export function realAppChanges(before, after = realAppState()) {
  // On GitHub the test copy runs on the standard ports (isolatedEnv) and claims voidcode:// like a first install;
  // a build machine where nothing owned it before has no app of the user's to protect. t3code:// is never claimed
  // outside a sign-in, so that one counts everywhere.
  const unowned = key => onGitHub && key === `Registry ${linkKey('voidcode')}` && before[key] === NOTHING
  return Object.keys({ ...before, ...after })
    .filter(key => before[key] !== after[key] && !unowned(key))
    .map(key => `${key}: ${before[key]} -> ${after[key]}`)
}

/**
 * A second net under the links: keeps both keys as they are in `folder`. restore() puts one back only when it names
 * `exe`, the tested copy; whatever the user's own apps write there meanwhile (a sign-in) is theirs.
 */
export function saveLinks(folder, exe) {
  if (process.platform !== 'win32') return { restore: () => [] }
  const read = key => query(['reg', 'query', key, '/s'])
  const saved = LINKS.map(scheme => {
    const file = path.join(folder, `${scheme}-protocol.reg`)
    const before = read(linkKey(scheme))
    if (before) execFileSync('reg', ['export', linkKey(scheme), file, '/y'], { stdio: 'ignore' })
    return { key: linkKey(scheme), before, file }
  })
  return {
    /** Returns the keys that had to be put back. */
    restore() {
      return saved
        .filter(({ key, before }) => {
          const now = read(key)
          return now !== before && now.toLowerCase().includes(path.resolve(exe).toLowerCase())
        })
        .map(({ key, before, file }) => {
          execFileSync('reg', before ? ['import', file] : ['delete', key, '/f'], { stdio: 'ignore' })
          return key
        })
    },
  }
}
