// What only a real Windows shows, on the installed app: the versions it runs on, links to files with spaces, "Copy
// file" in Windows' clipboard, a checkpoint in a folder with a file called NUL, the terminal (paste, helpers), the
// notification area, and an update while the window hides there. NEVER run this on a machine in use; it refuses to run
// outside GitHub Actions.
//   node tools/native-windows.mjs <our installer> <seed db> <out dir>
// Nobody is signed in to an agent there, so tools/lib/fake-agent.mjs answers in the place of one ("fx").
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { ask } from './lib/ask.mjs'
import { ANSWER_FILE, answerText, writeCommand } from './lib/fake-agent.mjs'
import * as page from './lib/native-page.mjs'
import {
  PASTE, PASTE_READER, POWERSHELLS_ALLOWED, THREAD, belongsTo, checkpointsWith, clipboardProblems, leftByTerminal, linkProblems, mainWindow,
  makeProject, nulFile, pasteProblems, powershellsStarted, prepareDatabase, versionProblems,
} from './lib/native-probes.mjs'
import { AREAS, openTab } from './lib/settings-menu.mjs'
import { OPEN_FOLDS } from './lib/settings-rows.mjs'
import {
  AS_UPDATER, OWN, appEnv, barService, connect, desktopShot, extensionHost, hasThread, onlyOnGitHub, places, processesIn, readJson, report,
  saveEvidence, setup, start, stop, stopVoid, until, wait,
} from './lib/windows-app.mjs'
import { bringToFront, clickTray, clipboardFiles, closeWindow, pickFromMenu, setClipboardText, trayIcon, watchPrograms, windowsOf } from './lib/windows-desk.mjs'

onlyOnGitHub()
const [ours, seed, out] = process.argv.slice(2, 5).map(p => path.resolve(p))
const { check, info, step, finish } = report('What only a real Windows shows', out)
const LANG = 'de'
const userdata = path.join(OWN.home, 'userdata')
const notice = path.join(userdata, 'tray-notice-shown')
// The runner's own name for its temporary folder is a short one (RUNNER~1).
const work = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'void-native-'))
const watch = readJson(path.join(import.meta.dirname, '..', 'void', 'backports', 'backports.json')).watch
const list = problems => problems.join(' | ')
const settings = () => { const d = readJson(path.join(userdata, 'client-settings.json')); return d?.settings ?? d ?? {} }

let port = 9500, pid = 0, app = null
/** The app with its window, "New in Void Code" closed and its services up. */
async function open() {
  pid = start(places.ownExe, ++port).pid
  app = await connect(port, out)
  await until('the seeded thread', () => app.js(hasThread(THREAD)))
  await until('the extension host', extensionHost, 120_000)
  const news = (await ask('http://127.0.0.1:24860/v1/whats-new')).body?.entries?.length
  if (news) await until('closing "New in Void Code"', () => app.js(page.CLOSE_NEWS), 45_000).catch(error => info(error.message))
}
/** One part of this test: what goes wrong in it fails it and leaves the others their turn. */
async function part(name, fn) {
  step(name)
  try {
    await fn()
  } catch (error) {
    check(`${name}: ran to its end`, false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' '))
    desktopShot(path.join(out, `failed-${name.replace(/\W+/g, '-')}.png`))
    await app?.shot(`failed-${name.replace(/\W+/g, '-')}-window.png`).catch(() => {})
  }
}
const window_ = () => mainWindow(windowsOf(pid))
const visible = () => Boolean(window_()?.visible)
const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
const front = () => bringToFront(pid, window_().handle)
const ended = () => until('every program of the app to end', () => !processesIn(OWN.programs, OWN.home).length, 60_000, 1000)
const key = async (name, code, vk, modifiers = 0, commands = []) => {
  await app.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code, windowsVirtualKeyCode: vk, modifiers, commands })
  await app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, modifiers })
}
const enter = () => key('Enter', 'Enter', 13)

