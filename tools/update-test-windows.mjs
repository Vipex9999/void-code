// Plays the real update on a throwaway Windows machine: installs an earlier Void Code, fills it with what a user has,
// points its update source at our build and updates from inside the app. Until 0.1.16-void.8 Void Code lived under T3
// Code's identity, so from such a version this is also the move to its own: new Windows entry, new program folder,
// ~/.t3 to ~/.void. Afterwards it runs the same setup once more the way the updater does, puts the official T3 Code
// next to it, and uninstalls Void Code. NEVER run this on a machine in use; it refuses to run outside GitHub Actions.
//   node tools/update-test-windows.mjs <earlier installer> <dir with our installer + latest.yml> <seed db> <out dir> <version> [<official T3 Code installer>]
import fs from 'node:fs'
import path from 'node:path'
import { movedHomeChecks, oldHomePlaces, seedOldHome } from './lib/old-home.mjs'
import {
  APP_ID, AS_UPDATER, OLD_GUID, OWN, OWN_GUID, T3, barService, commandOnPath, connect, differences, extensionHost, feed, hashTree, hasThread, inNewTerminal, linkCommand, onPath, onlyOnGitHub,
  places, processesIn, quietT3, readJson, regDelete, regValue, report, saveEvidence, setup, shortcut, start, stop, stopT3, stopVoid, until, userPath, wait, windowsEntries,
} from './lib/windows-app.mjs'

onlyOnGitHub()
const [earlier, ours, seed, out] = process.argv.slice(2, 6).map(p => path.resolve(p))
const version = process.argv[6]
const official = process.argv[7] ? path.resolve(process.argv[7]) : null
const log = report(`Update from ${path.basename(earlier)}`, out)
const { check, info, step } = log
const THREAD = 'Release launch check'
const ourSetup = path.join(ours, `Void-Code-${version}-x64.exe`)
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase()
const settingsOf = app => { const d = readJson(path.join(app.home, 'userdata', 'client-settings.json')); return d?.settings ?? d ?? {} }
const environmentOf = app => fs.readFileSync(path.join(app.home, 'userdata', 'environment-id'), 'utf8')
const profileKey = app => readJson(path.join(app.profile, 'Local State'))?.os_crypt?.encrypted_key ?? null
const updates = feed(ours)

