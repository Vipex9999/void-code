// "Discover skills", a newer version of one that is here (void/extensions/skills/install.mjs, edit.mjs): it is offered and
// shown with what is different, never put in by itself, never over what the user changed without a word, and the version
// before comes back whole.
//   node --test void/tests/skills-discover-update.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createCatalog } from '../extensions/skills/catalog.mjs'
import { MIT, skillMd, smallGithub } from './lib/small-github.mjs'
import { open, picture, skill, world, write } from './lib/skills-world.mjs'

const REPO = 'maker/tools'
const ID = 'library:pdf'
const NOVEMBER = Date.parse('2026-11-06')
const DECEMBER = Date.parse('2026-12-14')
const OLD = { 'SKILL.md': skillMd('pdf', '', 'Read forms.md.\n'), 'forms.md': 'Fill them in.\n', 'reference.md': 'one\ntwo\n', 'gone.md': 'old news\n', 'scripts/a.py': 'print(1)\n' }
const NEW = { 'SKILL.md': skillMd('pdf', 'allowed-tools: Bash(git:*)\n', 'Read FORMS.md.\n'), 'FORMS.md': 'Fill them in.\n', 'reference.md': 'one\n2\n', 'scripts/a.py': 'print(1)\n', 'scripts/b.sh': 'echo hi\n' }
const inside = files => Object.fromEntries(Object.entries(files).filter(([, content]) => content !== undefined).map(([file, content]) => [`skills/pdf/${file}`, content]))
const fails = (work, code) => assert.rejects(work, { code })
const filesOf = folder => Object.fromEntries(fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name)).map(file => [path.relative(folder, file).replaceAll('\\', '/'), fs.readFileSync(file, 'utf8')]).sort())
const sorted = files => Object.fromEntries(Object.entries(files).sort())

/** A computer with the skill as it was in November, from the list or from a link. */
async function having({ link = false, more = {}, parts = ['bread'] } = {}) {
  const github = await smallGithub({ [REPO]: { files: { LICENSE: MIT, ...inside(OLD) }, date: '2026-11-06' } })
  const places = world(...parts)
  const entry = () => ({ ...github.entry(REPO, 'skills/pdf', { date: Date.parse(github.repos[REPO].date) }), name: 'pdf', description: 'x', notes: [] })
  const list = { at: 5 }
  const it = open(places, { fetcher: github.fetcher(), find: async id => (id === `${REPO}/skills/pdf` ? entry() : null), listAt: () => list.at, ...more })
  const { token } = await it.installer.look(link ? { link: `https://github.com/${REPO}/tree/main/skills/pdf` } : { id: `${REPO}/skills/pdf` })
  await it.installer.install(token)
  const publish = (files, date = '2026-12-14') => void (github.repos[REPO] = { files: { LICENSE: MIT, ...inside(files) }, date, commit: 'c'.repeat(40) })
  const catalog = () => createCatalog({ shipped: { at: list.at, skills: new Map([[entry().id, entry()]]) }, texts: {} })
  const from = async () => (await it.scan()).found.get(ID).from
  return { ...it, github, places, publish, list, catalog, from, folder: path.join(places.library, 'pdf'), origin: async () => (await it.store.load()).skills[ID].origin }
}

test('a newer version in the list is offered, an equal, older or harmful one is not', async () => {
  const it = await having()
  assert.equal(it.catalog().update(await it.from()), null)
  assert.deepEqual(await it.installer.look({ update: ID }), { upToDate: true })
  it.publish(NEW)
  assert.deepEqual(it.catalog().update(await it.from()), { date: DECEMBER, skipped: false })
  assert.equal(it.catalog().update(await it.from(), () => true), null)
  // Taken back by its maker: older by its own date, and still what the list says now.
  it.publish(NEW, '2026-10-01')
  assert.equal(it.catalog().update(await it.from()).date, Date.parse('2026-10-01'))
  // A list from before, for example after an older Void Code was installed again.
  it.list.at = 4
  assert.equal(it.catalog().update(await it.from()), null)
  assert.deepEqual(await it.installer.look({ update: ID }), { upToDate: true })
})

