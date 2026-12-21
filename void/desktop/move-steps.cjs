// Takes an earlier Void Code's data from T3 Code's places (~/.t3, %APPDATA%\t3code-v2) to its own (~/.void,
// %APPDATA%\void-code). Plain Node, started as a child of the small window (move.cjs), also a command line:
//
//   node move-steps.cjs run <folder>/plan.json         goes on wherever the journal stopped
//   node move-steps.cjs rollback <folder>/plan.json    everything back
//   node move-steps.cjs later <LOCALAPPDATA>           what could not be finished then, without a window
//   node move-steps.cjs leftovers <LOCALAPPDATA>       folders that were in use then, before the server starts
//
// It prints one JSON object per line: { type: 'step', step, index, count }, { type: 'log', text }, and at the end
// { type: 'committed' }, { type: 'done' } or { type: 'failed', code, message } + { type: 'rolledback' | 'stuck' }.
// Exit code 0: moved. 3: failed and taken back. 4: failed, and taking back did not go through either. 5: nothing was
// touched, because an app runs on the data ({ type: 'in-use' }) or its server still does (failed, 'busy').
//
// Order and safety: nothing is copied and deleted, folders are renamed. Up to the commit every change is in the
// journal (move-journal.cjs) and can be taken back; each step can run again after it was cut off anywhere. The commit
// is one write of the journal. After it nothing goes back any more: the new version has the data and writes into it.
// Nothing here runs beside an app on the same data (move-running.cjs). When the way back stops in the middle, the place
// where the data lies is made whole again first. `usable` in the pointer says whether an app may be started on it.
//
// For tests: VOID_MOVE_TEST_KILL=<step>:<moment> ends this process right there, VOID_MOVE_TEST_FAIL=<step>:<moment>
// throws there; both once per move, several with commas between. Moments: before and after the step, begun (a change is
// in the journal, not made), mid (made, not ticked off; for the database: inside the open transaction). Steps: STEPS
// below, leftovers, and rollback (begun, mid, home: before the data folder goes back, after: all is back, not yet noted).
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const near = name => require(`./${path.basename(__filename).startsWith('void-') ? 'void-' : ''}${name}.cjs`)
const { createMapper, inverse, isInside, samePath, DATABASES } = near('move-paths')
const {
  Journal, MoveError, backupRoot, copyFile, copyTree, exists, forgetStarted, guard, isBusy, lstat, patiently, readJson, readPointer, removeTree, sleep, takeLock,
  updatePointer, wasStarted, writeAtomic,
} = near('move-journal')
const { rewriteDatabase, checkDatabase, ownerLocked, TRANSCRIPTS } = near('move-db')
const { repairWorktrees, brokenPackages } = near('move-git')
const { releaseData, signData, takeData } = near('move-running')
const after = near('move-after')
const system = near('move-system')

const STEPS = ['wait', 'backup', 'home', 'profile', 'database', 'files', 'git', 'registrations', 'claude', 'commit']
// A home of the user's own keeps its place: only the profile, the launchers and the program's path change.
const CUSTOM_STEPS = ['wait', 'backup', 'profile', 'files', 'registrations', 'commit']
const JOBS = ['home-variable', 'shims', 'path', 'link', 'shortcuts', 'old-program', 'update-cache', 'old-home']
const RETRY_MS = 12 * 60 * 60 * 1000
const KEEP_COPIES_MS = 30 * 24 * 60 * 60 * 1000
// Without these the app is empty: they move or nothing does.
const MANDATORY = ['userdata', 'void']
// In use, these are taken apart: one busy worktree does not hold up the others.
const DEEP = { worktrees: 2, scratch: 1, projects: 1 }
// A standalone T3 Code that shares the folder keeps its own programs and service.
const T3_OWN = ['runtime', 'service.env']
const patience = ms => Number(process.env.VOID_MOVE_TEST_PATIENCE) || ms

const emit = event => {
  try {
    fs.writeSync(1, `${JSON.stringify(event)}\n`)
  } catch {
    // The window is gone. The move goes on: finishing is safer than stopping halfway.
  }
}

function logger(dir) {
  return text => {
    emit({ type: 'log', text })
    try {
      fs.appendFileSync(path.join(dir, 'move.log'), `${new Date().toISOString()} ${text}\n`)
    } catch {}
  }
}

/** The tests' switch, once per move: the second run of the same move goes through. */
function testAt(dir) {
  const acts = {
    KILL: () => {
      process.kill(process.pid, 'SIGKILL')
      // The signal may need a moment; nothing may happen until then.
      sleep(60_000)
    },
    FAIL: (step, moment) => {
      throw new Error(`test failure at ${step}:${moment}`)
    },
  }
  return (step, moment) => {
    for (const [name, act] of Object.entries(acts)) {
      if (!process.env[`VOID_MOVE_TEST_${name}`]?.split(',').includes(`${step}:${moment}`)) continue
      const used = path.join(dir, `test-${name}-${step}-${moment}`)
      if (exists(used)) continue
      fs.writeFileSync(used, '')
      act(step, moment)
    }
  }
}

// ---- the paths that changed ----

/** Everything below the old home, except what stayed there. */
const mapperOf = ({ plan, journal }) =>
  createMapper([
    { from: plan.from, to: plan.to },
    ...(journal.data.leftovers ?? []).map(l => ({ from: l.from, to: l.from })),
    ...(journal.data.kept ?? []).map(p => ({ from: p, to: p })),
  ])

