// The packaged Void Code on Linux with the real keyring of the system: Telegram Remote stores its token and Cloud Sync its
// access, the app ends and starts again, and both are still there; a locked keyring says so and loses nothing; and without
// a keyring nothing is stored and the pages say what to do. The bot is the fake one beside our tests, the cloud a folder
// of this run, and everything else lies in throwaway folders (lib/isolated-app.mjs).
// Only on GitHub: it starts and ends the keyring of the session.
//   dbus-run-session -- node tools/keyring-linux.mjs <exe> <out dir> with|without
// "with" needs gnome-keyring, libsecret-tools and xdotool, which answers the question of the keyring as a person does; for "without" no keyring may be running, nor one that D-Bus would start.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { ask } from './lib/ask.mjs'
import { assertPortsFree, endCopy, isolatedEnv, realAppChanges, realAppState } from './lib/isolated-app.mjs'
import { openTab } from './lib/settings-menu.mjs'
import { isThrowaway } from './lib/throwaway.mjs'
import { connect, report, until, wait } from './lib/windows-app.mjs'
import { FAKE_TOKEN, startFakeBotApi } from '../void/tests/fixtures/telegram/fake-bot-api.mjs'

if (!isThrowaway() || process.platform !== 'linux') throw new Error('Only for GitHub Actions on Linux: this starts and ends the keyring of the session.')
const [exe, outDir] = process.argv.slice(2, 4).map(file => path.resolve(file)), hasKeyring = process.argv[4] === 'with'
if (!hasKeyring && process.argv[4] !== 'without') throw new Error('with or without?')
const { check, step, info, finish } = report(`Linux: ${hasKeyring ? 'the real keyring' : 'no keyring'}`, outDir)
const PASSWORD = 'an invented passphrase'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-keyring-'))
const before = realAppState()
const bot = await startFakeBotApi()
const { env, home, voidHome, userdata, ports } = await isolatedEnv(root, { VOID_TELEGRAM_BASE_URL: bot.baseUrl }, { own: 'void-code-keyring' })
const cloud = path.join(root, 'cloud')
fs.mkdirSync(cloud)
fs.writeFileSync(path.join(userdata, 'cli-command-first-launch'), '')
fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'de', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))

// ---- the keyring of the session ----

