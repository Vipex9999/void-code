// Z5, Z6: Void Code's own settings (usage data for T3 Code) and the version shown on "About Void Code".
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'

import { buildInfo, createVoidSettings, readVoidSettings, writeVoidSettings } from '../extensions/void-settings.mjs'

process.env.VOID_TELEMETRY_TEST = '1'
const require = createRequire(import.meta.url)
const { applyTelemetry, telemetryWanted } = require('../desktop/telemetry.cjs')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'void-settings-'))

test('usage data is off until the user turns it on', () => {
  const dir = tmp()
  const file = path.join(dir, 'void', 'settings.json')
  assert.deepEqual(readVoidSettings(file), { telemetry: false })
  assert.deepEqual(writeVoidSettings(file, { telemetry: true }), { telemetry: true })
  assert.deepEqual(readVoidSettings(file), { telemetry: true })
  fs.writeFileSync(file, '{ not json')
  assert.deepEqual(readVoidSettings(file), { telemetry: false })
})

test('the desktop app sets the variable only with the switch on, and never over the user\'s own value', () => {
  assert.equal(applyTelemetry({}, false), null)
  const on = {}
  assert.equal(applyTelemetry(on, true), 'true')
  assert.equal(on.T3CODE_TELEMETRY_ENABLED, 'true')
  assert.equal(applyTelemetry({ T3CODE_TELEMETRY_ENABLED: 'false' }, true), 'false')
  const dir = tmp()
  const file = path.join(dir, 'settings.json')
  assert.equal(telemetryWanted(file), false)
  fs.writeFileSync(file, JSON.stringify({ telemetry: true }))
  assert.equal(telemetryWanted(file), true)
  fs.writeFileSync(file, JSON.stringify({ telemetry: 'yes' }))
  assert.equal(telemetryWanted(file), false)
})

test('the window reads the version and changes the switch through the host', () => {
  const dir = tmp()
  const whatsNewFile = path.join(dir, 'whats-new.json')
  fs.writeFileSync(whatsNewFile, JSON.stringify({ current: '0.1.16-void.7', upstream: 'v0.1.16', next: [] }))
  const settings = createVoidSettings({ file: path.join(dir, 'void', 'settings.json'), whatsNewFile })
  assert.deepEqual(settings.handle('GET', ['v1', 'about'], null), [200, { ok: true, version: '0.1.16-void.7', upstream: '0.1.16', telemetry: false }])
  assert.deepEqual(settings.handle('POST', ['v1', 'settings'], { telemetry: true }), [200, { ok: true, telemetry: true }])
  assert.equal(settings.handle('POST', ['v1', 'settings'], { telemetry: 'on' })[0], 400)
  assert.equal(settings.handle('DELETE', ['v1', 'settings'], null)[0], 405)
  assert.equal(settings.handle('GET', ['v1', 'extensions'], null), null)
  assert.equal(settings.handle('GET', ['v1', 'about'], null)[1].telemetry, true)
})

test('a build without stamped version says nothing rather than something wrong', () => {
  assert.deepEqual(buildInfo(path.join(tmp(), 'missing.json')), { version: null, upstream: null })
})
