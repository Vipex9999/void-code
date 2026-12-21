// Which data folder Void Code opens (void/desktop/home.cjs), as a pure decision: no file, registry or window here.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const home = require(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../desktop/home.cjs'))

const USER = path.resolve('/users/vera')
const APPDATA = path.join(USER, 'AppData', 'Roaming')
const LOCAL = path.join(USER, 'AppData', 'Local')
const OLD = path.join(USER, '.t3')
const NEW = path.join(USER, '.void')
const HOUR = 60 * 60 * 1000
const NOW = 1_800_000_000_000

/** files: { path: text } of the made-up account. */
const decide = (files = {}, { env = {}, ...more } = {}) =>
  home.decide({
    env, home: USER, appData: APPDATA, localAppData: LOCAL, now: NOW,
    read: file => files[file] ?? null,
    exists: file => file in files,
    list: dir => [...new Set(Object.keys(files).filter(f => f.startsWith(dir + path.sep)).map(f => path.relative(dir, f).split(path.sep)[0]))],
    ...more,
  })
const data = (dir, version) => ({
  [path.join(dir, 'userdata', 'statev2.sqlite')]: 'db',
  ...(version === undefined ? {} : { [path.join(dir, 'userdata', 'desktop-last-started-version')]: version }),
})
const brief = d => [d.moving, d.reason, d.home]

describe('where the data is', () => {
  test('VOIDCODE_HOME counts when it is a full path, else ~/.void', () => {
    assert.equal(home.voidHome({}, USER), NEW)
    assert.equal(home.voidHome({ VOIDCODE_HOME: 'relative' }, USER), NEW)
    assert.equal(home.voidHome({ VOIDCODE_HOME: path.resolve('/data/v') }, USER), path.resolve('/data/v'))
    assert.equal(home.voidHome({ T3CODE_HOME: path.resolve('/data/t3') }, USER), NEW, "T3 Code's variable is not ours")
  })

  test('a new user starts empty', () => assert.deepEqual(brief(decide()), [false, 'fresh', NEW]))

  test('data in ~/.void is used, also with old data beside it', () => {
    assert.deepEqual(brief(decide({ ...data(NEW), ...data(OLD, '0.1.16-void.8') })), [false, 'has-data', NEW])
    assert.deepEqual(brief(decide({ [path.join(NEW, 'userdata', 'state.sqlite')]: 'old kind' })), [false, 'has-data', NEW])
  })

  test("an earlier Void Code's data moves", () => {
    for (const version of ['0.1.16-void.8', '0.1.15-void.12\n']) {
      const d = decide(data(OLD, version))
      assert.deepEqual([...brief(d), d.legacy, d.ask, d.custom], [true, 'move', NEW, OLD, false, false])
    }
    // ~/.void with a command in it, but no data, does not count.
    assert.equal(decide({ ...data(OLD, '0.1.16-void.8'), [path.join(NEW, 'bin', 'void.cmd')]: '' }).moving, true)
  })

  test("a real T3 Code's data does not, and nobody is asked", () => {
    for (const version of ['0.1.16', '0.1.17-nightly.4', '0.1.16-void', 'void.8', '', undefined]) {
      let asked = 0
      const d = decide(data(OLD, version), { replaced: () => (asked++, false) })
      assert.deepEqual([d.moving, d.reason, d.ask], [false, 't3', false], String(version))
      assert.equal(asked, 1)
    }
  })

  test('with the sign of an installer that replaced an earlier Void Code the user is asked', () => {
    const d = decide(data(OLD, '0.1.16'), { replaced: () => true })
    assert.deepEqual([d.moving, d.ask], [true, true])
    // The registry is not needed when the data says it itself.
    decide(data(OLD, '0.1.16-void.8'), { replaced: () => assert.fail('asked the registry') })
    // After the move the sign has done its work: what is in ~/.t3 now is T3 Code's.
    const pointer = { state: 'done', from: OLD, to: NEW, pending: [], leftovers: [] }
    assert.equal(decide(data(OLD, '0.1.16'), { replaced: () => true, pointer }).reason, 't3')
  })

  test('a standalone T3 Code in the same folder: ask', () => {
    const d = decide({ ...data(OLD, '0.1.16-void.8'), [path.join(OLD, 'runtime', 'versions', '0.1.16', 't3.exe')]: '' })
    assert.deepEqual([d.moving, d.ask, d.shared], [true, true, true])
  })

  test('the answer "start empty" holds, for that folder', () => {
    const pointer = { state: 'declined', from: OLD }
    assert.deepEqual(brief(decide(data(OLD, '0.1.16-void.8'), { pointer })), [false, 'declined', NEW])
    const other = path.resolve('/data/t3')
    assert.equal(decide(data(other, '0.1.16-void.8'), { pointer, env: { T3CODE_HOME: other } }).moving, true)
  })

  test("a folder of the user's own", () => {
    const own = path.resolve('/data/t3')
    const env = { T3CODE_HOME: own }
    const d = decide(data(own, '0.1.16-void.8'), { env })
    assert.deepEqual([d.moving, d.custom, d.legacy], [true, true, own])
    assert.equal(decide(data(OLD, '0.1.16-void.8'), { env }).reason, 'fresh', 'the usual folder is not looked at then')
    assert.equal(decide(data(OLD, '0.1.16-void.8'), { env: { T3CODE_HOME: OLD } }).custom, false)
    const pointer = { state: 'done', mode: 'custom', from: own, to: own, pending: [], leftovers: [] }
    const next = decide(data(own, '0.1.16-void.9'), { pointer })
    assert.deepEqual([next.moving, next.reason, next.home, next.env.VOIDCODE_HOME], [false, 'custom-home', own, own])
    assert.deepEqual(brief(decide(data(own, '0.1.16-void.8'), { env: { ...env, VOIDCODE_HOME: own } })), [false, 'own-home', own])
  })

  test('--version answers and does nothing else', () => {
    const d = decide(data(OLD, '0.1.16-void.8'), { argv: ['app', '--version'], pointer: { state: 'running', from: OLD, to: NEW } })
    assert.deepEqual([d.moving, d.reason], [false, 'version'])
  })
})

