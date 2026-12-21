// What is left once the data is safely in its new place: PATH, old launchers, the old link, the old program. None of
// it can harm the data any more, so nothing here is taken back; what fails is tried again at a later start.
const fs = require('node:fs')
const path = require('node:path')

const near = name => require(`./${path.basename(__filename).startsWith('void-') ? 'void-' : ''}${name}.cjs`)
const { isInside, samePath, DATABASES } = near('move-paths')
const { exists, guard, isBusy, removeFile, removeTree, writeAtomic } = near('move-journal')

const read = file => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

// ---- the command in ~/.t3/bin ----

/**
 * A launcher an earlier Void Code wrote. T3 Code writes the same marker, so the program it starts decides. In a .cmd
 * file % is doubled.
 */
function isVoidShim(text) {
  if (!text || !/^(rem|#) Written by T3 Code: runs the desktop app's bundled t3 CLI\.\s*$/m.test(text.split(/\r?\n/).slice(0, 3).join('\n'))) return false
  const target = /^if exist "([^"]+)" goto run\s*$/m.exec(text)?.[1] ?? /^app='([^']+)'/m.exec(text)?.[1]
  return Boolean(target) && /^void[ -]code(\.exe|\.AppImage)?$/i.test(target.replaceAll('%%', '%').split(/[\\/]/).at(-1))
}

const SHIM = /^(t3|void)(\.cmd)?(\.\d+\.\d+\.tmp)?$/i
const voidShims = dir => {
  try {
    return fs.readdirSync(dir).filter(name => SHIM.test(name)).map(name => path.join(dir, name)).filter(file => fs.lstatSync(file).isFile() && isVoidShim(read(file)))
  } catch {
    return []
  }
}

/**
 * PATH with the old folder's entry replaced where it stands. Kept: order, empty entries, %VARIABLES%. A second entry
 * for the same folder goes. With keepOld (another program's `t3` is still in there) the new one comes right after it.
 * `expand` turns %NAME% into its value for the comparison only.
 */
function movePathEntry(value, from, to, { keepOld = false, expand = v => v } = {}) {
  const is = (entry, dir) => entry.trim() !== '' && samePath(expand(entry.trim().replace(/^"(.*)"$/, '$1')), dir)
  const entries = value.split(';')
  if (!entries.some(e => is(e, from))) return value
  let placed = entries.some(e => is(e, to))
  const next = []
  for (const entry of entries) {
    if (!is(entry, from)) {
      next.push(entry)
      continue
    }
    if (keepOld) next.push(entry)
    if (placed) continue
    placed = true
    // %USERPROFILE%\.t3\bin stays written with its variable.
    const tail = path.win32.join(path.win32.basename(path.win32.dirname(from)), path.win32.basename(from))
    const newTail = path.win32.join(path.win32.basename(path.win32.dirname(to)), path.win32.basename(to))
    const plain = entry.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '')
    const spelled = plain.includes('%') && samePath(path.win32.dirname(path.win32.dirname(from)), path.win32.dirname(path.win32.dirname(to))) && plain.toLowerCase().endsWith(tail.toLowerCase())
    next.push(spelled ? plain.slice(0, -tail.length) + newTail : to)
  }
  return next.join(';')
}

const expandWith = env => value => value.replace(/%([^%]+)%/g, (all, name) => Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? all)

// ---- the jobs ----

/** Folders that emptied out, from the inside; anything with a file in it stays. */
function removeEmpty(dir, depth) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  if (depth > 0) for (const e of entries) if (e.isDirectory()) removeEmpty(path.join(dir, e.name), depth - 1)
  guard(dir)
  try {
    fs.rmdirSync(dir)
  } catch {}
}

function removeOldProgram({ plan, system, log }) {
  const { EXE, OLD_GUID, UNINSTALL } = system
  const dir = plan.oldDir
  if (!dir || isInside(dir, plan.newExe) || path.dirname(dir) === dir) return true
  const exe = path.join(dir, EXE)
  const uninstaller = path.join(dir, 'Uninstall Void Code.exe')
  const key = `${UNINSTALL}\\${OLD_GUID}`
  const listed = () => /^Void Code\b/i.test(system.readValue(key, 'DisplayName')?.data ?? '')
  const forget = () => {
    if (listed()) {
      system.deleteKey(key)
      system.deleteKey(`Software\\${OLD_GUID}`)
    }
  }
  if (!exists(exe) && !exists(uninstaller)) {
    // The installer did it, or the user. An entry without a program behind it would stay in Windows' list for good.
    const gone = !exists(path.join(dir, 'resources', 'app.asar'))
    if (gone) forget()
    // Only retired by an earlier try (see below): a gigabyte is still there, so go on with it.
    if (gone || !exists(`${exe}.replaced`)) return true
  }
  guard(dir)
  // Without PowerShell the uninstaller closes every "Void Code.exe" by name, this one included: only make sure
  // nobody starts the old program again.
  const retire = why => {
    log(`old program stays for now: ${why}`)
    try {
      if (exists(exe)) fs.renameSync(exe, `${exe}.replaced`)
    } catch {}
    return false
  }
  if (!system.powershellWorks()) return retire('PowerShell is not available')
  if (system.hasT3(dir)) return retire('a T3 Code shares its folder')
  if (exists(uninstaller) && listed()) {
    // Without its Windows entry it would take the default folder instead of this one, which may be a real T3 Code's.
    system.runUninstaller(uninstaller, dir)
    if (!exists(exe) && !exists(uninstaller)) {
      forget()
      return true
    }
    return retire('the uninstaller could not remove it')
  }
  system.stop(system.processesUnder([{ dir }]) ?? [])
  try {
    removeTree(dir, 3000)
  } catch (error) {
    return retire(error.message)
  }
  forget()
  return true
}

