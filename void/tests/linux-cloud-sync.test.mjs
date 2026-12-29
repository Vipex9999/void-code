// Cloud Sync in Void Code's app on Linux: the key and the way into the cloud lie in the user's keyring or nowhere, what
// Windows has stored stays readable there, a server in the WSL starts nothing, and threads go between Windows and Linux
// both ways. The keyring is lib/fake-keyring.mjs, the PCs are those of fixtures/cloud-sync. No real cloud, key or chat.
import { root } from './lib/isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { SERVICE } from '../extensions/secrets/keyring.mjs'
import extension from '../features/cloud-sync/extension.mjs'
import { findCloudFolders } from '../features/cloud-sync/lib/cloud-folders.mjs'
import { describeError } from '../features/cloud-sync/lib/report.mjs'
import { notesOf, outgoing, withNotes } from '../features/cloud-sync/lib/lines.mjs'
import { collectFolder, hashFile, placeFolder, stageFiles } from '../features/cloud-sync/lib/scratch.mjs'
import { ACCOUNT, createSecrets } from '../features/cloud-sync/lib/secrets.mjs'
import { createCloudSyncService } from '../features/cloud-sync/service.mjs'
import { assertSame, store, world } from './fixtures/cloud-sync/world.mjs'
import { createServer } from './fixtures/cloud-sync/fake-server.mjs'
import { computer } from './lib/fake-keyring.mjs'

