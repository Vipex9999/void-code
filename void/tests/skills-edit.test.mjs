// Skills & Plugins, changing a text, its history, putting away (void/extensions/skills/edit.mjs).
//   node --test void/tests/skills-edit.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { readItem } from '../extensions/skills/library.mjs'
import { adoptAll, finish, flags, link, open, picture, skill, world, write } from './lib/skills-world.mjs'

const item = async (app, id) => {
  const read = await readItem((await app.scan()).found.get(id))
  return { ...read, history: await app.editor.history(id, read.hash) }
}
const kinds = history => history.map(line => `${line.kind}${line.canUndo ? ' undo' : ''}`)

test('a new text keeps the form of the file, and undoing brings the old one back byte for byte', async () => {
  const places = world('routes')
  const app = open(places)
  const file = path.join(places.claude, 'skills', 'routes', 'SKILL.md')
  write(file, '\uFEFF---\r\nname: routes\r\n---\r\n\r\nOld ä\r\n')
  const before = fs.readFileSync(file)
  const first = await item(app, 'claude-own:routes')
  // As a text field gives it back.
  const saved = await app.editor.save('claude-own:routes', first.markdown.replaceAll('\r\n', '\n').replace('\uFEFF', '').replace('Old', 'New €'), first.hash)
  assert.equal(fs.readFileSync(file, 'utf8'), '\uFEFF---\r\nname: routes\r\n---\r\n\r\nNew € ä\r\n')
  assert.equal((await item(app, 'claude-own:routes')).hash, saved.hash)
  assert.deepEqual(kinds((await item(app, 'claude-own:routes')).history), ['edited undo'])
  // Saved without a change: no line in the history.
  assert.deepEqual(await app.editor.save('claude-own:routes', fs.readFileSync(file, 'utf8'), saved.hash), { hash: saved.hash, changeId: null })
  await app.editor.undo(saved.changeId)
  assert.ok(fs.readFileSync(file).equals(before))
  assert.deepEqual(kinds((await item(app, 'claude-own:routes')).history), ['undone', 'edited'])
  await assert.rejects(app.editor.undo(saved.changeId), { code: 'changed' })
  // A file with Unix lines stays one, also with a Windows line in the new text.
  write(file, 'a\nb\n')
  const unix = await item(app, 'claude-own:routes')
  await app.editor.save('claude-own:routes', 'a\nc\n', unix.hash)
  assert.equal(fs.readFileSync(file, 'utf8'), 'a\nc\n')
  assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ['SKILL.md', 'references'])
})

test('changed by someone else meanwhile: nothing is written, by saving and by undoing', async () => {
  const places = world('routes')
  const app = open(places)
  const file = path.join(places.claude, 'skills', 'routes', 'SKILL.md')
  const { markdown, hash } = await item(app, 'claude-own:routes')
  const { changeId } = await app.editor.save('claude-own:routes', `${markdown}More.`, hash)
  write(file, 'Someone else.')
  const picture1 = picture(places)
  await assert.rejects(app.editor.save('claude-own:routes', 'Mine.', hash), { code: 'changed' })
  await assert.rejects(app.editor.undo(changeId), { code: 'changed' })
  assert.deepEqual(picture(places), picture1)
  assert.deepEqual(kinds((await item(app, 'claude-own:routes')).history), ['edited'])
})

test('only the user\'s own files: not claude.ai\'s copies, not another program\'s, no plugins, no empty text, no other encoding', async () => {
  const places = world('cloud', 'arm', 'routes')
  const app = open(places)
  const before = picture(places)
  for (const id of ['claude-cloud:docx', 'library:robot-arm']) {
    const { hash } = await item(app, id)
    await assert.rejects(app.editor.save(id, 'x', hash), { code: 'not-editable' }, id)
    await assert.rejects(app.editor.archive(id), { code: 'not-editable' }, id)
  }
  await assert.rejects(app.editor.save('claude-own:nope', 'x', ''), { code: 'unknown-id' })
  const { hash } = await item(app, 'claude-own:routes')
  await assert.rejects(app.editor.save('claude-own:routes', ' \n', hash), { code: 'empty' })
  assert.deepEqual(picture(places), before)
  const latin = Buffer.from('Gr\xfc\xdfe', 'latin1')
  write(path.join(places.claude, 'skills', 'routes', 'SKILL.md'), latin)
  const odd = await item(app, 'claude-own:routes')
  await assert.rejects(app.editor.save('claude-own:routes', 'Grüße!', odd.hash), { code: 'not-text' })
  assert.ok(fs.readFileSync(path.join(places.claude, 'skills', 'routes', 'SKILL.md')).equals(latin))
})

