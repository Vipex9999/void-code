// A user name can have an umlaut, and then every path of Void Code has one. In Node 24.13 on Windows fs.rmSync leaves
// such files where they are without an error, and fs.cpSync ends the whole program. What Void Code deletes and copies
// has to work there all the same; nothing here touches the user's own folders.
//   node --test void/tests/umlaut-paths.test.mjs
import { root } from './lib/isolate.mjs'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createSystemVoice } from '../features/telegram/lib/systemvoice.mjs'
import { createT3Client } from '../features/telegram/lib/t3client.mjs'
import { createVoice } from '../features/telegram/lib/voice.mjs'
import { settingsFile, SOURCE_ID, syncLimitSource } from '../features/token-optimizer/limit-source.mjs'
import * as runtime from '../extensions/runtime.mjs'
import { createFakeT3 } from './fixtures/telegram/fake-t3.mjs'

const HOME = path.join(root, 'Jürgen Größe')
let count = 0
const freshDir = () => {
  const dir = path.join(HOME, String(++count))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
// Not rmSync, for the reason above.
after(() => fs.promises.rm(HOME, { recursive: true, force: true, maxRetries: 3 }))

const put = (file, text = 'x') => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

test('nothing Void Code ships uses the two calls that fail there', () => {
  const void_ = path.join(import.meta.dirname, '..')
  const found = []
  for (const folder of ['desktop', 'extensions', 'features']) {
    for (const name of fs.readdirSync(path.join(void_, folder), { recursive: true })) {
      if (!/\.(mjs|cjs|js)$/.test(name)) continue
      fs.readFileSync(path.join(void_, folder, name), 'utf8').split('\n').forEach((line, i) => {
        if (/\b(rmSync|cpSync)\b/.test(line.replace(/\/\/.*/, ''))) found.push(`${folder}/${name}:${i + 1}`)
      })
    }
  }
  assert.deepEqual(found, [])
})

test('Telegram: the text for the Windows voice, its sound file and old spoken answers go', async () => {
  const dir = freshDir()
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} })
    setImmediate(() => child.emit('close', 1))
    return child
  }
  const system = createSystemVoice({ dir, platform: 'win32', spawn })
  const t3 = { http: async () => ({ ok: false, status: 404 }) }
  await assert.rejects(system.say('private words', { outFile: path.join(dir, 'a.wav') }), /PowerShell exited 1/)
  // A sound file that cannot be read is an error, and it goes too.
  const broken = { supported: true, say: async (text, { outFile }) => put(outFile, 'no sound') }
  assert.equal((await createVoice({ t3, systemVoice: broken, dir }).speak('Hallo.')).ok, false)
  assert.deepEqual(fs.readdirSync(dir).filter(name => name !== 'say.ps1'), [])
  put(path.join(dir, 'answer-old.ogg'))
  fs.utimesSync(path.join(dir, 'answer-old.ogg'), 1000, 1000)
  createVoice({ t3, dir }).sweep()
  assert.deepEqual(fs.readdirSync(dir).filter(name => name !== 'say.ps1'), [])
})

test('Telegram: the note about its own session at T3 goes when it is given back', async t => {
  const home = freshDir()
  const data = path.join(home, 'telegram')
  const fake = await createFakeT3({ home })
  t.after(() => fake.close())
  const client = createT3Client({ paths: { t3: home, data }, execPath: process.execPath, binPath: path.join(import.meta.dirname, 'fixtures', 'telegram', 'fake-t3.mjs') })
  client.start()
  for (const end = Date.now() + 20_000; client.state !== 'ready' && Date.now() < end; ) await new Promise(resolve => setTimeout(resolve, 20))
  const note = path.join(data, 't3-session.json')
  assert.ok(fs.existsSync(note), client.state)
  await client.stop()
  assert.equal(fs.existsSync(note), false)
})