const VALUE = { vault: { id: 'v', dataKey: 'geheimer Schlüssel', revision: 1 }, access: { kind: 'webdav', password: 'geheimes App-Passwort' }, name: 'Laptop' }
const ENTRY = `${SERVICE}/${ACCOUNT}`
const LINUX = { platform: 'linux', electron: '44.10.1' }
let places = 0
const place = () => {
  const dir = path.join(root, `linux-cloud-${++places}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
const on = (pc, dir = place()) => createSecrets({ dir, ...LINUX, keyring: pc.keyring({ account: ACCOUNT }) })
/** Everything in a folder and all below it, as one text. */
const written = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => fs.readFileSync(path.join(entry.parentPath, entry.name), 'latin1')).join('\n')

test('the access lies in the keyring, the file only says so, and it is there after a restart', async () => {
  const pc = computer(), secrets = on(pc), dir = path.dirname(secrets.file)
  await secrets.ready()
  assert.deepEqual([await secrets.load(), secrets.exists(), await secrets.state()], [null, false, 'ready'])
  await secrets.save(VALUE)
  assert.deepEqual(fs.readdirSync(dir), ['secrets.json'])
  assert.equal(fs.readFileSync(secrets.file, 'utf8'), '{"v":1,"store":"keyring"}\n')
  assert.deepEqual([...pc.kept.keys()], [ENTRY])
  assert.equal(pc.kernel.size, 0)
  assert.ok(!pc.calls.join().includes('geheim'), 'nothing of it on a command line')

  const again = on(pc, dir)
  assert.equal(again.exists(), true)
  assert.deepEqual(await again.load(), VALUE)
  await again.save({ ...VALUE, name: 'neu' })
  assert.equal((await on(pc, dir).load()).name, 'neu')
  await again.remove()
  assert.deepEqual([pc.kept.size, again.exists(), await again.load()], [0, false, null])
  await again.remove()
})

test('without a keyring, or with one that only looks like it, nothing is stored anywhere', async () => {
  for (const pc of [computer({ service: null }), computer({ programs: [] })]) {
    const secrets = on(pc)
    assert.equal(await secrets.state(), 'no_keyring')
    await assert.rejects(secrets.ready(), { code: 'no_keyring' })
    await assert.rejects(secrets.save(VALUE), { code: 'no_keyring' })
    assert.deepEqual([pc.kept.size, pc.kernel.size, pc.touched, fs.readdirSync(path.dirname(secrets.file))], [0, 0, 0, []])
  }
  const pc = Object.assign(computer(), { writesElsewhere: true }), secrets = on(pc)
  await assert.rejects(secrets.save(VALUE), { code: 'no_keyring' })
  assert.deepEqual([pc.kept.size, pc.kernel.size, secrets.exists(), secrets.leftover()], [0, 0, false, false])
})

test('disconnected while the keyring is away: said, and the access is deleted later, also after a restart', async () => {
  const pc = computer(), secrets = on(pc), dir = path.dirname(secrets.file)
  await secrets.save(VALUE)
  pc.service = null
  assert.equal(await secrets.remove(), false)
  assert.deepEqual([secrets.exists(), secrets.leftover(), pc.kept.size], [false, true, 1])
  assert.ok(!written(dir).includes('geheim'))
  const again = on(pc, dir)
  await again.tidy()
  assert.deepEqual([again.leftover(), pc.kept.size], [true, 1])
  // It is back, first closed: nobody is asked for a password because of that.
  Object.assign(pc, { service: 'running', locked: true })
  await again.tidy()
  assert.deepEqual([again.leftover(), pc.kept.size, pc.asked], [true, 1, 0])
  pc.hides = true
  await again.tidy()
  assert.deepEqual([again.leftover(), pc.kept.size, pc.asked], [true, 1, 0], 'one that names nothing while it is locked is not empty')
  pc.locked = false
  await again.tidy()
  assert.deepEqual([again.leftover(), pc.kept.size, fs.readdirSync(dir)], [false, 0, []])
})

test('connected again before the old access was deleted: the new one stays', async () => {
  const pc = computer(), secrets = on(pc)
  await secrets.save(VALUE)
  pc.service = null
  await secrets.remove()
  pc.service = 'running'
  await Promise.all([secrets.save({ ...VALUE, name: 'neu' }), secrets.tidy()])
  await secrets.tidy()
  assert.deepEqual([secrets.leftover(), (await secrets.load()).name], [false, 'neu'])
})

test('the app ended while it stored the access: the entry nobody knows of goes away', async () => {
  const pc = computer(), first = on(pc), dir = path.dirname(first.file)
  await first.save(VALUE)
  // Between the entry and the file that speaks of it.
  fs.unlinkSync(first.file)
  fs.writeFileSync(path.join(dir, 'secrets-leftover.json'), '{"v":1,"left":"saving"}\n')
  const next = on(pc, dir)
  assert.equal(next.leftover(), false, 'nobody was told of a cloud, so there is nothing to say')
  await next.tidy()
  assert.deepEqual([pc.kept.size, fs.readdirSync(dir)], [0, []])
})

test('disconnecting asks a locked keyring that names nothing, and keeps both until it is open', async () => {
  const pc = computer(), secrets = on(pc)
  await secrets.save(VALUE)
  Object.assign(pc, { locked: true, hides: true })
  await assert.rejects(secrets.remove(), { code: 'locked' })
  await assert.rejects(secrets.load(), { code: 'locked' })
  assert.deepEqual([secrets.exists(), pc.kept.size, await secrets.state()], [true, 1, 'locked'])
  pc.locked = false
  assert.equal(await secrets.state(), 'ready')
  assert.equal(await secrets.remove(), true)
  assert.deepEqual([secrets.leftover(), pc.kept.size], [false, 0])
})

test('a locked keyring: what is stored stays, and it goes on once it is open', async () => {
  const pc = computer(), secrets = on(pc)
  await secrets.save(VALUE)
  pc.locked = true
  pc.answer = async () => 'closed'
  assert.equal(await secrets.state(), 'locked')
  await assert.rejects(secrets.load(), { code: 'locked' })
  await assert.rejects(secrets.remove(), { code: 'locked' })
  assert.deepEqual([secrets.exists(), pc.kept.size], [true, 1])
  // The user presses the button once more, and types the password this time.
  pc.answer = async () => 'opened'
  assert.deepEqual(await secrets.load(), VALUE)
})

test('a folder of another computer, a damaged entry and a file of Windows: said, and never touched', async () => {
  const pc = computer(), secrets = on(pc)
  fs.writeFileSync(secrets.file, '{"v":1,"store":"keyring"}\n')
  await assert.rejects(secrets.load(), { code: 'decrypt_failed' })
  pc.kept.set(ENTRY, '{"vault"')
  await assert.rejects(secrets.load(), { code: 'bad_file' })
  const ofWindows = '{"v":1,"store":"dpapi","blob":"AQAAANCMnd8="}\n'
  fs.writeFileSync(secrets.file, ofWindows)
  await assert.rejects(secrets.load(), { code: 'bad_file' })
  assert.equal(fs.readFileSync(secrets.file, 'utf8'), ofWindows)
  // The keyring went away for good: disconnecting still works.
  pc.service = null
  await secrets.remove()
  assert.equal(secrets.exists(), false)
})

test('Windows: what an earlier version has stored is read, and what is stored now looks the same', async () => {
  const dir = place(), dpapi = { ...store, name: 'dpapi' }
  // As 0.1.16-void.11 writes it.
  const before = `${JSON.stringify({ v: 1, store: 'dpapi', blob: Buffer.from(JSON.stringify(VALUE)).reverse().toString('base64') })}\n`
  fs.writeFileSync(path.join(dir, 'secrets.json'), before)
  const secrets = createSecrets({ dir, platform: 'win32', store: dpapi })
  await secrets.ready()
  assert.deepEqual([secrets.exists(), await secrets.state(), await secrets.load()], [true, 'ready', VALUE])
  await secrets.save(VALUE)
  assert.equal(fs.readFileSync(secrets.file, 'utf8'), before)
})

test('a server in the WSL or without the app has no store and starts nothing', async () => {
  const dir = place()
  const secrets = createSecrets({ dir, platform: 'linux', electron: undefined })
  assert.equal(await secrets.state(), 'unsupported_platform')
  for (const act of [() => secrets.ready(), () => secrets.save(VALUE)]) await assert.rejects(act, { code: 'unsupported_platform' })
  assert.deepEqual(fs.readdirSync(dir), [])
})

test('the extension itself starts nothing where the app is not, whatever its switch says', { skip: process.platform === 'win32' }, async () => {
  // These tests run in a plain Node.js, just like a server in the WSL.
  const ctx = { paths: { data: path.join(root, 'never') }, enabledNow: () => true, text: (en, de) => ({ en, de }) }
  await extension.start(ctx)
  assert.deepEqual(extension.checks(ctx).map(({ id, state }) => [id, state]), [['platform', 'error']])
  assert.equal(fs.existsSync(ctx.paths.data), false)
})

test('without a keyring no cloud is set up: nothing is written there, and the page says what to do', async t => {
  const base = place(), cloud = path.join(base, 'cloud'), pc = computer({ service: null })
  fs.mkdirSync(cloud)
  const server = createServer({ root: base, name: 'Laptop' })
  server.addScratch()
  const dataDir = path.join(base, 'data')
  const service = createCloudSyncService({ dataDir, enabled: () => true, deps: {
    port: 0, env: {}, storageMs: 0, lookMs: 5, leftoverMs: 20,
    bridge: () => ({ ...server.bridge, host: async () => server.host, ready: Promise.resolve() }), engine: { secrets: on(pc, dataDir) },
  } })
  t.after(() => service.close())
  await service.settle()
  const until = async check => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 10))) if (await check()) return
    assert.fail('did not happen')
  }
  await until(() => service.address())
  const call = async (method, name, body) => (await fetch(`http://127.0.0.1:${service.address().port}/v1/cloud-sync/${name}?language=de`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })).json()
  await until(async () => (await call('GET', 'state')).storage === 'no_keyring')
  const access = { kind: 'folder', folder: cloud }, password = 'eine lange Passphrase'
  const refused = await call('POST', 'connect', { access, password, deviceName: 'Laptop' })
  assert.deepEqual([refused.ok, refused.error, refused.text], [false, 'no_keyring', describeError('no_keyring', 'de')])
  assert.match(refused.text, /gnome-keyring.*„Secret Service“/)
  assert.deepEqual([fs.readdirSync(cloud), pc.kernel.size, fs.existsSync(path.join(dataDir, 'secrets.json'))], [[], 0, false])
  // The user installs one and signs in again.
  pc.service = 'running'
  await until(async () => (await call('GET', 'state')).storage === 'ready')
  assert.equal((await call('POST', 'connect', { access, password, deviceName: 'Laptop' })).created, true)
  assert.equal((await call('GET', 'state')).connected, true)
  assert.ok(!written(dataDir).includes(JSON.parse(pc.kept.get(ENTRY)).vault.dataKey), 'the key is in no file')
  // Disconnected while it is away: the page says so, and the entry goes as soon as it is back.
  pc.service = null
  assert.equal((await call('POST', 'disconnect', {})).accessRemoved, false)
  const { connected, leftover } = await call('GET', 'state')
  assert.deepEqual([connected, leftover, pc.kept.size], [false, true, 1])
  pc.service = 'running'
  await until(async () => (await call('GET', 'state')).leftover === false)
  assert.equal(pc.kept.size, 0)
})