test('the history goes along into the library and back, and half a line at its end harms nothing', async () => {
  const places = world('routes')
  const app = open(places)
  const { markdown, hash } = await item(app, 'claude-own:routes')
  const { changeId } = await app.editor.save('claude-own:routes', `${markdown}More.`, hash)
  fs.appendFileSync(path.join(places.data, 'ledger.jsonl'), '{"id":"half","ki')
  await finish(await app.changes.setup(adoptAll('claude-own:routes')))
  assert.deepEqual(kinds((await item(app, 'library:routes')).history), ['adopted', 'edited undo'])
  await finish(await app.changes.undoSetup())
  assert.deepEqual(kinds((await item(app, 'claude-own:routes')).history), ['given-back', 'adopted', 'edited undo'])
  await finish(await app.changes.setup(adoptAll('claude-own:routes')))
  // Undone where the skill is now, not where it was.
  assert.equal((await app.editor.undo(changeId)).id, 'library:routes')
  assert.equal(fs.readFileSync(path.join(places.library, 'routes', 'SKILL.md'), 'utf8'), markdown)
})

test('putting away and back: links, switch and place included', async () => {
  const places = world('bread', 'routes')
  const app = open(places)
  const before = picture(places)
  const { changeId } = await app.editor.archive('library:bread')
  assert.deepEqual(flags(await app.view()), { 'claude-own:routes': 'on shared' })
  assert.equal(fs.existsSync(path.join(places.claude, 'skills', 'bread')), false)
  await app.editor.undo(changeId)
  assert.deepEqual(picture(places), before)
  await assert.rejects(app.editor.undo(changeId), { code: 'nothing-to-undo' })
  // One that is switched off comes back switched off.
  await app.changes.switch(['library:bread'], false)
  const off = await app.editor.archive('library:bread')
  assert.deepEqual(flags(await app.view()), { 'claude-own:routes': 'on shared' })
  await app.editor.undo(off.changeId)
  assert.equal(flags(await app.view())['library:bread'], 'off shared')
  // The name was taken meanwhile: both stay.
  const again = await app.editor.archive('claude-own:routes')
  skill(path.join(places.claude, 'skills', 'routes'), 'another')
  await assert.rejects(app.editor.undo(again.changeId), { code: 'name-taken' })
  await assert.rejects(app.editor.undo('nope'), { code: 'unknown-id' })
  await assert.rejects(app.editor.undo((await app.store.ledger()).find(line => line.kind === 'switched-off').id), { code: 'nothing-to-undo' })
})

test('two put away on one day do not get in each other\'s way', async () => {
  const places = world('routes')
  const app = open(places)
  await app.editor.archive('claude-own:routes')
  link(skill(path.join(places.library, 'routes'), 'two'), path.join(places.claude, 'skills', 'routes'))
  await app.editor.archive('library:routes')
  assert.equal(fs.readdirSync(path.join(places.data, 'archive')).length, 2)
})

const archived = async app => (await app.view()).archived.map(entry => `${entry.source}:${entry.name}`)

test('what was put away is listed, newest first, until it is back, and can come back much later', async () => {
  const places = world('bread', 'routes')
  let time = Date.UTC(2026, 0, 5)
  const app = open(places, { now: () => (time += 60_000) })
  assert.deepEqual((await app.view()).archived, [])
  const first = await app.editor.archive('claude-own:routes')
  const second = await app.editor.archive('library:bread')
  const listed = (await app.view()).archived
  assert.deepEqual(await archived(app), ['library:bread', 'claude-own:routes'])
  assert.deepEqual(listed.map(entry => entry.changeId), [second.changeId, first.changeId])
  assert.ok(listed[0].at > listed[1].at && listed[1].at > Date.UTC(2026, 0, 5))
  // Later, after other changes and a new start: the list is read from the disk.
  const next = open(places)
  await next.changes.switch(['library:bread'], false).catch(() => {})
  assert.deepEqual(await archived(next), ['library:bread', 'claude-own:routes'])
  const folder = (await next.scan()).archived.get(first.changeId)
  assert.ok(fs.existsSync(path.join(folder, 'SKILL.md')))
  await next.editor.undo(first.changeId)
  assert.deepEqual(await archived(next), ['library:bread'])
  // Put away again on the same day, into the folder that became free: listed once.
  await next.editor.archive('claude-own:routes')
  assert.deepEqual(await archived(next), ['claude-own:routes', 'library:bread'])
  // What is no longer in the archive cannot be brought back, so it is not offered.
  fs.rmSync((await next.scan()).archived.get(second.changeId), { recursive: true })
  assert.deepEqual(await archived(next), ['claude-own:routes'])
  await assert.rejects(next.editor.undo(second.changeId), { code: 'gone' })
})

test('brought back only where there is room: no second skill of that name, and a switched-off one stays off', async () => {
  const places = world('bread', 'routes')
  const app = open(places)
  // A new one of the same name, and switched off: two under one name would hide one of them.
  const { changeId } = await app.editor.archive('library:bread')
  skill(path.join(places.library, 'bread'), 'another')
  await app.changes.switch(['library:bread'], false)
  const before = picture(places)
  await assert.rejects(app.editor.undo(changeId), { code: 'name-taken' })
  assert.deepEqual(picture(places), before)
  assert.deepEqual(await archived(app), ['library:bread'])
  // Put away while off, and meanwhile another program's skill of that name was switched off: both find a place.
  await app.changes.switch(['claude-own:routes'], false)
  const off = await app.editor.archive('claude-own:routes')
  skill(path.join(places.codex, 'routes'), 'two')
  await app.changes.switch(['codex:routes'], false)
  await app.editor.undo(off.changeId)
  const now = flags(await app.view())
  assert.deepEqual([now['claude-own:routes'], now['codex:routes']], ['off shared', 'off'])
  await app.changes.switch(['claude-own:routes', 'codex:routes'], true)
  assert.match(fs.readFileSync(path.join(places.claude, 'skills', 'routes', 'SKILL.md'), 'utf8'), /Does one/)
  assert.match(fs.readFileSync(path.join(places.codex, 'routes', 'SKILL.md'), 'utf8'), /Does two/)
})

