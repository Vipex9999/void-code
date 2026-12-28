// The first import of every test that loads Void Code's own modules: they read their folders from the environment as
// they load, so it has to point at throwaway folders before that (imports run in the order they are written).
//
// The user's real folders and the services of the app that runs beside a test must never be reached, not even by a test
// that is wrong. Four layers:
//   1. HOME, AppData, VOIDCODE_HOME and the agents' folders are folders of this run; programs a test starts get them too.
//   2. A write below a real folder throws where it happens, whatever the environment says by then, also through a link.
//      That covers this process only. Codex reads the account's own ~/.agents/skills on Windows whatever HOME says, so
//      no test may let Codex change a skill.
//   3. At the end the real ~/.void must be there, or not be there, as before; otherwise the test file fails.
//   4. The ports of the user's own app (extensions/ports.mjs) can neither be taken nor asked. Also this process only: a
//      program that a test starts gets a VOID_PORT_BASE.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

// The account's own home folder, not the one the environment names.
const realHome = os.userInfo().homedir
const real = {
  home: realHome,
  void: path.join(realHome, '.void'),
  guarded: [
    ...['.void', '.t3', '.claude', '.claude.json', '.codex', '.gemini', '.agents', path.join('.config', 'opencode')].map(name => path.join(realHome, name)),
    ...['VOIDCODE_HOME', 'T3CODE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'OPENCODE_CONFIG_DIR'].map(name => process.env[name]).filter(dir => dir && path.isAbsolute(dir)),
    ...[process.env.XDG_CONFIG_HOME].filter(dir => dir && path.isAbsolute(dir)).map(dir => path.join(dir, 'opencode')),
    // Linux: the window profiles, and which program opens a link.
    ...['t3code-v2', 'void-code', 'mimeapps.list'].map(name => path.join(realHome, '.config', name)),
    path.join(realHome, '.local', 'share', 'applications'),
    ...['t3code-v2', 'void-code'].map(name => path.join(realHome, 'AppData', 'Roaming', name)),
    ...['t3code', 'void-code', 'void-code-backup', path.join('Programs', 't3code'), path.join('Programs', 'void-code')].map(name => path.join(realHome, 'AppData', 'Local', name)),
  ],
}

/** The throwaway folders of this test file. */
export const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'void-test-')))
const dir = (...parts) => {
  const folder = path.join(root, ...parts)
  fs.mkdirSync(folder, { recursive: true })
  return folder
}
export const home = dir('home')
export const voidHome = path.join(home, '.void')

for (const name of Object.keys(process.env)) {
  if (/^(T3CODE_|VOIDCODE_|VOID_(?!TEST_)|T3_ACP_|CLAUDE|ANTHROPIC|CODEX_|GEMINI_|OPENCODE_)/i.test(name)) delete process.env[name]
}
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  APPDATA: dir('home', 'AppData', 'Roaming'),
  LOCALAPPDATA: dir('home', 'AppData', 'Local'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
  XDG_DATA_HOME: path.join(home, '.local', 'share'),
  VOIDCODE_HOME: voidHome,
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
  CODEX_HOME: path.join(home, '.codex'),
  GEMINI_CLI_HOME: home,
})
if (path.resolve(os.homedir()) !== path.resolve(home)) throw new Error(`the test's home folder is not in place: ${os.homedir()}`)

const key = file => {
  const full = path.resolve(file)
  return process.platform === 'win32' ? full.toLowerCase() : full
}
// Also where a real folder leads when it is a link itself.
const guarded = [...new Set(real.guarded.flatMap(folder => (fs.existsSync(folder) ? [folder, fs.realpathSync.native(folder)] : [folder])).map(key))].filter(folder => !key(root).startsWith(folder + path.sep))

