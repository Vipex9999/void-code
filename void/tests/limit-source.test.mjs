// Token Optimizer's usage limit source in T3 Code's settings (void/features/token-optimizer/limit-source.mjs).
// Every test works in its own temp folder; nothing here touches ~/.void, ~/.t3 or any port.
//   node --test void/tests/limit-source.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { blocked, inspect, isOurs, nudgeLimitSource, quotaUrl, sameQuotaUrl, settingsFile, SOURCE_ID, syncLimitSource, withSource } from '../features/token-optimizer/limit-source.mjs'

const NORMAL = {}
const COPY = { VOID_PORT_BASE: '31000' }

function t3Home({ userdata = true, settings } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-limits-'))
  const t3 = path.join(home, 'copy-t3')
  if (userdata) fs.mkdirSync(path.join(t3, 'userdata'), { recursive: true })
  if (settings !== undefined) fs.writeFileSync(settingsFile(t3), typeof settings === 'string' ? settings : JSON.stringify(settings, null, 2))
  return { home, t3 }
}
const read = t3 => JSON.parse(fs.readFileSync(settingsFile(t3), 'utf8'))

test('the URL follows the port block: the standard one, or a test copy\'s own', () => {
  assert.equal(quotaUrl(NORMAL), 'http://127.0.0.1:24861/quota')
  assert.equal(quotaUrl(COPY), 'http://127.0.0.1:31001/quota')
  assert.ok(isOurs({ kind: 'http', url: 'http://127.0.0.1:31001/quota' }))
  assert.ok(!isOurs({ kind: 'cliproxy', url: 'http://127.0.0.1:24861/quota' }))
  assert.ok(!isOurs({ kind: 'http', url: 'https://example.com/quota' }))
})

test('on: the entry goes in, every other setting and source stays as it was', async () => {
  const other = { kind: 'cliproxy', label: 'Hub', url: 'http://hub.example:8317', enabled: true }
  const { home, t3 } = t3Home({ settings: { theme: 'dark', unknownFuture: { a: [1, 2] }, usageLimitSources: { 'cliproxy-hub': other } } })
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: COPY, home }), { result: 'written' })
  const after = read(t3)
  assert.equal(after.theme, 'dark')
  assert.deepEqual(after.unknownFuture, { a: [1, 2] })
  assert.deepEqual(after.usageLimitSources['cliproxy-hub'], other)
  assert.deepEqual(after.usageLimitSources[SOURCE_ID], { kind: 'http', label: 'Void Code', url: 'http://127.0.0.1:31001/quota', enabled: true })
  assert.equal(inspect({ t3Home: t3, env: COPY }), 'present')
  // Again: nothing to change, the file is not written.
  const before = fs.statSync(settingsFile(t3)).mtimeMs
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: COPY, home }), { result: 'unchanged' })
  assert.equal(fs.statSync(settingsFile(t3)).mtimeMs, before)
  // Off: only our entry leaves.
  assert.deepEqual(await syncLimitSource({ want: false, t3Home: t3, env: COPY, home }), { result: 'written' })
  assert.deepEqual(read(t3).usageLimitSources, { 'cliproxy-hub': other })
  assert.equal(read(t3).theme, 'dark')
  assert.equal(fs.readdirSync(path.join(t3, 'userdata')).filter(f => f.endsWith('.tmp')).length, 0)
})

test('a missing settings file is made only for an entry to add; taking ours out leaves no empty list behind', async () => {
  const { home, t3 } = t3Home()
  assert.deepEqual(await syncLimitSource({ want: false, t3Home: t3, env: NORMAL, home }), { result: 'unchanged' })
  assert.ok(!fs.existsSync(settingsFile(t3)))
  assert.equal(inspect({ t3Home: t3, env: NORMAL }), 'absent')
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home }), { result: 'written' })
  assert.deepEqual(read(t3), { usageLimitSources: { [SOURCE_ID]: { kind: 'http', label: 'Void Code', url: 'http://127.0.0.1:24861/quota', enabled: true } } })
  assert.deepEqual(await syncLimitSource({ want: false, t3Home: t3, env: NORMAL, home }), { result: 'written' })
  assert.deepEqual(read(t3), {})
})

