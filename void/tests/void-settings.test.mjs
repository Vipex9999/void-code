// Z6: the version shown on "About Void Code". Void Code sends no usage data, so it keeps no setting for it.
import './lib/isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildInfo, createVoidSettings } from '../extensions/void-settings.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'void-settings-'))

test('the window reads the version and the base through the host', () => {
  const dir = tmp()
  const whatsNewFile = path.join(dir, 'whats-new.json')
  fs.writeFileSync(whatsNewFile, JSON.stringify({ current: '0.1.16-void.7', upstream: 'v0.1.16', next: [] }))
  const settings = createVoidSettings({ whatsNewFile })
  assert.deepEqual(settings.handle('GET', ['v1', 'about'], null), [200, { ok: true, version: '0.1.16-void.7', upstream: '0.1.16' }])
  assert.equal(settings.handle('POST', ['v1', 'about'], {})[0], 405)
  assert.equal(settings.handle('POST', ['v1', 'settings'], { telemetry: true }), null)
  assert.equal(settings.handle('GET', ['v1', 'extensions'], null), null)
})

test('a build without stamped version says nothing rather than something wrong', () => {
  assert.deepEqual(buildInfo(path.join(tmp(), 'missing.json')), { version: null, upstream: null })
})

test('nothing in Void Code turns usage data on', () => {
  const root = path.resolve(import.meta.dirname, '..')
  assert.equal(fs.existsSync(path.join(root, 'desktop', 'telemetry.cjs')), false)
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'apply-dist.mjs'), 'utf8'), /telemetry/i)
  const source = fs.readFileSync(path.join(root, 'apply-source.mjs'), 'utf8')
  assert.match(source, /const enabledAtStartup =\\n {4}\(false as boolean\) && /)
})