/** name -> job(context), true when it is done for good. context: { plan, system, log, env }. */
const JOBS = {
  /** A home of the user's own stays where it is; the variable that names it gets our name. */
  'home-variable': ({ plan, system }) => plan.mode !== 'custom' || system.setUserVariable('VOIDCODE_HOME', plan.from, 'REG_SZ'),

  shims({ plan, log }) {
    const bin = path.join(plan.from, 'bin')
    for (const file of voidShims(bin)) {
      log(`removed ${file}`)
      removeFile(file)
    }
    removeEmpty(bin, 0)
    return true
  },

  path({ plan, system, log, env }) {
    if (plan.mode === 'custom') return true
    const userdata = path.join(plan.to, 'userdata')
    // The app notes when the entry is its own. Without the note the user took it out or made it himself.
    if (!exists(path.join(userdata, 'cli-command-path-entry')) && !exists(path.join(userdata, 'cli-command-path-entry-pending'))) return true
    const current = system.readValue('Environment', 'Path')
    if (!current || !/^REG_(EXPAND_)?SZ$/.test(current.type)) return true
    const from = path.join(plan.from, 'bin')
    const keepOld = exists(from) && fs.readdirSync(from).some(name => /^t3(\.cmd|\.exe)?$/i.test(name))
    const next = movePathEntry(current.data, from, path.join(plan.to, 'bin'), { keepOld, expand: expandWith(env) })
    if (next === current.data) return true
    writeAtomic(path.join(plan.dir, 'user-path-before.txt'), `${current.type}\n${current.data}\n`)
    if (!system.setUserVariable('Path', next, current.type)) return false
    log('PATH now names the new folder')
    return true
  },

  /** t3code:// back to nobody, unless it is a real T3 Code's. */
  link({ plan, system }) {
    const command = system.readValue('Software\\Classes\\t3code\\shell\\open\\command', '')?.data ?? ''
    const exe = /^"([^"]+)"/.exec(command)?.[1]
    if (!exe || !plan.oldExe || !samePath(exe, plan.oldExe)) return true
    return system.deleteKey('Software\\Classes\\t3code')
  },

  'old-program': removeOldProgram,

  /** The old update folder holds the last setup (this very one may still run from there). */
  'update-cache'({ plan, system }) {
    const dir = path.join(plan.localAppData, 't3code-updater')
    if (!exists(dir) || system.t3Installed() || (plan.oldDir && system.hasT3(plan.oldDir))) return true
    try {
      removeTree(dir, 1000)
      return true
    } catch (error) {
      if (isBusy(error)) return false
      throw error
    }
  },

  /** What a folder-by-folder move left empty in the old place. */
  'old-home'({ plan }) {
    // With a database in it the folder is a T3 Code's by now; its empty folders are its own.
    if (plan.mode === 'custom' || !exists(plan.from) || DATABASES.some(name => exists(path.join(plan.from, 'userdata', name)))) return true
    for (const name of ['worktrees', 'scratch', 'projects', 'bin']) removeEmpty(path.join(plan.from, name), 1)
    removeEmpty(plan.from, 0)
    return true
  },
}

/** Runs what is pending; returns what still is. A job that throws counts as not done. */
function runJobs(names, context) {
  return names.filter(name => {
    const job = JOBS[name]
    if (!job) return false
    try {
      return !job(context)
    } catch (error) {
      context.log(`${name}: ${error.message}`)
      return true
    }
  })
}

/** Removes the copies of moves long done (they hold sign-ins as plain files), never following a link. */
function purge(root, keep = []) {
  for (const entry of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    if (!/^t3-move-\d|^window$/.test(entry) || keep.includes(entry)) continue
    const dir = path.join(root, entry)
    // Something put aside on another drive lies beside its old place and goes with the copies.
    try {
      for (const op of JSON.parse(read(path.join(dir, 'journal.json')) ?? '{}').ops ?? []) {
        if (op.aside && op.state === 'done' && /\.before-void-\d+$/.test(op.to)) removeTree(op.to, 1000)
      }
    } catch {}
    removeTree(dir, 1000)
  }
}

module.exports = { JOBS, isVoidShim, movePathEntry, purge, removeEmpty, runJobs, voidShims }