test('a start only moves our entry to the current port; what the user did in T3 Code stays', async () => {
  const mine = { kind: 'http', label: 'My limits', url: 'http://127.0.0.1:24861/quota', enabled: false }
  const { home, t3 } = t3Home({ settings: { usageLimitSources: { [SOURCE_ID]: mine } } })
  assert.equal(inspect({ t3Home: t3, env: NORMAL }), 'off')
  assert.equal(inspect({ t3Home: t3, env: COPY }), 'stale')
  // Same port: nothing to do, switched off and renamed stay.
  assert.deepEqual(await syncLimitSource({ mode: 'repair', t3Home: t3, env: NORMAL, home }), { result: 'unchanged' })
  // Another port: only the URL changes.
  assert.deepEqual(await syncLimitSource({ mode: 'repair', t3Home: t3, env: COPY, home }), { result: 'written' })
  assert.deepEqual(read(t3).usageLimitSources[SOURCE_ID], { ...mine, url: 'http://127.0.0.1:31001/quota' })
  // Restored by the user (option, switch or the check's button): on again, the user's name kept.
  assert.deepEqual(await syncLimitSource({ mode: 'add', t3Home: t3, env: COPY, home }), { result: 'written' })
  assert.deepEqual(read(t3).usageLimitSources[SOURCE_ID], { ...mine, url: 'http://127.0.0.1:31001/quota', enabled: true })
  assert.equal(inspect({ t3Home: t3, env: COPY }), 'present')
  // Removed in T3 Code: a start does not bring it back.
  fs.writeFileSync(settingsFile(t3), JSON.stringify({ theme: 'dark' }))
  assert.deepEqual(await syncLimitSource({ mode: 'repair', t3Home: t3, env: COPY, home }), { result: 'unchanged' })
  assert.deepEqual(read(t3), { theme: 'dark' })
  assert.equal(inspect({ t3Home: t3, env: COPY }), 'absent')
})

test('a file T3 Code could not use as it is, or a foreign entry under our id, is never touched', async () => {
  for (const settings of ['{ "theme": "dark", // mine\n }', '[]', '{"usageLimitSources": []}', '{ broken']) {
    const { home, t3 } = t3Home({ settings })
    assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home }), { result: 'skipped', reason: 'unreadable' })
    assert.equal(fs.readFileSync(settingsFile(t3), 'utf8'), settings)
    assert.equal(inspect({ t3Home: t3, env: NORMAL }), 'unreadable')
  }
  const foreign = { usageLimitSources: { [SOURCE_ID]: { kind: 'http', label: 'Mine', url: 'https://quota.example/api', enabled: true } } }
  const { home, t3 } = t3Home({ settings: foreign })
  for (const want of [true, false]) {
    assert.deepEqual(await syncLimitSource({ want, t3Home: t3, env: NORMAL, home }), { result: 'unchanged' })
    assert.deepEqual(read(t3), foreign)
  }
  assert.equal(inspect({ t3Home: t3, env: NORMAL }), 'taken')
})

test('the same URL added by hand under another id: no second entry, and ours steps aside', async () => {
  const byHand = { kind: 'http', url: 'http://127.0.0.1:24861/quota', enabled: true }
  const { home, t3 } = t3Home({ settings: { usageLimitSources: { 'http-127.0.0.1-24861': byHand } } })
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home }), { result: 'unchanged' })
  assert.deepEqual(read(t3).usageLimitSources, { 'http-127.0.0.1-24861': byHand })
  assert.equal(inspect({ t3Home: t3, env: NORMAL }), 'duplicate')
  const both = withSource({ usageLimitSources: { 'http-127.0.0.1-24861': byHand, [SOURCE_ID]: { ...byHand, label: 'Void Code' } } }, true, byHand.url)
  assert.deepEqual(both.usageLimitSources, { 'http-127.0.0.1-24861': byHand })
  // Written another way by hand: localhost or [::1] for 127.0.0.1, a trailing slash.
  for (const other of ['http://localhost:24861/quota', 'http://[::1]:24861/quota/', 'HTTP://LOCALHOST:24861/quota']) {
    const { home: h, t3: t } = t3Home({ settings: { usageLimitSources: { mine: { kind: 'http', url: other, enabled: true } } } })
    assert.deepEqual(await syncLimitSource({ want: true, t3Home: t, env: NORMAL, home: h }), { result: 'unchanged' }, other)
    assert.equal(inspect({ t3Home: t, env: NORMAL }), 'duplicate')
  }
  assert.ok(!sameQuotaUrl('http://127.0.0.1:24862/quota', 'http://127.0.0.1:24861/quota'))
  assert.ok(!sameQuotaUrl('http://127.0.0.1:24861/other', 'http://127.0.0.1:24861/quota'))
  assert.ok(!sameQuotaUrl('https://quota.example/quota', 'http://127.0.0.1:24861/quota'))
  assert.ok(!sameQuotaUrl('not a url', 'not a url'))
})