/** The switch in Settings, wherever its page is; the page it was found on. */
async function findTraySwitch() {
  await app.js(`location.hash = '#/settings/general'`)
  const tabs = AREAS.flatMap(area => area.tabs.map(tab => tab.path))
  for (const tab of ['/settings/general', ...tabs.filter(t => t !== '/settings/general')]) {
    await openTab(app.js, tab, { ms: 8000 })
    await app.js(OPEN_FOLDS)
    if (await until('the switch', () => app.js(page.shown(page.TRAY_SWITCH)), tab === '/settings/general' ? 10_000 : 1500).catch(() => false)) return tab
  }
  throw new Error('no page of Settings has the switch "Im Infobereich weiterlaufen"')
}
async function setTray(on) {
  const where = await findTraySwitch()
  if (await app.js(page.SWITCH_ON) !== on) await app.js(page.click(page.TRAY_SWITCH))
  await until(`the switch ${on ? 'on' : 'off'}, also in the file`, async () => await app.js(page.SWITCH_ON) === on && Boolean(settings().keepRunningInTray) === on, 15_000)
  return where
}
/** A click on the cross: the window goes, and the app must have said by then what becomes of it. */
async function cross() {
  closeWindow(window_().handle)
  await until('the window to go', () => !alive() || !visible(), 20_000)
}

