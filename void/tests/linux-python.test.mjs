// Token Optimizer needs Python: on Windows Void Code installs it, on Linux the user does with the package manager.
//   node --test void/tests/linux-python.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pythonCheck } from '../features/token-optimizer/extension.mjs'

const ctx = { text: (en, de) => ({ en, de }) }
const LINUX = { platform: 'linux', electron: '40.0.0' }
const WINDOWS = { platform: 'win32', electron: '40.0.0' }

test('on Linux without Python the row says how to get it, names no winget and offers no button', () => {
  const row = pythonCheck(ctx, null, LINUX)
  assert.deepEqual([row.state, row.required, row.action], ['missing', true, null])
  assert.deepEqual(row.detail, { en: 'Python 3 is missing. Install it with your package manager.', de: 'Python 3 fehlt. Installiere es über deine Paketverwaltung.' })
  assert.doesNotMatch(JSON.stringify(row), /winget|Windows|Void Code install/i)
})

test('with Python it is in place on both', () => {
  for (const system of [LINUX, WINDOWS]) {
    const row = pythonCheck(ctx, { version: '3.12.3', executable: '/usr/bin/python3' }, system)
    assert.deepEqual([row.state, row.action, row.detail.en, row.tech.en], ['ok', null, 'Installed.', 'Python 3.12.3: /usr/bin/python3'])
  }
})

test('on Windows Void Code installs it as before, and its server in the WSL says what it always said', () => {
  const windows = pythonCheck(ctx, null, WINDOWS)
  assert.equal(windows.action, 'install-python')
  assert.match(windows.tech.en, /winget/)
  assert.match(windows.description.de, /Void Code installiert es für dich/)
  assert.deepEqual(pythonCheck(ctx, null, { platform: 'linux', electron: undefined }), { ...windows, action: null })
})
