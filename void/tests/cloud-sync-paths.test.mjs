// Cloud Sync: folders, session files and projects of a thread on another PC (void/features/cloud-sync/lib/paths.mjs,
// scratch.mjs, native-claude.mjs, projects.mjs). All data is made up and lies in the folders of this test.
//   node --test void/tests/cloud-sync-paths.test.mjs
import { root } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { below, createFolderMap, isSafeName, isSafePath, PATH_TABLES, workFolders } from '../features/cloud-sync/lib/paths.mjs'
import { claimFolder, collectFolder, hashFile, LIMITS, placeFolder, putFile, readEntry, stageFiles } from '../features/cloud-sync/lib/scratch.mjs'
import { notesOf, outgoing, withNotes } from '../features/cloud-sync/lib/lines.mjs'
import { claudeName, collectSessions, placeSessions, projectFolder, stageSessions } from '../features/cloud-sync/lib/native-claude.mjs'
import { cleanGitUrl, describeProject, gitKey, readGit, suggestFolders } from '../features/cloud-sync/lib/projects.mjs'

const require = createRequire(import.meta.url)
const VOID = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const WINDOWS = process.platform === 'win32'
const V2 = 'orchestration_v2_projection_'
const code = expected => error => {
  assert.equal(error.name, 'CloudSyncError', error.stack)
  assert.equal(error.code, expected, error.message)
  return true
}
let counter = 0
/** A new folder, with spaces and umlauts in its path. */
const place = (name = 'Ordner') => {
  const dir = path.join(root, 'sync', `${name} für ${++counter}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
const put = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), text)
  }
  return dir
}
const text = (...parts) => fs.readFileSync(path.join(...parts), 'utf8')
/** Everything below a folder, as { name: text }. */
const tree = (dir, prefix = '') => Object.assign({}, ...fs.readdirSync(dir, { withFileTypes: true }).map(entry => entry.isDirectory()
  ? tree(path.join(dir, entry.name), `${prefix}${entry.name}/`) : { [prefix + entry.name]: text(dir, entry.name) }))
/** Files as they come from the cloud: { name: text } → what stageFiles() takes. */
const parts = files => Object.entries(files).map(([name, content]) => ({ name, size: Buffer.byteLength(content), content }))
async function* load({ content }) {
  const bytes = Buffer.from(content), step = bytes.length < 1000 ? 5 : 1_000_000
  for (let at = 0; at < bytes.length; at += step) yield bytes.subarray(at, at + step)
}
const stage = files => stageFiles(path.join(place('Zwischen'), 'neu'), parts(files), load)
const link = (target, at) => fs.symlinkSync(target, at, WINDOWS ? 'junction' : 'dir')

// ---- rows ----

const row = (payload, more = {}) => ({ thread_id: 't1', ...more, payload_json: JSON.stringify(payload) })
const payload = changed => JSON.parse(changed.payload_json)
const T = '<void-cloud-sync>'

const PC_A = {
  folder: 'C:\\Users\\Jörg Müller\\Projekte\\Mein Shop',
  former: ['C:\\Users\\Jörg Müller\\.void\\worktrees\\shop\\t3-1'],
  claude: ['C:\\Users\\Jörg Müller\\.claude\\projects\\C--Users-J-rg-M-ller-Projekte-Mein-Shop', 'C:\\Users\\Jörg Müller\\.claude\\projects\\C--Users-J-rg-M-ller--void-worktrees-shop-t3-1'],
  attachments: 'C:\\Users\\Jörg Müller\\.void\\userdata\\attachments',
}
const PC_B = { folder: 'D:\\Arbeit\\shop', claude: ['D:\\Konten\\zwei\\projects\\D--Arbeit-shop'], attachments: 'D:\\void\\userdata\\attachments' }
const PC_LINUX = { folder: '/home/jo/shop', claude: ['/home/jo/.claude/projects/-home-jo-shop'], attachments: '/home/jo/.void/userdata/attachments' }

test('every column with a path that the move knows is either part of a package or left out on purpose', () => {
  const { COLUMNS, TRANSCRIPTS } = require('../desktop/move-db.cjs')
  const others = [...new Set([...COLUMNS, ...TRANSCRIPTS].map(([table]) => table))].filter(table => !PATH_TABLES.includes(table))
  assert.deepEqual(others.sort(), ['orchestration_v2_effect_outbox', 'orchestration_v2_thread_launch_workflows', 'projection_threads', 'scheduled_tasks', 'task_folders', 'workflow_runs'])
})

test('another user name, another drive, umlauts and spaces: a row fits the other PC and comes back as it was', () => {
  const [a, b] = [PC_A, PC_B].map(createFolderMap)
  const [shop, tree1, claude] = [PC_A.folder, PC_A.former[0], PC_A.claude]
  const rows = [
    [`${V2}threads`, { worktreePath: tree1, title: shop }, { worktreePath: PC_B.folder, title: shop }],
    [`${V2}provider_sessions`, { cwd: `${shop}\\`, status: 'stopped' }, { cwd: PC_B.folder, status: 'stopped' }],
    [`${V2}checkpoint_scopes`, { cwd: 'c:/users/JÖRG müller/projekte/mein shop/Unter Ordner' }, { cwd: 'D:\\Arbeit\\shop\\Unter Ordner' }],
    [`${V2}runs`, { workspacePreparation: { kind: 'worktree', worktreePath: tree1 } }, { workspacePreparation: { kind: 'worktree', worktreePath: PC_B.folder } }],
    [`${V2}turn_items`, { fileName: `${tree1}\\src\\ä b.ts`, output: `cat ${shop}\\x` }, { fileName: 'D:\\Arbeit\\shop\\src\\ä b.ts', output: `cat ${shop}\\x` }],
    [`${V2}turn_items`, { viewedImagePath: '/C:/Users/Jörg Müller/.void/userdata/attachments/1.png' }, { viewedImagePath: 'D:\\void\\userdata\\attachments\\1.png' }],
    [`${V2}turn_items`, { output: { transcriptDir: `${claude[1]}\\s\\workflows` } }, { output: { transcriptDir: `${PC_B.claude[0]}\\s\\workflows` } }],
    [`${V2}subagents`, { workflow: { runHandles: { scriptPath: `${claude[0]}\\s\\w.js` } } }, { workflow: { runHandles: { scriptPath: `${PC_B.claude[0]}\\s\\w.js` } } }],
  ]
  for (const [table, own, there] of rows) {
    const before = row(own)
    const packed = a.toPackage(table, before)
    assert.deepEqual(payload(before), own, 'the row itself is not touched')
    for (const drive of ['C:', 'D:']) for (const value of Object.values(payload(packed)).filter(v => typeof v === 'string' && v.startsWith('<'))) assert.ok(!value.includes(drive) && !value.includes('\\'), value)
    const arrived = b.fromPackage(table, packed)
    assert.deepEqual(payload(arrived), there)
    // The same fingerprint on both PCs, however often it goes back and forth.
    assert.equal(b.toPackage(table, arrived).payload_json, packed.payload_json)
    // And here again: what this PC had stays exactly as it was written, worktree and all.
    assert.equal(a.fromPackage(table, packed, before).payload_json, before.payload_json)
  }
})

test('between Windows and Linux a path has one spelling in the package', () => {
  const [windows, linux] = [PC_B, PC_LINUX].map(createFolderMap)
  const table = `${V2}turn_items`
  const packed = windows.toPackage(table, row({ fileName: 'D:/Arbeit/shop\\src//a.ts' }))
  assert.deepEqual(payload(packed), { fileName: `${T}/folder/src/a.ts` })
  const there = linux.fromPackage(table, packed)
  assert.deepEqual(payload(there), { fileName: '/home/jo/shop/src/a.ts' })
  assert.deepEqual(linux.toPackage(table, there), packed)
  // Upper and lower case are two folders there.
  assert.deepEqual(payload(linux.toPackage(table, row({ fileName: '/home/JO/shop/a' }))), { fileName: '/home/JO/shop/a' })
  assert.throws(() => linux.fromPackage(table, row({ fileName: `${T}/folder/a\\..\\..\\b` })), code('unsafe_path'))
  // A project on a network share.
  const share = createFolderMap({ folder: '\\\\nas\\daten\\shop' })
  assert.deepEqual(payload(share.fromPackage(table, packed)), { fileName: '\\\\nas\\daten\\shop\\src\\a.ts' })
  assert.deepEqual(share.toPackage(table, share.fromPackage(table, packed)), packed)
  const script = { scripts_json: JSON.stringify([{ command: `bash "${T}/folder/run.sh" & type "${T}\\folder\\a.txt"` }]) }
  const run = share.fromPackage('projection_projects', script)
  assert.equal(JSON.parse(run.scripts_json)[0].command, 'bash "//nas/daten/shop/run.sh" & type "\\\\nas\\daten\\shop\\a.txt"')
  assert.deepEqual(share.toPackage('projection_projects', run), script)
})

test('a neighbour with a longer name is another folder, and what is only shown keeps a path outside', () => {
  const map = createFolderMap(PC_B)
  for (const fileName of ['D:\\Arbeit\\shop2\\a.ts', 'D:\\Arbeit\\shop-alt', 'E:\\Bilder\\x.png', 'src/a.ts', '../a.ts', 'D:\\Arbeit\\shop\\..\\geheim.txt']) {
    const before = row({ fileName })
    assert.equal(map.toPackage(`${V2}turn_items`, before), before, fileName)
    assert.equal(map.fromPackage(`${V2}turn_items`, before), before, fileName)
  }
  // A folder an agent worked in is always one of the thread, even if nobody knows it any more.
  assert.deepEqual(payload(map.toPackage(`${V2}checkpoint_scopes`, row({ cwd: 'E:\\weg\\alt' }))), { cwd: `${T}/folder` })
  assert.deepEqual(payload(map.toPackage(`${V2}checkpoint_scopes`, row({ cwd: PC_B.attachments }))), { cwd: `${T}/folder` })
  // A thread that works in the top folder of a drive does not own the drive.
  const drive = createFolderMap({ folder: 'D:\\' })
  assert.deepEqual(payload(drive.toPackage(`${V2}threads`, row({ worktreePath: 'D:\\' }))), { worktreePath: `${T}/folder` })
  for (const fileName of ['D:\\x', 'D:\\']) assert.deepEqual(payload(drive.toPackage(`${V2}turn_items`, row({ fileName }))), { fileName })
})

test('scripts of a project: paths inside a command change and keep their kind of slash', () => {
  const [a, b] = [PC_A, PC_B].map(createFolderMap)
  const project = {
    project_id: 'p', workspace_root: PC_A.folder, favicon_path: `${PC_A.folder}\\logo.png`, tracked_folders_json: 'broken {',
    scripts_json: JSON.stringify([{ command: `bash "C:/Users/Jörg Müller/Projekte/Mein Shop/run.sh" && type "${PC_A.folder}\\a.txt"`, name: 'x' }]),
  }
  const packed = a.toPackage('projection_projects', project)
  assert.ok(!JSON.stringify(packed).includes('Müller'))
  const there = b.fromPackage('projection_projects', packed)
  assert.deepEqual({ ...there, scripts_json: JSON.parse(there.scripts_json)[0].command }, {
    project_id: 'p', workspace_root: 'D:\\Arbeit\\shop', favicon_path: 'D:\\Arbeit\\shop\\logo.png', tracked_folders_json: 'broken {',
    scripts_json: 'bash "D:/Arbeit/shop/run.sh" && type "D:\\Arbeit\\shop\\a.txt"',
  })
  assert.deepEqual(b.toPackage('projection_projects', there), packed)
  assert.deepEqual(a.fromPackage('projection_projects', packed, project), project)
})

test('a place this PC does not have stays a placeholder and goes back as the same one', () => {
  const map = createFolderMap({ folder: PC_B.folder, claude: [null, 'D:\\k\\projects\\alt'] })
  const packed = row({ output: { transcriptDir: `${T}/claude/s` }, viewedImagePath: `${T}/attachments/1.png` })
  assert.equal(map.fromPackage(`${V2}turn_items`, packed), packed)
  assert.equal(map.toPackage(`${V2}turn_items`, packed), packed)
})

test('a package cannot point an agent at another folder', () => {
  const map = createFolderMap(PC_B)
  for (const cwd of ['C:\\Windows', '/etc', '..', `${T}/claude`, `${T}/attachments/x`, `${T}/folder/../../Windows`, `${T}/folder/a\\..\\..\\b`]) {
    assert.throws(() => map.fromPackage(`${V2}provider_sessions`, row({ cwd })), code('unsafe_path'), cwd)
  }
  assert.throws(() => map.fromPackage(`${V2}turn_items`, row({ fileName: `${T}/folder/../../a` })), code('unsafe_path'))
  assert.throws(() => map.fromPackage(`${V2}threads`, row({ worktreePath: `${T}/elsewhere/a` })), code('too_new'))
  assert.throws(() => map.fromPackage(`${V2}threads`, row({ worktreePath: `${T}/constructor` })), code('too_new'))
  assert.throws(() => createFolderMap({ folder: 'shop' }), code('invalid'))
})

test('the repository of a snapshot and the store of Cursor move with the thread', () => {
  const place = createFolderMap({ folder: 'C:\\a\\shop' }), there = createFolderMap({ folder: 'D:\\b\\laden' })
  for (const [table, before, after] of [
    ['checkpoint_scopes', { cwd: 'C:\\a\\shop\\web', repositoryPath: 'C:\\a\\shop' }, { cwd: 'D:\\b\\laden\\web', repositoryPath: 'D:\\b\\laden' }],
    ['provider_threads', { nativeMetadata: { cursorStoreCwd: 'C:\\a\\shop' } }, { nativeMetadata: { cursorStoreCwd: 'D:\\b\\laden' } }],
  ]) {
    const packed = place.toPackage(V2 + table, row(before))
    assert.ok(!packed.payload_json.includes('C:'), packed.payload_json)
    assert.deepEqual(payload(there.fromPackage(V2 + table, packed)), after)
  }
})

test('the folders a thread worked in are found in its rows', () => {
  assert.deepEqual(workFolders(`${V2}threads`, row({ worktreePath: 'C:\\a' })), ['C:\\a'])
  assert.deepEqual(workFolders(`${V2}threads`, row({ worktreePath: null })), [])
  assert.deepEqual(workFolders(`${V2}checkpoint_scopes`, row({ cwd: '/a' })), ['/a'])
  assert.deepEqual(workFolders(`${V2}turn_items`, row({ fileName: 'C:\\a' })), [])
  assert.deepEqual(workFolders(`${V2}messages`, row({ cwd: 'C:\\a' })), [])
})

test('in the app the files of the move lie beside the extension', async () => {
  const lib = path.join(place('App'), 'features', 'cloud-sync', 'lib')
  const from = path.join(VOID, 'features/cloud-sync/lib')
  put(lib, Object.fromEntries(fs.readdirSync(from).map(name => [name, text(from, name)])))
  await assert.rejects(import(pathToFileURL(path.join(lib, 'paths.mjs')).href), /move-paths/)
  // What void/apply-dist.mjs does; move-parts.test.mjs looks at the finished build.
  for (const name of ['move-paths', 'move-db']) fs.copyFileSync(path.join(VOID, 'desktop', `${name}.cjs`), path.join(lib, `${name}.cjs`))
  const built = await import(`${pathToFileURL(path.join(lib, 'paths.mjs')).href}?built`)
  assert.deepEqual(payload(built.createFolderMap(PC_B).toPackage(`${V2}threads`, row({ worktreePath: PC_B.folder }))), { worktreePath: `${T}/folder` })
})

// ---- names ----

const BAD = ['', '.', '..', '../a', 'a/../b', 'a/..', '/a', '//server/a', 'C:/a', 'C:a', 'c:', 'a\\b', '..\\a', 'a//b', 'a/', './a', 'a:strom', 'a ', 'a.', 'a./b', '... ', 'CON', 'con.txt',
  'a/NUL', 'nul .txt', 'Aux.tar.gz', 'COM1', 'lpt9.log', 'COM¹', 'CONIN$', 'a\0b', 'a\nb', 'a*', 'a?', 'a|b', '<a>', '"a"', '\ud800', 'x'.repeat(239), 'ü'.repeat(120), 'a/'.repeat(3000) + 'a', null, undefined, 5, ['a']]

test('a name that could lead elsewhere is never one of ours', () => {
  for (const name of BAD) {
    assert.equal(isSafePath(name), false, JSON.stringify(name)?.slice(0, 40))
    assert.throws(() => below(root, name), code('unsafe_path'))
  }
  for (const name of ['a', 'Grüße aus Köln.txt', 'a/b c/ü.md', '.gitignore', '..a', 'a..b', 'console.log', 'com10', 'nula', 'conx.txt', '日本語', 'x'.repeat(238), 'ü'.repeat(119)]) {
    assert.equal(isSafePath(name), true, name)
    assert.ok(below(root, name).startsWith(root + path.sep))
  }
  assert.equal(isSafeName('a/b'), false)
})

test('one bad name and nothing of the package is written', async () => {
  const dir = place()
  for (const names of [...BAD.filter(name => typeof name === 'string').map(name => ['gut.txt', name]), ['a.txt', 'A.TXT'], ['a', 'a/b'], ['ä', 'a\u0308'],
    ['.git/config'], ['x/.GIT/hooks/pre-commit'], ['git~1/config'], ['.env'], ['x/.env.local'], ['a/node_modules/x.js'], ['server.PEM'], ['id_rsa'], ['a.void-backup']]) {
    const staging = path.join(dir, 'staging')
    await assert.rejects(stageFiles(staging, names.map(name => ({ name, size: 1, content: 'x' })), load), code('unsafe_path'), JSON.stringify(names).slice(0, 60))
    assert.equal(fs.existsSync(staging), false)
    await assert.rejects(placeFolder(path.join(dir, 'ziel'), names.map(name => ({ name, staged: 'x', hash: '' }))), code('unsafe_path'))
    assert.equal(fs.existsSync(path.join(dir, 'ziel')), false)
  }
})

// ---- the folder of a thread without a project ----

test('from a folder everything goes but keys, what can be made again, and links', async () => {
  const outside = put(place('Außen'), { 'geheim.txt': 'nicht mit' })
  const dir = put(place(), {
    'Notizen für mich.md': 'ü', 'src/app.js': '1', '.gitignore': 'x', 'leer.txt': '', 'environment.md': 'e', 'monkey.txt': 'm', 'distanz.txt': 'd',
    '.env': 's', '.env.local': 's', 'src/.ENV': 's', 'node_modules/a/index.js': 's', 'src/node_modules/b.js': 's', '.git/config': 's', '.venv/x': 's', 'dist/x.js': 's',
    'server.pem': 's', 'Server.KEY': 's', 'id_ed25519': 's', 'id_ed25519.pub': 's', 'app.js.void-backup': 's', 'app.js.void-backup-2': 's',
  })
  link(outside, path.join(dir, 'verweis'))
  if (!WINDOWS) {
    fs.symlinkSync(path.join(outside, 'geheim.txt'), path.join(dir, 'datei-verweis'))
    fs.writeFileSync(path.join(dir, 'a:b'), 'Windows has no such name')
    put(dir, { 'gross/A.txt': '1', 'gross/a.txt': '2' })
  }
  const { files, bytes, skipped, over } = await collectFolder(dir)
  assert.equal(over, null)
  const names = ['.gitignore', 'Notizen für mich.md', 'distanz.txt', 'environment.md', 'leer.txt', 'monkey.txt', 'src/app.js', ...WINDOWS ? [] : ['gross/A.txt']]
  assert.deepEqual(files.map(file => file.name).sort(), names.sort())
  assert.equal(bytes, files.reduce((sum, file) => sum + file.size, 0))
  const reasons = Object.fromEntries(skipped.map(({ name, reason }) => [name, reason]))
  assert.equal(reasons.verweis, 'link')
  assert.equal(reasons['src/.ENV'], 'excluded')
  assert.equal(reasons.node_modules, 'excluded')
  if (!WINDOWS) assert.deepEqual([reasons['datei-verweis'], reasons['a:b'], reasons['gross/a.txt']], ['link', 'name', 'name'])
  // What goes out is what the other PC accepts.
  assert.equal((await stageFiles(path.join(place(), 'neu'), files, readEntry)).length, files.length)
})

test('a folder over the limit stays as a whole, one exactly at it goes', async () => {
  assert.deepEqual(LIMITS, { sessions: 200 * 1024 ** 2, folder: 200 * 1024 ** 2, folderFiles: 5000, attachment: 100 * 1024 ** 2 })
  const dir = put(place(), Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`${i}.txt`, '12345'])))
  assert.equal((await collectFolder(dir, { maxBytes: 50, maxFiles: 10 })).files.length, 10)
  for (const [limits, over] of [[{ maxBytes: 49 }, 'size'], [{ maxFiles: 9 }, 'count']]) {
    const result = await collectFolder(dir, limits)
    assert.deepEqual([result.files, result.bytes, result.over], [[], 0, over])
  }
  // The real limit, with a file that takes no space on the disk.
  fs.closeSync(fs.openSync(path.join(dir, 'gross.bin'), 'w'))
  fs.truncateSync(path.join(dir, 'gross.bin'), LIMITS.folder)
  assert.equal((await collectFolder(dir)).over, 'size')
})

test('a file that changes while it is read is noticed, and one that did not arrive whole is not used', async () => {
  const dir = put(place(), { 'a.txt': '1234567890' })
  const read = async entry => { for await (const _ of readEntry(entry)); }
  const { files: [entry] } = await collectFolder(dir)
  await read(entry)
  fs.utimesSync(entry.file, 1000, 1000)
  await assert.rejects(read(entry), code('changed'), 'as long as before, but written again')
  fs.appendFileSync(entry.file, 'x')
  await assert.rejects(read(entry), code('changed'))
  fs.writeFileSync(entry.file, '123')
  await assert.rejects(read(entry), code('changed'))
  // Not rmSync: with an umlaut in the path Node 24.13 on Windows leaves the file there and says nothing.
  fs.unlinkSync(entry.file)
  await assert.rejects(read(entry), code('changed'))
  await assert.rejects(collectFolder(path.join(dir, 'weg')), { code: 'ENOENT' })
  for (const size of [4, 6]) await assert.rejects(stageFiles(path.join(place(), 'neu'), [{ name: 'a', size, content: '12345' }], load), code('altered'))
})

/** As a PC sends them that has these notes: each says what it was made from. */
const goingOn = (files, header) => files.map(file => ({ ...file, ...outgoing(file.hash, notesOf(header)(file.name)) }))

test('files go into the folder, and what was changed here by hand stays beside them', async () => {
  const folder = place()
  const first = await placeFolder(folder, await stage({ 'a.txt': 'eins', 'b/ü.txt': 'zwei', 'c.txt': 'drei', 'weg.txt': 'x' }))
  assert.deepEqual(tree(folder), { 'a.txt': 'eins', 'b/ü.txt': 'zwei', 'c.txt': 'drei', 'weg.txt': 'x' })
  assert.deepEqual([first.placed.length, first.backups, first.blocked, first.leftover], [4, [], [], []])
  assert.equal(first.notes['a.txt'].hash, await hashFile(path.join(folder, 'a.txt')))
  const known = withNotes({}, first.notes)
  // The other PC changed a and c, removed one file and added one. c was changed here too.
  fs.writeFileSync(path.join(folder, 'c.txt'), 'von Hand')
  const next = { 'a.txt': 'eins neu', 'b/ü.txt': 'zwei', 'c.txt': 'drei neu', 'd.txt': 'vier' }
  const second = await placeFolder(folder, goingOn(await stage(next), known), known)
  assert.deepEqual(tree(folder), { ...next, 'c.txt.void-backup': 'von Hand', 'weg.txt': 'x' })
  assert.deepEqual(second.placed, ['a.txt', 'c.txt', 'd.txt'])
  assert.deepEqual(second.backups, [path.join(folder, 'c.txt.void-backup')])
  assert.deepEqual(second.leftover, ['weg.txt'])
  // Once more, without knowing the last state: a second copy, never one over the other.
  fs.writeFileSync(path.join(folder, 'c.txt'), 'wieder')
  await placeFolder(folder, await stage(next))
  const copies = () => fs.readdirSync(folder).filter(name => name.startsWith('c.txt.')).map(name => text(folder, name))
  assert.deepEqual([text(folder, 'c.txt'), copies()], ['drei neu', ['von Hand', 'wieder']])
  // The same content is not kept twice, and it is said where it lies.
  fs.writeFileSync(path.join(folder, 'c.txt'), 'von Hand')
  assert.deepEqual((await placeFolder(folder, await stage(next))).backups, [path.join(folder, 'c.txt.void-backup')])
  assert.deepEqual([text(folder, 'c.txt'), copies()], ['drei neu', ['von Hand', 'wieder']])
  // The copies stay on this PC.
  assert.deepEqual((await collectFolder(folder)).files.map(file => file.name), ['a.txt', 'b/ü.txt', 'c.txt', 'd.txt', 'weg.txt'])
})

test('nothing is written through a link, nor over a folder', async () => {
  const folder = place(), outside = put(place('Außen'), { 'a.txt': 'unberührt' })
  link(outside, path.join(folder, 'verweis'))
  put(folder, { 'ordner/x': 'x', datei: 'y' })
  const { blocked, placed, notes } = await placeFolder(folder, await stage({ 'verweis/a.txt': 'neu', ordner: 'neu', 'datei/b': 'neu', 'gut.txt': 'neu' }))
  assert.deepEqual(blocked.sort(), ['datei/b', 'ordner', 'verweis/a.txt'])
  assert.deepEqual([placed, Object.keys(notes)], [['gut.txt'], ['gut.txt']])
  assert.deepEqual(tree(outside), { 'a.txt': 'unberührt' })
  assert.equal(text(folder, 'ordner/x'), 'x')
})

test('a backup that was made before the PC went off is used, not made again', async () => {
  const folder = put(place(), { 'a.txt': 'alt' })
  fs.linkSync(path.join(folder, 'a.txt'), path.join(folder, 'a.txt.void-backup'))
  const [file] = await stage({ 'a.txt': 'neu' })
  await putFile(folder, file)
  assert.deepEqual(tree(folder), { 'a.txt': 'neu', 'a.txt.void-backup': 'alt' })
})

// Each of these stands for something that happens between two steps of putFile().
const real = { rename: fs.promises.rename, link: fs.promises.link }
const restore = () => Object.assign(fs.promises, real)
const instead = (t, name, action) => {
  t.after(restore)
  fs.promises[name] = action
}
const refuse = code => async () => { throw Object.assign(new Error('made up'), { code }) }
const names = dir => fs.readdirSync(dir).sort()

test('what an agent adds while its session is replaced is not lost', async t => {
  const folder = place(), target = path.join(folder, 'a.jsonl')
  const arrive = async rule => putFile(folder, (await stage({ 'a.jsonl': '1\n2\n' }))[0], rule)
  for (const [rule, suffix] of [[{ grows: true }, ''], [{ judge: () => 'replace' }, '-2']]) {
    fs.writeFileSync(target, '1\n')
    // Right after the last look at the file, before it is replaced.
    instead(t, 'rename', async (...args) => {
      fs.appendFileSync(target, 'mine\n')
      return real.rename(...args)
    })
    const { result, backup } = await arrive(rule)
    assert.deepEqual([result, backup], ['placed', `${target}.void-backup${suffix}`])
    assert.deepEqual([text(target), text(backup)], ['1\n2\n', '1\nmine\n'])
  }
  restore()
  // A little earlier: nothing is replaced, and nothing is left over.
  for (const change of [() => fs.appendFileSync(target, 'mine\n'), () => { fs.writeFileSync(`${target}.neu`, '3\n'); fs.renameSync(`${target}.neu`, target) }]) {
    fs.writeFileSync(target, '1\n')
    const before = names(folder)
    instead(t, 'link', async (...args) => {
      await real.link(...args)
      change()
    })
    await assert.rejects(arrive({ grows: true }), code('changed'))
    assert.ok(['1\nmine\n', '3\n'].includes(text(target)))
    assert.deepEqual(names(folder), before)
  }
})

test('a file that cannot be replaced stays as it is, and the next try finds nothing in its way', async t => {
  const folder = put(place(), { 'a.txt': 'hier' })
  instead(t, 'rename', refuse('ENOSPC'))
  for (const link of [real.link, refuse('EPERM')]) {
    instead(t, 'link', link)
    for (const rule of [{}, { grows: true }]) {
      await assert.rejects(putFile(folder, (await stage({ 'a.txt': 'hier und dort' }))[0], rule), { code: 'ENOSPC' })
      assert.deepEqual(tree(folder), { 'a.txt': 'hier' })
    }
  }
})

test('from another drive, and on one without second names, the same rules hold', async t => {
  const folder = place(), outside = put(place('Außen'), { x: 'unberührt' })
  instead(t, 'rename', async (from, to) => {
    if (path.dirname(from) !== path.dirname(to)) await refuse('EXDEV')()
    return real.rename(from, to)
  })
  instead(t, 'link', refuse('EPERM'))
  const arrive = async (content, rule) => (await putFile(folder, (await stage({ a: content }))[0], rule)).result
  // Half a copy from the last time, or a link with its name.
  put(folder, { 'a.void-part': 'halb und viel zu lang' })
  assert.equal(await arrive('1'), 'placed')
  if (!WINDOWS) fs.symlinkSync(path.join(outside, 'x'), path.join(folder, 'a.void-part'))
  assert.equal(await arrive('12', { grows: true }), 'placed')
  assert.deepEqual(tree(folder), { a: '12' })
  assert.equal(await arrive('3'), 'placed')
  assert.equal(await arrive('4'), 'placed')
  assert.deepEqual(tree(folder), { a: '4', 'a.void-backup': '12', 'a.void-backup-2': '3' })
  assert.deepEqual(tree(outside), { x: 'unberührt' })
  // Copying takes a while: what an agent writes meanwhile, also into a file that was not there, is seen before the last step.
  instead(t, 'rename', async () => {
    fs.appendFileSync(path.join(folder, 'a'), 'mehr')
    await refuse('EXDEV')()
  })
  for (const before of ['4mehr', 'mehr']) {
    await assert.rejects(arrive('4 und 5', { grows: true }), code('changed'))
    assert.deepEqual(tree(folder), { a: before, 'a.void-backup': '12', 'a.void-backup-2': '3' })
    fs.unlinkSync(path.join(folder, 'a'))
  }
})

test('a write-protected file is replaced from another drive too and stays so; Windows keeps the old one', async t => {
  const folder = put(place(), { 'a.txt': 'alt', 'b.txt': 'alt' }), files = await stage({ 'a.txt': 'neu', 'b.txt': 'neu' })
  fs.chmodSync(path.join(folder, 'a.txt'), 0o444)
  t.after(() => { for (const name of fs.readdirSync(folder)) fs.chmodSync(path.join(folder, name), 0o666) })
  instead(t, 'rename', async (from, to) => {
    if (path.dirname(from) !== path.dirname(to)) await refuse('EXDEV')()
    return real.rename(from, to)
  })
  // Neither can the copy of the old one be a second name of it.
  instead(t, 'link', refuse('EPERM'))
  const { placed, blocked } = await placeFolder(folder, files)
  assert.deepEqual([placed, blocked], WINDOWS ? [['b.txt'], ['a.txt']] : [['a.txt', 'b.txt'], []])
  assert.deepEqual(tree(folder), { 'a.txt': WINDOWS ? 'alt' : 'neu', 'b.txt': 'neu', ...(WINDOWS ? {} : { 'a.txt.void-backup': 'alt' }), 'b.txt.void-backup': 'alt' })
  if (!WINDOWS) assert.deepEqual(['a.txt', 'a.txt.void-backup'].map(name => fs.statSync(path.join(folder, name)).mode & 0o777), [0o444, 0o444])
})

test('a file that finds no place keeps none of the others from theirs, and what was here is as it was', async t => {
  const old = { 'a.txt': 'alt', 'b.txt': 'alt', 'c.txt': 'alt' }
  const folder = put(place(), old)
  // Notes of void.12: only what each file was.
  const known = { files: Object.fromEntries(await Promise.all(Object.keys(old).map(async name => [name, await hashFile(path.join(folder, name))]))) }
  const files = goingOn(await stage({ 'a.txt': 'neu', 'b.txt': 'neu', 'c.txt': 'neu', 'neu/d.txt': 'neu' }), known)
  instead(t, 'rename', async (from, to) => /[ab]\.txt$/.test(to) ? refuse(to.endsWith('a.txt') ? 'EBUSY' : 'ENOSPC')() : real.rename(from, to))
  const got = await placeFolder(folder, files, known)
  assert.deepEqual([got.placed, got.blocked, got.backups, got.error.code], [['c.txt', 'neu/d.txt'], ['a.txt', 'b.txt'], [], 'EBUSY'])
  assert.deepEqual(Object.keys(got.notes), ['c.txt', 'neu/d.txt'])
  assert.deepEqual(tree(folder), { 'a.txt': 'alt', 'b.txt': 'alt', 'c.txt': 'neu', 'neu/d.txt': 'neu' })
  // A mistake of our own is none of the file.
  instead(t, 'rename', async () => { throw new TypeError('x') })
  await assert.rejects(placeFolder(folder, await stage({ 'a.txt': 'neu' })), TypeError)
})

test('only this account can read what was put in place', { skip: WINDOWS && 'Windows takes the rights from the folder' }, async () => {
  const folder = path.join(place(), 'neu')
  await placeFolder(folder, await stage({ 'b/a.txt': '1' }))
  assert.deepEqual(['', 'b', 'b/a.txt'].map(name => fs.statSync(path.join(folder, name)).mode & 0o777), [0o700, 0o700, 0o600])
})

test('every thread without a project gets a folder of its own, whatever its name was', async () => {
  const parent = path.join(place(), 'scratch')
  const made = await Promise.all(Array.from({ length: 5 }, () => claimFolder(parent, '2026-12-27 Grüße')))
  assert.equal(new Set(made).size, 5)
  assert.deepEqual(fs.readdirSync(parent).sort(), ['2026-12-27 Grüße', ...[2, 3, 4, 5].map(i => `2026-12-27 Grüße-${i}`)])
  for (const name of ['../../raus', 'C:\\Windows', 'NUL', '', undefined]) assert.match(path.relative(parent, await claimFolder(parent, name)), /^thread(?:-\d)?$/)
})

// ---- Claude's sessions ----

const S1 = '11111111-2222-3333-4444-555555555555', S2 = '66666666-7777-8888-9999-aaaaaaaaaaaa'
const claude = () => place('Konto')
const sessionStage = (files, ids = [S1, S2]) => stageSessions(path.join(place('Zwischen'), 'neu'), parts(files), ids, load)

test('Claude\'s folder has the name Claude gives it, up to 200 characters', () => {
  const { claudeName: ofTheMove } = require('../desktop/move-steps.cjs')
  for (const cwd of ['C:\\Users\\Jörg Müller\\Mein Shop', '/home/jo/shop.de', 'D:\\a_b\\日本']) assert.equal(claudeName(cwd), ofTheMove(cwd))
  assert.equal(claudeName('C:\\Users\\Jörg Müller\\a.b_c'), 'C--Users-J-rg-M-ller-a-b-c')
  const base = path.resolve(path.sep, 'x')
  const of = length => base + 'y'.repeat(length - base.length)
  assert.equal(projectFolder(root, of(200)), path.join(root, 'projects', claudeName(of(200))))
  assert.equal(projectFolder(root, of(201)), null)
  // Claude looks at the folder a link leads to.
  const real = place('Echt'), at = path.join(place(), 'verweis')
  link(real, at)
  assert.equal(projectFolder(root, at), path.join(root, 'projects', claudeName(fs.realpathSync(real))))
})

test('a session goes with everything beside it to the folder it continues in, byte for byte', async () => {
  const a = claude(), b = claude()
  const files = { [`${S1}.jsonl`]: '{"cwd":"C:\\\\alt"}\n', [`${S1}/subagents/agent-1.jsonl`]: '{}\n', [`${S1}/tool-results/1.txt`]: 'ü', [`${S1}/custom-title.json`]: '{}', [`${S1}/tool-results/.env`]: 'read by an agent' }
  put(path.join(a, 'projects', 'C--alt'), { ...files, [`${S2}.jsonl`]: 'another thread', 'memory/MEMORY.md': 'not ours', [`${S1}.jsonl.void-backup`]: 'old' })
  const packed = await collectSessions({ configDir: a, ids: [S1, S1, '99999999-2222-3333-4444-555555555555', 'codex-1', '..'] })
  assert.deepEqual(packed.files.map(file => file.name).sort(), Object.keys(files).sort())
  assert.deepEqual(packed.missing, ['99999999-2222-3333-4444-555555555555', 'codex-1', '..'])
  assert.equal(packed.over, null)
  const cwd = place('Müllers Shop')
  const staged = await stageSessions(path.join(place(), 'neu'), packed.files, [S1], readEntry)
  const { placed, backups } = await placeSessions({ configDir: b, sessions: [{ id: S1, cwd }], files: staged })
  assert.deepEqual(tree(path.join(b, 'projects')), Object.fromEntries(Object.entries(files).map(([name, content]) => [`${path.basename(projectFolder(b, cwd))}/${name}`, content])))
  assert.equal(path.basename(placed.at(-1)), `${S1}.jsonl`, 'the session itself comes last')
  assert.deepEqual(backups, [])
})

test('with copies in two folders the last one written counts, and an account without sessions is no error', async () => {
  const dir = claude()
  put(path.join(dir, 'projects'), { [`alt/${S1}.jsonl`]: 'alt', [`neu/${S1}.jsonl`]: 'neuer', 'datei.txt': '' })
  fs.utimesSync(path.join(dir, 'projects', 'alt', `${S1}.jsonl`), 1000, 1000)
  const { files } = await collectSessions({ configDir: dir, ids: [S1] })
  assert.equal(text(files[0].file), 'neuer')
  assert.deepEqual((await collectSessions({ configDir: claude(), ids: [S1] })).missing, [S1])
})

test('sessions over the limit stay here together', async () => {
  const dir = claude()
  put(path.join(dir, 'projects', 'p'), { [`${S1}.jsonl`]: '12345', [`${S2}.jsonl`]: '12345', [`${S2}/tool-results/1`]: '12345' })
  assert.equal((await collectSessions({ configDir: dir, ids: [S1, S2], maxBytes: 15 })).bytes, 15)
  for (const maxBytes of [14, 9, 4]) assert.deepEqual(await collectSessions({ configDir: dir, ids: [S1, S2], maxBytes }), { files: [], bytes: 0, missing: [], over: 'size' })
})

test('a session that is here is never destroyed', async () => {
  const configDir = claude(), cwd = place('Shop')
  const folder = projectFolder(configDir, cwd)
  const arrive = async files => placeSessions({ configDir, sessions: [{ id: S1, cwd }], files: await sessionStage(files) })
  const name = `${S1}.jsonl`
  const long = 'z'.repeat(3 * 1024 * 1024)
  // The beginning of the new one: replaced, nothing left over.
  put(folder, { [name]: `${long}1\n` })
  assert.equal((await arrive({ [name]: `${long}1\n2\n` })).backups.length, 0)
  assert.equal(text(folder, name), `${long}1\n2\n`)
  // The same one again, and an older one: this file is further on and stays.
  assert.deepEqual(await arrive({ [name]: `${long}1\n2\n` }), { placed: [], backups: [], ahead: [], blocked: [], tooLong: [] })
  assert.deepEqual((await arrive({ [name]: `${long}1\n` })).ahead, [path.join(folder, name)])
  assert.equal(text(folder, name), `${long}1\n2\n`)
  // Both went on: the new one counts, ours stays beside it. Twice.
  for (const [content, suffix] of [['3\n4\n', ''], ['5\n', '-2']]) {
    const mine = text(folder, name)
    assert.deepEqual((await arrive({ [name]: `${long}1\n${content}` })).backups, [path.join(folder, `${name}.void-backup${suffix}`)])
    assert.equal(text(folder, name), `${long}1\n${content}`)
    assert.equal(text(folder, `${name}.void-backup${suffix}`), mine)
  }
  assert.deepEqual(fs.readdirSync(folder).sort(), [name, `${name}.void-backup`, `${name}.void-backup-2`])
  assert.deepEqual((await collectSessions({ configDir, ids: [S1] })).files.map(file => file.name), [name])
})

test('files beside a session: what only this PC has stays, a changed one keeps its old state', async () => {
  const configDir = claude(), cwd = place()
  const folder = put(projectFolder(configDir, cwd), { [`${S1}/custom-title.json`]: '{"t":"alt"}', [`${S1}/tool-results/hier.txt`]: 'x', [`${S1}/state.json`]: '[1]\n\n', [`${S2}.jsonl`]: 'fremd' })
  await placeSessions({ configDir, sessions: [{ id: S1, cwd }], files: await sessionStage({ [`${S1}/custom-title.json`]: '{"t":"alt, neu"}', [`${S1}/state.json`]: '[1]\n', [`${S1}.jsonl`]: '1' }) })
  assert.deepEqual(tree(folder), { [`${S1}.jsonl`]: '1', [`${S1}/custom-title.json`]: '{"t":"alt, neu"}', [`${S1}/custom-title.json.void-backup`]: '{"t":"alt"}', [`${S1}/tool-results/hier.txt`]: 'x',
    // Only a .jsonl grows: a shorter one of these is not an older one.
    [`${S1}/state.json`]: '[1]\n', [`${S1}/state.json.void-backup`]: '[1]\n\n', [`${S2}.jsonl`]: 'fremd' })
})

test('a folder name Claude would cut: no copy, and the page can say so', async () => {
  const configDir = claude()
  const cwd = path.resolve(path.sep, 'x'.repeat(210))
  const result = await placeSessions({ configDir, sessions: [{ id: S1, cwd }], files: await sessionStage({ [`${S1}.jsonl`]: '1' }) })
  assert.deepEqual(result, { placed: [], backups: [], ahead: [], blocked: [], tooLong: [S1] })
  assert.deepEqual(fs.readdirSync(configDir), [])
})

test('a package writes nothing in Claude\'s folder but the sessions of its thread', async () => {
  const configDir = claude(), cwd = place()
  for (const name of [`${S2}.jsonl`, `${S2}/a`, 'memory/MEMORY.md', 'settings.json', S1, `${S1}.json`, `${S1}.jsonl/a`, `../${S1}.jsonl`, `${S1}/../x`, `${S1}/CON`, `${S1}/a:b`, `${S1}\\a`, `C:/${S1}.jsonl`, `${S1}.jsonl.void-backup`]) {
    await assert.rejects(sessionStage({ [name]: '1' }, [S1]), code('unsafe_path'), name)
    await assert.rejects(placeSessions({ configDir, sessions: [{ id: S1, cwd }], files: [{ name, staged: 'x' }] }), code('unsafe_path'), name)
  }
  assert.deepEqual(fs.readdirSync(configDir), [])
})

// ---- projects ----

test('an address leaves this PC without login, and all spellings of a repository are one', () => {
  const token = 'ghp_' + 'x'.repeat(8)
  const clean = {
    [`https://${token}@github.com/Acme/Shop.git`]: 'https://github.com/Acme/Shop.git',
    [`https://jo:${token}@github.com/acme/shop?key=${token}#${token}`]: 'https://github.com/acme/shop',
    [`ssh://git:${token}@github.com:22/acme/shop.git`]: 'ssh://git@github.com:22/acme/shop.git',
    'git@github.com:Acme/shop.git': 'git@github.com:Acme/shop.git',
    ' github.com:acme/shop/ ': 'github.com:acme/shop/',
  }
  for (const [from, to] of Object.entries(clean)) {
    assert.equal(cleanGitUrl(from), to)
    assert.equal(gitKey(from), 'github.com/acme/shop', from)
  }
  assert.equal(gitKey('https://dev.example/M%C3%BCller/%41'), gitKey('git@dev.example:Müller/a'))
  for (const bad of ['C:\\repos\\shop', 'C:/repos/shop', '/srv/shop.git', '../shop', '\\\\nas\\shop', 'file:///srv/shop', 'ext::sh -c x', 'ext::x', '--upload-pack=x', '-x:y', 'https://', 'https://host/',
    `jo:${token}@host:shop`, 'https://a.b/c\nd', '', null, undefined]) {
    assert.equal(cleanGitUrl(bad), null, bad)
    assert.equal(gitKey(bad), null, bad)
  }
})

