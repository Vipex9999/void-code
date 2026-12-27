// Skills & Plugins, Antigravity's side (void/extensions/skills/antigravity.mjs): our own entries in its skills.json,
// and nobody else's.
//   node --test void/tests/skills-antigravity.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { baseOf, link, newPlaces, open, picture, skill, world, write } from './lib/skills-world.mjs'

const fileOf = places => path.join(path.dirname(places.antigravity), 'skills.json')
const read = places => JSON.parse(fs.readFileSync(fileOf(places), 'utf8'))
/** Shared with Claude: bread. Not: stamps. Links to another program: robot-arm (shared), saw (not). */
function library() {
  const places = world('bread', 'stamps', 'arm')
  link(skill(path.join(baseOf(places), 'programs', 'saw')), path.join(places.library, 'saw'))
  fs.rmSync(path.join(places.claude, 'skills', 'stamps'), { recursive: true })
  return places
}
const connected = async (places, more) => {
  const app = open(places, more)
  await app.changes.share('library:bread', false)
  await app.changes.share('library:bread', true)
  return app
}

test('one entry for the library without what is not shared, one for each link; the user\'s own entries stay as they are', async () => {
  const places = library()
  write(fileOf(places), { inherits: [{ path: '/x' }], entries: [{ path: '~/mine', include_only: ['a'] }, 'odd', 7], other: true })
  const app = await connected(places)
  const mine = [{ path: '~/mine', include_only: ['a'] }, 'odd', 7]
  const arm = { path: fs.realpathSync(path.join(baseOf(places), 'programs', 'robot-arm')) }
  assert.deepEqual(read(places), { inherits: [{ path: '/x' }], entries: [...mine, { path: places.library, exclude: ['saw', 'stamps'] }, arm], other: true })
  await app.changes.share('library:stamps', true)
  assert.deepEqual(read(places).entries[3], { path: places.library, exclude: ['saw'] })
  await app.changes.switch(['library:robot-arm', 'library:saw'], false)
  assert.deepEqual(read(places).entries, [...mine, { path: places.library }])
  // Something the user added to our entry himself.
  write(fileOf(places), { entries: [...mine, { path: places.library, exclude: ['his-own'], note: 1 }] })
  await app.changes.share('library:stamps', false)
  assert.deepEqual(read(places).entries[3], { path: places.library, note: 1, exclude: ['his-own', 'stamps'] })
  // The last shared one gone: the entries go, his stay.
  await app.changes.share('library:bread', false)
  assert.deepEqual(read(places).entries, mine)
})

test('the user has put the library there himself: his entry stays, and there is no second one', async () => {
  const places = library()
  const his = { path: `${places.library.replaceAll('\\', '/')}/`, exclude: ['bread'] }
  write(fileOf(places), { entries: [his] })
  const app = await connected(places)
  assert.deepEqual(read(places).entries.filter(entry => /skills/.test(entry.path) && !/programs/.test(entry.path)), [his])
  await app.changes.switch(['library:bread', 'library:robot-arm'], false)
  assert.deepEqual(read(places).entries, [his])
})

test('only where Antigravity is; a file Void Code made goes when nothing is left in it', async () => {
  const none = newPlaces()
  link(skill(path.join(none.library, 'bread')), path.join(none.claude, 'skills', 'bread'))
  await connected(none)
  assert.equal(fs.existsSync(path.join(baseOf(none), '.gemini')), false)
  const places = library()
  fs.rmSync(fileOf(places))
  const before = picture(places)
  const app = await connected(places)
  assert.equal(read(places).entries.length, 2)
  await app.changes.switch(['library:bread', 'library:robot-arm'], false)
  assert.equal(fs.existsSync(fileOf(places)), false)
  await app.changes.switch(['library:bread', 'library:robot-arm'], true)
  assert.equal(read(places).entries.length, 2)
  assert.deepEqual({ ...picture(places), '.gemini/config/skills.json': undefined }, { ...before, '.gemini/config/skills.json': undefined })
})

test('a file that is no JSON is left alone, the skill is switched all the same, and it is caught up later', async () => {
  const places = library()
  const app = await connected(places)
  const good = fs.readFileSync(fileOf(places), 'utf8')
  for (const broken of ['{ "entries": [', '{ "entries": {} }']) {
    write(fileOf(places), broken)
    await app.changes.share('library:stamps', broken.endsWith('['))
    assert.equal(fs.readFileSync(fileOf(places), 'utf8'), broken)
    assert.equal(app.changes.connectProblem, 'settings-unreadable')
  }
  write(fileOf(places), good)
  await app.changes.share('library:stamps', true)
  assert.equal(app.changes.connectProblem, null)
  assert.deepEqual(read(places).entries[1].exclude, ['saw'])
  // Also by the next start alone.
  write(fileOf(places), '{ broken')
  await app.changes.share('library:stamps', false)
  write(fileOf(places), good)
  await open(places).changes.start()
  assert.deepEqual(read(places).entries[1].exclude, ['saw', 'stamps'])
})
