// The first import of every test that loads Void Code's own modules: they read their folders from the environment as
// they load, so it has to point at throwaway folders before that (imports run in the order they are written).
//
// The user's real folders must never be reached, not even by a test that is wrong. Three layers:
//   1. HOME, AppData, VOIDCODE_HOME and the agents' folders are folders of this run; programs a test starts get them too.
//   2. A write below a real folder throws where it happens, whatever the environment says by then.
//   3. At the end the real ~/.void must be there, or not be there, as before; otherwise the test file fails.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncBuiltinESMExports } from 'node:module'

// The account's own home folder, not the one the environment names.
const realHome = os.userInfo().homedir
const real = {
  home: realHome,
  void: path.join(realHome, '.void'),
  guarded: [
    ...['.void', '.t3', '.claude', '.codex', '.gemini'].map(name => path.join(realHome, name)),
    ...['VOIDCODE_HOME', 'T3CODE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'].map(name => process.env[name]).filter(dir => dir && path.isAbsolute(dir)),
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
  if (/^(T3CODE_|VOIDCODE_|VOID_(?!TEST_)|T3_ACP_|CLAUDE|ANTHROPIC|CODEX_|GEMINI_)/i.test(name)) delete process.env[name]
}
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  APPDATA: dir('home', 'AppData', 'Roaming'),
  LOCALAPPDATA: dir('home', 'AppData', 'Local'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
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
const guarded = real.guarded.map(key).filter(folder => !key(root).startsWith(folder + path.sep))

/** Throws when a path lies in one of the user's real folders. */
export function assertOutsideRealFolders(file) {
  if (file instanceof URL) file = file.protocol === 'file:' ? new URL(file) : ''
  if (typeof file !== 'string' && !(file instanceof URL) && !Buffer.isBuffer(file)) return
  const target = key(file instanceof URL ? decodeURIComponent(file.pathname.replace(/^\/([a-z]:)/i, '$1')) : String(file))
  const hit = guarded.find(folder => target === folder || target.startsWith(folder + path.sep))
  if (hit) throw new Error(`a test tried to write in the user's own folder: ${target}`)
}

// Every way the modules here write: the position of the written path in the arguments.
const WRITERS = {
  writeFile: [0], writeFileSync: [0], appendFile: [0], appendFileSync: [0], mkdir: [0], mkdirSync: [0], rm: [0], rmSync: [0], rmdirSync: [0],
  unlink: [0], unlinkSync: [0], rename: [0, 1], renameSync: [0, 1], copyFile: [1], copyFileSync: [1], cp: [1], cpSync: [1],
  createWriteStream: [0], truncateSync: [0], utimesSync: [0], symlinkSync: [1], chmodSync: [0],
}
for (const target of [fs, fs.promises]) {
  for (const [name, positions] of Object.entries(WRITERS)) {
    const original = target[name]
    if (typeof original !== 'function') continue
    target[name] = function (...args) {
      for (const at of positions) assertOutsideRealFolders(args[at])
      return original.apply(this, args)
    }
  }
}

// Also for `import { writeFileSync } from 'node:fs'`.
syncBuiltinESMExports()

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
