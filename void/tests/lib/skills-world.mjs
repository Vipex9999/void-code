// For the tests of Skills & Plugins: throwaway places with made-up skills, a picture of everything in them, and a disk
// that fails or dies at a chosen point. Import ./isolate.mjs before this.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { root } from './isolate.mjs'
import { readLibrary } from '../../extensions/skills/library.mjs'
import { createStore } from '../../extensions/skills/state.mjs'
import { createClaude } from '../../extensions/skills/claude.mjs'
import { createAntigravity } from '../../extensions/skills/antigravity.mjs'
import { createChanges } from '../../extensions/skills/change.mjs'
import { createEditor } from '../../extensions/skills/edit.mjs'
import { createInstaller } from '../../extensions/skills/install.mjs'

export const ORG = '11111111-1111-4111-8111-111111111111'
export const USER = '22222222-2222-4222-8222-222222222222'
export const ACCOUNT = `${ORG}_${USER}`

let run = 0
export function newPlaces() {
  const base = path.join(root, `world-${++run}`)
  return {
    library: path.join(base, '.agents', 'skills'), claude: path.join(base, '.claude'), claudeAccount: path.join(base, '.claude.json'), codex: path.join(base, '.codex', 'skills'),
    antigravity: path.join(base, '.gemini', 'config', 'skills'), 'gemini-cli': path.join(base, '.gemini', 'skills'), opencode: path.join(base, '.config', 'opencode', 'skills'), data: path.join(base, '.void', 'void', 'skills'),
  }
}
export const baseOf = places => path.dirname(places.claude)

export const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : `${JSON.stringify(value, null, 2)}\n`)
  return file
}
/** A made-up skill with a second file in a folder, as most real ones have. */
export const skill = (folder, text = 'one', time = null) => {
  const name = path.basename(folder)
  write(path.join(folder, 'SKILL.md'), `---\r\nname: ${name}\r\ndescription: Does ${text} ä.\r\n---\r\n\r\n# ${name}\r\n`)
  write(path.join(folder, 'references', 'more.md'), `more about ${name}: ${text}\n`)
  if (time) fs.utimesSync(path.join(folder, 'SKILL.md'), time, time)
  return folder
}
export const link = (target, at) => {
  fs.mkdirSync(path.dirname(at), { recursive: true })
  fs.symlinkSync(target, at, 'junction')
}
export const signIn = (places, folder = path.join(places.claude, 'skills', 'synced')) => {
  write(places.claudeAccount, { oauthAccount: { organizationUuid: ORG, accountUuid: USER } })
  write(path.join(folder, `.bucket-${ACCOUNT}`), '')
  return path.join(folder, ACCOUNT)
}

/** A file's bytes as text, the same in every world: a settings file names the folder of its own. */
const textOf = (file, base) => fs.readFileSync(file).toString('latin1').replaceAll(JSON.stringify(base).slice(1, -1), 'BASE')

const OLD = new Date('2026-01-01')
const NEW = new Date('2026-06-01')
const PARTS = {
  /** In the library and shared with Claude. */
  bread: places => link(skill(path.join(places.library, 'bread')), path.join(places.claude, 'skills', 'bread')),
  /** In the library in an old version, not shared; Claude has a newer one of its own. */
  stamps(places) {
    skill(path.join(places.library, 'stamps'), 'old', OLD)
    skill(path.join(places.claude, 'skills', 'stamps'), 'newer', NEW)
  },
  /** Another program's folder, linked into the library and into Claude's. */
  arm(places) {
    const elsewhere = skill(path.join(baseOf(places), 'programs', 'robot-arm'))
    link(elsewhere, path.join(places.library, 'robot-arm'))
    link(elsewhere, path.join(places.claude, 'skills', 'robot-arm'))
  },
  /** The same name in two programs, with different texts. */
  birds(places) {
    skill(path.join(places.claude, 'skills', 'birds'), 'old', OLD)
    skill(path.join(places.codex, 'birds'), 'new', NEW)
  },
  routes: places => skill(path.join(places.claude, 'skills', 'routes')),
  charts: places => skill(path.join(places.antigravity, 'charts')),
  /** From claude.ai: one the user made, one of Anthropic's. */
  cloud(places) {
    const cloud = signIn(places)
    skill(path.join(cloud, 'letter'))
    skill(path.join(cloud, 'docx'))
    write(path.join(cloud, 'manifest.json'), { skills: [{ name: 'letter', isOwn: true }, { name: 'docx', isOwn: false }] })
  },
}

