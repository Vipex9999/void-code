// Token Optimizer's usage limit source in T3 Code's settings (void/features/token-optimizer/limit-source.mjs).
// Every test works in its own temp folder; nothing here touches ~/.t3 or any port.
//   node --test void/tests/limit-source.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { blocked, inspect, isOurs, quotaUrl, settingsFile, SOURCE_ID, syncLimitSource, withSource } from '../features/token-optimizer/limit-source.mjs'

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

test('an old URL or a switched-off entry of ours is brought up to date', async () => {
  const { home, t3 } = t3Home({ settings: { usageLimitSources: { [SOURCE_ID]: { kind: 'http', label: 'Void Code', url: 'http://127.0.0.1:24861/quota', enabled: false } } } })
  assert.equal(inspect({ t3Home: t3, env: COPY }), 'stale')
  assert.deepEqual(await syncLimitSource({ want: true, t3Home: t3, env: COPY, home }), { result: 'written' })
  assert.deepEqual(read(t3).usageLimitSources[SOURCE_ID], { kind: 'http', label: 'Void Code', url: 'http://127.0.0.1:31001/quota', enabled: true })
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
})

test('a test copy never writes the real ~/.t3, and nothing is made where T3 Code has no data folder', async () => {
  const { home } = t3Home({ userdata: false })
  const real = path.join(home, '.t3')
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

test('the extension: off by default, follows its option and its switch, and shows a check while the option is on', async () => {
  const { default: extension } = await import('../features/token-optimizer/extension.mjs')
  const option = extension.options.find(o => o.id === 'limitsInApp')
  assert.equal(option.default, false)
  assert.ok(option.label.en && option.label.de && option.description.en && option.description.de)

  const { t3 } = t3Home()
  const state = { enabled: true, option: false }
  const ctx = {
    paths: { t3, claude: path.join(t3, 'no-claude') },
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

  state.option = false
  await extension.onOptionChange(ctx, 'limitsInApp', false)
  assert.deepEqual(read(t3), {})
})
