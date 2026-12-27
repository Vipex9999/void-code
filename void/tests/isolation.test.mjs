// The tests themselves: none of them can reach the user's own folders (lib/isolate.mjs), and every test file that
// loads Void Code's modules uses it, first of all.
//   node --test void/tests/isolation.test.mjs
import { assertOutsideRealFolders, home, root, voidHome } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { writeFileSync } from 'node:fs'
import { link, open } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const account = os.userInfo().homedir

test('the environment of a test names only throwaway folders', () => {
  assert.equal(os.homedir(), home)
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'VOIDCODE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XDG_CONFIG_HOME']) {
    assert.ok(process.env[name] === home || process.env[name].startsWith(home + path.sep), `${name}=${process.env[name]}`)
  }
  assert.equal(process.env.VOIDCODE_HOME, voidHome)
  for (const name of ['T3CODE_HOME', 'T3CODE_THREAD_ID', 'VOID_THREAD_ID', 'VOID_PORT_BASE']) assert.equal(process.env[name], undefined, name)
})

test("the ports of the user's own app can neither be taken nor asked", async () => {
  // On nothing first: should the check ever be gone, no port is touched and nothing below runs.
  for (const target of [net.Server.prototype.listen, net.Socket.prototype.connect]) {
    for (const args of [[24862, '127.0.0.1'], [{ port: 24860 }], [[{ port: '24863' }, null]], [24864]]) assert.throws(() => target.apply(null, args), /user's own app/)
  }
  assert.throws(() => http.createServer().listen(24862, '127.0.0.1'), /user's own app/)
  await assert.rejects(fetch('http://127.0.0.1:24861/'), error => /user's own app/.test(error.cause?.message))
  const server = http.createServer((req, res) => res.end('ok')).listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  assert.equal(await (await fetch(`http://127.0.0.1:${server.address().port}/`)).text(), 'ok')
  server.closeAllConnections()
  server.close()
})

test("a write in one of the user's real folders throws before it happens", () => {
  for (const folder of ['.void', '.t3', '.claude', '.codex', '.gemini', '.agents', path.join('.config', 'opencode')]) {
    const file = path.join(account, folder, 'void-test-must-not-exist')
    // The check itself first: should it ever fail, nothing below runs.
    assert.throws(() => assertOutsideRealFolders(file), /user's own folder/, folder)
    assert.throws(() => fs.writeFileSync(file, 'x'), /user's own folder/)
    assert.throws(() => writeFileSync(file, 'x'), /user's own folder/)
    assert.throws(() => fs.mkdirSync(path.join(account, folder, 'void-test-must-not-exist', 'deep'), { recursive: true }), /user's own folder/)
    assert.throws(() => fs.promises.writeFile(file, 'x'), /user's own folder/)
    assert.throws(() => fs.renameSync(path.join(root, 'nothing'), file), /user's own folder/)
    assert.throws(() => fs.symlinkSync(root, file, 'junction'), /user's own folder/)
    assert.throws(() => fs.promises.symlink(root, file, 'junction'), /user's own folder/)
    assert.throws(() => fs.promises.rmdir(file), /user's own folder/)
    assert.throws(() => fs.openSync(file, 'a'), /user's own folder/)
    assert.throws(() => fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT), /user's own folder/)
    assert.throws(() => fs.promises.open(file, 'w'), /user's own folder/)
    assert.throws(() => fs.open(file, 'r+', () => {}), /user's own folder/)
    // By name too, and with a number for the mode: this is how a module writes a file it only then puts in place.
    for (const mode of ['w', 'wx', 'a', 'r+', fs.constants.O_RDWR]) assert.throws(() => open(file, mode), /user's own folder/, String(mode))
    // A second name for a file: neither one there, nor one here for the user's own file.
    for (const make of [fs.linkSync, fs.promises.link, link]) {
      assert.throws(() => make(path.join(root, 'nothing'), file), /user's own folder/)
      assert.throws(() => make(file, path.join(root, 'second-name')), /user's own folder/)
    }
    assert.throws(() => fs.mkdtempSync(file), /user's own folder/)
    assert.equal(fs.existsSync(file), false)
  }
  assert.throws(() => assertOutsideRealFolders(path.join(account, '.claude.json')), /user's own folder/)
  fs.writeFileSync(path.join(root, 'ok'), 'x')
})

test("a link never leads a write into the user's folders, and removing a link is allowed", () => {
  // The check itself first: should it ever fail, no link is made.
  const agents = path.join(account, '.agents', 'skills')
  assert.throws(() => assertOutsideRealFolders(path.join(agents, 'x')), /user's own folder/)
  assert.throws(() => fs.symlinkSync(agents, path.join(root, 'to-agents'), 'junction'), /user's own folder/)
  assert.equal(fs.existsSync(path.join(root, 'to-agents')), false)
  const target = path.join(root, 'target')
  fs.mkdirSync(target)
  fs.writeFileSync(path.join(target, 'keep'), 'x')
  fs.symlinkSync(target, path.join(root, 'link'), 'junction')
  fs.writeFileSync(path.join(root, 'link', 'new'), 'x')
  fs.unlinkSync(path.join(root, 'link'))
  assert.deepEqual(fs.readdirSync(target).sort(), ['keep', 'new'])
})

test("removing, moving or linking a folder above the user's folders is stopped too, making one is not", () => {
  for (const folder of [account, path.join(account, '.config'), path.join(account, 'AppData', 'Roaming'), path.parse(account).root]) {
    assert.throws(() => assertOutsideRealFolders(folder, { whole: true }), /user's own folder/, folder)
    assert.doesNotThrow(() => assertOutsideRealFolders(folder), folder)
  }
  // Calls that could not do anything to a folder with something in it, should the check ever fail.
  assert.throws(() => fs.rmSync(account), /user's own folder/)
  assert.throws(() => fs.rmdirSync(account), /user's own folder/)
  assert.throws(() => fs.promises.rm(account), /user's own folder/)
  assert.throws(() => fs.renameSync(account, path.join(account, 'x')), /user's own folder/)
  assert.throws(() => fs.symlinkSync(account, path.join(root, 'to-home'), 'junction'), /user's own folder/)
  assert.equal(fs.existsSync(path.join(root, 'to-home')), false)
})

test("a write through a link that is there already throws, with a throwaway folder in the place of the user's", () => {
  const real = path.join(root, 'pretend-real')
  fs.mkdirSync(real)
  const link = path.join(root, 'leads-there')
  fs.symlinkSync(real, link, 'junction')
  const script = path.join(root, 'through-a-link.mjs')
  fs.writeFileSync(script, `
    import ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, 'lib', 'isolate.mjs')).href)}
    import fs from 'node:fs'
    const attempt = write => { try { write(); return 'written' } catch (error) { return /user's own folder/.test(error.message) ? 'stopped' : error.message } }
    const link = ${JSON.stringify(link)}
    console.log(attempt(() => fs.writeFileSync(link + '/file', 'x')), attempt(() => fs.mkdirSync(link + '/a/b', { recursive: true })), attempt(() => fs.unlinkSync(link)))
  `)
  const run = spawnSync(process.execPath, [script], { encoding: 'utf8', env: { ...process.env, VOIDCODE_HOME: real } })
  assert.equal(run.stdout.trim(), 'stopped stopped written', run.stderr)
  assert.deepEqual(fs.readdirSync(real), [])
})

test('reading is allowed and changes nothing', async () => {
  // A file that is not there: the answer comes from the disk, not from the check.
  const file = path.join(account, '.agents', 'void-test-must-not-exist')
  assert.throws(() => fs.openSync(file, 'r'), { code: 'ENOENT' })
  assert.throws(() => fs.openSync(file), { code: 'ENOENT' })
  assert.throws(() => fs.readFileSync(file), { code: 'ENOENT' })
  await assert.rejects(open(file, 'r'), { code: 'ENOENT' })
  await assert.rejects(open(file), { code: 'ENOENT' })
  assert.equal(fs.existsSync(file), false)
  const own = path.join(root, 'own')
  fs.writeFileSync(own, 'x')
  const fd = fs.openSync(own, 'r')
  assert.equal(fs.readFileSync(fd, 'utf8'), 'x')
  fs.closeSync(fd)
})

test('in a release a test file that never ends fails with its name and with what kept it; the others are left alone', () => {
  const file = (name, code) => (fs.writeFileSync(path.join(root, name), `import { test } from 'node:test'\ntest('done', () => {})\n${code}`), path.join(root, name))
  const files = [file('stays.test.mjs', "import net from 'node:net'\nnet.createServer().listen(0, '127.0.0.1')"), file('ends.test.mjs', '')]
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  const run = spawnSync(process.execPath, ['--test', '--import', pathToFileURL(path.join(import.meta.dirname, 'lib', 'ends.mjs')).href, ...files], { encoding: 'utf8', env: { ...env, VOID_TEST_MINUTES: '0.03' } })
  assert.equal(run.status, 1, run.stdout)
  assert.match(run.stdout + run.stderr, /stays\.test\.mjs is still running after 0\.03 minutes, kept by: .*TCPServerWrap/)
  assert.doesNotMatch(run.stdout + run.stderr, /ends\.test\.mjs is still running/)
  assert.match(run.stdout, /fail 1\b/)
  // Every place that runs the tests for a release has it in front.
  const release = fs.readFileSync(path.join(import.meta.dirname, '..', '..', '.github', 'workflows', 'release.yml'), 'utf8')
  const starts = release.split('\n').filter(line => /node --test\b/.test(line))
  assert.ok(starts.length >= 3)
  for (const line of starts) assert.match(line, /node --test --import \S+\/lib\/ends\.mjs /)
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