test('Token Optimizer: no half-written settings file stays', async () => {
  const home = freshDir()
  const file = settingsFile(home)
  put(file, '{}')
  const rename = fs.renameSync
  let refused = 0
  fs.renameSync = (from, to) => {
    if (to === file && refused++ < 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return rename(from, to)
  }
  try {
    assert.deepEqual(await syncLimitSource({ want: true, t3Home: home, env: {}, home }), { result: 'written' })
  } finally {
    fs.renameSync = rename
  }
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).usageLimitSources[SOURCE_ID])
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)])
})

/** What the extension host gives an extension, with a marketplace of its own and a Claude that agrees to everything. */
function context(home, plugins = []) {
  const claude = path.join(home, '.claude')
  return {
    paths: { ...runtime.paths, home, claude, data: path.join(home, '.void', 'void', 'feature') },
    enabled: () => true,
    option: () => false,
    text: runtime.text,
    readJson: runtime.readJson,
    writeJson: runtime.writeJson,
    copyFolder: runtime.copyFolder,
    findClaude: () => 'claude',
    findPython: async () => null,
    run: async () => ({ code: 0, stdout: JSON.stringify(plugins), stderr: '' }),
    claudePlugin: async () => null,
    claudeJson: async () => ({}),
    marketplace: { name: 'void-code', root: () => path.join(home, 'marketplace'), put: () => {}, ensureInClaude: async () => {} },
  }
}
const op = { log: () => {}, progress: () => {} }

test('Token Optimizer: a newer copy takes the place of the older one, and the history of the original comes along', async () => {
  const home = freshDir()
  const mod = await import('../features/token-optimizer/extension.mjs')
  Object.assign(mod.retireSystem, { platform: 'win32', env: {}, portFree: async () => true, portWaitMs: 0, portPollMs: 0, testCopy: () => true })
  const version = runtime.readJson(path.join(import.meta.dirname, '../features/token-optimizer/plugin/.claude-plugin/plugin.json')).version
  const copy = path.join(home, 'marketplace', 'plugins', 'token-optimizer')
  put(path.join(copy, 'VENDOR.json'), '{"version":"0.0.1"}')
  put(path.join(copy, 'hooks', 'gone.json'))
  const data = path.join(home, '.claude', 'plugins', 'data')
  put(path.join(data, 'token-optimizer-alexgreensh-token-optimizer', 'data', 'trends.db'), 'history')
  await mod.default.actions['install-plugin'].run(context(home, [{ id: 'token-optimizer@void-code', version, enabled: true, installPath: copy }]), op)
  assert.equal(fs.existsSync(path.join(copy, 'hooks', 'gone.json')), false, 'nothing of the older copy stays')
  assert.equal(runtime.readJson(path.join(copy, '.claude-plugin', 'plugin.json')).version, version)
  assert.equal(fs.readFileSync(path.join(data, 'token-optimizer-void-code', 'data', 'trends.db'), 'utf8'), 'history')
})

test("Computer Use: Claude's plugin is written anew, and older engines go", async () => {
  const home = freshDir()
  const mod = await import('../features/computer-use/extension.mjs')
  const plugin = path.join(home, 'marketplace', 'plugins', 'void-computer')
  put(path.join(plugin, 'left-over.json'))
  await mod.default.actions['install-claude'].run(context(home), op)
  assert.deepEqual(fs.readdirSync(plugin).sort(), ['.claude-plugin', '.mcp.json'])

  const windows = await import('../features/computer-use/engine/windows.mjs')
  const before = process.env.WINDIR
  process.env.WINDIR = path.join(home, 'Windows')
  try {
    put(path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'))
    const engines = path.join(home, 'engine')
    put(path.join(engines, 'old', 'VoidComputer.exe'))
    const exe = windows.engineExe(engines)
    await windows.build(engines, { run: async () => (put(exe), { code: 0 }) })
    assert.deepEqual(fs.readdirSync(engines), [path.basename(path.dirname(exe))])
  } finally {
    if (before === undefined) delete process.env.WINDIR
    else process.env.WINDIR = before
  }
})