test('another program\'s link to a skill that was put away is not broken', async () => {
  const places = world('bread')
  const app = open(places)
  link(path.join(places.library, 'bread'), path.join(places.codex, 'bread'))
  link(path.join(places.claude, 'skills', 'bread'), path.join(places['gemini-cli'], 'bread'))
  const { changeId } = await app.editor.archive('library:bread')
  assert.deepEqual((await app.view()).problems, [])
  await app.editor.undo(changeId)
  assert.deepEqual([(await app.view()).problems, flags(await app.view())], [[], { 'library:bread': 'on shared' }])
})

test('asked for twice at the same time, as from two windows: it comes back once and stays whole', async () => {
  const places = world('bread')
  const app = open(places)
  const before = picture(places)
  const { changeId } = await app.editor.archive('library:bread')
  const answers = await Promise.allSettled([app.editor.undo(changeId), app.editor.undo(changeId)])
  assert.deepEqual(answers.map(answer => answer.reason?.code), [undefined, 'nothing-to-undo'])
  assert.deepEqual(picture(places), before)
})

test('Claude\'s link that somebody made again meanwhile does not keep a skill from coming back', async () => {
  const places = world('bread')
  const app = open(places)
  const before = picture(places)
  const again = () => link(path.join(places.library, 'bread'), path.join(places.claude, 'skills', 'bread'))
  const { changeId } = await app.editor.archive('library:bread')
  again()
  await app.editor.undo(changeId)
  assert.deepEqual(picture(places), before)
  await app.changes.switch(['library:bread'], false)
  again()
  assert.deepEqual(await app.changes.switch(['library:bread'], true), [{ id: 'library:bread', ok: true, error: null }])
  assert.deepEqual(picture(places), before)
  // One that leads somewhere else is the user's and stays.
  const off = await app.editor.archive('library:bread')
  link(path.join(places.codex, 'other'), path.join(places.claude, 'skills', 'bread'))
  const now = picture(places)
  await assert.rejects(app.editor.undo(off.changeId), { code: 'name-taken' })
  assert.deepEqual(picture(places), now)
})

test('an old message never brings back a later skill that lies in the same folder of the archive', async () => {
  const places = world('routes')
  const app = open(places)
  const first = await app.editor.archive('claude-own:routes')
  // Taken out of the archive by hand, and one of the same name put away on the same day.
  fs.rmSync((await app.scan()).archived.get(first.changeId), { recursive: true })
  skill(path.join(places.claude, 'skills', 'routes'), 'two')
  const second = await app.editor.archive('claude-own:routes')
  await assert.rejects(app.editor.undo(first.changeId), { code: 'gone' })
  assert.deepEqual((await app.view()).archived.map(entry => entry.changeId), [second.changeId])
  await app.editor.undo(second.changeId)
  assert.match(fs.readFileSync(path.join(places.claude, 'skills', 'routes', 'SKILL.md'), 'utf8'), /Does two/)
})

test('whatever lies in its place meanwhile stays, and the skill waits in the archive until there is room', async () => {
  const places = world('bread')
  const app = open(places)
  const { changeId } = await app.editor.archive('library:bread')
  const at = path.join(places.library, 'bread')
  const inTheWay = {
    'an empty folder': () => fs.mkdirSync(at),
    'a folder without a skill': () => write(path.join(at, 'notes.txt'), 'mine'),
    'a file': () => write(at, 'mine'),
    'a link to nowhere': () => link(path.join(places.codex, 'nowhere'), at),
  }
  for (const [what, put] of Object.entries(inTheWay)) {
    put()
    const before = picture(places)
    await assert.rejects(app.editor.undo(changeId), { code: 'name-taken' }, what)
    assert.deepEqual(picture(places), before, what)
    assert.deepEqual(await archived(app), ['library:bread'], what)
    if (fs.lstatSync(at).isSymbolicLink()) fs.unlinkSync(at)
    else fs.rmSync(at, { recursive: true })
  }
  // What was written into it in the archive comes along, also when the whole library is gone by then.
  fs.appendFileSync(path.join((await app.scan()).archived.get(changeId), 'SKILL.md'), 'Written meanwhile.')
  fs.rmSync(places.library, { recursive: true })
  await app.editor.undo(changeId)
  assert.match(fs.readFileSync(path.join(at, 'SKILL.md'), 'utf8'), /Written meanwhile\.$/)
})
