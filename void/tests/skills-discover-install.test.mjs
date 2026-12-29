// "Discover skills", from the net into the library (void/extensions/skills/install.mjs): first a look, then exactly what
// was looked at or nothing; no skill of the user's is ever overwritten, and the list of harmful ones beats everything.
//   node --test void/tests/skills-discover-install.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createCatalog } from '../extensions/skills/catalog.mjs'
import { createSkills } from '../extensions/skills/index.mjs'
import { SkillsError } from '../extensions/skills/state.mjs'
import { MIT, skillMd, smallGithub } from './lib/small-github.mjs'
import { baseOf, flags, link, newPlaces, open, picture, skill, world, write } from './lib/skills-world.mjs'

const REPO = 'maker/tools'
const PDF = { 'skills/pdf/SKILL.md': skillMd('pdf', 'license: MIT\n'), 'skills/pdf/scripts/merge.py': 'print("ä")\n', 'skills/pdf/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0]) }
const github = await smallGithub({ [REPO]: { files: { LICENSE: MIT, ...PDF, 'skills/docx/SKILL.md': skillMd('docx'), 'skills/bad/SKILL.md': skillMd('bad'), 'skills/bad/setup.exe': 'MZ', 'skills/stamps/SKILL.md': skillMd('stamps'), 'skills/birds/SKILL.md': skillMd('birds'), 'skills/robot-arm/SKILL.md': skillMd('robot-arm') } } })
const id = name => `${REPO}/skills/${name}`
const find = async wanted => (wanted.startsWith(`${REPO}/`) ? github.entry(REPO, wanted.slice(REPO.length + 1)) : null)
const app = (places, more = {}) => open(places, { fetcher: github.fetcher(), find, ...more })
const fails = (work, code) => assert.rejects(work, { code })
const codes = list => list.map(({ code }) => code)
const looked = places => (fs.existsSync(path.join(places.data, 'looked-at')) ? fs.readdirSync(path.join(places.data, 'looked-at')) : [])
const ledger = places => fs.readFileSync(path.join(places.data, 'ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
/** Every file of the skill as it was sent, and none besides. */
function isAll(folder, files = PDF, from = 'skills/pdf/') {
  const there = fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  assert.deepEqual(there.sort(), Object.keys(files).map(file => file.slice(from.length)).sort())
  for (const [file, content] of Object.entries(files)) assert.ok(fs.readFileSync(path.join(folder, file.slice(from.length))).equals(Buffer.from(content)), file)
}

test('looking at a skill changes nothing and says everything there is to say', async () => {
  const places = world()
  const before = picture(places)
  const { installer } = app(places)
  const { token, ...report } = await installer.look({ id: id('pdf') })
  assert.match(token, /^[0-9a-f]{32}$/)
  assert.deepEqual(report, {
    name: 'pdf',
    description: 'Does things with pdf.',
    from: { source: 'list', repo: REPO, path: 'skills/pdf', commit: github.commitOf(REPO), date: Date.parse('2026-11-14') },
    license: 'MIT',
    files: Object.entries(PDF).map(([file, content]) => ({ path: file.slice(11), size: Buffer.byteLength(content) })),
    tokens: 6,
    tools: [],
    scripts: [{ path: 'scripts/merge.py', language: 'Python' }],
    stops: [],
    notes: [{ code: 'scripts', count: 1, places: [{ file: 'scripts/merge.py', line: null }] }],
    agents: ['Claude', 'Codex', 'Antigravity'],
    inTheWay: [],
    cloud: null,
    others: [],
    update: null,
  })
  assert.deepEqual(await installer.read(token, 'scripts/merge.py'), { text: 'print("ä")\n', cut: false })
  assert.deepEqual(await installer.read(token, 'logo.png'), { text: null, cut: false })
  // Only the files that were named, and only of something that was looked at.
  for (const file of ['../../../state.json', 'scripts', 'scripts\\merge.py', path.join(places.claude, 'settings.json'), '', null, undefined]) await fails(installer.read(token, file), 'unknown-id')
  for (const other of ['', null, '..', token.toUpperCase().replace(/[A-F]/, 'x'), 'a'.repeat(32)]) await fails(installer.read(other, 'SKILL.md'), 'looked-too-long')
  assert.deepEqual(picture(places), before)
  await installer.forget(token)
  assert.deepEqual(looked(places), [])
  await fails(installer.install(token), 'looked-too-long')
})

test('installed: byte for byte, shared with Claude and Antigravity, and it is remembered where it came from', async () => {
  const places = world('bread', 'charts')
  const it = app(places)
  const { token } = await it.installer.look({ id: id('pdf') })
  const asked = github.asked.length
  const { id: made, changeId } = await it.installer.install(token)
  assert.equal(made, 'library:pdf')
  // Nothing is loaded a second time: what is installed is what was looked at.
  assert.equal(github.asked.length, asked)
  const folder = path.join(places.library, 'pdf')
  isAll(folder)
  assert.equal(fs.realpathSync(path.join(places.claude, 'skills', 'pdf')), fs.realpathSync(folder))
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(folder, 'scripts', 'merge.py')).mode & 0o111, 0)
  const { skills } = await it.view()
  const mine = skills.find(entry => entry.id === made)
  assert.deepEqual([mine.on, mine.shared, mine.loaded, mine.editable], [true, true, true, true])
  assert.deepEqual(mine.origin, { source: 'list', repo: REPO, path: 'skills/pdf', date: Date.parse('2026-11-14'), license: 'MIT' })
  assert.equal(skills.find(entry => entry.id === 'library:bread').origin, null)
  assert.ok(JSON.parse(fs.readFileSync(path.join(path.dirname(places.antigravity), 'skills.json'), 'utf8')).entries.length > 1)
  const line = ledger(places).at(-1)
  assert.deepEqual([line.id, line.kind, line.skill, line.from, line.put], [changeId, 'installed', made, id('pdf'), null])
  assert.deepEqual((await it.editor.history(made)).map(({ kind, canUndo }) => [kind, canUndo]), [['installed', false]])
  assert.deepEqual(looked(places), [])
  await fails(it.installer.install(token), 'looked-too-long')
  // Off, on, changed and put away like any other, and it still knows where it came from.
  await it.changes.switch([made], false)
  assert.equal((await it.view()).skills.find(entry => entry.id === made).origin.repo, REPO)
  await it.changes.switch([made], true)
  await it.editor.archive(made)
  const [away] = (await it.view()).archived
  assert.equal(away.name, 'pdf')
  await it.editor.undo(away.changeId)
  assert.equal((await it.view()).skills.find(entry => entry.id === made).origin.repo, REPO)
  isAll(folder)
})

test('on a computer that has no skills at all yet', async () => {
  const places = newPlaces()
  fs.mkdirSync(baseOf(places), { recursive: true })
  const it = app(places)
  const { token, agents } = await it.installer.look({ id: id('docx') })
  assert.deepEqual(agents, [])
  await it.installer.install(token)
  assert.deepEqual(Object.keys(picture(places, { empty: false })), ['.agents/skills/docx/SKILL.md'])
  // Without Claude there is no link to say so, so the record does: Claude gets it once it is there.
  assert.deepEqual(flags(await it.view()), { 'library:docx': 'on shared' })
})

test('with one stop there is nothing to install it with, and nothing of it is kept', async () => {
  const places = world('bread')
  const { installer } = app(places)
  const { token, stops, inTheWay } = await installer.look({ id: id('bad') })
  assert.deepEqual([token, codes(stops), inTheWay], [null, ['program'], []])
  assert.deepEqual(looked(places), [])
  await fails(installer.look({ id: 'maker/other/x' }), 'not-in-list')
  await fails(installer.look({ link: 'https://example.com/a/b' }), 'no-link')
})

test('a loader that hands out paths leading elsewhere writes nothing', async () => {
  const places = world('bread')
  const before = picture(places)
  for (const bad of ['../../../out.md', '..\\..\\out.md', 'C:\\out.md', '/out.md', 'SKILL.md:x', 'a/../../b']) {
    const files = [{ path: 'SKILL.md', content: Buffer.from(skillMd('pdf')), mode: '100644' }, { path: bad, content: Buffer.from('x'), mode: '100644' }]
    const { installer } = app(places, { fetcher: { listed: async () => ({ files, names: null }) } })
    const { token, stops } = await installer.look({ id: id('pdf') })
    assert.deepEqual([token, codes(stops)], [null, ['bad-path']], bad)
  }
  assert.deepEqual(picture(places), before)
  assert.deepEqual(looked(places), [])
})

test('files that were changed between the look and the click are not installed', async () => {
  const places = world('bread')
  const before = picture(places)
  for (const change of [folder => fs.appendFileSync(path.join(folder, 'SKILL.md'), 'More.'), folder => fs.writeFileSync(path.join(folder, 'new.py'), ''), folder => fs.unlinkSync(path.join(folder, 'logo.png')), folder => link(places.claude, path.join(folder, 'claude'))]) {
    const it = app(places)
    const { token } = await it.installer.look({ id: id('pdf') })
    change(path.join(places.data, 'looked-at', token, 'pdf'))
    await fails(it.installer.install(token), 'changed')
    await it.changes.start()
    assert.deepEqual(picture(places), before)
  }
})

test('one of the same name is in the way until the user says so, and then it can come back', async () => {
  const places = world('stamps')
  const it = app(places)
  const before = picture(places)
  const { token, inTheWay } = await it.installer.look({ id: id('stamps') })
  assert.deepEqual(inTheWay, [{ id: 'library:stamps', link: false, same: false }, { id: 'claude-own:stamps', link: false, same: false }])
  for (const replace of [undefined, [], ['library:stamps'], ['claude-own:stamps'], ['library:nope']]) await fails(it.installer.install(token, replace), 'name-taken')
  assert.deepEqual(picture(places), before)
  await it.installer.install(token, ['library:stamps', 'claude-own:stamps'])
  isAll(path.join(places.library, 'stamps'), { 'skills/stamps/SKILL.md': skillMd('stamps') }, 'skills/stamps/')
  const { archived, skills } = await it.view()
  assert.deepEqual(skills.map(entry => entry.id), ['library:stamps'])
  assert.deepEqual(archived.map(entry => [entry.name, entry.source]).sort(), [['stamps', 'claude-own'], ['stamps', 'library']])
  // While the new one is there the old one cannot come back over it.
  for (const { changeId, source } of archived) if (source === 'library') await fails(it.editor.undo(changeId), 'name-taken')
  await it.editor.archive('library:stamps')
  for (const { changeId } of archived) await it.editor.undo(changeId)
  assert.deepEqual(picture(places), before)
})

test('one that is switched off, written in another way, or the very same is noticed as well', async () => {
  const places = world('stamps')
  const it = app(places)
  await it.changes.switch(['library:stamps', 'claude-own:stamps'], false)
  assert.deepEqual((await it.installer.look({ id: id('stamps') })).inTheWay.map(entry => entry.id).sort(), ['claude-own:stamps', 'library:stamps'])
  const other = world('bread')
  skill(path.join(other.library, 'PDF'))
  assert.deepEqual((await app(other).installer.look({ id: id('pdf') })).inTheWay.map(entry => entry.id), ['library:PDF'])
  const again = app(world('bread'))
  await again.installer.install((await again.installer.look({ id: id('pdf') })).token)
  assert.deepEqual((await again.installer.look({ id: id('pdf') })).inTheWay, [{ id: 'library:pdf', link: false, same: true }])
})

test("another program's folder that is only linked is never replaced", async () => {
  const places = world('arm')
  const before = picture(places)
  const it = app(places)
  const { token, inTheWay } = await it.installer.look({ id: id('robot-arm') })
  assert.deepEqual(inTheWay.map(entry => entry.link), [true])
  await fails(it.installer.install(token, inTheWay.map(entry => entry.id)), 'not-editable')
  assert.deepEqual(picture(places), before)
})

test('the copy from claude.ai is switched off for it, its uses go on counting; one in another program stays', async () => {
  const places = world('cloud', 'birds')
  const it = app(places)
  const { token, cloud } = await it.installer.look({ id: id('docx') })
  assert.equal(cloud, true)
  await it.installer.install(token)
  assert.deepEqual(flags(await it.view())['claude-cloud:docx'], 'off shared')
  assert.equal(JSON.parse(fs.readFileSync(path.join(places.data, 'state.json'), 'utf8')).skills['library:docx'].adoptedFrom, 'claude-cloud:docx')
  // The user can still have it back.
  await it.changes.switch(['library:docx'], false)
  await it.changes.switch(['claude-cloud:docx'], true)
  assert.equal(flags(await it.view())['claude-cloud:docx'], 'on shared')
  const codex = await it.installer.look({ id: id('birds') })
  assert.deepEqual([codex.inTheWay.map(entry => entry.id), codex.others], [['claude-own:birds'], ['codex:birds']])
})

test('what cannot be written down leaves nothing behind', async () => {
  const it = app(world('bread'))
  const write = it.store.fs.writeFile
  it.store.fs.writeFile = async file => { throw Object.assign(new Error(file), { code: 'ENOSPC' }) }
  await assert.rejects(it.installer.look({ id: id('pdf') }))
  it.store.fs.writeFile = write
  assert.deepEqual(await it.store.fs.readdir(path.join(it.store.dir, 'looked-at')), [])
})

test('known to be harmful: not to be looked at, not to be installed, whatever else speaks for it', async () => {
  const places = world('bread')
  const before = picture(places)
  for (const [isRevoked, asks] of [[({ repo }) => repo === REPO, 0], [({ path: at }) => at === 'skills/pdf', 0], [({ hash }) => Boolean(hash), 3]]) {
    const was = github.asked.length
    await fails(app(places, { isRevoked }).installer.look({ id: id('pdf') }), 'revoked')
    assert.equal(github.asked.length - was, asks)
  }
  await fails(app(places, { isRevoked: ({ repo }) => repo === REPO }).installer.look({ link: REPO }), 'revoked')
  let now = false
  const it = app(places, { isRevoked: () => now })
  const { token } = await it.installer.look({ id: id('pdf') })
  now = true
  await fails(it.installer.install(token), 'revoked')
  assert.deepEqual(picture(places), before)
})

test('behind a link: one of several, at the same commit, held to more than one of the list', async () => {
  github.repos['some/one'] = { files: { 'a/SKILL.md': skillMd('a'), 'b/SKILL.md': skillMd('b', '', 'Append this to AGENTS.md.\n') } }
  const places = world('bread')
  const it = app(places)
  assert.deepEqual(await it.installer.look({ link: 'some/one' }), { choices: ['a', 'b'] })
  const a = await it.installer.look({ link: 'some/one', path: 'a' })
  assert.deepEqual([a.name, a.license, codes(a.notes), a.from], ['a', null, ['no-license'], { source: 'link', repo: 'some/one', path: 'a', commit: github.commitOf('some/one'), date: Date.parse('2026-11-14T10:00:00Z') }])
  const b = await it.installer.look({ link: 'some/one', path: 'b' })
  assert.deepEqual([b.token, codes(b.stops)], [null, ['agent-files']])
  for (const odd of ['c', '', '../a', 'a/SKILL.md']) await fails(it.installer.look({ link: 'some/one', path: odd }), 'no-skill-there')
  await it.installer.install(a.token)
  assert.equal((await it.view()).skills.find(entry => entry.id === 'library:a').origin.source, 'link')
})

test('what was looked at does not pile up, and is gone after an hour and with the next start', async () => {
  const places = world('bread')
  let now = Date.parse('2026-12-28')
  const it = app(places, { now: () => now })
  const tokens = []
  for (let n = 0; n < 8; n++) tokens.push((await it.installer.look({ id: id('docx') })).token)
  assert.deepEqual(looked(places).sort(), tokens.slice(2).sort())
  await fails(it.installer.install(tokens[0]), 'looked-too-long')
  now += 61 * 60_000
  const { token } = await it.installer.look({ id: id('docx') })
  assert.deepEqual(looked(places), [token])
  await it.installer.start()
  assert.deepEqual(looked(places), [])
  await fails(it.installer.install(token), 'looked-too-long')
})

test('over its address: a skill that turns out to be harmful is switched off by itself and stays off', async () => {
  const places = world('bread')
  const usage = { counted: { at: 1 }, refresh: async () => {}, counts: async () => ({ at: 1, skill: () => ({ uses: 0, lastUsedAt: null }), plugin: () => 0 }), stop() {} }
  const service = revoked => createSkills({ places, env: {}, usage, freshMs: 0, fetcher: github.fetcher(), revoked, catalog: createCatalog({ shipped: { at: 1, skills: new Map(['pdf', 'docx'].map(name => [id(name), github.entry(REPO, `skills/${name}`, { name, description: '', notes: [] })])) }, texts: {} }) })
  const ask = (skills, method, route, body) => skills.handle(method, `v1/skills${route.split('?')[0]}`.split('/'), body, new URLSearchParams(route.split('?')[1] ?? ''))
  const good = service({ repos: [], skills: [], sums: [] })
  for (const body of [{}, { id: 1 }, { id: id('pdf'), link: REPO }, { link: REPO, path: 7 }]) assert.deepEqual(await ask(good, 'POST', '/discover/preview', body), [400, { ok: false, error: 'bad-request' }])
  for (const body of [{}, { token: 'x', replace: 'y' }, { token: 'x', replace: [1] }]) assert.deepEqual(await ask(good, 'POST', '/discover/install', body), [400, { ok: false, error: 'bad-request' }])
  assert.deepEqual(await ask(good, 'POST', '/discover/install', { token: '../../x' }), [409, { ok: false, error: 'looked-too-long' }])
  assert.deepEqual(await ask(good, 'POST', '/discover/forget', { token: '../../..' }), [200, { ok: true }])
  assert.ok(fs.existsSync(places.claude))
  for (const name of ['pdf', 'docx']) {
    const [status, { token }] = await ask(good, 'POST', '/discover/preview', { id: id(name) })
    assert.equal(status, 200)
    assert.equal((await ask(good, 'GET', `/discover/file?token=${token}&path=SKILL.md`))[1].text, skillMd(name, name === 'pdf' ? 'license: MIT\n' : ''))
    assert.deepEqual((await ask(good, 'POST', '/discover/install', { token }))[1].id, `library:${name}`)
  }
  assert.deepEqual((await ask(good, 'GET', ''))[1].problems, [])

  const warned = service({ repos: [REPO], skills: [], sums: [] })
  const [, view] = await ask(warned, 'GET', '')
  assert.deepEqual(Object.fromEntries(view.skills.map(entry => [entry.name, entry.on])), { bread: true, docx: false, pdf: false })
  assert.equal(fs.existsSync(path.join(places.claude, 'skills', 'pdf')), false)
  // One had a script, so it may have done something; the other only ever was a text nobody used.
  assert.deepEqual(view.problems.map(({ name, code }) => [name, code]).sort(), [['docx', 'revoked'], ['pdf', 'revoked-used']])
  assert.deepEqual((await ask(warned, 'POST', '/switch', { ids: ['library:pdf'], on: true }))[1].results, [{ id: 'library:pdf', ok: false, error: 'revoked' }])
  // What the "skills" program noted down counts as well.
  skill(path.join(places.library, 'strange'))
  write(path.join(baseOf(places), '.agents', '.skill-lock.json'), { version: 3, skills: { strange: { source: REPO, skillPath: 'skills/strange/SKILL.md' } } })
  assert.equal((await ask(warned, 'GET', ''))[1].skills.find(entry => entry.name === 'strange').on, false)
})

test('what goes wrong has a reason the window has words for', async () => {
  const places = world('bread')
  const it = app(places, { fetcher: { listed: async () => { throw new SkillsError('offline') } } })
  await fails(it.installer.look({ id: id('pdf') }), 'offline')
  assert.deepEqual(looked(places), [])
  assert.equal(crypto.getHashes().includes('sha256'), true)
})