try {
  // ---- the installed app with a project of its own ----
  step('installing Void Code')
  const project = makeProject(path.join(work, 'Void Proben Übung', 'Mein Projekt'))
  const done = setup(ours)
  check('Void Code is installed', fs.existsSync(places.ownExe), `code ${done.code}, ${done.seconds} s`)
  fs.mkdirSync(userdata, { recursive: true })
  fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
  prepareDatabase(path.join(userdata, 'statev2.sqlite'), { ...project, model: { instanceId: 'fx', model: 'default' } })
  fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: LANG, onboardingCompletedAt: '2026-11-01T00:00:00.000Z', confirmTerminalClose: false } }))
  fs.writeFileSync(path.join(userdata, 'settings.json'), JSON.stringify({ providerInstances: { fx: { driver: 'fx', enabled: true, config: { enabled: true, binaryPath: writeCommand(path.join(work, 'agent')) } } } }))
  await open()
  await app.shot('1-start.png')

  await part('versions', async () => {
    // The program says it itself: as Node it answers with the versions it was built from, and its window names its Chromium.
    const said = spawnSync(places.ownExe, ['-p', 'JSON.stringify(process.versions)'], { encoding: 'utf8', env: appEnv({ ELECTRON_RUN_AS_NODE: '1' }), timeout: 60_000, windowsHide: true })
    const versions = JSON.parse(said.stdout.trim() || '{}')
    check(`the installed app is Electron ${watch.electron}`, versionProblems(versions, { electron: watch.electron }).length === 0, list(versionProblems(versions, { electron: watch.electron })) || `Node ${versions.node}, Chromium ${versions.chrome}`)
    const browser = (await ask(`http://127.0.0.1:${port}/json/version`, {}, 10_000)).body?.Browser ?? ''
    check('and the running window is that one', Boolean(versions.chrome) && browser.endsWith(`/${versions.chrome}`), browser)
  })

  await part('links to files', async () => {
    await app.js(page.openThread(THREAD))
    await until('the links of the thread', () => app.js(`${page.FILE_LINKS}.length > 0`), 30_000)
    const problems = linkProblems(await app.js(page.FILE_LINKS), project.linked)
    check('a path with spaces and umlauts is a link, however the agent writes it', problems.length === 0, list(problems))
  })

  await part('Copy file', async () => {
    const link = page.fileLink(path.basename(project.linked))
    setClipboardText('nothing yet')
    front()
    const at = await until('the link in view', () => app.js(page.middleOf(link)), 15_000)
    const known = windowsOf(pid).filter(w => w.visible).map(w => w.handle)
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', { type, ...at, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 })
    const menu = pickFromMenu(pid, known, page.COPY_FILE[LANG])
    info(`the menu: ${JSON.stringify(menu)}`)
    // Its window alone says that it opened: without this, an app whose menu is gone would only get the warning below.
    check('a right click on the link of a file opens a menu', menu.open)
    if (menu.items.length) check('the menu of a file has "Datei kopieren"', menu.clicked === page.COPY_FILE[LANG], menu.items.join(', '))
    else {
      // Windows did not tell what stands in the menu. What the entry does is asked for directly then.
      console.log('::warning::The menu of the file could not be read, so "Datei kopieren" was not clicked but called.')
      const input = { path: project.linked, url: 'http://127.0.0.1:9/none', name: path.basename(project.linked) }
      info(`copyFile: ${await app.js(`window.desktopBridge.copyFile({ ...${JSON.stringify(input)}, environmentId: decodeURIComponent(location.hash.split('/')[1] ?? '') }).catch(e => String(e))`)}`)
    }
    const files = await until('a file on the clipboard', () => { const f = clipboardFiles(); return f.length ? f : null }, 15_000, 1000).catch(() => [])
    const problems = clipboardProblems(files, project.linked)
    check('"Datei kopieren" puts the file itself on Windows\' clipboard', problems.length === 0 && fs.existsSync(files[0]), list(problems) || files[0])
  })

  await part('checkpoint next to a file called NUL', async () => {
    check('the file NUL is there', fs.existsSync(nulFile(project.folder)))
    await app.js(`location.hash = '#/'`)
    await until('the start screen', () => app.js(`location.hash.startsWith('#/draft/') && ${page.shown(page.COMPOSER)}`), 30_000)
    info(`a new thread starts with: ${await app.js(page.MODEL_LABEL)}`)
    await app.js(page.focus(page.COMPOSER))
    const words = 'Bitte schreib eine Datei'
    await app.cdp('Input.insertText', { text: words })
    // The agent may still be checked for a moment; a message sent before that has to be sent again.
    for (let i = 0; i < 3 && await app.js(`location.hash.startsWith('#/draft/')`); i++) {
      await app.js(page.focus(page.COMPOSER))
      await enter()
      await until('the message to go out', () => app.js(`!location.hash.startsWith('#/draft/')`), 20_000).catch(error => info(error.message))
    }
    const written = await until('the agent\'s answer', () => fs.existsSync(path.join(project.folder, ANSWER_FILE)), 90_000).catch(() => false)
    check('a message in a new thread reaches the agent', written && fs.readFileSync(path.join(project.folder, ANSWER_FILE), 'utf8') === answerText(words))
    let seen = { refs: [], holding: [] }
    await until('a checkpoint with the answer', () => { seen = checkpointsWith(project.folder, ANSWER_FILE, answerText(words).trim()); return seen.holding.length }, 60_000, 1000).catch(() => {})
    check('and its change is in a checkpoint', seen.holding.length > 0, `${seen.refs.length} checkpoints, ${seen.holding.length} with the change`)
    await app.shot('2-checkpoint.png')
  })

  await part('terminal', async () => {
    const programs = await watchPrograms()
    let seen = [], opened = 0, from = 0, to = 0, settled = 0, shell = 0
    try {
      await app.js(page.openThread(THREAD))
      await wait(1500)
      opened = Date.now()
      if (!await app.js(page.shown(page.TERMINAL))) await app.js(page.click(page.TERMINAL_BUTTON))
      await until('the terminal', () => app.js(`Boolean(${page.TERMINAL_INPUT})`), 30_000)
      // What is typed before the shell is there waits for it, as at any terminal.
      const type = async text => {
        front()
        await until('the terminal taking keys', () => app.js(page.focus(page.TERMINAL_INPUT)), 10_000)
        await app.cdp('Input.insertText', { text })
        await enter()
      }
      const shellFile = path.join(work, 'shell.txt'), pasted = path.join(work, 'pasted.txt'), reader = path.join(work, 'reader.mjs')
      await wait(3000)
      await type(`Set-Content -LiteralPath '${shellFile}' -Value $PID`)
      shell = await until('what the command writes', () => Number(fs.readFileSync(shellFile, 'utf8').trim()), 60_000)
      check('a command typed into the terminal runs', shell > 0, `the shell is process ${shell}`)

      fs.writeFileSync(reader, PASTE_READER)
      await type(`& '${process.execPath}' '${reader}' '${pasted}'`)
      await until('the program that waits for the paste', () => fs.existsSync(`${pasted}.ready`), 60_000)
      setClipboardText(PASTE)
      front()
      await until('the terminal taking keys', () => app.js(page.focus(page.TERMINAL_INPUT)), 10_000)
      // As a keyboard does it: the key reaches the page, and Chromium's own paste comes with it.
      await key('v', 'KeyV', 86, 2, ['paste'])
      await until('the pasted text', () => fs.existsSync(pasted), 100_000)
      const problems = pasteProblems(fs.readFileSync(pasted, 'utf8'), PASTE)
      check('Ctrl+V brings several lines as they are, once', problems.length === 0, list(problems))
      await app.shot('3-terminal.png')

      info('watching for 20 s what the app starts while the terminal is open')
      from = Date.now()
      await wait(20_000)
      to = Date.now()
      check('the terminal has its button to close', await app.js(page.click(page.TERMINAL_CLOSE)))
      check('and closes', await until('the terminal to go', () => app.js(`!(${page.shown(page.TERMINAL)})`), 15_000).catch(() => false))
      settled = Date.now() + 5000
      await wait(15_000)
    } finally {
      seen = await programs.stop()
    }
    fs.writeFileSync(path.join(out, 'programs.json'), JSON.stringify({ app: pid, shell, opened, from, to, list: seen.filter(p => belongsTo(seen, p, pid)) }, null, 2))
    const own = seen.find(p => p.pid === shell)
    check('the watch over the programs saw the shell start', own?.born >= opened && belongsTo(seen, own, pid), JSON.stringify(own ?? null))
    const started = powershellsStarted(seen, pid, from, to)
    check('the open terminal does not keep starting PowerShell', started.length <= POWERSHELLS_ALLOWED, `${started.length} in 20 s`)
    const left = leftByTerminal(seen, pid, shell, opened, settled)
    check('a closed terminal leaves no program behind', left.length === 0, left.map(p => `${p.name} ${p.pid}`).join(', '))
  })

  // Last in this window: on a small screen the panel lies over the thread.
  await part('a click on a link', async () => {
    await app.js(page.openThread(THREAD))
    await until('the links of the thread', () => app.js(`${page.FILE_LINKS}.length > 0`), 30_000)
    await app.js(page.click(page.fileLink('path')))
    const shown = await until('the file in the panel', () => app.js(page.panelShows('Hallo aus der Datei.')), 30_000).catch(() => false)
    check('a click on a link shows the file', shown, String(await app.js(page.OPEN_FILE)))
    await app.shot('4-link.png')
  })

  // ---- the notification area ----
  await part('notification area', async () => {
    check('the switch is off at first, and no hint was shown', !settings().keepRunningInTray && !fs.existsSync(notice))
    info(`the switch stands on ${await setTray(true)}`)
    await app.shot('5-tray-switch.png')
    const icon = await until('the icon', () => { const t = trayIcon(pid); return t.host ? t : null }, 15_000)
    info(`the icon: ${JSON.stringify(icon)}`)
    const before = processesIn(OWN.programs).map(p => p.ProcessId)
    await cross()
    await wait(6000)
    check('closing hides the window and the app goes on', alive() && !visible())
    const now = processesIn(OWN.programs).map(p => p.ProcessId)
    check('with the same programs, its server too', before.length > 1 && before.includes(pid) && now.includes(pid) && now.length > 1, `${before.length} before, ${now.length} now, ${before.filter(p => now.includes(p)).length} of them the same`)
    check('its services still answer', await extensionHost().catch(() => false) && await barService().catch(() => false))
    check('the hint about it is noted as shown', fs.existsSync(notice))
    desktopShot(path.join(out, '6-hidden.png'))
    const noted = fs.existsSync(notice) ? fs.statSync(notice).mtimeMs : 0

    const second = start(places.ownExe, ++port)
    check('a second start brings the window back', await until('the window', visible, 45_000).catch(() => false))
    check('and ends itself', await until('the second start to end', () => second.exitCode !== null, 30_000).catch(() => false), String(second.exitCode))
    check('the window works', await app.js(hasThread(THREAD)) === true)

    await cross()
    clickTray(pid, icon, 'left')
    check('a click on the icon brings the window back', await until('the window', visible, 20_000).catch(() => false))
    check('the hint comes only once', noted > 0 && fs.statSync(notice).mtimeMs === noted)

    if (!visible()) { start(places.ownExe, ++port); await until('the window', visible, 45_000) }
    await setTray(false)
    await wait(1500)
    app.close()
    await cross()
    check('with the switch off, closing ends the app and its server', await ended().then(() => true, () => false), processesIn(OWN.programs, OWN.home).map(p => p.CommandLine).join(' | '))
  })

  await part('Quit in the notification area', async () => {
    await stopVoid()
    await open()
    await setTray(true)
    const icon = await until('the icon', () => { const t = trayIcon(pid); return t.host ? t : null }, 15_000)
    app.close()
    await cross()
    const known = windowsOf(pid).filter(w => w.visible).map(w => w.handle)
    clickTray(pid, icon, 'right')
    const menu = pickFromMenu(pid, known, page.QUIT[LANG], true)
    info(`the menu: ${JSON.stringify(menu)}`)
    check('the icon has a menu with "Void Code beenden"', menu.open && (!menu.items.length || menu.items.includes(page.QUIT[LANG])), menu.items.join(', ') || 'Windows did not tell its entries')
    check('which ends the app and its server', await ended().then(() => true, () => false), processesIn(OWN.programs, OWN.home).map(p => p.CommandLine).join(' | '))
  })

  // ---- an update while the window hides ----
  await part('update while the window hides', async () => {
    await stopVoid()
    fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { ...settings(), keepRunningInTray: true } }))
    await open()
    app.close()
    const first = pid
    await until('the icon', () => trayIcon(pid).host, 30_000)
    await cross()
    check('the window hides, the app runs', alive() && !visible())
    // The setup brings the same version, so a change to one of its files shows that it was replaced.
    const file = path.join(OWN.programs, 'resources', 'app-update.yml')
    const original = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, `${original}# of the test\n`)
    const result = setup(ours, AS_UPDATER)
    check('the updater\'s setup replaces it', result.code === 0 && fs.readFileSync(file, 'utf8') === original, `code ${result.code}, ${result.seconds} s`)
    // Chromium's helpers carry --type; the app itself does not.
    const fresh = await until('the new app', () => processesIn(OWN.programs).find(p => /\\Void Code\.exe$/i.test(p.ExecutablePath) && !/ --type=|--require|\.(c|m)?js\b/.test(p.CommandLine ?? '') && mainWindow(windowsOf(p.ProcessId))), 120_000, 2000)
    pid = fresh.ProcessId
    check('and starts the new one', pid !== first && !processesIn(OWN.programs).some(p => p.ProcessId === first), `${first} before, ${pid} now`)
    check('with its window on the screen', await until('the window', visible, 60_000).catch(() => false))
    check('its services', await until('the services', async () => await extensionHost() && await barService(), 120_000).catch(() => false))
    check('and its icon, as the switch says', await until('the icon', () => trayIcon(pid).host, 30_000).catch(() => false))
    desktopShot(path.join(out, '7-updated.png'))
  })
} catch (error) {
  check('the test ran to its end', false, String(error?.stack ?? error).split('\n').slice(0, 4).join(' '))
} finally {
  app?.close()
  saveEvidence(out)
  await stop(OWN.programs, OWN.home).catch(error => info(error.message))
  // Nothing but the \\?\ path reaches the file NUL, and a folder with it in cannot be removed otherwise.
  try {
    fs.rmSync(nulFile(path.join(work, 'Void Proben Übung', 'Mein Projekt')), { force: true })
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 1000 })
  } catch (error) { info(`left behind: ${work} (${error.message})`) }
  await finish()
}
process.exit()
