// What goes wrong while an earlier Void Code (T3 Code's identity, until 0.1.16-void.8) becomes the new one: the setup is
// killed, cannot fill its folder, finds a file in use; the move of the data is killed at every step. Whatever happens, the
// next start has to end with everything in its new place. NEVER run this on a machine in use; it refuses to run outside
// GitHub Actions.
//   node tools/move-faults-windows.mjs <earlier installer> <our installer> <seed db> <out dir> setup|1/2|2/2
// setup: the faults of the installer. 1/2, 2/2: one half each of the steps of the move (STEPS of move-steps.cjs).
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import { killPoint, movedHomeChecks, notCutOff, oldHomePlaces, seedOldHome } from './lib/old-home.mjs'
import {
  AS_UPDATER, OLD_GUID, OWN, OWN_GUID, T3, appEnv, commandOnPath, connect, desktopShot, extensionHost, hasThread, linkCommand, moveOver, onPath, onlyOnGitHub, places, processesIn,
  readJson, regDelete, regValue, regWrite, report, saveEvidence, setup, shortcut, start, stop, until, userPath, wait, windowsEntries,
} from './lib/windows-app.mjs'

onlyOnGitHub()
const [earlier, ours, seed, out] = process.argv.slice(2, 6).map(p => path.resolve(p))
const mode = process.argv[6] ?? 'setup'
const half = /^([12])\/2$/.exec(mode)?.[1]
if (mode !== 'setup' && !half) throw new Error(`setup, 1/2 or 2/2, not ${mode}`)
const { check, info, step, finish } = report(half ? `The move killed at its steps, part ${mode}` : 'Faults of the setup', out)
const THREAD = 'Release launch check'
const MARK = 'HKCU\\Software\\Void Code'
const T3_LINK = 'HKCU\\Software\\Classes\\t3code'
const old = oldHomePlaces(places.home, T3.home, places.oldExe)
const now = oldHomePlaces(places.home, OWN.home, places.ownExe)
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase()
// Started on the old folders after a failed move, the new app also has helpers running from there.
const stopAll = () => stop(OWN.programs, T3.programs, OWN.home, T3.home)
let port = 9400

/** Starts the app once more and looks whether the seeded thread is in its window. */
async function showsThread(exe) {
  start(exe, ++port)
  try {
    const app = await connect(port, out)
    const found = await until('the thread', () => app.js(hasThread(THREAD)), 60_000).catch(() => false)
    app.close()
    return Boolean(found)
  } catch (error) {
    info(error.message)
    return false
  }
}

