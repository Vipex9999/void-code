// The packaged Void Code on Linux with the real keyring of the system: Telegram Remote stores its token and Cloud Sync its
// access, the app ends and starts again, and both are still there; a locked keyring says so and loses nothing; and without
// a keyring nothing is stored and the pages say what to do. The bot is the fake one beside our tests, the cloud a folder
// of this run, and everything else lies in throwaway folders (lib/isolated-app.mjs).
// Only on GitHub: it starts and ends the keyring of the session.
//   dbus-run-session -- node tools/keyring-linux.mjs <exe> <out dir> with|without
// "with" needs gnome-keyring and libsecret-tools; for "without" no keyring may be running, nor one that D-Bus would start.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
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
      await openTab(window.js, tab)
      await wait(2500)
      await window.shot(name)
      return await window.js('document.body.innerText') ?? ''
    },
    async stop() {
      window.close()
      if (!(await endCopy(child, home))) info('something of the copy is still running')
    },
  }
}
const turnOn = async id => {
  const answer = await call('extensions', `extensions/${id}/enabled`, { enabled: true })
  check(`${id} can be switched on under Linux`, answer.ok && answer.extension?.enabled === true && !answer.extension.unsupported, JSON.stringify(answer).slice(0, 300))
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
    app = await start()
    const locked = await until('the locked keyring', async () => { const state = await telegram(); return state.connection?.state === 'keyring_locked' ? state : null }, 60_000).catch(telegram)
    check('a locked keyring is said', locked.connection?.state === 'keyring_locked', JSON.stringify(locked.connection))
    const page = await app.page('/settings/telegram', 'telegram-locked.png')
    check('and the page says what helps', page.includes('Dein Schlüsselbund ist gesperrt') && page.includes('Entsperren'))
    await endKeyring()
    await openKeyring()
    const open = await until('Telegram Remote going on', async () => { const state = await telegram(); return state.configured ? state : null }, 90_000).catch(telegram)
    check('once it is open it goes on by itself, and nothing was lost', open.configured === true, JSON.stringify(open.connection))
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
      check(`${tab} says what to do`, page.includes('Kein Schlüsselbund gefunden') && page.includes('gnome-keyring oder KWallet'))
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
