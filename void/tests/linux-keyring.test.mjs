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
import { computer, LISTS } from './lib/fake-keyring.mjs'
import { createSecrets, KEYRING_ACCOUNT } from '../features/telegram/lib/secrets.mjs'

const TOKEN = { botToken: '123456:not-a-real-token', installSecret: 'ab"c\'d ü' }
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
  assert.equal(KEYRING_TEXTS.no_keyring.de, 'Kein Schlüsselbund erreichbar. Installiere gnome-keyring, oder schalte in deinem Schlüsselbund „Secret Service“ ein. Melde dich danach neu an.')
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

test('the service ends between the check and the writing: nothing stays in the kernel, and the old value is no success', async () => {
  for (const old of [null, { old: true }]) {
    for (const comesBack of [false, true]) {
      const pc = computer(), label = JSON.stringify([old, comesBack])
      if (old) await pc.keyring().save(old)
      let searches = 0
      // Away right after the first question, and back before the next one.
      const { run } = pc
      pc.run = async (command, args) => {
        if (comesBack && searches === 1) pc.service = 'running'
        const answer = await run(command, args)
        if (/SearchItems/.test(args.join(' ')) && searches++ === 0) pc.service = null
        return answer
      }
      await assert.rejects(pc.keyring().save(TOKEN), code('no_keyring'), label)
      assert.equal(pc.kernel.size, 0, label)
      pc.service = 'running'
      assert.deepEqual(await pc.keyring().load(), old, label)
      await pc.keyring().save(TOKEN)
      assert.deepEqual(await pc.keyring().load(), TOKEN, label)
    }
  }
})

test('the service ends right after the writing: the value nobody was told of is taken back at the next question', async () => {
  for (const old of [null, { old: true }]) {
    for (const next of ['load', 'save', 'remove', 'other']) {
      const pc = computer(), label = JSON.stringify([old, next])
      if (old) await pc.keyring().save(old)
      const { run } = pc
      let searches = 0
      pc.run = async (command, args) => {
        // The first one is before the writing.
        if (/SearchItems/.test(args.join(' ')) && searches++ === 1) pc.service = null
        return run(command, args)
      }
      const keyring = pc.keyring()
      await assert.rejects(keyring.save(TOKEN), code('no_keyring'), label)
      pc.run = run
      pc.service = 'running'
      assert.equal(pc.kept.get(`${SERVICE}/demo`), JSON.stringify(TOKEN), `${label}: it is still there`)
      if (next === 'load') assert.deepEqual([await keyring.load(), await keyring.load()], [old, old], label)
      if (next === 'save') {
        // This one goes wrong in the same way, and what comes back is the one from before both.
        pc.onWrite = () => { pc.service = null }
        await assert.rejects(keyring.save({ zwei: 2 }), code('no_keyring'), label)
        pc.onWrite = null
        pc.service = 'running'
        assert.deepEqual(await keyring.load(), old, label)
      }
      if (next === 'remove') await keyring.remove()
      if (next === 'other') {
        // Stored by the app started once more: that counts.
        await pc.keyring().save({ neu: true })
        assert.deepEqual(await keyring.load(), { neu: true }, label)
      } else assert.deepEqual(await pc.keyring().load(), next === 'remove' ? null : old, label)
    }
  }
})

test('a save that was given up and comes through after all is taken back, and the old value is there again', async () => {
  for (const old of [null, { old: true }]) {
    const pc = computer()
    if (old) await pc.keyring().save(old)
    pc.locked = true
    let open
    pc.answer = () => new Promise(resolve => { open = () => resolve('opened') })
    const keyring = pc.keyring()
    await assert.rejects(keyring.save(TOKEN), code('locked'))
    open()
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(pc.locked, false)
    assert.deepEqual(await pc.keyring().load(), old)
    assert.equal(pc.kernel.size, 0)
    // Now that it is open the next try is a normal one.
    await keyring.save(TOKEN)
    assert.deepEqual(await keyring.load(), TOKEN)
  }
})

test('a keyring that names nothing while it is locked counts as locked for who knows better', async () => {
  for (const program of Object.keys(LISTS)) {
    for (const locked of [true, 'gone']) {
      const pc = computer({ programs: [program] })
      await pc.keyring().save(TOKEN)
      Object.assign(pc, { locked, hides: true })
      const keyring = pc.keyring()
      assert.deepEqual([await keyring.load(), await keyring.status(), await keyring.status({ stored: true })], [null, 'ready', 'locked'])
      await assert.rejects(keyring.load({ stored: true }), code('locked'), program)
      await assert.rejects(keyring.remove({ stored: true }), code('locked'), program)
      assert.equal(pc.asked, 0)
      // Given up, then opened: whether there was an old one nobody knew, so nothing is deleted.
      let open
      pc.answer = () => new Promise(resolve => { open = () => resolve('opened') })
      await assert.rejects(keyring.save({ new: true }, { stored: true }), code('locked'))
      open()
      await new Promise(resolve => setTimeout(resolve, 20))
      assert.deepEqual(await keyring.load({ stored: true }), { new: true })
      // Open and nothing there: then it is really gone.
      await keyring.remove({ stored: true })
      assert.equal(await keyring.load({ stored: true }), null, program)
    }
  }
})

test('deleting without asking waits for an open keyring', async () => {
  const pc = computer()
  await pc.keyring().save(TOKEN)
  pc.locked = true
  await assert.rejects(pc.keyring().remove({ ask: false }), code('locked'))
  assert.deepEqual([pc.asked, pc.kept.size], [0, 1])
  pc.locked = false
  await pc.keyring().remove({ ask: false })
  assert.equal(pc.kept.size, 0)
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

test('who asks: never while nobody needs it, again when the user wants it now', async () => {
  const pc = computer()
  await pc.keyring().save(TOKEN)
  pc.locked = true
  pc.answer = async () => 'closed'
  const keyring = pc.keyring()
  await assert.rejects(keyring.load({ ask: 'never' }), code('locked'))
  assert.equal(pc.asked, 0)
  await assert.rejects(keyring.load(), code('locked'))
  await assert.rejects(keyring.load(), code('locked'))
  assert.equal(pc.asked, 1)
  pc.answer = async () => 'opened'
  assert.deepEqual(await keyring.load({ ask: 'again' }), TOKEN)
  assert.equal(pc.asked, 2)
})

test('a copy of the app started for a test never sees the entries of the real one', async () => {
  const pc = computer()
  await pc.keyring().save(TOKEN)
  process.env.VOID_PORT_BASE = '31000'
  try {
    assert.equal(await pc.keyring().load(), null)
    await pc.keyring().save({ of: 'the copy' })
    await pc.keyring().remove()
  } finally {
    delete process.env.VOID_PORT_BASE
  }
  assert.deepEqual(await pc.keyring().load(), TOKEN)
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