test('what is different is said before anything changes, new scripts and rights on their own', async () => {
  const it = await having()
  it.publish(NEW)
  const before = picture(it.places)
  const { token, update, from, inTheWay } = await it.installer.look({ update: ID })
  assert.deepEqual(update, {
    id: ID,
    date: NOVEMBER,
    yours: false,
    files: [
      { path: 'FORMS.md', was: 'forms.md', kind: 'renamed' },
      { path: 'SKILL.md', was: 'SKILL.md', kind: 'changed' },
      { path: 'gone.md', was: 'gone.md', kind: 'removed' },
      { path: 'reference.md', was: 'reference.md', kind: 'changed' },
      { path: 'scripts/b.sh', was: null, kind: 'added' },
    ],
    scripts: ['scripts/b.sh'],
    changedScripts: [],
    tools: ['Bash(git:*)'],
    notes: ['allowed-tools'],
  })
  assert.deepEqual([from.date, inTheWay], [DECEMBER, []])
  assert.equal((await it.installer.read(token, 'reference.md')).text, NEW['reference.md'])
  assert.equal((await it.installer.read(token, 'reference.md', { old: true })).text, OLD['reference.md'])
  assert.equal((await it.installer.read(token, 'gone.md', { old: true })).text, OLD['gone.md'])
  for (const file of ['gone.md', '../bread/SKILL.md']) await fails(it.installer.read(token, file), 'unknown-id')
  for (const file of ['scripts/b.sh', '../bread/SKILL.md', path.join(it.places.library, 'bread', 'SKILL.md')]) await fails(it.installer.read(token, file, { old: true }), 'unknown-id')
  // Not a way around: installing over it is no update.
  await fails(it.installer.install(token, [ID]), 'name-taken')
  assert.deepEqual(picture(it.places), before)
})

test('a script that says something else now is named, also under another name', async () => {
  const it = await having()
  it.publish({ ...OLD, 'scripts/a.py': 'print(2)\n' })
  const { update } = await it.installer.look({ update: ID })
  assert.deepEqual([update.scripts, update.changedScripts], [[], ['scripts/a.py']])
  it.publish({ ...OLD, 'scripts/a.py': undefined, 'scripts/A.py': 'print(2)\n' })
  const { update: renamed } = await it.installer.look({ update: ID })
  assert.deepEqual([renamed.scripts, renamed.changedScripts], [[], ['scripts/A.py']])
})

test('the whole folder takes the place of the old one, and the old one comes back whole', async () => {
  const it = await having()
  it.publish(NEW)
  await it.changes.switch([ID], false)
  await it.changes.switch([ID], true)
  const before = picture(it.places)
  const { token } = await it.installer.look({ update: ID })
  const asked = it.github.asked.length
  const { id, changeId } = await it.installer.update(token)
  assert.equal(id, ID)
  assert.equal(it.github.asked.length, asked)
  assert.deepEqual(filesOf(it.folder), sorted(NEW))
  const now = (await it.view()).skills.find(entry => entry.id === ID)
  assert.deepEqual([now.on, now.shared, now.origin.date], [true, true, DECEMBER])
  assert.deepEqual(await it.installer.look({ update: ID }), { upToDate: true })
  const line = (await it.store.ledger()).at(-1)
  assert.equal(line.kind, 'updated')
  const tree = await it.store.treeHash(it.folder)
  assert.deepEqual((await it.editor.history(ID, null, tree)).map(entry => [entry.kind, entry.canUndo]).at(0), ['updated', false])
  assert.deepEqual((await it.editor.history(ID, 'x', tree)).map(entry => [entry.kind, entry.canUndo]), [['updated', true], ['switched-on', false], ['switched-off', false], ['installed', false]])

  // Changed since: going back would throw that away.
  const file = path.join(it.folder, 'reference.md')
  fs.writeFileSync(file, 'mine')
  await fails(it.editor.undo(changeId), 'changed')
  fs.writeFileSync(file, NEW['reference.md'])

  await it.editor.undo(changeId)
  assert.deepEqual(picture(it.places), before)
  assert.deepEqual(filesOf(it.folder), sorted(OLD))
  // Gone back from it, so it is still there to look at but no news any more.
  assert.deepEqual(it.catalog().update(await it.from()), { date: DECEMBER, skipped: true })
  await fails(it.editor.undo(changeId), 'changed')
  // And forward again.
  const again = await it.installer.look({ update: ID })
  await it.installer.update(again.token)
  assert.deepEqual(filesOf(it.folder), sorted(NEW))
  assert.equal((await it.origin()).skipped, undefined)
})

