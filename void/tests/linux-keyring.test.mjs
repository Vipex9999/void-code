// Secrets on Linux (void/extensions/secrets/keyring.mjs): only ever in the user's keyring, never where the library puts
// them without one. With a stand-in for D-Bus and for the library; the last tests use the real ones and run only where
// VOID_TEST_KEYRING_LIBRARY names the library (its folder), in a session of their own:
//   dbus-run-session -- bash -c 'printf x | gnome-keyring-daemon --unlock --components=secrets; node --test …'
//   node --test void/tests/linux-keyring.test.mjs
import { home } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { createKeyring, KEYRING_TEXTS, SERVICE } from '../extensions/secrets/keyring.mjs'
import { createSecrets, KEYRING_ACCOUNT } from '../features/telegram/lib/secrets.mjs'

const TOKEN = { botToken: '123456:not-a-real-token', installSecret: 'ab"c\'d ü' }
const LISTS = {
  gdbus: ({ open, locked }) => { const list = found => (found.length ? `[objectpath ${found.map(p => `'${p}'`).join(', ')}]` : '@ao []'); return `(${list(open)}, ${list(locked)})\n` },
  busctl: ({ open, locked }) => { const list = found => [found.length, ...found.map(p => `"${p}"`)].join(' '); return `aoao ${list(open)} ${list(locked)}\n` },
  'dbus-send': ({ open, locked }) => { const list = found => `   array [\n${found.map(p => `      object path "${p}"\n`).join('')}   ]\n`; return `method return time=1.2 sender=:1.5 -> destination=:1.9 serial=5 reply_serial=2\n${list(open)}${list(locked)}` },
}
const NAMES = {
  gdbus: names => `([${names.map(name => `'${name}'`).join(', ')}],)\n`,
  busctl: names => `as ${names.length} ${names.map(name => `"${name}"`).join(' ')}\n`,
  'dbus-send': names => `method return\n   array [\n${names.map(name => `      string "${name}"\n`).join('')}   ]\n`,
}

/** A computer with a keyring service (or none) and the library, which writes into the kernel's keyring without one. */
function computer({ service = 'running', locked = false, programs = Object.keys(LISTS) } = {}) {
  const pc = { service, locked, programs, kept: new Map(), kernel: new Map(), calls: [], asked: 0, touched: 0, answer: async () => 'opened', writesElsewhere: false }
  pc.run = async (command, args) => {
    pc.calls.push([command, ...args].join(' '))
    if (!pc.programs.includes(command)) throw Object.assign(new Error('not there'), { code: 'ENOENT' })
    const line = args.join(' ')
    if (/ListNames/.test(line)) return NAMES[command](['org.freedesktop.DBus', ':1.0', ...(pc.service === 'running' ? ['org.freedesktop.secrets'] : [])])
    if (/ListActivatableNames/.test(line)) return NAMES[command](['org.freedesktop.DBus', ...(pc.service ? ['org.freedesktop.secrets'] : [])])
    assert.match(line, /SearchItems/)
    const there = pc.kept.size > 0 ? ['/org/freedesktop/secrets/collection/login/1'] : []
    return LISTS[command]({ open: pc.locked ? [] : there, locked: pc.locked ? there : [] })
  }
  const unlock = async () => {
    if (!pc.locked) return
    pc.asked++
    if ((await pc.answer()) !== 'opened') throw new Error(`prompt dismissed ${TOKEN.botToken}`)
    pc.locked = false
  }
  class AsyncEntry {
    constructor(service, account) {
      this.key = `${service}/${account}`
      pc.touched++
    }
    async setPassword(text) {
      await unlock()
      ;(pc.service && !pc.writesElsewhere ? pc.kept : pc.kernel).set(this.key, text)
    }
    async getPassword() {
      await unlock()
      return pc.kept.get(this.key) ?? pc.kernel.get(this.key)
    }
    async deleteCredential() {
      pc.kernel.delete(this.key)
      return pc.kept.delete(this.key)
    }
  }
  pc.library = async () => ({ AsyncEntry })
  pc.keyring = (options = {}) => createKeyring({ account: 'demo', run: pc.run, library: pc.library, loadMs: 40, saveMs: 40, ...options })
  return pc
}
const code = expected => error => error.code === expected && !error.message.includes(TOKEN.botToken) && !String(error.cause ?? '').includes(TOKEN.botToken)

test('stores in the keyring, reads back after a restart, replaces and deletes, whichever program asks D-Bus', async () => {
  for (const program of Object.keys(LISTS)) {
    const pc = computer({ programs: [program] })
    assert.equal(await pc.keyring().status(), 'ready', program)
    assert.equal(await pc.keyring().load(), null)
    await pc.keyring().save({ old: true })
    await pc.keyring().save(TOKEN)
    assert.deepEqual([...pc.kept.keys()], [`${SERVICE}/demo`])
    assert.deepEqual(await pc.keyring().load(), TOKEN, program)
    await pc.keyring().remove()
    await pc.keyring().remove()
    assert.equal(await pc.keyring().load(), null)
    assert.ok(!pc.calls.join('\n').includes('not-a-real-token'), 'no secret on a command line')
  }
})

test('without a keyring nothing is stored and the library is not even asked', async () => {
  for (const options of [{ service: null }, { programs: [] }]) {
    const pc = computer(options)
    const keyring = pc.keyring()
    assert.equal(await keyring.status(), 'no_keyring')
    await assert.rejects(keyring.save(TOKEN), code('no_keyring'))
    await assert.rejects(keyring.load(), code('no_keyring'))
    await assert.rejects(keyring.remove(), code('no_keyring'))
    assert.equal(pc.touched, 0)
    assert.equal(pc.kept.size + pc.kernel.size, 0)
  }
  assert.equal(KEYRING_TEXTS.no_keyring.de, 'Kein Schlüsselbund gefunden. Installiere gnome-keyring oder KWallet und melde dich neu an.')
})