/** A computer with some or all of that, and with settings files that hold more than what is changed here. */
export function world(...parts) {
  const places = newPlaces()
  for (const part of parts.length > 0 ? parts : Object.keys(PARTS)) PARTS[part](places)
  write(path.join(places.claude, 'settings.json'), { model: 'x', skillOverrides: { 'anthropic-skills:other': 'off' }, permissions: { allow: ['Bash(ls:*)'] } })
  write(path.join(path.dirname(places.antigravity), 'skills.json'), { entries: [{ path: '~/mine' }], inherits: [] })
  write(path.join(baseOf(places), '.agents', '.skill-lock.json'), '{"version":3}')
  return places
}

export const flags = view => Object.fromEntries(view.skills.map(s => [s.id, `${s.on ? 'on' : 'off'}${s.shared ? ' shared' : ''}`]))
export const finish = async operation => {
  await operation?.finished
  return operation
}
export const adoptAll = (...ids) => ids.map(id => ({ id, action: 'adopt' }))

/** Everything of the user's in these places, without Void Code's own folder: path -> content or link. */
export function picture(places, { empty = true } = {}) {
  const base = baseOf(places)
  const out = {}
  const walk = folder => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const place = path.join(folder, entry.name)
      const name = path.relative(base, place).replaceAll('\\', '/')
      if (name === '.void') continue
      if (entry.isSymbolicLink()) out[name] = `-> ${path.relative(base, fs.readlinkSync(place)).replaceAll('\\', '/')}`
      else if (entry.isFile()) out[name] = textOf(place, base)
      else {
        if (empty) out[name] = 'folder'
        walk(place)
      }
    }
  }
  walk(base)
  return out
}

/** Every file content below the whole base, Void Code's folder included: nothing may ever vanish from here. */
export function contents(places) {
  const found = new Set()
  for (const entry of fs.readdirSync(baseOf(places), { withFileTypes: true, recursive: true })) {
    // The record itself only ever holds the newest.
    if (entry.isFile() && !['state.json', 'ledger.jsonl'].includes(entry.name)) found.add(crypto.createHash('sha256').update(textOf(path.join(entry.parentPath, entry.name), baseOf(places))).digest('hex'))
  }
  return found
}

/** The modules on these places. `more.fs`: another disk; `more.claudeJson`: what stands in for the Claude CLI; `more.fetcher`, `find`: the net and the list of skills in it. */
export function open(places, { fs: disk = fsp, retry = [], claudeJson = fakeClaude(places), findClaude = () => 'claude', usage = null, now, log = () => {}, antigravity, isRevoked, fetcher, find, listAt } = {}) {
  const store = createStore({ dir: places.data, fs: disk, retry, log, ...(now ? { now } : {}) })
  const claude = createClaude({ store, places, findClaude, claudeJson })
  const scan = () => readLibrary({ places, env: {}, usage })
  const changes = createChanges({ store, places, claude, antigravity: antigravity ?? createAntigravity({ store, places }), scan, isRevoked })
  const editor = createEditor({ store, changes })
  const installer = createInstaller({ store, places, changes, editor, claude, fetcher, scan, isRevoked: isRevoked ?? (() => false), find, ...(listAt ? { listAt } : {}), ...(now ? { now } : {}) })
  return { store, claude, changes, editor, installer, scan, view: async () => (await scan()).view }
}

/** The Claude CLI as far as plugins go: writes enabledPlugins, and says "ok" whatever the name. */
export const fakeClaude = (places, asked = []) => async (_program, args) => {
  asked.push(args.join(' '))
  const file = path.join(places.claude, 'settings.json')
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  settings.enabledPlugins = { ...settings.enabledPlugins, [args[2]]: args[1] === 'enable' }
  write(file, settings)
  return { outcome: 'ok' }
}

const WRITES = ['rename', 'unlink', 'symlink', 'mkdir', 'rmdir', 'rm', 'copyFile', 'writeFile', 'appendFile', 'utimes', 'chmod', 'open']
const pathKey = value => String(value).replace(/([\\/]staging[\\/])[0-9a-f]{12}/, '$1x')