try {
  // ---- the earlier version, with data ----
  step('installing the earlier Void Code')
  // Both possible homes get the seed's thread; the wrong one goes as soon as the installed version is known.
  for (const app of [T3, OWN]) {
    fs.mkdirSync(path.join(app.home, 'userdata'), { recursive: true })
    fs.copyFileSync(seed, path.join(app.home, 'userdata', 'statev2.sqlite'))
    fs.writeFileSync(path.join(app.home, 'userdata', 'client-settings.json'), JSON.stringify({ settings: { language: 'de', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
  }
  const first = setup(earlier)
  const from = fs.existsSync(places.oldExe) ? T3 : OWN
  const moves = from === T3
  const exe = path.join(from.programs, 'Void Code.exe')
  fs.rmSync((moves ? OWN : T3).home, { recursive: true, force: true })
  check('the earlier Void Code is installed', fs.existsSync(exe), `${from.programs}, ${first.seconds} s`)
  info(moves ? 'it still has T3 Code\'s identity: this update is the move' : 'it has its own identity already: a plain update')
  // The setup puts an icon on the desktop; this user threw it away.
  fs.rmSync(places.desktopLink, { force: true })

  start(exe, 9401)
  let app = await connect(9401, out)
  await until('the earlier app shows the thread', () => app.js(hasThread(THREAD)))
  const before = await app.js(`window.desktopBridge.getUpdateState().then(s => s.currentVersion)`)
  check('the earlier app runs on the data', Boolean(before), before)
  // Something a user would set, so there is more than defaults to lose: settings, and what only the window remembers.
  await app.js(`(async () => { const s = await window.desktopBridge.getClientSettings(); await window.desktopBridge.setClientSettings({ ...s, wordWrap: false, fontSizeCode: 15, sendShortcut: 'enter' }); return true })()`)
  await app.js(`localStorage.setItem('void-test:kept', 'from before the update')`)
  check('the extensions run before the update', await until('the bar service', barService, 60_000).catch(() => false))
  await app.shot('1-before.png')
  // Chromium writes localStorage down after a few seconds, and the app is ended hard below.
  await wait(12_000)
  app.close()
  await stop(from.programs)

  step('filling it with what a user has')
  const old = oldHomePlaces(places.home, from.home, exe)
  const now = oldHomePlaces(places.home, OWN.home, places.ownExe)
  if (moves) seedOldHome(old)
  const bin = commandOnPath(from)
  const pathBefore = userPath().filter(Boolean)
  const position = pathBefore.findIndex(e => same(e.replace(/[\\/]+$/, ''), bin))
  const settingsBefore = settingsOf(from), environmentBefore = environmentOf(from), keyBefore = profileKey(from)
  check('a Start menu link and no desktop icon before the update', shortcut(places.startLink) && !fs.existsSync(places.desktopLink))

  // ---- the update, from inside the app ----
  const yml = path.join(from.programs, 'resources', 'app-update.yml')
  const original = fs.readFileSync(yml, 'utf8')
  fs.writeFileSync(path.join(out, 'app-update.before.yml'), original)
  check('no publisher name in the earlier app (it would refuse our unsigned setup)', !/publisherName/.test(original))
  fs.writeFileSync(yml, `provider: generic\nurl: http://127.0.0.1:8765\nupdaterCacheDirName: ${from.updater}\n`)

  step('updating from inside the app')
  start(exe, 9402)
  app = await connect(9402, out)
  await until('the app with the update source of this test', () => app.js(hasThread(THREAD)))
  check('the test\'s own mark in localStorage survives a restart', await app.js(`localStorage.getItem('void-test:kept')`) === 'from before the update')
  const state = () => app.js(`window.desktopBridge.getUpdateState().then(s => JSON.stringify(s))`).then(s => JSON.parse(s))
  await app.js(`window.desktopBridge.checkForUpdate().then(() => true)`)
  const offered = await until('an offered update', async () => { const s = await state(); return (s.availableVersion || s.status === 'error') && s })
  check('the new version is offered', offered.availableVersion === version, JSON.stringify(offered).slice(0, 300))
  await app.js(`window.desktopBridge.downloadUpdate().then(() => true)`)
  const loaded = await until('the download', async () => { const s = await state(); return (s.status === 'downloaded' || s.status === 'error') && s }, 240_000)
  check('the download is accepted without a signature', loaded.status === 'downloaded', JSON.stringify(loaded).slice(0, 400))
  await app.shot('2-downloaded.png')
  const archive = () => { const s = fs.statSync(path.join(OWN.programs, 'resources', 'app.asar')); return `${s.size} ${s.mtimeMs}` }
  const archiveBefore = moves ? '' : archive()
  app.js(`window.desktopBridge.installUpdate()`).catch(() => {})
  await until('the new program folder', () => fs.existsSync(places.ownExe) && (moves || archive() !== archiveBefore), 300_000)
  await until('its Windows entry', () => windowsEntries().some(e => e.guid === OWN_GUID && e.name.includes(version)), 120_000)
  check('the new version installed itself', true, OWN.programs)
  await until('the new app starting by itself', () => processesIn(OWN.programs).length > 0, 180_000, 2000)
  check('it started by itself', true)
  app.close()
  // Never ended in the middle: the mark says the data is over, then the app itself has to come up.
  if (moves) {
    step('waiting for the move of the data')
    await until(`the end of the move (${places.moved})`, () => readJson(places.moved)?.version === 1, 420_000, 1000)
  }
  await until('the updated app itself (extension host)', extensionHost, 180_000)

  // ---- what is there now ----
  step('looking at everything')
  if (moves) {
    const mark = readJson(places.moved)
    check('the mark names both folders', same(mark.from, T3.home) && same(mark.to, OWN.home) && mark.leftovers?.length === 0, JSON.stringify(mark))
    info(`journal pointer: ${JSON.stringify(readJson(places.journal))?.slice(0, 400)}`)
    // The app tidies up after the move while it runs, so everything gets a moment before it counts as wrong.
    await until('every place to be right', () => movedHomeChecks(old, now).every(c => c.ok) && !fs.existsSync(T3.programs) && onPath(path.join(OWN.home, 'bin')) === 1, 120_000, 3000).catch(() => {})
    for (const c of movedHomeChecks(old, now)) check(c.name, c.ok, c.detail)
    check('the server told its clients about the new folders', await until('announced', () => readJson(places.moved)?.announced === true, 90_000, 1000).catch(() => false))
    check('the old profile moved', !fs.existsSync(T3.profile) && fs.existsSync(path.join(OWN.profile, 'Local State')), fs.existsSync(T3.profile) ? `${T3.profile} is still there` : '')
    check('the key of the stored sign-ins is the same', keyBefore && profileKey(OWN) === keyBefore)
    check('the old program folder is gone', !fs.existsSync(T3.programs), fs.existsSync(T3.programs) ? fs.readdirSync(T3.programs).join(', ') : '')
    check('its registry key is gone', regValue(`HKCU\\Software\\${OLD_GUID}`, 'InstallLocation') === null)
    const replaced = regValue('HKCU\\Software\\Void Code', 'ReplacedInstall')
    check('the setup left its mark for the app', replaced === null || same(replaced, T3.programs), replaced ?? 'gone again, the app has used it')
    check('no t3 command of ours is left', !['t3.cmd', 'void.cmd'].some(f => fs.existsSync(path.join(T3.home, 'bin', f))) && onPath(path.join(T3.home, 'bin')) === 0)
    const wanted = pathBefore.map((e, i) => (i === position ? path.join(OWN.home, 'bin') : e))
    check('PATH has the new folder where the old one was', JSON.stringify(userPath().filter(Boolean)).toLowerCase() === JSON.stringify(wanted).toLowerCase(), userPath().join(';'))
    check('t3code:// no longer belongs to the old app', linkCommand('t3code') === null, linkCommand('t3code') ?? '')
  }
  const installed = () => {
    const entries = windowsEntries().filter(e => e.name.startsWith('Void Code'))
    check('listed once in Windows, under its own id', entries.length === 1 && entries[0].guid === OWN_GUID && entries[0].name === `Void Code ${version}`, JSON.stringify(windowsEntries()))
    const running = processesIn(OWN.programs, T3.programs).filter(p => /\\Void Code\.exe$/i.test(p.ExecutablePath))
    check('only the new program runs', running.length > 0 && running.every(p => same(p.ExecutablePath, places.ownExe)), [...new Set(running.map(p => p.ExecutablePath))].join(', '))
    const link = shortcut(places.startLink)
    check('the Start menu link opens it', same(link?.target, places.ownExe) && link.appId === APP_ID, JSON.stringify(link))
    check('still no desktop icon', !fs.existsSync(places.desktopLink))
    check('voidcode:// belongs to it', same(linkCommand('voidcode'), `"${places.ownExe}" "%1"`), linkCommand('voidcode') ?? 'not registered')
    const command = inNewTerminal('void --version')
    check('void works in a new terminal', command.code === 0 && command.text.includes(version), `${command.code}: ${command.text}`)
  }
  installed()

  const looks = async (port, name) => {
    start(places.ownExe, port)
    const w = await connect(port, out)
    check(`${name}: the thread is there`, await until('the thread', () => w.js(hasThread(THREAD))).catch(() => false))
    check(`${name}: the version`, await w.js(`window.desktopBridge.getUpdateState().then(s => s.currentVersion)`) === version)
    check(`${name}: wordmark VOID`, await until('the wordmark', () => w.js(`!!document.querySelector('svg[aria-label="Void"]')`), 20_000).catch(() => false))
    check(`${name}: still in German`, await until('German texts', () => w.js(`[...document.querySelectorAll('input')].some(i => i.placeholder === 'Suchen')`), 20_000).catch(() => false))
    check(`${name}: what the window remembered`, await w.js(`localStorage.getItem('void-test:kept')`) === 'from before the update')
    check(`${name}: bar service answers`, await until('the bar', barService, 60_000).catch(() => false))
    check(`${name}: extension host answers`, await until('the extensions', extensionHost, 60_000).catch(() => false))
    check(`${name}: same machine identity (phone link)`, environmentOf(OWN) === environmentBefore)
    const settings = settingsOf(OWN)
    const lost = Object.keys(settingsBefore).filter(k => JSON.stringify(settings[k]) !== JSON.stringify(settingsBefore[k]))
    check(`${name}: no setting changed`, Object.keys(settingsBefore).length > 2 && lost.length === 0, `${Object.keys(settingsBefore).length} compared ${lost.join(', ')}`)
    return w
  }
  await stopVoid()
  app = await looks(9403, 'after the update')
  const source = fs.readFileSync(path.join(OWN.programs, 'resources', 'app-update.yml'), 'utf8')
  check('updates come from our repository, through its own cache folder', /owner: Vipex9999/.test(source) && /repo: void-code/.test(source) && /updaterCacheDirName: void-code-updater/.test(source) && !/publisherName/.test(source), source.replace(/\r?\n/g, ' | '))
  await wait(4000)
  await app.shot('3-after.png')
  app.close()

  // ---- the next update: the same setup once more, as the updater starts it, over the running app ----
  step('running the setup over itself, as the updater does')
  const movedBefore = fs.existsSync(places.moved) ? fs.readFileSync(places.moved, 'utf8') : ''
  // Only the moves: beside them every start may leave its lock and its notes.
  const moveFolders = () => (fs.existsSync(places.backups) ? fs.readdirSync(places.backups).filter(name => /^t3-move-\d/.test(name)).sort().join() : '')
  const backupsBefore = moveFolders()
  const again = setup(ourSetup, AS_UPDATER)
  await until('the app starting again', () => processesIn(OWN.programs).length > 0, 120_000, 2000)
  await until('the app after the second setup (extension host)', extensionHost, 180_000)
  check('the setup runs over itself', again.code === 0, `code ${again.code}, ${again.seconds} s`)
  check('nothing moves twice', (fs.existsSync(places.moved) ? fs.readFileSync(places.moved, 'utf8') : '') === movedBefore && moveFolders() === backupsBefore && !fs.existsSync(T3.home))
  installed()
  await stopVoid()
  app = await looks(9404, 'after the second setup')
  app.close()
  await stopVoid()

  // ---- the official T3 Code next to it ----
  if (official) {
    step('installing the official T3 Code next to it')
    const files = hashTree(OWN.home), profile = hashTree(OWN.profile), entries = userPath()
    const installedT3 = setup(official)
    const t3Exe = fs.existsSync(T3.programs) && fs.readdirSync(T3.programs).find(f => /^T3 Code.*\.exe$/.test(f))
    check('the official T3 Code installs next to it', Boolean(t3Exe) && fs.existsSync(places.ownExe), `code ${installedT3.code}, ${t3Exe}`)
    start(path.join(T3.programs, t3Exe), 9405, quietT3)
    const t3 = await connect(9405, out)
    await until('T3 Code\'s own data', () => fs.existsSync(path.join(T3.home, 'userdata', 'statev2.sqlite')), 120_000)
    await wait(8000)
    await t3.shot('4-t3.png')
    check('T3 Code left Void Code\'s data alone', differences(files, hashTree(OWN.home)).length === 0, differences(files, hashTree(OWN.home)).slice(0, 10).join(', '))
    check('and its profile', differences(profile, hashTree(OWN.profile)).length === 0, differences(profile, hashTree(OWN.profile)).slice(0, 10).join(', '))
    check('and its PATH entry', entries.every(e => userPath().includes(e)), userPath().join(';'))
    app = await looks(9406, 'next to T3 Code')
    check('both run at the same time', processesIn(T3.programs).length > 0 && processesIn(OWN.programs).length > 0 && await t3.js('document.readyState') === 'complete')
    check('T3 Code shows none of Void Code\'s threads', await t3.js(`!${hasThread(THREAD)}`) === true)
    check('two machine identities', environmentOf(T3) !== environmentOf(OWN))
    check('T3 Code has t3code://, Void Code has voidcode://', linkCommand('t3code')?.includes('T3 Code') && linkCommand('voidcode')?.includes(places.ownExe), `${linkCommand('t3code')} | ${linkCommand('voidcode')}`)
    check('two entries in Windows', windowsEntries().length === 2, JSON.stringify(windowsEntries()))
    await app.shot('5-next-to-t3.png')
    t3.close()
    app.close()
    await stopT3()
    await stopVoid()
  }

  // ---- and away with it: a real uninstall takes what the setup and the app put into Windows, never the data ----
  step('uninstalling Void Code')
  const kept = hashTree(OWN.home), entriesBefore = windowsEntries()
  setup(path.join(OWN.programs, 'Uninstall Void Code.exe'), ['/currentuser', '/S'])
  // It copies itself to a temp folder and goes on there.
  const goneNow = await until('the uninstall', () => !fs.existsSync(places.ownExe) && !windowsEntries().some(e => e.guid === OWN_GUID), 120_000, 2000).catch(() => false)
  check('Void Code is uninstalled', goneNow, JSON.stringify(windowsEntries()))
  await wait(3000)
  check('its link, its PATH entry and its Start menu link are gone', linkCommand('voidcode') === null && onPath(path.join(OWN.home, 'bin')) === 0 && !fs.existsSync(places.startLink), `${linkCommand('voidcode')} | ${userPath().join(';')}`)
  check('the user\'s data stays', differences(kept, hashTree(OWN.home)).length === 0 && fs.existsSync(path.join(OWN.profile, 'Local State')))
  if (official) check('T3 Code stays', windowsEntries().length === entriesBefore.length - 1 && windowsEntries()[0]?.guid === OLD_GUID && linkCommand('t3code') !== null)
  regDelete('HKCU\\Environment', 'VOIDCODE_HOME')
} catch (error) {
  check('the test ran to its end', false, String(error?.stack ?? error).split('\n').slice(0, 4).join(' '))
} finally {
  updates.close()
  fs.writeFileSync(path.join(out, 'requests.txt'), updates.requests.join('\n'))
  saveEvidence(out)
  await stop(OWN.programs, T3.programs).catch(error => info(error.message))
  await log.finish()
}
process.exit()