const pathOf = file => {
  if (file instanceof URL) return file.protocol === 'file:' ? decodeURIComponent(file.pathname.replace(/^\/([a-z]:)/i, '$1')) : null
  return typeof file === 'string' || Buffer.isBuffer(file) ? String(file) : null
}
const realpath = fs.realpathSync.native
/** Where a path really leads: links in the folders above it are followed, the last part only with `last`. */
function resolved(file, last) {
  const full = path.resolve(file)
  if (last) {
    try {
      return realpath(full)
    } catch {}
  }
  const missing = [path.basename(full)]
  for (let folder = path.dirname(full); ; folder = path.dirname(folder)) {
    try {
      return path.join(realpath(folder), ...missing)
    } catch {}
    if (path.dirname(folder) === folder) return full
    missing.unshift(path.basename(folder))
  }
}

/**
 * Throws when a path lies in one of the user's real folders, or leads there through a link. `last: false` for what is
 * done to a link itself (removing or moving it leaves its target alone). `whole` for what reaches everything below the
 * path: then a folder above a real one counts too (removing ~/.config would take ~/.config/opencode along).
 */
export function assertOutsideRealFolders(file, { last = true, whole = false } = {}) {
  const target = pathOf(file)
  if (target === null) return
  const within = (place, folder) => place === folder || place.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)
  for (const place of [key(target), key(resolved(target, last))]) {
    if (guarded.some(folder => within(place, folder) || (whole && within(folder, place)))) throw new Error(`a test tried to write in the user's own folder: ${place}`)
  }
}

// Every way the modules here write: the position of the written path in the arguments.
const WRITERS = {
  writeFile: [0], appendFile: [0], mkdir: [0], mkdtemp: [0], rm: [0], rmdir: [0], unlink: [0], rename: [0, 1], copyFile: [1], cp: [1],
  createWriteStream: [0], truncate: [0], utimes: [0], lutimes: [0], symlink: [1], link: [0, 1], chmod: [0], open: [0],
}
const ON_THE_LINK = new Set(['rm', 'rmdir', 'unlink', 'rename', 'lutimes', 'symlink'])
const WHOLE = new Set(['rm', 'rmdir', 'rename', 'cp'])
const { O_WRONLY, O_RDWR, O_CREAT, O_TRUNC, O_APPEND } = fs.constants
const writes = flags => (typeof flags === 'number' ? (flags & (O_WRONLY | O_RDWR | O_CREAT | O_TRUNC | O_APPEND)) !== 0 : typeof flags === 'string' && /[wax+]/.test(flags))
for (const target of [fs, fs.promises]) {
  for (const [base, positions] of Object.entries(WRITERS)) {
    for (const name of [base, `${base}Sync`]) {
      const original = target[name]
      if (typeof original !== 'function') continue
      target[name] = function (...args) {
        if (base !== 'open' || writes(args[1])) for (const at of positions) assertOutsideRealFolders(args[at], { last: !ON_THE_LINK.has(base), whole: WHOLE.has(base) })
        // A link to a real folder, or to one above it, would let a program the test starts write through it.
        const to = base === 'symlink' ? pathOf(args[0]) : null
        if (to !== null) assertOutsideRealFolders(path.resolve(path.dirname(path.resolve(pathOf(args[1]) ?? '.')), to), { whole: true })
        return original.apply(this, args)
      }
    }
  }
}

// Also for `import { writeFileSync } from 'node:fs'`.
syncBuiltinESMExports()

// Every server and every connection of Node (http, fetch, WebSocket) goes through these two: (port, ...), ({ port }, ...)
// or, from net itself, ([{ port }, ...]).
for (const [target, name] of [[net.Server.prototype, 'listen'], [net.Socket.prototype, 'connect']]) {
  const original = target[name]
  target[name] = function (...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0]
    const port = Number(first !== null && typeof first === 'object' ? first.port : first)
    if (port >= 24860 && port <= 24864) throw new Error(`a test tried to reach the user's own app: port ${port}`)
    return original.apply(this, args)
  }
}

const voidWasThere = fs.existsSync(real.void)
process.on('exit', () => {
  if (fs.existsSync(real.void) !== voidWasThere) {
    console.error(`THE TEST ${voidWasThere ? 'REMOVED' : 'CREATED'} THE USER'S OWN FOLDER ${real.void}`)
    process.exitCode = 1
  }
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  } catch {}
})