describe('an unfinished or failed move', () => {
  const running = { state: 'running', mode: 'move', from: OLD, to: NEW, entries: 1, enteredAt: NOW - HOUR }

  test('goes on, before anything else is looked at', () => {
    assert.deepEqual(brief(decide(data(NEW), { pointer: running })), [true, 'resume', NEW])
    assert.equal(decide({}, { pointer: running, env: { VOIDCODE_HOME: path.resolve('/x') } }).moving, true)
  })

  test('is not entered more than three times in a row: the app starts where the data is', () => {
    const pointer = { ...running, entries: 3, usable: true }
    assert.equal(decide(data(NEW), { pointer: { ...pointer, usable: false } }).reason, 'resume', 'not on data that does not fit together')
    const local = name => ({ [path.join(APPDATA, name, 'Local State')]: '' })
    const half = decide({ ...data(NEW), ...local('t3code-v2') }, { pointer })
    assert.deepEqual([half.moving, half.reason, half.env], [false, 'gave-up', { VOIDCODE_HOME: NEW, VOIDCODE_PROFILE: 't3code-v2' }])
    assert.deepEqual(decide({ ...data(OLD), ...local('t3code-v2') }, { pointer }).env, { VOIDCODE_HOME: OLD, VOIDCODE_PROFILE: 't3code-v2' })
    assert.deepEqual(decide({ ...data(NEW), ...local('void-code') }, { pointer }).env, { VOIDCODE_HOME: NEW, VOIDCODE_PROFILE: 'void-code' })
    assert.equal(decide(data(NEW), { pointer, now: NOW + 12 * HOUR }).moving, true, 'and tries again half a day later')
  })

  test('the start right after the mover does not lead back into it', () => {
    const env = { VOID_MOVE_SKIP: '1', VOIDCODE_HOME: OLD, VOIDCODE_PROFILE: 't3code-v2' }
    const files = data(OLD, '0.1.16-void.8')
    for (const pointer of [{ ...running, state: 'rolledback' }, { ...running, usable: true }, null]) {
      const d = decide(files, { pointer, env })
      assert.deepEqual([d.moving, d.reason, d.home, d.legacy], [false, 'after-mover', OLD, OLD])
    }
    // Another start was quicker: it is in the middle of the move, or through with it.
    assert.deepEqual(brief(decide(files, { pointer: running, env })), [true, 'resume', NEW])
    assert.deepEqual(brief(decide(data(NEW), { pointer: { ...running, state: 'done' }, env })), [false, 'has-data', NEW])
    // Or took everything back: the folder the mover named is no choice of the user's, an empty app there would hide the data.
    for (const profile of [{ VOIDCODE_PROFILE: 'void-code' }, {}]) {
      const named = { VOID_MOVE_SKIP: '1', VOIDCODE_HOME: NEW, ...profile }
      assert.deepEqual(brief(decide(files, { pointer: { ...running, state: 'rolledback' }, env: named })), [true, 'move', NEW])
    }
  })

  test('while an app runs on the data every start joins it, whatever the pointer says', () => {
    const files = { ...data(NEW), ...data(OLD, '0.1.16-void.8') }
    const holder = () => ({ kind: 'app', pid: 5, VOIDCODE_HOME: OLD, VOIDCODE_PROFILE: 't3code-v2' })
    const states = [{ failures: 1 }, { failures: 3, failedAt: NOW }, { failures: 9, failedAt: 0 }].map(more => ({ ...running, state: 'rolledback', ...more }))
    for (const pointer of [...states, running, { ...running, usable: true }, { ...running, usable: true, entries: 3, enteredAt: 0 }]) {
      for (const env of [{}, { VOID_MOVE_SKIP: '1', VOIDCODE_HOME: NEW }]) {
        const d = decide(files, { pointer, env, holder, argv: ['app', 't3code://app/?x'] })
        assert.deepEqual([d.moving, d.reason, d.env], [false, 'app-runs', { VOIDCODE_HOME: OLD, VOIDCODE_PROFILE: 't3code-v2' }])
      }
    }
    assert.equal(decide(files, { pointer: running, env: { VOIDCODE_HOME: path.resolve('/x') }, holder }).reason, 'own-home', 'asked for another folder')
    // It could not say where: then where the data is.
    const quiet = decide({ ...data(NEW), [path.join(APPDATA, 't3code-v2', 'Local State')]: '' }, { pointer: { ...running, usable: true }, holder: () => ({ kind: 'app' }) })
    assert.deepEqual(quiet.env, { VOIDCODE_HOME: NEW, VOIDCODE_PROFILE: 't3code-v2' })
    // Once the move is through nobody is asked.
    assert.equal(decide(files, { pointer: { ...running, state: 'done' }, holder: () => assert.fail('asked') }).reason, 'has-data')
  })

  test('while the steps work no app is started beside them', () => {
    const holder = () => ({ kind: 'steps', pid: 5 })
    for (const pointer of [{ ...running, usable: true, entries: 3, enteredAt: NOW }, { ...running, state: 'rolledback', failures: 3, failedAt: NOW }]) {
      assert.deepEqual([decide(data(OLD, '0.1.16-void.8'), { pointer, holder }).moving], [true])
    }
  })

  test('taken back: tried again at the next start, after three failures only every twelve hours', () => {
    const files = data(OLD, '0.1.16-void.8')
    const pointer = { state: 'rolledback', from: OLD, to: NEW, failures: 2, failedAt: NOW - 1000 }
    assert.equal(decide(files, { pointer }).moving, true)
    const tired = decide(files, { pointer: { ...pointer, failures: 3 } })
    assert.deepEqual([tired.moving, tired.reason, tired.home, tired.env], [false, 'failed-lately', OLD, { VOIDCODE_HOME: OLD, VOIDCODE_PROFILE: 't3code-v2' }])
    assert.equal(decide(files, { pointer: { ...pointer, failures: 9, failedAt: NOW - 13 * HOUR } }).moving, true)
  })

  test('the old folders are for that one start only', () => {
    const env = { VOIDCODE_HOME: OLD, VOIDCODE_PROFILE: 't3code-v2', OTHER: '1' }
    home.dropFallback(env, USER)
    assert.deepEqual(env, { OTHER: '1' })
    const kept = { VOIDCODE_HOME: OLD, VOIDCODE_PROFILE: 't3code-v2', VOID_MOVE_SKIP: '1' }
    home.dropFallback(kept, USER)
    assert.equal(kept.VOIDCODE_HOME, OLD)
    const half = { VOIDCODE_HOME: NEW, VOIDCODE_PROFILE: 't3code-v2' }
    home.dropFallback(half, USER)
    assert.deepEqual(half, {})
    const nearly = { VOIDCODE_HOME: NEW, VOIDCODE_PROFILE: 'void-code' }
    home.dropFallback(nearly, USER)
    assert.deepEqual(nearly, {}, 'only the profile could not go back')
    const own = { VOIDCODE_HOME: OLD }
    home.dropFallback(own, USER)
    assert.equal(own.VOIDCODE_HOME, OLD, "a user's own choice stays")
  })
})