test('a keyring that D-Bus only starts when somebody asks is there', async () => {
  const pc = computer({ service: 'on demand' })
  await pc.keyring().save(TOKEN)
  assert.deepEqual(await pc.keyring().load(), TOKEN)
})

test('what reads back but does not lie in the keyring counts as not stored, and nothing of it stays', async () => {
  const pc = computer()
  pc.writesElsewhere = true
  await assert.rejects(pc.keyring().save(TOKEN), code('no_keyring'))
  assert.equal(pc.kept.size + pc.kernel.size, 0)
  // An entry only the kernel has is none.
  pc.kernel.set(`${SERVICE}/demo`, JSON.stringify(TOKEN))
  assert.equal(await pc.keyring().load(), null)
})

test('a locked keyring: it asks the user once, says so meanwhile, deletes nothing and goes on once it is open', async () => {
  const pc = computer()
  await pc.keyring().save(TOKEN)
  pc.locked = true
  const answers = []
  pc.answer = () => new Promise(resolve => answers.push(resolve))
  const keyring = pc.keyring()
  assert.equal(await keyring.status(), 'locked')
  await assert.rejects(keyring.load(), code('locked'))
  await assert.rejects(keyring.load(), code('locked'))
  await assert.rejects(keyring.save({}), code('locked'))
  await assert.rejects(keyring.remove(), code('locked'))
  assert.equal(pc.asked, 1)
  assert.equal(pc.kept.size, 1)
  answers[0]('opened')
  assert.deepEqual(await keyring.load(), TOKEN)
})

test('a question the user closed is not asked again by itself, and unlocking it later is enough', async () => {
  const pc = computer()
  await pc.keyring().save(TOKEN)
  pc.locked = true
  pc.answer = async () => 'closed'
  const keyring = pc.keyring()
  await assert.rejects(keyring.load(), code('locked'))
  await assert.rejects(keyring.load(), code('locked'))
  assert.equal(pc.asked, 1)
  // Storing is something the user does, so that asks.
  await assert.rejects(keyring.save(TOKEN), code('locked'))
  assert.equal(pc.asked, 2)
  assert.equal(pc.kept.size, 1)
  pc.locked = false
  assert.deepEqual(await keyring.load(), TOKEN)
})

test('a damaged entry says so and stays', async () => {
  const pc = computer()
  pc.kept.set(`${SERVICE}/demo`, '{half')
  await assert.rejects(pc.keyring().load(), code('bad_entry'))
  assert.equal(pc.kept.size, 1)
  assert.throws(() => createKeyring({ account: "a', 'b" }), /letters/)
})

test('Telegram Remote: the keyring on Linux, DPAPI on Windows, and in the WSL nothing, as before', async () => {
  const pc = computer()
  const dir = path.join(home, 'telegram-data')
  const keyring = { run: pc.run, library: pc.library }
  const linux = createSecrets({ dir, platform: 'linux', electron: '40.0.0', keyring })
  await linux.save(TOKEN)
  assert.deepEqual(await linux.load(), TOKEN)
  assert.deepEqual([...pc.kept.keys()], [`${SERVICE}/${KEYRING_ACCOUNT}`])
  assert.equal(fs.existsSync(dir), false, 'no file')
  const wsl = createSecrets({ dir, platform: 'linux', electron: undefined, keyring })
  assert.equal(await wsl.status(), 'unsupported_platform')
  await assert.rejects(wsl.save(TOKEN), { code: 'unsupported_platform' })
  const windows = createSecrets({ dir, platform: 'win32', electron: '40.0.0', keyring })
  assert.equal(await windows.status(), 'ready')
  assert.equal(path.basename(windows.file), 'secret.dpapi')
})

// ---- the real ones ----

const folder = process.env.VOID_TEST_KEYRING_LIBRARY
const none = process.env.VOID_TEST_KEYRING === 'none'
const TEST_SERVICE = 'dev.vpex.voidcode.test'
const real = () => createKeyring({ account: 'demo', service: TEST_SERVICE, library: async () => createRequire(import.meta.url)(folder) })

test('the real keyring keeps a token for the next start of the app', { skip: !folder || none }, async () => {
  assert.equal(await real().status(), 'ready')
  assert.equal(await real().load(), null)
  await real().save(TOKEN)
  // Another process, as after a restart.
  const script = path.join(home, 'read.mjs')
  fs.writeFileSync(script, `
    import { createRequire } from 'node:module'
    import { createKeyring } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, '..', 'extensions', 'secrets', 'keyring.mjs')).href)}
    const keyring = createKeyring({ account: 'demo', service: '${TEST_SERVICE}', library: async () => createRequire(import.meta.url)(${JSON.stringify(folder)}) })
    console.log(JSON.stringify(await keyring.load()))`)
  const next = spawnSync(process.execPath, [script], { encoding: 'utf8' })
  assert.deepEqual(JSON.parse(next.stdout), TOKEN, next.stderr)
  await real().remove()
  assert.equal(await real().load(), null)
})

test('the real library without a keyring: nothing is stored', { skip: !folder || !none }, async () => {
  assert.equal(await real().status(), 'no_keyring')
  await assert.rejects(real().save(TOKEN), code('no_keyring'))
  // What the library itself would find, wherever it looks.
  const { Entry } = createRequire(import.meta.url)(folder)
  let found = null
  try {
    found = new Entry(TEST_SERVICE, 'demo').getPassword()
  } catch {}
  assert.equal(found, null)
})