for (const name of ['.void', '.t3']) test(`a test copy never writes the real ~/${name}, and nothing is made where there is no data folder`, async () => {
  const { home } = t3Home({ userdata: false })
  const real = path.join(home, name)
  fs.mkdirSync(path.join(real, 'userdata'), { recursive: true })
  assert.equal(blocked({ t3Home: real, env: COPY, home }), 'test-copy')
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: real, env: COPY, home }), { result: 'skipped', reason: 'test-copy' })
  assert.ok(!fs.existsSync(settingsFile(real)))
  // A port block that is not usable stops it too; the normal app with its own folder may write.
  assert.equal(blocked({ t3Home: real, env: { VOID_PORT_BASE: 'nope' }, home }), 'ports')
  assert.equal(blocked({ t3Home: real, env: NORMAL, home }), null)
  const { t3 } = t3Home({ userdata: false })
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home }), { result: 'skipped', reason: 'none' })
  assert.ok(!fs.existsSync(t3))
})

test('inside a test copy HOME points at a temp folder: the real folders of the system account are still recognised', () => {
  // Only compares paths; nothing is read or written there.
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'void-limits-home-'))
  for (const name of ['.void', '.t3']) {
    assert.equal(blocked({ t3Home: path.join(os.userInfo().homedir, name), env: COPY, home: fakeHome }), 'test-copy')
    assert.equal(blocked({ t3Home: path.join(fakeHome, name), env: COPY, home: fakeHome }), 'test-copy')
  }
  assert.equal(blocked({ t3Home: path.join(fakeHome, 'copy-t3'), env: COPY, home: fakeHome }), null)
})

test('a refused rename (Windows, file open elsewhere) is tried again with a fresh read', async () => {
  const { home, t3 } = t3Home({ settings: { theme: 'dark' } })
  const rename = fs.renameSync
  let refused = 0
  fs.renameSync = (from, to) => {
    if (refused++ === 0) {
      // Meanwhile T3 Code saved a setting of its own: the retry must keep it.
      fs.writeFileSync(settingsFile(t3), JSON.stringify({ theme: 'light' }))
      throw Object.assign(new Error('busy'), { code: 'EPERM' })
    }
    return rename(from, to)
  }
  try {
    assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home, retryMs: 1 }), { result: 'written' })
  } finally {
    fs.renameSync = rename
  }
  assert.equal(read(t3).theme, 'light')
  assert.ok(read(t3).usageLimitSources[SOURCE_ID])
  assert.equal(fs.readdirSync(path.join(t3, 'userdata')).filter(f => f.endsWith('.tmp')).length, 0)
})

test('T3 Code saving between the read and the rename: its save is read again and kept, not overwritten', async () => {
  const { home, t3 } = t3Home({ settings: { theme: 'dark' } })
  const write = fs.writeFileSync
  let saved = false
  fs.writeFileSync = (file, ...rest) => {
    const out = write(file, ...rest)
    if (!saved && String(file).endsWith('.tmp')) {
      saved = true
      write(settingsFile(t3), JSON.stringify({ theme: 'light', fontSize: 15 }))
    }
    return out
  }
  try {
    assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home }), { result: 'written' })
  } finally {
    fs.writeFileSync = write
  }
  assert.ok(saved)
  assert.equal(read(t3).theme, 'light')
  assert.equal(read(t3).fontSize, 15)
  assert.ok(read(t3).usageLimitSources[SOURCE_ID])
  assert.equal(fs.readdirSync(path.join(t3, 'userdata')).filter(f => f.endsWith('.tmp')).length, 0)
})

test('a read-only settings file is not tried again and again', async () => {
  const { home, t3 } = t3Home({ settings: { theme: 'dark' } })
  fs.chmodSync(settingsFile(t3), 0o444)
  const rename = fs.renameSync
  let tries = 0
  fs.renameSync = () => {
    tries++
    throw Object.assign(new Error('denied'), { code: 'EPERM' })
  }
  try {
    const out = await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home, retryMs: 1 })
    assert.equal(out.result, 'failed')
  } finally {
    fs.renameSync = rename
    fs.chmodSync(settingsFile(t3), 0o644)
  }
  assert.equal(tries, 1)
  assert.deepEqual(read(t3), { theme: 'dark' })
})