const repository = (dir, remotes) => put(dir, { '.git/config': `[core]\n\tbare = false\n${Object.entries(remotes).map(([name, url]) => `[remote "${name}"]\n\turl = ${url}\n\tfetch = +refs/heads/*\n`).join('')}[branch "url"]\n\turl = nein:nein\n` })

test('the address of a folder is read without Git: in a subfolder, a worktree and without any', async () => {
  const top = repository(place('Shop'), { upstream: 'git@github.com:acme/shop.git', origin: 'https://jo:geheim@github.com/jo/shop.git' })
  const urls = ['https://github.com/jo/shop.git', 'git@github.com:acme/shop.git']
  assert.deepEqual(await readGit(top), { urls, subfolder: '' })
  put(top, { 'apps/web/x': '' })
  assert.deepEqual(await readGit(path.join(top, 'apps', 'web')), { urls, subfolder: 'apps/web' })
  put(top, { '.git/worktrees/w1/commondir': '../..\n' })
  const worktree = put(place('Kopie'), { '.git': `gitdir: ${path.join(top, '.git', 'worktrees', 'w1')}\n` })
  assert.deepEqual(await readGit(worktree), { urls, subfolder: '' })
  assert.equal(await readGit(put(place(), { '.git': 'kaputt' })), null)
  const said = await describeProject({ id: 'p1', title: 'Shop', root: path.join(top, 'apps', 'web') })
  assert.deepEqual(said, { id: 'p1', title: 'Shop', folderName: 'web', git: { url: urls[0], subfolder: 'apps/web' } })
  assert.ok(!JSON.stringify(said).includes(root) && !JSON.stringify(said).includes('geheim'))
})

test('the folder of a project from the cloud: what is most likely comes first', async () => {
  const projectsRoot = place('Projekte')
  const url = 'https://github.com/acme/shop'
  const at = (name, remotes) => remotes ? repository(path.join(projectsRoot, name), remotes) : put(path.join(projectsRoot, name), { x: '' })
  const roots = {
    before: at('zugeordnet'), sameId: at('kennung'), fork: at('fork', { origin: 'git@github.com:jo/shop.git', upstream: url }),
    sameGit: at('git', { origin: 'git@github.com:Acme/Shop.git' }), part: path.join(at('teil', { origin: url }), 'apps'), other: at('fremd', { origin: 'https://github.com/x/y' }),
  }
  fs.mkdirSync(roots.part)
  const projects = Object.entries(roots).filter(([id]) => id !== 'before').map(([id, folder]) => ({ id, title: id, root: folder }))
  const project = { id: 'sameId', title: 'Mein Shop', folderName: 'shop', git: { url, subfolder: '' } }
  const short = list => list.map(({ kind, folder, projectId }) => [kind, folder && path.relative(projectsRoot, folder), projectId].filter(value => value !== undefined))
  at('Mein Shop')
  const all = await suggestFolders({ project, mapped: { folder: roots.before }, projects, projectsRoot })
  assert.deepEqual(short(all), [['mapped', 'zugeordnet', null], ['same_id', 'kennung', 'sameId'], ['same_git', 'git', 'sameGit'], ['same_git', 'fork', 'fork'], ['same_name', 'Mein Shop', null], ['clone', 'shop'], ['choose'], ['none']])
  assert.equal(all.find(entry => entry.kind === 'clone').url, url)
  // A folder of that name with another address is another project, and one that is taken is not cloned into.
  at('shop', { origin: 'https://github.com/someone/shop' })
  const without = { ...project, id: 'neu' }
  assert.deepEqual(short(await suggestFolders({ project: without, mapped: { folder: path.join(projectsRoot, 'nicht mehr da') }, projects: [], projectsRoot })), [['same_name', 'Mein Shop', null], ['clone', 'shop-2'], ['choose'], ['none']])
  // The part of a repository only fits the same part.
  assert.deepEqual(short(await suggestFolders({ project: { ...without, git: { url, subfolder: 'apps' } }, projects, projectsRoot })).filter(([kind]) => kind === 'same_git'), [['same_git', path.join('teil', 'apps'), 'part']])
  // No address, and a name that must not become a path.
  assert.deepEqual(short(await suggestFolders({ project: { id: 'x', title: '..', folderName: '../raus' }, projects: [], projectsRoot })), [['choose'], ['none']])
  assert.deepEqual(await suggestFolders({ project: null, projects, projectsRoot }), [{ kind: 'none' }])
})