/** The earlier Void Code, used once, closed, and filled with what a user has. */
async function earlierVoidCode() {
  step('installing the earlier Void Code and filling it')
  fs.mkdirSync(path.join(T3.home, 'userdata'), { recursive: true })
  fs.copyFileSync(seed, path.join(T3.home, 'userdata', 'statev2.sqlite'))
  fs.writeFileSync(path.join(T3.home, 'userdata', 'client-settings.json'), JSON.stringify({ settings: { language: 'de', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
  setup(earlier)
  if (!fs.existsSync(places.oldExe)) throw new Error(`${path.basename(earlier)} did not install to ${T3.programs}; this test needs a version with the old identity`)
  check('the earlier Void Code works', await showsThread(places.oldExe))
  await wait(12_000)
  await stopAll()
  seedOldHome(old)
  commandOnPath(T3)
}

/** The last lines of the extension host's log, for a message. */
function lastWords() {
  try {
    return ` | its log: ${fs.readFileSync(path.join(OWN.home, 'void', 'host.log'), 'utf8').trim().split('\n').slice(-4).join(' / ')}`
  } catch {
    return ' | it wrote no log'
  }
}

/** Waits until every place is right and the app answers; reports it as one check with all that is still wrong. */
async function arrives(name, ms = 240_000) {
  const wrong = () => movedHomeChecks(old, now).filter(c => !c.ok)
  // First the end, then the looking: an open database or a git in a worktree would get in the way of the move.
  let why = ''
  const up = await until('the end of the move and the app itself', async () => moveOver() && await extensionHost(), ms, 1000).catch(error => { why = error.message; return false })
  if (up) await until('everything in its place', () => wrong().length === 0, 90_000, 3000).catch(() => {})
  const left = wrong().map(c => `${c.name}: ${c.detail}`)
  if (!up) left.unshift(moveOver() ? `the app or its service did not answer: ${why}${lastWords()}` : `the move did not end: ${JSON.stringify(readJson(places.journal))?.slice(0, 300)}`)
  if (readJson(places.moved)?.version !== 1) left.push(`no ${places.moved}`)
  if (fs.existsSync(T3.profile) || !fs.existsSync(path.join(OWN.profile, 'Local State'))) left.push('the profile is not in its new place')
  return check(name, left.length === 0, left.join(' | '))
}

/** Keeps a file open so that it can be read, but not written, renamed or deleted. Returns the way to let go of it. */
async function hold(file) {
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `$f = [IO.File]::Open($env:HELD, 'Open', 'Read', 'Read'); 'held'; Start-Sleep 3600`], { env: { ...process.env, HELD: file }, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  let said = ''
  child.stdout.on('data', data => { said += data })
  await until(`holding ${file}`, () => said.includes('held'), 30_000, 100)
  return async () => {
    child.kill()
    await until('letting go of the file', () => child.exitCode !== null || child.signalCode !== null, 10_000, 100)
  }
}

// ---- the setup ----

async function setupFaults() {
  const oldEntry = () => windowsEntries().length === 1 && windowsEntries()[0].guid === OLD_GUID && windowsEntries()[0].name.startsWith('Void Code')

  step('the setup is killed while it copies its files')
  const child = spawn(ours, AS_UPDATER, { env: appEnv(), cwd: places.home, stdio: 'ignore' })
  await until('the first files in the new folder', () => fs.existsSync(path.join(OWN.programs, 'resources')), 180_000, 50)
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  await wait(3000)
  check('the old version is still installed, whole', fs.existsSync(places.oldExe) && fs.existsSync(path.join(T3.programs, 'resources', 'app.asar')) && oldEntry(), JSON.stringify(windowsEntries()))
  check('its data is where it was', fs.existsSync(old.database) && !fs.existsSync(now.database))

  step('the new folder cannot be filled (half a copy)')
  await stopAll()
  fs.rmSync(OWN.programs, { recursive: true, force: true })
  const blocked = path.join(OWN.programs, 'resources', 'app.asar')
  fs.mkdirSync(path.dirname(blocked), { recursive: true })
  fs.writeFileSync(blocked, 'x')
  let release = await hold(blocked)
  try {
    const result = setup(ours, AS_UPDATER)
    info(`the setup ended with ${result.code} after ${result.seconds} s`)
    check('the setup took its half copy back', !windowsEntries().some(e => e.guid === OWN_GUID) && regValue(`HKCU\\Software\\${OWN_GUID}`, 'InstallLocation') === null && !fs.existsSync(places.ownExe), JSON.stringify(windowsEntries()))
    check('the old version is the only one listed', oldEntry(), JSON.stringify(windowsEntries()))
    check('the Start menu link opens the old version again', same(shortcut(places.startLink)?.target, places.oldExe), JSON.stringify(shortcut(places.startLink)))
    check('the old version started again', await until('the old app', () => processesIn(T3.programs).length > 0, 60_000, 2000).catch(() => false))
    await stopAll()
    check('and works as before', await showsThread(places.oldExe) && !fs.existsSync(now.database))
  } finally {
    await release()
  }
  await stopAll()

  step('the old version runs, a file of its folder is in use, and somebody starts the new setup with /S')
  start(places.oldExe, ++port)
  await until('the old version', extensionHost, 120_000)
  const archive = path.join(T3.programs, 'resources', 'app.asar')
  release = await hold(archive)
  try {
    const result = setup(ours)
    check('the setup installs the new version all the same', fs.existsSync(places.ownExe) && windowsEntries().some(e => e.guid === OWN_GUID), `code ${result.code}, ${result.seconds} s, ${JSON.stringify(windowsEntries())}`)
    check('it left its mark for the app', same(regValue(MARK, 'ReplacedInstall'), T3.programs) || readJson(places.moved)?.version === 1)
    check('the new version starts, because the old one was open', await until('the new app', () => processesIn(OWN.programs).length > 0, 60_000, 2000).catch(() => false))
    await arrives('the data moves although the old folder is still there')
    info(`the old program folder: ${fs.existsSync(T3.programs) ? fs.readdirSync(T3.programs).slice(0, 8).join(', ') : 'gone'}`)
  } finally {
    await release()
  }
  await stopAll()
  // The next update takes the rest along: the setup itself, or the app it starts.
  setup(ours, AS_UPDATER)
  check('the old folder is gone after the next setup', await until('the old folder gone', () => !fs.existsSync(T3.programs), 150_000, 2000).catch(() => false), fs.existsSync(T3.programs) ? fs.readdirSync(T3.programs).join(', ') : '')
  check('one Void Code in Windows', windowsEntries().length === 1 && windowsEntries()[0].guid === OWN_GUID, JSON.stringify(windowsEntries()))
  await until('the app after that setup', extensionHost, 120_000)
  await stopAll()
  check('the thread is there', await showsThread(places.ownExe))
}

// ---- the move, killed ----

/** Everything the move changes, put aside once and brought back before every round. */
const CHANGED = [T3.home, OWN.home, T3.profile, OWN.profile, path.join(places.home, '.claude'), path.join(places.home, '.codex'), path.join(places.home, '.gemini'), path.join(places.home, 'void-test')]
const aside = path.join(places.local, 'void-test-aside')
const cache = path.join(places.local, T3.updater)
let registry
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true })
function putAside() {
  CHANGED.forEach((dir, i) => fs.existsSync(dir) && copy(dir, path.join(aside, String(i))))
  registry = { path: userPath().join(';'), mark: regValue(MARK, 'ReplacedInstall') }
}
async function bringBack() {
  await stopAll()
  for (const dir of [...CHANGED, places.backups, cache]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 })
  CHANGED.forEach((dir, i) => fs.existsSync(path.join(aside, String(i))) && copy(path.join(aside, String(i)), dir))
  regWrite('HKCU\\Environment', 'Path', 'REG_EXPAND_SZ', registry.path)
  regDelete('HKCU\\Environment', 'VOIDCODE_HOME')
  regWrite(MARK, 'ReplacedInstall', 'REG_SZ', registry.mark ?? T3.programs)
  // What is left to tidy up after the move, so those steps have something to do as well.
  regWrite(`${T3_LINK}\\shell\\open\\command`, null, 'REG_SZ', `"${places.oldExe}" "%1"`)
  fs.mkdirSync(path.join(cache, 'pending'), { recursive: true })
  fs.writeFileSync(path.join(cache, 'pending', 'update-info.json'), '{}')
}

/** How a start that was told to die ended: gone, up, or waiting in front of a message. */
async function outcome(ms = 180_000) {
  let seen = '', since = Date.now(), gone = 0
  for (const end = Date.now() + ms; Date.now() < end; await wait(1500)) {
    if (await extensionHost().catch(() => false)) return fs.existsSync(places.moved) ? 'the app came up on the moved data' : 'the app came up on the old data'
    const running = processesIn(OWN.programs).map(p => p.ProcessId).sort().join()
    // A relaunch leaves a short gap between the two processes.
    gone = running ? 0 : gone + 1
    if (gone >= 4) return 'the app died'
    const state = `${running} ${fs.existsSync(places.journal) ? fs.statSync(places.journal).mtimeMs : ''}`
    if (state !== seen) [seen, since] = [state, Date.now()]
    if (Date.now() - since > 45_000) return 'it waits (a message, see the picture)'
  }
  return 'it never came to rest'
}

async function round(name, begin) {
  step(name)
  await bringBack()
  const slug = name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()
  const how = await begin()
  info(how)
  if (/waits|never/.test(how)) desktopShot(path.join(out, `${slug}.png`))
  await stopAll()
  start(places.ownExe, ++port)
  const arrived = await arrives(`${name}: the next start finishes the job`)
  const tidy = await until('the tidying up', () => linkCommand('t3code') === null && onPath(path.join(OWN.home, 'bin')) === 1 && onPath(path.join(T3.home, 'bin')) === 0, 60_000, 2000).catch(() => false)
  check(`${name}: PATH and the old link are right`, tidy, `${linkCommand('t3code')} | ${userPath().join(';')}`)
  await stopAll()
  const shown = check(`${name}: the thread is there`, await showsThread(places.ownExe))
  if (!arrived || !tidy || !shown) saveEvidence(out, `evidence-${slug}`)
  return how
}

async function killedMoves() {
  const steps = (createRequire(import.meta.url)('../void/desktop/move-steps.cjs').STEPS ?? []).map(s => (typeof s === 'string' ? s : s.name ?? s.id))
  if (!steps.length || steps.some(s => typeof s !== 'string')) throw new Error('void/desktop/move-steps.cjs exports no STEPS (names, or objects with a name or an id)')
  const mine = steps.filter((_, i) => i % 2 === Number(half) - 1)
  info(`steps of the move: ${steps.join(', ')}; this part: ${mine.join(', ')}`)

  step('installing the new version without starting it')
  const result = setup(ours)
  check('the new version is installed, the old one gone', fs.existsSync(places.ownExe) && !fs.existsSync(T3.programs), `code ${result.code}, ${result.seconds} s`)
  check('no data has moved yet', fs.existsSync(old.database) && !fs.existsSync(OWN.home))
  putAside()

  const rounds = mine.map(killPoint).map(at => [`killed at "${at}"`, async () => {
    start(places.ownExe, ++port, { VOID_MOVE_TEST_KILL: at })
    const how = await outcome()
    const wrong = notCutOff(places.journal, at)
    check(`killed at "${at}": the move really died there`, how === 'the app died' && !wrong, [how, wrong].filter(Boolean).join('; '))
    return how
  }])
  // And without any help of the mover, the way the task manager does it.
  if (half === '1') rounds.push(['killed from outside', killFromOutside])
  for (const [i, [name, begin]] of rounds.entries()) {
    // Said here, with the evidence so far, instead of the job being cut off by its time limit.
    if (process.uptime() > 26 * 60) {
      check('there was time for every round', false, `not tried: ${rounds.slice(i).map(r => r[0]).join(', ')}; split the steps over more jobs`)
      break
    }
    await round(name, begin)
  }
}

/** Ends the running move once the data folder has its new name and nothing in it is changed yet. */
async function killFromOutside() {
  let late
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (attempt > 1) await bringBack()
    const app = start(places.ownExe, ++port)
    await until('the data on its way', () => !fs.existsSync(T3.home) && fs.existsSync(OWN.home), 60_000, 5)
    // Directly: the rest of the move takes about as long as a taskkill needs to start. Windows ends the steps with
    // the window, they are in its job.
    process.kill(app.pid, 'SIGKILL')
    await stopAll()
    late = notCutOff(places.journal)
    if (!late) break
    info(`attempt ${attempt} came too late: ${late}`)
  }
  check('killed from outside: the move really was in the middle', !late, late)
  return late || 'the app died'
}

try {
  await earlierVoidCode()
  await (half ? killedMoves() : setupFaults())
} catch (error) {
  check('the test ran to its end', false, String(error?.stack ?? error).split('\n').slice(0, 4).join(' '))
} finally {
  saveEvidence(out)
  await stopAll().catch(error => info(error.message))
  await finish()
}
process.exit()