test('what the user changed stays, or goes to the backup when they say so', async () => {
  const it = await having()
  it.publish(NEW)
  const file = path.join(it.folder, 'SKILL.md')
  fs.appendFileSync(file, 'My own line.\n')
  write(path.join(it.folder, 'mine.md'), 'mine\n')
  const yours = filesOf(it.folder)
  const { token, update } = await it.installer.look({ update: ID })
  assert.equal(update.yours, true)
  assert.deepEqual(update.files.find(entry => entry.path === 'mine.md'), { path: 'mine.md', was: 'mine.md', kind: 'removed' })
  await fails(it.installer.update(token), 'changed-by-you')
  assert.deepEqual(filesOf(it.folder), yours)
  // Changed again after it was shown.
  fs.appendFileSync(file, 'And another.\n')
  await fails(it.installer.update(token, true), 'changed')
  const look = await it.installer.look({ update: ID })
  const mine = filesOf(it.folder)
  const { changeId } = await it.installer.update(look.token, true)
  assert.deepEqual(filesOf(it.folder), sorted(NEW))
  await it.editor.undo(changeId)
  assert.deepEqual(filesOf(it.folder), mine)
  assert.equal((await it.installer.look({ update: ID })).update.yours, true)
})

test('keeping the version that is here: that one is no news any more, a still newer one is', async () => {
  const it = await having()
  it.publish(NEW)
  const { token } = await it.installer.look({ update: ID })
  await it.installer.skip(token)
  assert.deepEqual(filesOf(it.folder), sorted(OLD))
  assert.deepEqual(it.catalog().update(await it.from()), { date: DECEMBER, skipped: true })
  it.publish({ ...NEW, 'reference.md': 'three\n' }, '2026-12-20')
  assert.deepEqual(it.catalog().update(await it.from()), { date: Date.parse('2026-12-20'), skipped: false })
  await fails(it.installer.update(token), 'looked-too-long')
})

test('one that is switched off is updated where it lies and stays off', async () => {
  const it = await having()
  it.publish(NEW)
  await it.changes.switch([ID], false)
  const { token } = await it.installer.look({ update: ID })
  await it.installer.update(token)
  const now = (await it.view()).skills.find(entry => entry.id === ID)
  assert.deepEqual([now.on, now.origin.date, fs.existsSync(it.folder)], [false, DECEMBER, false])
  await it.changes.switch([ID], true)
  assert.deepEqual(filesOf(it.folder), sorted(NEW))
})

test('one from a link follows its branch, held to all a link is held to', async () => {
  const it = await having({ link: true })
  assert.deepEqual(await it.installer.look({ update: ID }), { upToDate: true })
  it.publish(NEW)
  // Nobody asks GitHub about it unasked, and our list has no say in it.
  assert.equal(it.catalog().update(await it.from()), null)
  const { token, from } = await it.installer.look({ update: ID })
  assert.equal(from.source, 'link')
  await it.installer.update(token)
  assert.deepEqual([filesOf(it.folder), (await it.origin()).ref], [sorted(NEW), 'main'])
  it.publish({ ...NEW, 'tool.exe': 'MZ' })
  const bad = await it.installer.look({ update: ID })
  assert.deepEqual([bad.token, bad.stops.map(({ code }) => code)], [null, ['program']])
  // Renamed, or gone.
  it.publish({ ...NEW, 'SKILL.md': skillMd('other') })
  assert.ok((await it.installer.look({ update: ID }).catch(error => error)).code === 'renamed')
  it.github.repos[REPO] = { files: { 'README.md': 'moved' } }
  await fails(it.installer.look({ update: ID }), 'no-skill-there')
  assert.deepEqual(filesOf(it.folder), sorted(NEW))
})

test('a harmful newer version is neither shown nor put in', async () => {
  let harmful = false
  const it = await having({ more: { isRevoked: () => harmful } })
  it.publish(NEW)
  const { token } = await it.installer.look({ update: ID })
  harmful = true
  await fails(it.installer.look({ update: ID }), 'revoked')
  await fails(it.installer.update(token), 'revoked')
  assert.deepEqual(filesOf(it.folder), sorted(OLD))
})

test('only a skill that came from the net has newer versions, and an id is never a path', async () => {
  const it = await having({ parts: ['bread', 'cloud'] })
  for (const id of ['library:bread', 'claude-cloud:docx', 'library:nope', '../../x', '__proto__', '']) await fails(it.installer.look({ update: id }), 'unknown-id')
  const { token } = await it.installer.look({ id: `${REPO}/skills/pdf` })
  await fails(it.installer.update(token), 'unknown-id')
  await fails(it.installer.skip(token), 'unknown-id')
  // Put another one in its place by hand: it is not what came from the net any more, and is treated as changed.
  fs.rmSync(it.folder, { recursive: true })
  skill(it.folder)
  it.publish(NEW)
  assert.equal((await it.installer.look({ update: ID })).update.yours, true)
})