/**
 * A disk that stops at its write number `at` (1 = the first).
 *   mode "before"  the program ends right before that write; nothing works afterwards
 *   mode "after"   … right after it
 *   mode "half"    … with half of the content written
 *   mode "once"    that one write fails, as with a virus scanner that looks at the file
 *   mode "stuck"   that write fails every time it is tried, as with a file an editor holds open
 * `otherDisk(path)`: names the disk a path lies on; moving between two of them fails as it does on a real computer.
 */
export function shakyDisk({ at = Infinity, mode = 'before', otherDisk = null } = {}) {
  const disk = { writes: 0, hit: null, kinds: [], dead: false }
  let stuck = null
  const ended = () => Object.assign(new Error('the program ended here'), { code: 'ENDED' })
  const guard = async (name, args, real, half) => {
    if (disk.dead) throw ended()
    if (!WRITES.includes(name) || (name === 'open' && args[1] === 'r')) return real()
    const key = [name, ...args.slice(0, 2).filter(arg => typeof arg === 'string').map(pathKey)].join('|')
    disk.writes++
    disk.kinds.push(name)
    const now = disk.writes === at
    if (now) disk.hit = key
    if (now && mode === 'stuck') stuck = key
    if ((now && mode === 'once') || (stuck !== null && key === stuck)) throw Object.assign(new Error(`EPERM: ${key}`), { code: 'EPERM' })
    if (otherDisk && name === 'rename' && otherDisk(args[0]) !== otherDisk(args[1])) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
    if (now) {
      disk.dead = true
      if (mode === 'after') await real()
      if (mode === 'half') await half?.()
      throw ended()
    }
    return real()
  }
  const halfOf = content => (Buffer.isBuffer(content) ? content : Buffer.from(String(content))).subarray(0, Buffer.byteLength(content) >> 1)
  disk.fs = new Proxy(fsp, {
    get(target, name) {
      const original = target[name]
      if (typeof original !== 'function') return original
      return (...args) =>
        guard(name, args, async () => {
          const result = await original.apply(target, args)
          if (name !== 'open') return result
          // What is written through the handle can be cut off as well.
          return { sync: async () => {}, writeFile: content => guard('writeFile', [`${args[0]}`], () => result.writeFile(content), () => result.writeFile(halfOf(content))).catch(async error => { await result.close().catch(() => {}); throw error }), close: () => result.close().catch(() => {}) }
        }, async () => {
          if (name === 'writeFile' || name === 'appendFile') await target[name](args[0], halfOf(args[1]))
          if (name === 'copyFile') await target.writeFile(args[1], halfOf(await target.readFile(args[0])))
          if (name === 'rm') await halfRemove(target, args[0])
        })
    },
  })
  return disk
}

/** Removing a folder that was ended in the middle: some of its files are gone. */
async function halfRemove(target, folder) {
  const files = (await target.readdir(folder, { withFileTypes: true, recursive: true }).catch(() => [])).filter(entry => entry.isFile())
  for (const entry of files.slice(0, Math.ceil(files.length / 2))) await target.unlink(path.join(entry.parentPath, entry.name))
}

// Two things may follow a moment after a change, at the latest with the next start: Antigravity's own list, and the end
// of an original that went to another disk while something had it open (out of sight already).
const atOnce = tree => Object.fromEntries(Object.entries(tree).filter(([name]) => name !== '.gemini/config/skills.json' && !name.includes('/.void-moved-')))

/** Void Code's folder on another disk than the user's: a move is then a copy and a removal. */
export const twoDisks = file => (path.resolve(file).includes(`${path.sep}.void${path.sep}`) ? 'D' : 'C')

/**
 * Runs `change(app)` on a world made of `parts` and cuts it off at every single write, in every way shakyDisk() knows.
 * After the next start the user's skills have to be exactly as before or exactly as after, nothing may be lost, and the
 * change has to go through when it is made again. `before(app)` comes first and is not cut off. `app`: more for open().
 */