test('the errors of the keyring have sentences in both languages', () => {
  for (const code of ['no_keyring', 'locked', 'unsupported_platform']) {
    for (const language of ['de', 'en']) assert.notEqual(describeError(code, language), describeError('other', language))
    assert.notEqual(describeError(code, 'de'), describeError(code, 'en'))
  }
})

test('a PC with Windows and one with Linux: a new password and a restart, and both go on', async () => {
  const w = world(), pc = computer()
  try {
    const windows = await w.pc('Büro-PC'), linux = await w.pc('Laptop', { secrets: { ...LINUX, keyring: pc.keyring({ account: ACCOUNT }) } })
    windows.say('thread:1', 'aus Windows')
    linux.say('thread:2', 'aus Linux', { project: null })
    await assertSame(windows, linux)
    await linux.engine.changePassword({ password: 'eine andere Passphrase' })
    await linux.restart()
    linux.say('thread:1', 'weiter unter Linux')
    windows.say('thread:2', 'weiter unter Windows')
    await assertSame(windows, linux)
    pc.locked = true
    pc.answer = async () => 'closed'
    await linux.restart()
    const report = await linux.engine.sync()
    assert.deepEqual([report.end, report.error, linux.engine.status().connected], ['failed', 'locked', true])
    pc.locked = false
    await assertSame(windows, linux)
    await linux.engine.disconnect()
    assert.deepEqual([pc.kept.size, linux.engine.status().connected], [0, false])
  } finally {
    await w.close()
  }
})