test('what a finished move left is tried again when it is due', () => {
  const pointer = { state: 'committed', from: OLD, to: NEW, leftovers: [{ from: 'a', to: 'b' }], leftoversAt: NOW, pending: ['path'], retryAt: NOW + 1 }
  assert.deepEqual(decide(data(NEW), { pointer }).retry, { leftovers: true, jobs: false })
  assert.deepEqual(decide(data(NEW), { pointer: { ...pointer, leftoversAt: NOW + 1, retryAt: NOW } }).retry, { leftovers: false, jobs: true })
  const done = { ...pointer, state: 'done', leftovers: [], pending: [], purgeAfter: NOW - 1 }
  assert.deepEqual(decide(data(NEW), { pointer: done }).retry, { leftovers: false, jobs: true })
  // The folders belong to ~/.void; an app on another one leaves them alone.
  assert.equal(decide({}, { pointer, env: { VOIDCODE_HOME: path.resolve('/x') } }).retry.leftovers, false)
  assert.deepEqual(decide(data(NEW), { pointer, env: { VOID_PORT_BASE: '34860' } }).retry, { leftovers: false, jobs: false })
})

test('a test copy moves only with every folder in its test folder', () => {
  const files = data(OLD, '0.1.16-void.8')
  const inside = { VOID_PORT_BASE: '34860', VOID_MOVE_TEST: '1', VOID_MOVE_TEST_ROOT: USER }
  assert.equal(decide(files, { env: { VOID_PORT_BASE: '34860' } }).reason, 'test-copy')
  assert.equal(decide(files, { env: { ...inside, VOID_MOVE_TEST_ROOT: undefined } }).reason, 'test-copy')
  assert.equal(decide(files, { env: { ...inside, VOID_MOVE_TEST_ROOT: APPDATA } }).reason, 'test-copy')
  assert.equal(decide(files, { env: { ...inside, CLAUDE_CONFIG_DIR: path.resolve('/users/real/.claude') } }).reason, 'test-copy')
  assert.equal(decide(files, { env: inside }).moving, true)
})

test("T3 Code's settings do not reach Void Code; its own names do", () => {
  const env = {
    T3CODE_HOME: '/t3', T3CODE_PORT: '1', T3CODE_THREAD_ID: 'x', T3CODE_CLI_PATH: '/t3/bin/t3', T3CODE_LAN: '1', T3CODE_TELEMETRY_ENABLED: 'false',
    VOIDCODE_PORT: '4000', VOIDCODE_DISABLE_AUTO_UPDATE: 'true', VOIDCODE_THREAD_ID: 'no',
  }
  home.cleanEnvironment(env)
  assert.deepEqual(env, {
    T3CODE_HOME: '/t3', T3CODE_TELEMETRY_ENABLED: 'false', T3CODE_PORT: '4000', T3CODE_DISABLE_AUTO_UPDATE: 'true',
    VOIDCODE_PORT: '4000', VOIDCODE_DISABLE_AUTO_UPDATE: 'true', VOIDCODE_THREAD_ID: 'no',
  })
})

test('without Electron the file only offers its functions', () => {
  assert.deepEqual([home.moving, home.legacy, home.profileName], [false, null, process.env.VOIDCODE_PROFILE || 'void-code'])
})