export async function cutOffAnywhere({ parts, before = () => {}, change, otherDisk = null, app = {} }) {
  const look = async places => {
    const { view, found } = await open(places).scan()
    // A skill that is switched off lies in Void Code's folder, outside the picture: its text, and the version it is said to be.
    const texts = Object.fromEntries([...found].filter(([, entry]) => entry.real).map(([id, entry]) => [id, [fs.readFileSync(path.join(entry.real, 'SKILL.md'), 'utf8'), entry.from?.hash]]))
    return { tree: picture(places, { empty: false }), flags: flags(view), texts }
  }
  const prepare = async () => {
    const places = world(...parts)
    await before(open(places, { ...app, fs: shakyDisk({ otherDisk }).fs }))
    return places
  }
  // Once without trouble: what before and after look like, and how many writes there are.
  const calm = await prepare()
  const was = await look(calm)
  const all = [...contents(calm)]
  const lost = places => {
    const left = contents(places)
    return all.filter(hash => !left.has(hash))
  }
  const disk = shakyDisk({ otherDisk })
  await change(open(calm, { ...app, fs: disk.fs }))
  const is = await look(calm)
  assert.notDeepEqual(is, was)
  assert.deepEqual(lost(calm), [])
  assert.ok(disk.writes > 5, `${disk.writes} writes`)

  const cut = async (at, mode) => {
    const places = await prepare()
    const shaky = shakyDisk({ at, mode, otherDisk })
    await Promise.resolve(change(open(places, { ...app, fs: shaky.fs }))).catch(() => {})
    const where = `${mode} write ${at} (${shaky.hit})`
    // A write that fails leaves the program running: also without a new start nothing may be half done.
    const early = mode === 'once' ? picture(places, { empty: false }) : null
    const next = open(places, { ...app, fs: shakyDisk({ otherDisk }).fs })
    await next.changes.start()
    const now = await look(places)
    const which = JSON.stringify(now) === JSON.stringify(was) ? was : is
    assert.deepEqual(now, which, where)
    if (early) assert.deepEqual(atOnce(early), atOnce(now.tree), where)
    // Everything the user had is still somewhere, whatever happened, and so is every version of a settings file.
    assert.deepEqual(lost(places), [], where)
    const state = JSON.parse(fs.existsSync(path.join(places.data, 'state.json')) ? fs.readFileSync(path.join(places.data, 'state.json'), 'utf8') : '{}')
    assert.ok(!state.pending && !state.syncDue && !state.leftovers && state.setup?.state !== 'running', where)
    if (which === was && mode === 'before') {
      await change(next)
      assert.deepEqual(await look(places), is, `${where}, made again`)
    }
  }
  const points = Array.from({ length: disk.writes }, (_, i) => i + 1)
  // Ended right after one write is the same as ended right before the next one.
  const those = (mode, ...kinds) => points.filter(at => kinds.includes(disk.kinds[at - 1])).map(at => [at, mode])
  const cuts = [...points.map(at => [at, 'before']), [disk.writes, 'after'], ...those('half', 'writeFile', 'appendFile', 'copyFile', 'rm')]
  // What a virus scanner or an editor stands in the way of, for a moment or for good. Takes a while longer on Windows, so
  // there only on the release's machines or when asked for.
  if (process.env.CI || process.env.VOID_TEST_ALL_CUTS || process.platform !== 'win32') cuts.push(...those('once', 'rename', 'unlink', 'symlink', 'copyFile', 'open', 'mkdir'), ...those('stuck', 'rename', 'unlink', 'symlink'))
  await Promise.all(cuts.map(([at, mode]) => cut(at, mode)))
  return `${disk.writes} writes, cut off in ${cuts.length} ways`
}

/** One test for each of `changes` (name -> what cutOffAnywhere takes), each in a process of its own: there are many. */
export async function cutOffEach(url, changes) {
  const one = process.env.VOID_TEST_CUT
  if (one) return void console.log(await cutOffAnywhere(changes[one]))
  await test('cut off anywhere', { concurrency: Math.max(2, os.availableParallelism() >> 1) }, t =>
    Promise.all(
      Object.keys(changes).map(name =>
        t.test(name, async t => {
          const { NODE_TEST_CONTEXT, ...env } = process.env
          const [error, out, err] = await new Promise(resolve => execFile(process.execPath, [fileURLToPath(url)], { env: { ...env, VOID_TEST_CUT: name }, maxBuffer: 1e8 }, (...result) => resolve(result)))
          assert.equal(error, null, err)
          t.diagnostic(out.trim())
        }),
      ),
    ))
}