test('one cloud between a Windows PC and a Linux PC, each in its own process, both ways', async () => {
  const shared = place()
  const ends = await Promise.all(['windows', 'linux'].map(role => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(import.meta.dirname, 'fixtures', 'cloud-sync', 'two-systems.mjs'), shared, role], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let said = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { said += chunk })
    child.on('close', code => resolve({ role, code, said }))
  })))
  for (const { role, code, said } of ends) assert.equal(code, 0, `${role}: ${said}`)
})

// ---- names ----

const stage = async files => {
  const all = Object.entries(files).map(([name, text]) => ({ name, size: Buffer.byteLength(text), text }))
  return stageFiles(path.join(place(), 'staged'), all, async function* ({ text }) { yield Buffer.from(text) })
}
/** As a PC sends them that has these notes: each says what it was made from. */
const goingOn = (files, header) => files.map(file => ({ ...file, ...outgoing(file.hash, notesOf(header)(file.name)) }))

test('a name of two letters for one is the file that is here, and its known state needs no copy', async () => {
  const folder = place(), nfc = 'Größe.txt'.normalize('NFC'), nfd = 'Größe.txt'.normalize('NFD')
  fs.writeFileSync(path.join(folder, nfd), 'alt')
  const before = { files: { [nfd]: await hashFile(path.join(folder, nfd)) } }
  const first = await placeFolder(folder, goingOn(await stage({ [nfc]: 'neu' }), before), before)
  assert.deepEqual([first.placed, first.backups, first.leftover, fs.readdirSync(folder)], [[nfc], [], [], [nfd]])
  assert.equal(fs.readFileSync(path.join(folder, nfd), 'utf8'), 'neu')
  // Unknown to the cloud: it stays beside the new one.
  fs.writeFileSync(path.join(folder, nfd), 'von Hand')
  const known = withNotes(before, first.notes)
  const second = await placeFolder(folder, goingOn(await stage({ [nfc]: 'noch neuer' }), known), known)
  assert.deepEqual([second.backups.map(file => path.basename(file)), fs.readFileSync(second.backups[0], 'utf8')], [[`${nfd}.void-backup`], 'von Hand'])
  assert.deepEqual(withNotes({ files: { [nfc]: '1', a: '2' } }, { [nfd]: { hash: '3', line: ['x'] } }), { files: { a: '2', [nfd]: '3' }, lines: { ['größe.txt'.normalize('NFC')]: { hash: '3', line: ['x'] } } })
})