// ---- the steps ----

const adoptProgram = ({ plan, journal }) => {
  plan.oldDir = journal.data.oldDir ?? null
  plan.oldExe = path.join(plan.oldDir ?? path.join(plan.localAppData, 'Programs', 't3code'), system.EXE)
}

/** Waits for the old program to end, then ends what is left of it; anything else in the way is named. */
function wait(ctx) {
  const { plan, journal, log } = ctx
  // Asked here, not in the window: it takes a moment.
  if (!('oldDir' in journal.data)) {
    journal.data.oldDir = system.oldProgram(plan)
    journal.save()
  }
  adoptProgram(ctx)
  const own = path.dirname(plan.newExe)
  const folders = [{ dir: plan.from, except: [own, ...(plan.shared ? T3_OWN.map(n => path.join(plan.from, n)) : [])] }]
  if (plan.oldDir) folders.push({ dir: plan.oldDir, except: [own], only: system.hasT3(plan.oldDir) ? system.EXE : undefined })
  const started = Date.now()
  let stopped = false
  for (;;) {
    const locked = ownerLocked(plan.from)
    const running = system.processesUnder(folders)
    if (!locked && !running?.length) return
    const waited = Date.now() - started
    if (!stopped && waited >= patience(8000)) {
      stopped = true
      // The database's owner is none of these when the old program is not among them (a server started by hand, another
      // T3 Code): ending the others would not help and only cost somebody their work.
      const pointless = locked && !running?.some(p => plan.oldDir && isInside(plan.oldDir, p.exe))
      if (running?.length && !pointless) {
        log(`stopping ${running.map(p => `${path.basename(p.exe)} (${p.pid})`).join(', ')}`)
        system.stop(running)
      }
    } else if (stopped && waited >= patience(8000) * 2.5) {
      // A program that only runs from there does not stop a rename; the database's owner does.
      if (!locked) return
      const owner = readJson(path.join(plan.from, 'userdata', 'server-runtime.json'))
      throw new MoveError('busy', `another program uses ${plan.from}`, { pid: owner?.pid ?? null })
    }
    sleep(250)
  }
}

const size = file => Number(lstat(file)?.size ?? 0)
const free = dir => {
  try {
    const { bavail, bsize } = fs.statfsSync(dir)
    return bavail * bsize
  } catch {
    return Infinity
  }
}

/** The database as it is, with what is not in it yet (-wal), and the small things that cannot be made again. */
function backup({ plan, journal }) {
  const userdata = path.join(plan.from, 'userdata')
  const files = (plan.mode === 'custom' ? [] : DATABASES)
    .flatMap(name => ['', '-wal', '-shm'].map(suffix => name + suffix))
    .filter(name => exists(path.join(userdata, name)))
  const bytes = files.reduce((sum, name) => sum + size(path.join(userdata, name)), 0)
  // Room for the copy, and in the data folder for a second one: that is how it is put back. Both may be one drive.
  const margin = 200 * 1024 * 1024
  const missing = Math.max(bytes + margin - free(plan.dir), bytes + margin - free(userdata), files.length ? bytes * 2 + margin - Math.max(free(plan.dir), free(userdata)) : 0)
  if (missing > 0) throw new MoveError('space', `${missing} bytes too little space`, { bytes: missing })
  const copies = {}
  for (const name of files) {
    const from = path.join(userdata, name)
    const copy = path.join(plan.dir, 'database', name)
    const before = fs.statSync(from)
    copyFile(from, copy)
    const now = fs.statSync(from)
    if (now.size !== before.size || now.mtimeMs !== before.mtimeMs || size(copy) !== before.size) throw new MoveError('busy', `${from} is being written`)
    copies[name] = { copy, mtimeMs: before.mtimeMs }
  }
  const small = ['settings.json', 'desktop-settings.json', 'client-settings.json', 'environment-id', 'secrets', 'clerk'].map(n => `userdata/${n}`)
  for (const name of plan.mode === 'custom' ? small : [...small, 'void']) {
    const from = path.join(plan.from, name)
    if (exists(from)) copyTree(from, path.join(plan.dir, 'data', name))
  }
  const state = path.join(plan.profileFrom, 'Local State')
  if (exists(state)) copyTree(state, path.join(plan.dir, 'profile', 'Local State'))
  journal.data.copies = copies
  journal.save()
}

const busyAs = (what, act) => {
  try {
    return act()
  } catch (error) {
    throw isBusy(error) ? new MoveError('busy', `${what} is in use (${error.code})`) : error
  }
}