test('the file keeps its mode, and a new one is owner-only (it can hold keys)', { skip: process.platform === 'win32' && 'no POSIX modes on Windows' }, async () => {
  const { home, t3 } = t3Home({ settings: { theme: 'dark' } })
  fs.chmodSync(settingsFile(t3), 0o600)
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home }), { result: 'written' })
  assert.equal(fs.statSync(settingsFile(t3)).mode & 0o777, 0o600)
  fs.chmodSync(settingsFile(t3), 0o640)
  assert.deepEqual(await syncLimitSource({ want: false, t3Home: t3, env: NORMAL, home }), { result: 'written' })
  assert.equal(fs.statSync(settingsFile(t3)).mode & 0o777, 0o640)
  const fresh = t3Home()
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: fresh.t3, env: NORMAL, home: fresh.home }), { result: 'written' })
  assert.equal(fs.statSync(settingsFile(fresh.t3)).mode & 0o777, 0o600)
})

test('a symlinked settings.json stays a link; the write lands in its target', async t => {
  const { home, t3 } = t3Home()
  const dotfiles = path.join(home, 'dotfiles')
  fs.mkdirSync(dotfiles)
  const real = path.join(dotfiles, 'settings.json')
  fs.writeFileSync(real, JSON.stringify({ theme: 'dark' }))
  try {
    fs.symlinkSync(real, settingsFile(t3), 'file')
  } catch (error) {
    // Windows without developer mode may not create links.
    return t.skip(`no symlinks here: ${error.code}`)
  }
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: NORMAL, home }), { result: 'written' })
  assert.ok(fs.lstatSync(settingsFile(t3)).isSymbolicLink())
  const target = JSON.parse(fs.readFileSync(real, 'utf8'))
  assert.equal(target.theme, 'dark')
  assert.ok(target.usageLimitSources[SOURCE_ID])
  assert.equal(fs.readdirSync(dotfiles).filter(f => f.endsWith('.tmp')).length, 0)
})

test('made to read again: our entry goes out and comes back as it was; switched off in between, it stays out', async () => {
  const mine = { kind: 'http', label: 'My limits', url: 'http://127.0.0.1:24861/quota', enabled: true }
  const { home, t3 } = t3Home({ settings: { theme: 'dark', usageLimitSources: { [SOURCE_ID]: mine } } })
  const seen = []
  const write = fs.renameSync
  fs.renameSync = (from, to) => {
    write(from, to)
    seen.push(JSON.parse(fs.readFileSync(to, 'utf8')).usageLimitSources?.[SOURCE_ID] ?? null)
  }
  try {
    assert.deepEqual(await nudgeLimitSource({ t3Home: t3, env: NORMAL, home, gapMs: 1 }), { result: 'written' })
  } finally {
    fs.renameSync = write
  }
  assert.deepEqual(seen, [null, mine])
  assert.deepEqual(read(t3), { theme: 'dark', usageLimitSources: { [SOURCE_ID]: mine } })

  assert.deepEqual(await nudgeLimitSource({ t3Home: t3, env: NORMAL, home, gapMs: 1, stillWanted: () => false }), { result: 'written' })
  assert.deepEqual(read(t3), { theme: 'dark' })
  // Nothing of ours, or switched off by the user: nothing is touched.
  assert.deepEqual(await nudgeLimitSource({ t3Home: t3, env: NORMAL, home, gapMs: 1 }), { result: 'unchanged' })
  fs.writeFileSync(settingsFile(t3), JSON.stringify({ usageLimitSources: { [SOURCE_ID]: { ...mine, enabled: false } } }))
  assert.deepEqual(await nudgeLimitSource({ t3Home: t3, env: NORMAL, home, gapMs: 1 }), { result: 'unchanged' })
})