test('a spelling here that is too long or not safe keeps only this one file out', { skip: process.platform === 'win32' && 'needs names only Linux has' }, async () => {
  // In two letters for one, the first is longer than a name may be, and the second holds a "<".
  for (const name of [`${'ü'.repeat(80)}.txt`, 'a\u226e.txt']) {
    const folder = place(), here = name.normalize('NFD')
    fs.writeFileSync(path.join(folder, here), 'alt')
    fs.writeFileSync(path.join(folder, 'z.txt'), 'alt')
    const got = await placeFolder(folder, await stage({ 'a.txt': 'neu', [name]: 'neu', 'z.txt': 'neu' }))
    assert.deepEqual([got.blocked, got.placed], [[name], ['a.txt', 'z.txt']])
    assert.deepEqual([here, 'z.txt'].map(file => fs.readFileSync(path.join(folder, file), 'utf8')), ['alt', 'neu'])
  }
})

const twoCases = (() => {
  const dir = place()
  fs.writeFileSync(path.join(dir, 'a'), '')
  return !fs.existsSync(path.join(dir, 'A'))
})()
test('"Docs/Plan.md" of Windows is the "docs/plan.md" that is here; two that differ only in this both stay', { skip: !twoCases && 'needs a system that tells "a" from "A"' }, async () => {
  const folder = place()
  fs.mkdirSync(path.join(folder, 'docs'))
  fs.writeFileSync(path.join(folder, 'docs', 'plan.md'), 'von Hand')
  const { backups } = await placeFolder(folder, await stage({ 'Docs/Plan.md': 'neu', 'Docs/mehr.md': 'dazu' }))
  assert.deepEqual(fs.readdirSync(folder), ['docs'])
  assert.deepEqual(fs.readdirSync(path.join(folder, 'docs')).sort(), ['mehr.md', 'plan.md', 'plan.md.void-backup'])
  assert.deepEqual([fs.readFileSync(path.join(folder, 'docs', 'plan.md'), 'utf8'), fs.readFileSync(backups[0], 'utf8')], ['neu', 'von Hand'])

  const both = place()
  for (const name of ['Plan.md', 'plan.md']) fs.writeFileSync(path.join(both, name), name)
  const { files, skipped } = await collectFolder(both)
  assert.deepEqual([files.map(({ name }) => name), skipped], [['Plan.md'], [{ name: 'plan.md', reason: 'name' }]], 'Windows could not have both')
  const known = { files: { 'plan.md': await hashFile(path.join(both, 'plan.md')) } }
  await placeFolder(both, goingOn(await stage({ 'plan.md': 'neu' }), known), known)
  assert.deepEqual(fs.readdirSync(both).sort().map(name => fs.readFileSync(path.join(both, name), 'utf8')), ['Plan.md', 'neu'])
})

test('names Windows does not take stay on Linux, and scripts can still be started', { skip: process.platform === 'win32' && 'needs names only Linux has' }, async () => {
  const folder = place()
  for (const name of ['a:b.txt', 'ende.', 'aux.log', 'gut.txt', 'zurück\\.txt']) fs.writeFileSync(path.join(folder, name), name)
  const { files, skipped } = await collectFolder(folder)
  assert.deepEqual(files.map(({ name }) => name), ['gut.txt'])
  assert.deepEqual(new Set(skipped.map(({ name, reason }) => `${reason} ${name}`)), new Set(['name a:b.txt', 'name ende.', 'name aux.log', 'name zurück\\.txt']))
  fs.chmodSync(path.join(folder, 'gut.txt'), 0o754)
  await placeFolder(folder, await stage({ 'gut.txt': 'neu' }))
  assert.equal(fs.statSync(path.join(folder, 'gut.txt')).mode & 0o777, 0o754)
  assert.equal(fs.readdirSync(folder).length, 6, 'the others are still there, and the copy')
})

test('Dropbox on Linux says in the home folder where it is', async () => {
  const home = place(), folder = path.join(home, 'anderswo')
  fs.mkdirSync(folder)
  fs.mkdirSync(path.join(home, '.dropbox'))
  fs.mkdirSync(path.join(home, 'Nextcloud'))
  fs.writeFileSync(path.join(home, '.dropbox', 'info.json'), JSON.stringify({ personal: { path: folder } }))
  assert.deepEqual(await findCloudFolders({ env: {}, home, drives: [] }), [{ name: 'Dropbox', folder }, { name: 'Nextcloud', folder: path.join(home, 'Nextcloud') }])
})