/** The whole folder with one rename; if something in it is in use, piece by piece. */
function home({ plan, journal, log }) {
  const { from, to } = plan
  journal.settle()
  if (!journal.find('rename', `${from} -> ${to}`) && !journal.data.pieces) {
    // Without a database (home.cjs looked) it holds nothing of the user's: a command that ran too early made it.
    busyAs(to, () => journal.aside(to, { patience: patience(6000) }))
    try {
      journal.rename(from, to, { patience: patience(6000) })
    } catch (error) {
      if (!isBusy(error)) throw error
      log(`${from} is in use (${error.code}), moving it piece by piece`)
      journal.data.pieces = true
      journal.data.leftovers = []
      journal.save()
    }
  }
  if (plan.shared) {
    journal.data.kept = T3_OWN.map(name => path.join(from, name))
    journal.save()
  }
  if (!journal.data.pieces) {
    for (const name of plan.shared ? T3_OWN : []) {
      if (!exists(path.join(to, name))) continue
      journal.mkdir(from)
      journal.rename(path.join(to, name), path.join(from, name))
    }
    return
  }

  const stays = (source, yes) => {
    // A folder that moves whole takes along what stayed in it before (makeWhole() comes here a second time).
    const others = journal.data.leftovers.filter(l => (yes ? l.from !== source : !isInside(source, l.from)))
    if (yes === (others.length < journal.data.leftovers.length)) return
    if (yes) log(`in use, stays for now: ${source}`)
    journal.data.leftovers = yes ? [...others, { from: source, to: path.join(to, path.relative(from, source)) }] : others
    journal.save()
  }
  const piece = (source, depth, wait) => {
    const target = path.join(to, path.relative(from, source))
    // There already: it was taken apart before this run was cut off.
    if (!exists(target)) {
      try {
        journal.rename(source, target, { patience: wait })
        return stays(source, false)
      } catch (error) {
        if (!isBusy(error)) throw error
        if (MANDATORY.includes(path.relative(from, source))) throw new MoveError('busy', `${source} is in use (${error.code})`)
      }
    }
    if (depth <= 0 || !lstat(source).isDirectory()) return stays(source, true)
    journal.mkdir(target)
    for (const name of fs.readdirSync(source).sort()) piece(path.join(source, name), depth - 1, wait)
  }
  journal.mkdir(to)
  const names = fs.readdirSync(from).filter(name => !(plan.shared && T3_OWN.includes(name)))
  names.sort((a, b) => MANDATORY.includes(b) - MANDATORY.includes(a) || (a < b ? -1 : 1))
  for (const name of names) piece(path.join(from, name), DEEP[name] ?? 0, patience(MANDATORY.includes(name) ? 10_000 : 1500))
}

/** Electron's own folder: the key to the stored sign-ins, what the window remembers, the built-in browser. */
function profile({ plan, journal }) {
  journal.settle()
  if (journal.find('rename', `${plan.profileFrom} -> ${plan.profileTo}`)?.state === 'done' || !exists(plan.profileFrom)) return
  busyAs(plan.profileTo, () => journal.aside(plan.profileTo, { patience: patience(10_000) }))
  busyAs(plan.profileFrom, () => journal.rename(plan.profileFrom, plan.profileTo, { patience: patience(10_000) }))
}

function database(ctx) {
  const { plan, journal, log } = ctx
  const mapper = mapperOf(ctx)
  for (const name of DATABASES) {
    const file = path.join(plan.to, 'userdata', name)
    if (!exists(file)) continue
    let op = journal.find('database', file)
    if (op?.state === 'done') continue
    if (!op) {
      const kept = suffix => journal.data.copies?.[name + suffix]
      if (!kept('')) throw new Error(`no copy of ${file}`)
      op = journal.begin({
        kind: 'database', key: file,
        copies: { '': kept('').copy, '-wal': kept('-wal')?.copy ?? null, '-shm': kept('-shm')?.copy ?? null },
        mtimes: { '': kept('').mtimeMs, '-wal': kept('-wal')?.mtimeMs, '-shm': kept('-shm')?.mtimeMs },
      })
    }
    const started = Date.now()
    const result = rewriteDatabase(file, mapper, {
      beforeCommit({ cwds }) {
        // Kept before the commit: a second run finds nothing left to change and would not know them any more.
        const known = new Set((journal.data.cwds ??= []).map(c => c.from))
        journal.data.cwds.push(...cwds.filter(c => !known.has(c.from)))
        journal.save()
        journal.at('mid')
      },
    })
    if (result.check !== 'ok') {
      // An old fault of the file is not a reason to stay; a new one is.
      const before = checkDatabase(copyForCheck(plan.dir, name))
      if (before === 'ok') throw new Error(`${name} is damaged after the change: ${result.check}`)
      log(`${name} had a fault before: ${before}`)
    }
    log(`${name}: ${JSON.stringify(result.counts)} in ${Date.now() - started} ms`)
    op.state = 'done'
    journal.save()
  }
}

/** Looking at the copy could write beside it: looks at a second one, the copy itself stays as it is. */
function copyForCheck(dir, name) {
  for (const suffix of ['', '-wal']) {
    const from = path.join(dir, 'database', name + suffix)
    if (exists(from)) copyFile(from, path.join(dir, 'check', name + suffix))
  }
  return path.join(dir, 'check', name)
}

/** While worktrees stay in the old folder it counts as one of the app's own, or it would not look after them. */
function withFormerWorktrees(settings, home, leftovers) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return settings
  const folder = path.join(home, 'worktrees')
  const former = settings.previousWorktreesDirectories
  const others = Array.isArray(former) ? former.filter(f => !samePath(f, folder)) : []
  const next = leftovers.some(l => isInside(folder, l.from)) ? [...others, folder] : others
  if (former === undefined && !next.length) return settings
  return { ...settings, previousWorktreesDirectories: next }
}

/** The window's settings name projects by '<computer>:<folder>' as keys, and deep() changes only values. */
function withProjectKeys(value, mapper) {
  const name = 'sidebarProjectGroupingOverrides'
  const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
  if (!isObject(value)) return value
  const next = isObject(value.settings) ? { ...value, settings: withProjectKeys(value.settings, mapper) } : value
  return isObject(next[name]) ? { ...next, [name]: Object.fromEntries(Object.entries(next[name]).map(([k, v]) => [mapper.text(k), v])) } : next
}

