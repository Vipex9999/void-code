// The tests themselves: none of them can reach the user's own folders (lib/isolate.mjs), and every test file that
// loads Void Code's modules uses it, first of all.
//   node --test void/tests/isolation.test.mjs
import { assertOutsideRealFolders, home, root, voidHome } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const account = os.userInfo().homedir

test('the environment of a test names only throwaway folders', () => {
  assert.equal(os.homedir(), home)
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'VOIDCODE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME']) {
    assert.ok(process.env[name] === home || process.env[name].startsWith(home + path.sep), `${name}=${process.env[name]}`)
  }
  assert.equal(process.env.VOIDCODE_HOME, voidHome)
  for (const name of ['T3CODE_HOME', 'T3CODE_THREAD_ID', 'VOID_THREAD_ID', 'VOID_PORT_BASE']) assert.equal(process.env[name], undefined, name)
})

test("a write in one of the user's real folders throws before it happens", () => {
  for (const folder of ['.void', '.t3', '.claude', '.codex', '.gemini']) {
    const file = path.join(account, folder, 'void-test-must-not-exist')
    // The check itself first: should it ever fail, nothing below runs.
    assert.throws(() => assertOutsideRealFolders(file), /user's own folder/, folder)
    assert.throws(() => fs.writeFileSync(file, 'x'), /user's own folder/)
    assert.throws(() => writeFileSync(file, 'x'), /user's own folder/)
    assert.throws(() => fs.mkdirSync(path.join(account, folder, 'void-test-must-not-exist', 'deep'), { recursive: true }), /user's own folder/)
    assert.throws(() => fs.promises.writeFile(file, 'x'), /user's own folder/)
    assert.throws(() => fs.renameSync(path.join(root, 'nothing'), file), /user's own folder/)
    assert.equal(fs.existsSync(file), false)
  }
  fs.writeFileSync(path.join(root, 'ok'), 'x')
})

test('every test that loads or starts a module of Void Code isolates itself before anything else', () => {
  for (const name of fs.readdirSync(import.meta.dirname).filter(file => file.endsWith('.test.mjs'))) {
    const source = fs.readFileSync(path.join(import.meta.dirname, name), 'utf8')
    // The tests of the move and of the installer give their steps every folder themselves.
    if (/^(move|home|installer)/.test(name) || !/['"`]\.\.\/(extensions|features|desktop)\/|pathToFileURL\(/.test(source)) continue
    const first = /^import .*$/m.exec(source)?.[0] ?? ''
    assert.match(first, /'\.\/lib\/isolate\.mjs'/, `${name}: import './lib/isolate.mjs' must come first`)
  }
})