const keys = path.join(root, 'keys')
fs.mkdirSync(keys)
let daemon = null
const secretsOn = () => execFileSync('gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.ListNames'], { encoding: 'utf8' }).includes('org.freedesktop.secrets')
async function openKeyring() {
  // As a sign-in does it: with the password on its way in, so nobody is asked.
  daemon = spawn('gnome-keyring-daemon', ['--foreground', '--unlock', '--components=secrets'], { env: { ...process.env, HOME: keys, XDG_DATA_HOME: path.join(keys, 'data') }, stdio: ['pipe', 'ignore', 'inherit'] })
  daemon.stdin.end('invented')
  await until('the keyring', secretsOn, 20_000)
  await wait(500)
}
async function endKeyring() {
  const gone = new Promise(resolve => daemon.once('exit', resolve))
  daemon.kill()
  await gone
  await until('the keyring to be gone', () => !secretsOn(), 20_000)
}
const lockKeyring = () => execFileSync('gdbus', ['call', '--session', '--dest', 'org.freedesktop.secrets', '--object-path', '/org/freedesktop/secrets', '--method', 'org.freedesktop.Secret.Service.Lock', "['/org/freedesktop/secrets/collection/login']"], { encoding: 'utf8' })
/** The windows in which the system asks for the password of the keyring. */
const questions = () => {
  try {
    return execFileSync('xdotool', ['search', '--onlyvisible', '--class', 'gcr-prompter'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').filter(Boolean)
  } catch {
    return []
  }
}
/** Cancels every question of the keyring until the work is done; says how many there were. */
async function cancelling(work) {
  let busy = true, count = 0, open = false
  const answers = (async () => {
    for (; busy; await wait(400)) {
      const asked = questions().length > 0
      if (asked && !open) {
        count++
        await wait(600)
        spawnSync('import', ['-window', 'root', path.join(outDir, `question-${count}.png`)], { stdio: 'ignore' })
      }
      open = asked
      if (asked) spawnSync('xdotool', ['key', 'Escape'], { stdio: 'ignore' })
    }
  })()
  try {
    return { result: await work(), count }
  } finally {
    busy = false
    await answers
  }
}
/** What the system's own tool finds, whoever wrote it. */
const lookUp = account => {
  try {
    return execFileSync('secret-tool', ['lookup', 'service', 'dev.vpex.voidcode.test', 'username', account], { encoding: 'utf8' })
  } catch {
    return null
  }
}

// ---- the app ----

const call = async (service, name, body) => {
  const { status, body: answer } = await ask(`http://127.0.0.1:${ports[service]}/v1/${name}`, { headers: { Origin: 't3code://app', 'Content-Type': 'text/plain' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }, 100_000)
  return { status, ...answer }
}
const telegram = () => call('telegram', 'telegram/state')
const cloudState = () => call('cloudSync', 'cloud-sync/state?language=de')
let starts = 0
async function start() {
  await assertPortsFree(ports)
  const log = fs.openSync(path.join(outDir, `app-${++starts}.log`), 'w'), port = 9400 + starts
  const child = spawn(exe, [`--remote-debugging-port=${port}`, '--disable-renderer-backgrounding'], { env, stdio: ['ignore', log, log], detached: true })
  fs.closeSync(log)
  await until('the extension host', async () => (await call('extensions', 'extensions')).ok, 90_000)
  const window = await connect(port, outDir)
  return {
    async page(tab, name) {
      // What is new in this version stands before everything else, once.
      await window.js(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Verstanden')?.click()`)
      // Pressed again until it opens: a window that has just waited for the keyring may lose a click.
      await until('the settings', () => window.js(`Boolean(document.querySelector('[data-settings-tabs]')) || ([...document.querySelectorAll('a,button')].find(e => /^(Einstellungen|Settings)$/.test((e.getAttribute('aria-label') ?? e.textContent).trim()) && e.getClientRects().length)?.click(), false)`), 30_000, 1000).catch(async error => {
        await window.shot(`failed-${name}`).catch(() => {})
        throw error
      })
      const menu = await openTab(window.js, tab)
      if (menu?.active !== tab) throw new Error(`${tab} did not open: ${JSON.stringify(menu)}`)
      await wait(2500)
      await window.shot(name)
      return await window.js('document.body.innerText') ?? ''
    },
    shot: window.shot,
    sees: name => window.js(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === ${JSON.stringify(name)} && b.getClientRects().length)`),
    click: name => window.js(`(b => { b?.click(); return Boolean(b) })([...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(name)} && b.getClientRects().length))`),
    async stop() {
      window.close()
      if (!(await endCopy(child, home))) info('something of the copy is still running')
    },
  }
}
const turnOn = async id => {
  const answer = await call('extensions', `extensions/${id}/enabled`, { enabled: true })
  // Telegram Remote is only switched on once it is set up, as on Windows; it is there to be set up.
  const taken = id === 'telegram' ? answer.error === 'setup-required' : answer.ok && answer.extension?.enabled === true
  check(`${id} is offered under Linux`, taken && !answer.extension?.unsupported, JSON.stringify({ error: answer.error, enabled: answer.extension?.enabled, unsupported: answer.extension?.unsupported }))
}
/** Files of the copy that hold one of these words. */
const holding = words => fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && !entry.parentPath.startsWith(keys)).map(entry => path.join(entry.parentPath, entry.name)).filter(file => {
  try {
    const bytes = fs.readFileSync(file)
    return words.some(word => bytes.includes(word))
  } catch {
    return false
  }
}).map(file => path.relative(root, file))

let app = null
try {
  if (hasKeyring) {
    step('first start')
    await openKeyring()
    app = await start()
    await turnOn('telegram')
    await turnOn('cloud-sync')
    await until('Telegram Remote', async () => ['not_set_up'].includes((await telegram()).connection?.state), 60_000)
    const token = await call('telegram', 'telegram/token', { token: FAKE_TOKEN })
    check('Telegram Remote takes the token', token.ok, JSON.stringify(token).slice(0, 300))
    await until('Cloud Sync', async () => (await cloudState()).state === 'ready', 60_000)
    const joined = await call('cloudSync', 'cloud-sync/connect', { access: { kind: 'folder', folder: cloud }, password: PASSWORD, deviceName: 'Linux' })
    check('Cloud Sync connects with a folder', joined.ok && joined.created === true, JSON.stringify(joined).slice(0, 300))
    const stored = JSON.parse(lookUp('cloud-sync') ?? 'null')
    check('the token lies in the real keyring', (lookUp('telegram-remote') ?? '').includes(FAKE_TOKEN))
    check('and so does the key of the cloud', stored?.access?.folder === cloud && typeof stored.vault?.dataKey === 'string')
    const inFiles = holding([FAKE_TOKEN, FAKE_TOKEN.split(':')[1], stored?.vault?.dataKey ?? FAKE_TOKEN])
    check('neither of them is in a file', inFiles.length === 0, inFiles.join(', '))
    await app.page('/settings/cloud-sync', 'cloud-sync.png')
    await app.stop()

    step('second start: the app was closed, the keyring was closed and opened again')
    await endKeyring()
    await openKeyring()
    app = await start()
    const again = await until('the token', async () => { const state = await telegram(); return state.configured ? state : null }, 60_000).catch(telegram)
    check('Telegram Remote still has its token', again.configured === true && again.bot?.username, JSON.stringify({ configured: again.configured, connection: again.connection, bot: again.bot }))
    await until('Cloud Sync', async () => (await cloudState()).state === 'ready', 60_000)
    const run = await call('cloudSync', 'cloud-sync/run', { kind: 'sync' })
    const after = await until('a sync', async () => { const state = await cloudState(); return state.report && !state.running ? state : null }, 60_000).catch(cloudState)
    check('Cloud Sync opens the cloud with what it has stored', run.ok && after.connected && after.report?.end === 'done', JSON.stringify({ run, report: after.report }).slice(0, 400))
    await app.page('/settings/telegram', 'telegram.png')
    await app.stop()

    step('third start: the keyring is locked')
    lockKeyring()
    // The app itself asks too: it keeps its own sign-ins there, like every app of its kind, and its window waits for the answer.
    const { result: locked, count } = await cancelling(async () => {
      app = await start()
      return until('the locked keyring', async () => { const state = await telegram(); return state.connection?.state === 'keyring_locked' ? state : null }, 60_000).catch(telegram)
    })
    info(`the system asked ${count} times for the password`)
    check('a locked keyring is said', locked.connection?.state === 'keyring_locked', JSON.stringify(locked.connection))
    const { result: page } = await cancelling(() => app.page('/settings/telegram', 'telegram-locked.png'))
    check('and the page says what helps', page.includes('Dein Schlüsselbund ist gesperrt. Entsperre ihn'))
    check('its setup opens', await app.click('Einrichten'))
    check('and has the button', await until('the button', () => app.sees('Entsperren'), 20_000).catch(() => false))
    await app.shot('telegram-locked-setup.png')
    await app.click('Entsperren')
    check('and lets the system ask for the password', await until('the question', () => questions().length > 0, 20_000).catch(() => false))
    await wait(1000)
    spawnSync('xdotool', ['type', '--delay', '60', 'invented'], { stdio: 'ignore' })
    spawnSync('xdotool', ['key', 'Return'], { stdio: 'ignore' })
    const open = await until('Telegram Remote going on', async () => { const state = await telegram(); return state.configured && state.connection?.state !== 'keyring_locked' ? state : null }, 60_000).catch(telegram)
    await wait(1500)
    await app.shot('telegram-unlocked-setup.png')
    check('with the password it goes on, and nothing was lost', open.configured === true && open.connection?.state === 'not_paired', JSON.stringify(open.connection))
    const cloudOpen = await until('Cloud Sync going on', async () => { const state = await cloudState(); return state.connected && state.storage === 'ready' ? state : null }, 60_000).catch(cloudState)
    check('and so does Cloud Sync', cloudOpen.connected === true && cloudOpen.storage === 'ready', JSON.stringify(cloudOpen).slice(0, 300))
    const gone = await call('cloudSync', 'cloud-sync/disconnect', {})
    check('disconnecting takes the entry out of the keyring', gone.ok && lookUp('cloud-sync') === null, JSON.stringify(gone))
  } else {
    step('a computer without a keyring')
    check('there is none', !secretsOn())
    app = await start()
    await turnOn('telegram')
    await turnOn('cloud-sync')
    const none = await until('the missing keyring', async () => { const state = await telegram(); return state.connection?.state === 'no_keyring' ? state : null }, 60_000).catch(telegram)
    check('Telegram Remote says that there is no keyring', none.connection?.state === 'no_keyring', JSON.stringify(none.connection))
    const token = await call('telegram', 'telegram/token', { token: FAKE_TOKEN })
    check('and takes no token', token.status === 409 && token.error === 'no_keyring', JSON.stringify(token))
    check('nor asks Telegram about it', bot.calls.length === 0, String(bot.calls.length))
    const waits = await until('Cloud Sync', async () => { const state = await cloudState(); return state.storage === 'no_keyring' ? state : null }, 60_000).catch(cloudState)
    check('Cloud Sync says so too', waits.storage === 'no_keyring' && waits.connected === false, JSON.stringify(waits).slice(0, 300))
    const joined = await call('cloudSync', 'cloud-sync/connect', { access: { kind: 'folder', folder: cloud }, password: PASSWORD, deviceName: 'Linux' })
    check('and writes nothing into the cloud', joined.error === 'no_keyring' && fs.readdirSync(cloud).length === 0, JSON.stringify(joined))
    const kernel = fs.readFileSync('/proc/keys', 'utf8')
    check('nothing went into the keyring of the kernel', !/voidcode|telegram-remote|cloud-sync/.test(kernel), kernel)
    const inFiles = holding([FAKE_TOKEN, FAKE_TOKEN.split(':')[1]])
    check('nor into a file', inFiles.length === 0, inFiles.join(', '))
    for (const [tab, name] of [['/settings/telegram', 'telegram-no-keyring.png'], ['/settings/cloud-sync', 'cloud-sync-no-keyring.png']]) {
      const page = await app.page(tab, name)
      check(`${tab} says what to do`, page.includes('Kein Schlüsselbund erreichbar') && page.includes('gnome-keyring') && page.includes('„Secret Service“'))
    }
  }
  const page = await app.page('/settings/computer-use', 'computer-use.png')
  check('Computer Use is still not there on Linux', page.includes('Unter Linux noch nicht verfügbar'))
} catch (error) {
  check('the test runs to its end', false, error?.stack ?? error)
} finally {
  await app?.stop().catch(error => info(error.message))
  daemon?.kill()
  await bot.close()
}
const changed = realAppChanges(before, realAppState())
check('nothing of the real app was touched', changed.length === 0, changed.join(' | '))
await finish()
process.exit()