/** JSON files with paths of the data folder, and what the app makes anew at its next start. */
function files(ctx) {
  const { plan, journal, log } = ctx
  const mapper = mapperOf(ctx)
  journal.settle()
  if (plan.mode === 'custom') {
    // T3's marker is in them, so the app would leave them alone; its own `void` command comes at the next start.
    for (const file of after.voidShims(path.join(plan.from, 'bin'))) journal.aside(file)
    return
  }
  const inHome = (...p) => path.join(plan.to, ...p)
  const list = dir => (lstat(dir)?.isDirectory() ? fs.readdirSync(dir) : [])
  const rewrite = (file, change = v => v) => {
    if (!lstat(file)?.isFile()) return
    const text = fs.readFileSync(file, 'utf8')
    let value
    try {
      value = JSON.parse(text)
    } catch {
      return log(`${file} is not readable as JSON, left as it is`)
    }
    const next = change(mapper.deep(value))
    if (JSON.stringify(next) === JSON.stringify(value)) return
    journal.write(file, JSON.stringify(next, null, /^[[{]\r?\n([ \t]+)/.exec(text)?.[1]) + (/\n$/.test(text) ? '\n' : ''))
  }
  rewrite(inHome('userdata', 'settings.json'), value => withFormerWorktrees(value, plan.from, journal.data.leftovers ?? []))
  rewrite(inHome('userdata', 'desktop-settings.json'))
  rewrite(inHome('userdata', 'client-settings.json'), value => withProjectKeys(value, mapper))
  for (const name of list(inHome('caches', 'acp-registry', 'package-installs'))) {
    if (name.endsWith('.json')) rewrite(inHome('caches', 'acp-registry', 'package-installs', name))
  }
  // Beside this file `skills` can be a junction into ~/.gemini; only the file itself is opened.
  for (const name of list(inHome('userdata', 'providers', 'antigravity'))) rewrite(inHome('userdata', 'providers', 'antigravity', name, 'config', 'mcp_config.json'))
  for (const name of ['cli-command-path-entry', 'cli-command-path-entry-pending']) {
    const file = inHome('userdata', name)
    if (!exists(file)) continue
    const text = fs.readFileSync(file, 'utf8')
    if (mapper.text(text) !== text) journal.write(file, mapper.text(text))
  }
  const device = ['userdata', 'device']
  for (const target of [
    ['bin'], ['userdata', 'server-runtime.json'], ['userdata', 'shell-environment-cache.json'], [...device, 'bin'],
    ...['daemon.json', 'daemon.lock', 'hub.json'].map(name => [...device, 'agent-device', name]),
  ]) journal.aside(inHome(...target))
}

/** Where repositories and worktrees can be: below the app's own folders and wherever a thread or project works. */
const gitSearch = (home, stayed, cwds) => [
  ...['worktrees', 'projects', 'scratch'].map(name => ({ dir: path.join(home, name), depth: 3 })),
  ...stayed.map(l => ({ dir: l.from, depth: 2 })),
  ...cwds.map(c => ({ dir: c.to, depth: 1 })),
]

function git(ctx) {
  const { plan, journal, log } = ctx
  const mapper = mapperOf(ctx)
  const result = repairWorktrees({
    search: gitSearch(plan.to, journal.data.leftovers ?? [], journal.data.cwds ?? []),
    map: mapper.path,
    unmap: inverse(mapper).path,
    write: (file, text) => journal.write(file, text),
    log,
  })
  log(`git: ${result.worktrees} worktrees, ${result.checked} accepted`)
  // Not mended: thousands of links, and installing again makes them anew. But the log has to say why a build fails there.
  try {
    for (const { dir, links } of brokenPackages(gitSearch(plan.to, [], []), mapper.path)) log(`git: ${links} links in ${dir} still lead to the old folder, install the packages there again`)
  } catch (error) {
    log(`git: ${error.message}`)
  }
}

/** Written by the extensions' side (it also runs at every server start); next to this file in the app. */
function rewriteRegistrations(args) {
  const replacement = process.env.VOID_MOVE_TEST && process.env.VOID_MOVE_TEST_REGISTRATIONS
  const module = replacement
    ? require(replacement)
    : path.basename(__filename).startsWith('void-') ? require('./void-registrations.cjs') : require('../extensions/registrations.cjs')
  return module.rewriteRegistrations(args)
}

const registrationArguments = (plan, extra) => ({
  home: plan.home, from: plan.from, to: plan.to, oldExe: plan.oldExe, newExe: plan.newExe, env: process.env, save: () => {}, log: () => {}, ...extra,
})

/**
 * Claude, Codex and Gemini name the data folder and the program in their own settings. A file of theirs that cannot
 * be read must not keep the user's data in the old place: what was changed goes back and it is tried again later.
 */
function registrations({ plan, journal, log }) {
  try {
    const { changed } = rewriteRegistrations(registrationArguments(plan, { save: file => journal.keep(file, { external: true }), log }))
    if (changed.length) log(`registrations: ${changed.join(', ')}`)
    journal.at('mid')
  } catch (error) {
    if (/^test /.test(error.message)) throw error
    log(`registrations: ${error.stack}`)
    for (const op of journal.ops.filter(o => o.external).reverse()) {
      journal.restore(op)
      journal.drop(op)
    }
    journal.data.registrationsLater = true
    journal.save()
  }
}

/** Claude keeps transcripts and notes per working directory, in a folder named after its path. */
const claudeName = cwd => cwd.replace(/[^a-zA-Z0-9]/g, '-')

/** Claude's folders on this account: the usual one and those the provider settings name. */
function claudeHomes(userHome, dataHome) {
  const homes = [process.env.CLAUDE_CONFIG_DIR || path.join(userHome, '.claude')]
  const walk = value => {
    if (!value || typeof value !== 'object') return
    if (typeof value.homePath === 'string') homes.push(value.homePath)
    if (value.name === 'CLAUDE_CONFIG_DIR' && typeof value.value === 'string') homes.push(value.value)
    Object.values(value).forEach(walk)
  }
  walk(readJson(path.join(dataHome, 'userdata', 'settings.json')))
  const full = homes.map(h => h.trim().replace(/^~(?=$|[\\/])/, () => userHome)).filter(h => path.isAbsolute(h))
  return [...new Set(full)].map(h => path.join(h, 'projects')).filter(p => lstat(p)?.isDirectory())
}

/** Only folders of threads in our database, never onto one that is already there. Best effort. */
function renameClaudeFolders({ userHome, dataHome, cwds, rename, log }) {
  const key = name => (process.platform === 'win32' ? name.toLowerCase() : name)
  const renamed = []
  for (const projects of claudeHomes(userHome, dataHome)) {
    const present = new Map(fs.readdirSync(projects).map(name => [key(name), name]))
    for (const { from, to } of cwds) {
      const [oldName, newName] = [from, to].map(claudeName)
      // Beyond 200 characters Claude cuts the name and adds a number of its own.
      if (oldName.length > 200 || newName.length > 200) continue
      const source = path.join(projects, present.get(key(oldName)) ?? oldName)
      const target = path.join(projects, newName)
      if (present.has(key(oldName))) {
        if (present.has(key(newName))) continue
        try {
          rename(source, target)
        } catch (error) {
          if (!isBusy(error)) throw error
          log(`claude: ${source} is in use`)
          continue
        }
        present.delete(key(oldName))
        present.set(key(newName), newName)
      } else if (!present.has(key(newName))) continue
      renamed.push({ from: source, to: target })
    }
  }
  return renamed
}

function claude({ plan, journal, log }) {
  journal.settle()
  const renamed = renameClaudeFolders({
    userHome: plan.home, dataHome: plan.to, cwds: journal.data.cwds ?? [], log,
    rename: (from, to) => journal.rename(from, to, { patience: patience(1000) }),
  })
  if (!renamed.length) return
  const { counts } = rewriteDatabase(path.join(plan.to, 'userdata', 'statev2.sqlite'), createMapper(renamed), { columns: TRANSCRIPTS, check: false })
  log(`claude: ${renamed.length} folders ${JSON.stringify(counts)}`)
}

const movedFile = home => path.join(home, 'void', 'moved-from-t3.json')

/** The last thing that can be taken back; the commit itself is the state in the journal (run()). */
function commit({ plan, journal }) {
  if (plan.mode === 'custom') return
  const mark = { version: 1, at: new Date().toISOString(), from: plan.from, to: plan.to, leftovers: journal.data.leftovers ?? [], announced: false }
  journal.write(movedFile(plan.to), `${JSON.stringify(mark, null, 2)}\n`)
}

const ACTS = { wait, backup, home, profile, database, files, git, registrations, claude, commit }

// ---- the runs ----

const sameContent = (a, b) => {
  const [x, y] = [a, b].map(v => v.toString('utf8'))
  try {
    return JSON.stringify(JSON.parse(x)) === JSON.stringify(JSON.parse(y))
  } catch {
    return x.trimEnd() === y.trimEnd()
  }
}

function open(planFile) {
  const dir = path.dirname(path.resolve(planFile))
  const plan = { ...readJson(path.join(dir, 'plan.json')), dir }
  if (!plan.from || !plan.to) throw new Error(`no plan in ${dir}`)
  guard(dir, plan.from, plan.to, plan.profileFrom, plan.profileTo, plan.localAppData, plan.home)
  const log = logger(dir)
  const back = createMapper([{ from: plan.to, to: plan.from }])
  const journal = new Journal(dir, {
    at: testAt(dir),
    undoDatabase(file) {
      rewriteDatabase(file, back, {
        check: false,
        beforeCommit({ cwds }) {
          // Kept before the commit, as in database(): the way back can be cut off before undoSince() needs them.
          const known = new Set((journal.data.since ??= []).map(c => c.from))
          journal.data.since.push(...cwds.filter(c => !known.has(c.from)))
          journal.save()
        },
      })
    },
    /** Moved piece by piece: new worktrees and chats lie between the pieces, and the next move would put them aside. */
    putBack(folder) {
      const merge = (from, to) => {
        if (samePath(from, to)) return
        for (const name of fs.readdirSync(from)) {
          const [source, target] = [path.join(from, name), path.join(to, name)]
          guard(source, target)
          if (!exists(target)) {
            fs.mkdirSync(to, { recursive: true })
            patiently(() => fs.renameSync(source, target), 10_000)
          } else if (lstat(source).isDirectory() && lstat(target).isDirectory()) {
            merge(source, target)
            if (!fs.readdirSync(source).length) fs.rmdirSync(source)
          } else log(`${source} stays, ${target} is there already`)
        }
      }
      if (exists(folder)) merge(folder, back.path(folder))
    },
    /** Worktrees and conversations made while an app ran on half-moved data name the new folder and are not in the journal. */
    undoSince() {
      if (plan.mode === 'custom') return
      const since = journal.data.since ?? []
      repairWorktrees({ search: gitSearch(plan.from, [], since), map: back.path, unmap: inverse(back).path, write: writeAtomic, log })
      try {
        const renamed = renameClaudeFolders({
          userHome: plan.home, dataHome: plan.from, cwds: since, log,
          rename(a, b) {
            guard(a, b)
            fs.renameSync(a, b)
          },
        })
        if (renamed.length) rewriteDatabase(path.join(plan.from, 'userdata', 'statev2.sqlite'), createMapper(renamed), { columns: TRANSCRIPTS, check: false })
      } catch (error) {
        log(`claude: ${error.message}`)
      }
    },
    /** Takes our change out of a file somebody else wrote since. False: it says what it did before, put the copy back. */
    undoText(op, before) {
      if (op.external) {
        rewriteRegistrations(registrationArguments(plan, { from: plan.to, to: plan.from, oldExe: plan.newExe, newExe: plan.oldExe, log }))
        return !sameContent(fs.readFileSync(op.key), before)
      }
      const value = readJson(op.key)
      const old = value === null ? back.text(fs.readFileSync(op.key, 'utf8')) : JSON.stringify(withProjectKeys(back.deep(value), back), null, 2)
      writeAtomic(op.key, old, { mode: op.mode })
      return true
    },
  })
  // An app was started on the half-moved data: there is newer work in it now.
  if (wasStarted(dir)) journal.data.started = true
  const ctx = { plan, journal, log }
  adoptProgram(ctx)
  return ctx
}

const setPointer = (plan, patch) => updatePointer(plan.localAppData, patch)

/** Every change back. Throws when something could not be put back; the next start goes on with it. */
function rollback(ctx) {
  ctx.journal.undo(ctx.log)
  ctx.journal.hooks.at('rollback', 'after')
  settleRolledBack(ctx)
}

/** All is back. Also for a run that was cut off right after it: else each start would go into this closed journal again. */
function settleRolledBack({ plan, log }) {
  const pointer = readPointer(plan.localAppData)
  if (pointer?.state === 'running' && samePath(pointer.dir, plan.dir)) {
    setPointer(plan, { state: 'rolledback', failures: (pointer.failures ?? 0) + 1, failedAt: Date.now(), entries: 0, usable: false })
    log('everything is back in its old place')
  }
  // A gigabyte of copies is not kept for that. A virus scanner may still read one; that changes nothing for the data.
  for (const name of ['database', 'check', 'data', 'profile']) {
    try {
      removeTree(path.join(plan.dir, name), 2000)
    } catch (error) {
      log(`the copy ${name} stays: ${error.message}`)
    }
  }
}

const REDO = ['home', 'database', 'files', 'git', 'registrations', 'claude']

/**
 * The way back stopped in the middle: database, settings and git links name the old folder again, while the folder
 * itself could not go back. An app on that finds no thread's folder, so everything is turned to where the data really
 * is once more. New entries in the journal, so the next way back takes these changes back too. Returns whether the
 * data fits together now.
 */
function makeWhole({ plan, journal, log }) {
  const has = home => DATABASES.some(name => exists(path.join(home, 'userdata', name)))
  try {
    if (plan.mode === 'custom') return true
    if (!has(plan.to)) {
      if (!has(plan.from)) return false
      // Only what lies before the data folder in the journal is missing, and what an app made since.
      if (journal.data.started) journal.hooks.undoSince()
      return true
    }
    for (const op of journal.ops.filter(o => o.kind === 'database' && o.state === 'undoing')) {
      // Cut off between its files, it would be a mixture of two times.
      journal.undoDatabase(op, log)
      op.state = 'undone'
    }
    journal.forgetUndone()
    // Folders that stayed behind may come along now; the database then has to name them as well. It changes only what is left.
    for (const op of journal.ops.filter(o => o.kind === 'database')) op.state = 'begun'
    for (const step of REDO) {
      journal.step = step
      ACTS[step]({ plan, journal, log })
      journal.seal()
    }
    log(`the data stays in ${plan.to} for now`)
    return true
  } catch (error) {
    log(`the data does not fit together: ${error.stack}`)
    return false
  }
}

function takeBack(ctx, error) {
  const { plan, log } = ctx
  const code = typeof error.code === 'string' ? error.code : 'other'
  log(`failed: ${error.stack}`)
  emit({ type: 'failed', code, message: error.message, details: error.details })
  try {
    setPointer(plan, { error: { code, message: error.message } })
    rollback(ctx)
    emit({ type: 'rolledback' })
    return 3
  } catch (second) {
    log(`taking it back failed: ${second.stack}`)
    setPointer(plan, { usable: makeWhole(ctx) })
    emit({ type: 'stuck', message: second.message })
    return 4
  }
}

/**
 * The step `wait` looks for programs that use the data, but only once, before the first change. A run that goes on
 * later or goes back has to look again: a server can outlive its app, and turning the paths of its open database
 * leaves it with folders that are not there. True: it does not let go, nothing was touched.
 */
function serverRuns({ plan, journal, log }) {
  if (['committed', 'done'].includes(journal.data.state) || !journal.ops.length) return false
  const homes = [plan.from, plan.to]
  for (const end = Date.now() + patience(20_000); homes.some(ownerLocked); sleep(250)) {
    if (Date.now() < end) continue
    const home = homes.find(ownerLocked) ?? plan.to
    const owner = readJson(path.join(home, 'userdata', 'server-runtime.json'))
    log(`a server still uses ${home}, nothing was changed`)
    emit({ type: 'failed', code: 'busy', message: `another program uses ${home}`, details: { pid: owner?.pid ?? null } })
    return true
  }
  notUsable(plan)
  return false
}

/** From here on it changes: an app may be started on it again only once it is said to fit together. */
function notUsable(plan) {
  if (readPointer(plan.localAppData)?.usable) setPointer(plan, { usable: false })
}

function run(planFile) {
  const ctx = open(planFile)
  const { plan, journal, log } = ctx
  if (journal.data.state === 'rolledback') {
    settleRolledBack(ctx)
    emit({ type: 'rolledback' })
    return 3
  }
  if (serverRuns(ctx)) return 5
  if (journal.data.state === 'rollingback') return takeBack(ctx, new MoveError('interrupted', 'the last attempt was being taken back'))
  if (journal.data.state === 'running') {
    // Nothing was changed yet: the old program may have been used since, so wait and copy again.
    if (!journal.ops.length) {
      journal.data.steps = {}
      journal.data.started = false
      forgetStarted(plan.dir)
    }
    const steps = plan.mode === 'custom' ? CUSTOM_STEPS : STEPS
    try {
      steps.forEach((step, index) => {
        if (journal.data.steps[step]) return
        emit({ type: 'step', step, index, count: steps.length })
        if (!['wait', 'backup'].includes(step)) notUsable(plan)
        journal.step = step
        journal.at('before')
        const started = Date.now()
        ACTS[step](ctx)
        journal.seal()
        log(`${step}: done in ${Date.now() - started} ms`)
        journal.data.steps[step] = new Date().toISOString()
        if (step === 'commit') journal.data.state = 'committed'
        journal.save()
        if (step !== 'commit') journal.at('after')
      })
    } catch (error) {
      return takeBack(ctx, error)
    }
    journal.step = 'commit'
    journal.at('after')
  }
  if (!['committed', 'done'].includes(readPointer(plan.localAppData)?.state)) {
    setPointer(plan, {
      state: 'committed', dir: plan.dir, entries: 0, failures: 0, error: null, usable: false, committedAt: Date.now(),
      leftovers: journal.data.leftovers ?? [], leftoversAt: Date.now() + RETRY_MS, purgeAfter: Date.now() + KEEP_COPIES_MS,
      pending: [...JOBS.filter(job => job !== 'shortcuts' || process.platform === 'win32'), ...(journal.data.registrationsLater ? ['registrations'] : [])],
      // Should this process end before the jobs do, the next start takes them over.
      retryAt: 0,
    })
  }
  emit({ type: 'committed' })
  finishJobs(ctx)
  emit({ type: 'done' })
  return 0
}

/** The work after the commit; `shortcuts` needs Electron and is done by the window or the app (move-shortcuts.cjs). */
function finishJobs({ plan, log }) {
  const mine = readPointer(plan.localAppData).pending.filter(job => job !== 'shortcuts')
  if (!mine.length) return
  emit({ type: 'step', step: 'cleanup', index: 1, count: 1 })
  const left = after.runJobs(mine.filter(job => job !== 'registrations'), { plan, system, log, env: process.env })
  if (mine.includes('registrations')) {
    try {
      rewriteRegistrations(registrationArguments(plan, { log }))
    } catch (error) {
      log(`registrations: ${error.message}`)
      left.push('registrations')
    }
  }
  const pending = [...left, ...readPointer(plan.localAppData).pending.filter(job => job === 'shortcuts')]
  setPointer(plan, { pending, retryAt: left.length ? Date.now() + RETRY_MS : 0, state: pending.length ? 'committed' : 'done' })
  if (left.length) log(`still to do: ${left.join(', ')}`)
}

/** At a later start, beside the running app. */
function later(localAppData) {
  const pointer = readPointer(localAppData)
  if (!pointer || !['committed', 'done'].includes(pointer.state)) return 0
  if (pointer.purgeAfter && Date.now() >= pointer.purgeAfter) {
    after.purge(backupRoot(localAppData))
    updatePointer(localAppData, { purgeAfter: null, dir: null, pending: [], state: 'done' })
  } else if (pointer.dir && exists(path.join(pointer.dir, 'plan.json'))) finishJobs(open(path.join(pointer.dir, 'plan.json')))
  return 0
}

/**
 * Folders that were in use during the move, tried again before the server starts: their threads still name the old
 * place. This holds the server's own lock meanwhile, so no server can open the database during the change.
 */
function leftovers(localAppData) {
  const pointer = readPointer(localAppData)
  if (!pointer?.leftovers?.length || !['committed', 'done'].includes(pointer.state)) return 0
  const { from, to } = pointer
  const dir = pointer.dir && exists(pointer.dir) ? pointer.dir : backupRoot(localAppData)
  const log = logger(dir)
  const at = testAt(dir)
  const owner = takeLock(path.join(to, 'userdata', 'server-owner.sqlite'))
  if (!owner) return 0
  // A T3 Code lives in the old folder by now: only what our own threads name still comes along.
  const foreign = DATABASES.some(name => exists(path.join(from, 'userdata', name)))
  try {
    updatePointer(localAppData, { leftoversAt: Date.now() + RETRY_MS })
    const moved = []
    const stay = []
    for (const item of pointer.leftovers) {
      if (item.renamed || (!exists(item.from) && exists(item.to))) {
        moved.push(item)
        continue
      }
      // Removed by the user meanwhile.
      if (!exists(item.from)) continue
      if (foreign && !(path.relative(from, item.from).split(path.sep)[0] in DEEP)) {
        log(`stays in the old place for good, a T3 Code uses it: ${item.from}`)
        continue
      }
      if (exists(item.to)) {
        // The app made it anew in the new place (a tool it downloaded again), nothing names the old one. A thread's
        // folder is named by its thread and stays.
        if (path.relative(from, item.from).split(path.sep)[0] in DEEP) stay.push(item)
        else log(`stays in the old place for good: ${item.from}`)
        continue
      }
      guard(item.from, item.to)
      try {
        fs.mkdirSync(path.dirname(item.to), { recursive: true })
        fs.renameSync(item.from, item.to)
        moved.push(item)
      } catch (error) {
        if (!isBusy(error)) throw error
        stay.push(item)
      }
    }
    if (moved.length) {
      at('leftovers', 'begun')
      // Known as moved until everything that names them is changed; a run cut off here goes on at the next start.
      updatePointer(localAppData, { leftovers: [...moved.map(m => ({ ...m, renamed: true })), ...stay], leftoversAt: 0 })
      at('leftovers', 'mid')
      const mapper = createMapper(moved)
      const cwds = [...DATABASES.flatMap(name => rewriteDatabase(path.join(to, 'userdata', name), mapper, { check: false }).cwds), ...moved]
      repairWorktrees({
        search: gitSearch(to, [...stay, ...moved.map(m => ({ from: m.to }))], cwds), map: mapper.path, unmap: inverse(mapper).path, write: writeAtomic, log,
      })
      const renamed = renameClaudeFolders({
        userHome: os.homedir(), dataHome: to, cwds, log,
        rename(a, b) {
          guard(a, b)
          fs.renameSync(a, b)
        },
      })
      if (renamed.length) rewriteDatabase(path.join(to, 'userdata', 'statev2.sqlite'), createMapper(renamed), { columns: TRANSCRIPTS, check: false })
      const settings = path.join(to, 'userdata', 'settings.json')
      const value = readJson(settings)
      const next = withFormerWorktrees(value, from, stay)
      if (value && JSON.stringify(next) !== JSON.stringify(value)) writeAtomic(settings, JSON.stringify(next, null, 2))
      const mark = readJson(movedFile(to))
      // Not announced: the clients learn the new paths of these threads as they did for the others.
      if (mark) writeAtomic(movedFile(to), `${JSON.stringify({ ...mark, leftovers: stay, announced: false }, null, 2)}\n`)
      log(`moved later: ${moved.map(m => m.from).join(', ')}`)
      at('leftovers', 'after')
    }
    updatePointer(localAppData, { leftovers: stay, leftoversAt: Date.now() + RETRY_MS })
    // Only the folders these came out of, as far as they are empty now; everything else there can be a T3 Code's.
    for (const { from: source } of moved) {
      for (let dir = path.dirname(source); isInside(from, dir) && (!samePath(dir, from) || !exists(path.join(from, 'userdata'))); dir = path.dirname(dir)) {
        guard(dir)
        try {
          fs.rmdirSync(dir)
        } catch (error) {
          if (error.code !== 'ENOENT') break
        }
      }
    }
  } finally {
    owner.release()
  }
  return 0
}

/** One of these at a time on an account. A second `run` waits for the first and then finds its result. */
function main([command, target]) {
  const move = command === 'run' || command === 'rollback'
  const localAppData = move ? readJson(target ?? '')?.localAppData : target
  if (!localAppData || !(move || command === 'later' || command === 'leftovers')) {
    throw new Error('usage: move-steps.cjs run|rollback <plan.json> | later|leftovers <LOCALAPPDATA>')
  }
  guard(localAppData)
  // Standing in a folder keeps Windows from renaming it.
  process.chdir(path.parse(process.execPath).root)
  const lock = takeLock(path.join(backupRoot(localAppData), 'lock.sqlite'), move ? 10 * 60_000 : 0)
  if (!lock) return move ? 4 : 0
  try {
    if (move) {
      // Never beside an app on the data; it gets this click from the window (move.cjs).
      if (!takeData(localAppData, 2000)) {
        emit({ type: 'in-use' })
        return 5
      }
      signData(localAppData, { kind: 'steps' })
    }
    if (command === 'run') return run(target)
    if (command === 'later') return later(target)
    if (command === 'leftovers') return leftovers(target)
    const ctx = open(target)
    if (ctx.journal.data.state === 'committed') return run(target)
    if (ctx.journal.data.state === 'rolledback') {
      settleRolledBack(ctx)
      emit({ type: 'rolledback' })
      return 3
    }
    if (serverRuns(ctx)) return 5
    return takeBack(ctx, new MoveError('interrupted', 'the move was interrupted too often'))
  } finally {
    releaseData()
    lock.release()
  }
}

module.exports = { STEPS, CUSTOM_STEPS, JOBS, claudeName, main, withFormerWorktrees }

if (require.main === module) {
  // node:sqlite still calls itself experimental; nobody needs that line.
  process.removeAllListeners('warning')
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    emit({ type: 'failed', code: typeof error.code === 'string' ? error.code : 'other', message: error.message })
    process.exitCode = 4
  }
}