test('the extension: off by default, follows its option and its switch, and shows a check while the option is on', async () => {
  const { default: extension, limitTimings } = await import('../features/token-optimizer/extension.mjs')
  // No timers here; the look after a write has its own test below.
  Object.assign(limitTimings, { confirmMs: 0, firstReadMs: 0 })
  const option = extension.options.find(o => o.id === 'limitsInApp')
  assert.equal(option.default, false)
  assert.ok(option.label.en && option.label.de && option.description.en && option.description.de)

  const { t3 } = t3Home()
  const state = { enabled: true, option: false }
  const ctx = {
    paths: { base: t3, claude: path.join(t3, 'no-claude') },
    enabled: () => state.enabled,
    option: id => (id === 'limitsInApp' ? state.option : false),
    text: (en, de) => ({ en, de: de ?? en }),
    findClaude: () => null,
    findPython: async () => null,
    addToPath: () => {},
    readJson: () => null,
  }
  const entry = () => (fs.existsSync(settingsFile(t3)) ? read(t3).usageLimitSources?.[SOURCE_ID] : undefined)

  await extension.onOptionChange(ctx, 'limitsInApp', false)
  assert.equal(entry(), undefined)
  assert.ok(!(await extension.checks(ctx)).some(c => c.id === 'limits-source'))

  state.option = true
  await extension.onOptionChange(ctx, 'limitsInApp', true)
  assert.equal(entry()?.url, quotaUrl())
  const check = (await extension.checks(ctx)).find(c => c.id === 'limits-source')
  assert.equal(check.state, 'ok')
  assert.equal(check.required, false)

  state.enabled = false
  await extension.onEnabledChange(ctx, false)
  assert.equal(entry(), undefined)
  state.enabled = true
  await extension.onEnabledChange(ctx, true)
  assert.equal(entry()?.url, quotaUrl())

  // Removed by hand in the settings: the check says so and offers to add it again.
  fs.writeFileSync(settingsFile(t3), '{}')
  const missing = (await extension.checks(ctx)).find(c => c.id === 'limits-source')
  assert.equal(missing.state, 'warning')
  assert.equal(missing.action, 'add-limits-source')
  await extension.actions['add-limits-source'].run(ctx, { progress() {}, log() {} })
  assert.equal(entry()?.url, quotaUrl())

  // Switched off there: the check says so, the button switches it on again.
  fs.writeFileSync(settingsFile(t3), JSON.stringify({ usageLimitSources: { [SOURCE_ID]: { ...entry(), enabled: false } } }))
  const off = (await extension.checks(ctx)).find(c => c.id === 'limits-source')
  assert.equal(off.state, 'warning')
  assert.equal(off.action, 'add-limits-source')
  await extension.actions['add-limits-source'].run(ctx, { progress() {}, log() {} })
  assert.equal(entry()?.enabled, true)

  // T3 Code's data folder missing: its own text, not "this copy".
  const gone = { ...ctx, paths: { ...ctx.paths, base: path.join(t3, 'missing') } }
  const none = (await extension.checks(gone)).find(c => c.id === 'limits-source')
  assert.equal(none.state, 'skipped')
  assert.match(none.detail.en, /data folder/)

  state.option = false
  await extension.onOptionChange(ctx, 'limitsInApp', false)
  assert.deepEqual(read(t3), {})
})

test('the extension looks once more after a write: an older save of T3 Code\'s that dropped the entry is undone', async () => {
  const { default: extension, limitTimings } = await import('../features/token-optimizer/extension.mjs')
  const { t3 } = t3Home({ settings: { theme: 'dark' } })
  const state = { enabled: true, option: true }
  const ctx = {
    paths: { base: t3, claude: path.join(t3, 'no-claude') },
    enabled: () => state.enabled,
    option: id => (id === 'limitsInApp' ? state.option : false),
    text: (en, de) => ({ en, de: de ?? en }),
    findClaude: () => null,
  }
  Object.assign(limitTimings, { confirmMs: 30, firstReadMs: 0 })
  try {
    await extension.onOptionChange(ctx, 'limitsInApp', true)
    assert.ok(read(t3).usageLimitSources?.[SOURCE_ID])
    // T3 Code's save, from what it read before ours.
    fs.writeFileSync(settingsFile(t3), JSON.stringify({ theme: 'light' }))
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(read(t3).theme, 'light')
    assert.equal(read(t3).usageLimitSources?.[SOURCE_ID]?.url, quotaUrl())

    // A newer change wins over the look of an older one.
    await extension.onOptionChange(ctx, 'limitsInApp', true)
    state.option = false
    await extension.onOptionChange(ctx, 'limitsInApp', false)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.deepEqual(read(t3), { theme: 'light' })
  } finally {
    Object.assign(limitTimings, { confirmMs: 0 })
  }
})
