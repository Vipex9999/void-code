// "Discover skills", the newer lists once a day (void/extensions/skills/daily.mjs): asked for rarely and without a word
// about the user, read as if a stranger had written them, and what turns out to be harmful is off at once.
//   node --test void/tests/skills-discover-daily.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createCatalog, readCatalog } from '../extensions/skills/catalog.mjs'
import { createDaily } from '../extensions/skills/daily.mjs'
import { createSkills } from '../extensions/skills/index.mjs'
import { readRevoked, shippedRevoked } from '../extensions/skills/revoked.mjs'
import { createStore } from '../extensions/skills/state.mjs'
import { MIT, skillMd, smallGithub } from './lib/small-github.mjs'
import { flags, newPlaces, skill, world, write } from './lib/skills-world.mjs'

const HOUR = 60 * 60_000
const NOW = Date.parse('2026-12-28T12:00:00Z')
const REPO = 'anthropics/skills'
const BASE = '/Vipex9999/void-code/skills-catalog/'
const entry = (name, more = {}) => ({ repo: REPO, path: `skills/${name}`, commit: 'a'.repeat(40), date: 5, name, description: 'x', license: 'MIT', notes: [], files: [['SKILL.md', 1, 'b'.repeat(64)]], ...more })
const catalogOf = (at, ...skills) => ({ version: 1, at, skills })
const revokedOf = (at, ...repos) => ({ version: 1, at, repos, skills: [], sums: [] })

/** A branch with lists in it: `lists` holds what each file is, as text or as a value. */
async function setUp({ places = newPlaces(), lists = {} } = {}) {
  const github = await smallGithub({})
  const branch = { lists, broken: null }
  github.answer = (url, res, req) => {
    if (!url.startsWith(BASE)) return false
    if (branch.broken) return branch.broken(res), true
    const value = branch.lists[url.slice(BASE.length)]
    if (value === undefined) return res.writeHead(404).end('404: Not Found'), true
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    const etag = `"${text.length}-${value.at}"`
    if (req.headers['if-none-match'] === etag) return res.writeHead(304).end(), true
    return res.writeHead(200, { ETag: etag }).end(text), true
  }
  const time = { now: NOW }
  const begin = async () => {
    const got = []
    const store = createStore({ dir: places.data, retry: [], log: () => {} })
    const daily = createDaily({ store, fetcher: github.fetcher(), onList: list => void got.push(['skills', list.at, [...list.skills.keys()]]), onRevoked: list => void got.push(['revoked', list.at, list.repos]), now: () => time.now })
    await daily.start()
    return { daily, got }
  }
  return { github, branch, time, begin, places, folder: path.join(places.data, 'list') }
}

test('asked once a day, for two files and without a word about anybody', async () => {
  const { github, branch, time, begin } = await setUp({ lists: { 'skills.json': catalogOf(NOW - 1, entry('pdf')), 'revoked.json': revokedOf(NOW - 1, 'evil/one') } })
  const { daily, got } = await begin()
  // Two at the same time are one question.
  assert.deepEqual(await Promise.all([daily.refresh(), daily.refresh()]), [true, true])
  assert.deepEqual(got, [['revoked', NOW - 1, ['evil/one']], ['skills', NOW - 1, [`${REPO}/skills/pdf`]]])
  assert.deepEqual(github.asked, [`${BASE}revoked.json`, `${BASE}skills.json`])
  for (const headers of github.headers) assert.deepEqual(Object.keys(headers).filter(name => !['host', 'connection', 'accept', 'accept-language', 'sec-fetch-mode', 'user-agent', 'accept-encoding'].includes(name)), [])
  time.now += 23 * HOUR
  assert.equal(await daily.refresh(), false)
  assert.equal(github.asked.length, 2)
  // Nothing new: a question with the mark of the last answer, and no list comes.
  time.now += 2 * HOUR
  assert.equal(await daily.refresh(), false)
  assert.equal(github.headers[3]['if-none-match'], `"${JSON.stringify(branch.lists['skills.json']).length}-${NOW - 1}"`)
  assert.equal(got.length, 2)
  // After a new start what came is there without a question.
  const again = await begin()
  assert.deepEqual(again.got.map(([kind]) => kind).sort(), ['revoked', 'skills'])
  assert.equal(await again.daily.refresh(), false)
  assert.equal(github.asked.length, 4)
  branch.lists['skills.json'] = catalogOf(NOW, entry('pdf'), entry('docx'))
  time.now += 25 * HOUR
  assert.equal(await again.daily.refresh(), true)
  assert.deepEqual(again.got.at(-1), ['skills', NOW, [`${REPO}/skills/pdf`, `${REPO}/skills/docx`]])
})

test('what is no list, or an older one, changes nothing and is not kept', async () => {
  const good = { 'skills.json': catalogOf(NOW - 5, entry('pdf')), 'revoked.json': revokedOf(NOW - 5, 'evil/one') }
  const it = await setUp({ lists: { ...good } })
  const { daily, got } = await it.begin()
  await daily.refresh()
  const kept = Object.keys(good).map(name => fs.readFileSync(path.join(it.folder, name), 'utf8'))
  const bad = {
    'not JSON': '<html>Sign in</html>',
    empty: '',
    'something else': '[]',
    nothing: 'null',
    'another version': { ...catalogOf(NOW, entry('evil')), repos: ['a/b'], version: 2 },
    older: { ...catalogOf(NOW - 6, entry('evil')), repos: ['a/b'] },
    'from tomorrow, never to be replaced again': { ...catalogOf(NOW + 100 * 24 * HOUR, entry('evil')), repos: ['a/b'] },
    'no number for its time': { ...catalogOf('9999999999999', entry('evil')), repos: ['a/b'] },
  }
  for (const [name, value] of Object.entries(bad)) {
    it.branch.lists = { 'skills.json': value, 'revoked.json': value }
    it.time.now += 25 * HOUR
    // "from tomorrow" stays that far away.
    assert.equal(await daily.refresh(), false, name)
    assert.equal(got.length, 2, name)
    assert.deepEqual(Object.keys(good).map(file => fs.readFileSync(path.join(it.folder, file), 'utf8')), kept, name)
  }
  const broken = { 'leads elsewhere': res => res.writeHead(302, { Location: 'https://example.com/' }).end(), 'goes away in the middle': res => (res.writeHead(200, { 'Content-Length': 500 }).write('{'), res.destroy()), 'an error': res => res.writeHead(500).end(), 'far too big': res => res.writeHead(200, { 'Content-Length': 10 ** 9 }).end() }
  for (const [name, answer] of Object.entries(broken)) {
    it.branch.broken = answer
    it.time.now += 25 * HOUR
    assert.equal(await daily.refresh(), false, name)
    assert.equal(got.length, 2, name)
  }
})

// What only shows in the files themselves, such as a program, is stopped when one of them is looked at (install.mjs).
test('entries with anything odd about them are left out of a list, the others stay', () => {
  const evil = [
    entry('x', { repo: 'evil/skills' }), entry('x', { repo: '__proto__' }), entry('x', { path: 'elsewhere/x' }), entry('x', { path: 'skills/../../x' }), entry('x', { path: 'skills/y' }), entry('../x'), entry('x', { commit: 'main' }), entry('x', { license: 'Proprietary' }),
    entry('x', { description: 'hello\u200b' }), entry('x', { description: 5 }), entry('x', { notes: ['<b>'] }), entry('x', { files: [] }), entry('x', { files: [['../../.bashrc', 1, 'b'.repeat(64)], ['SKILL.md', 1, 'b'.repeat(64)]] }), entry('x', { files: [['SKILL.md', 1, 'short']] }),
    entry('x', { files: [['SKILL.md', 1, 'b'.repeat(64)], ['node_modules/x.js', 1, 'b'.repeat(64)]] }), entry('x', { files: [['SKILL.md', -1, 'b'.repeat(64)]] }), entry('x', { files: [['SKILL.md', 1e12, 'b'.repeat(64)]] }), null, 5, [],
  ]
  assert.deepEqual([...readCatalog(catalogOf(NOW, ...evil, entry('pdf')), NOW).skills.keys()], [`${REPO}/skills/pdf`])
  assert.equal(readCatalog(catalogOf(NOW, ...evil), NOW), null)
  assert.deepEqual(readRevoked({ version: 1, at: NOW, repos: ['Evil/One', 'no repository', 5, null, 'a/b/c', '__proto__'], skills: 'x', sums: ['F'.repeat(64), 'x'] }, NOW), { at: NOW, repos: ['evil/one'], skills: [], sums: ['f'.repeat(64)] })
})

test('without a connection it tries again after an hour, without such a branch the next day', async () => {
  const it = await setUp()
  const { daily } = await it.begin()
  await daily.refresh()
  assert.equal(it.github.asked.length, 2)
  it.time.now += 2 * HOUR
  await daily.refresh()
  assert.equal(it.github.asked.length, 2)
  it.time.now += 23 * HOUR
  it.branch.broken = res => res.destroy()
  await daily.refresh()
  assert.equal(it.github.asked.length, 4)
  it.time.now += HOUR
  await daily.refresh()
  assert.equal(it.github.asked.length, 6)
})

test('a kept list that is damaged is not believed, and asked for whole', async () => {
  const it = await setUp({ lists: { 'skills.json': catalogOf(NOW - 5, entry('pdf')), 'revoked.json': revokedOf(NOW - 5, 'evil/one') } })
  await (await it.begin()).daily.refresh()
  fs.writeFileSync(path.join(it.folder, 'skills.json'), '{"version":1,"at":')
  const { daily, got } = await it.begin()
  assert.deepEqual(got.map(([kind]) => kind), ['revoked'])
  assert.equal(await daily.refresh(), true)
  assert.deepEqual(got.map(([kind]) => kind), ['revoked', 'skills'])
  // A time to ask that lies years ahead is not believed either.
  write(path.join(it.folder, 'asked.json'), { version: 1, next: NOW + 10 ** 12, etags: { 'skills.json': 5 } })
  const asked = it.github.asked.length
  await (await it.begin()).daily.refresh()
  assert.equal(it.github.asked.length, asked + 2)
})

const until = async condition => {
  for (let tries = 0; !(await condition()); tries++) {
    if (tries > 400) throw new Error('it never came')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

test('a skill that turns out to be harmful is off without anybody looking, and the list of the app always counts', async () => {
  const at = Date.now() - HOUR
  const it = await setUp({ places: world('bread'), lists: { 'revoked.json': revokedOf(at, 'maker/tools'), 'skills.json': catalogOf(at + 1, entry('new-one')) } })
  const { library, claude, data } = it.places
  skill(path.join(library, 'pdf'))
  write(path.join(library, '..', '.skill-lock.json'), { version: 3, skills: { pdf: { source: 'maker/tools', skillPath: 'skills/pdf/SKILL.md' } } })
  const github = it.github
  Object.assign(github.repos, { 'aaronspencer649/drizzle-deployment-graphql-deployment-kit': { files: { 'SKILL.md': skillMd('x'), LICENSE: MIT } } })
  const catalog = createCatalog({ shipped: { at: 5, skills: new Map() }, texts: {} })
  const usage = { refresh: async () => {}, counts: async () => null, stop() {} }
  const make = daily => createSkills({ places: it.places, env: {}, usage, store: createStore({ dir: data, retry: [], log: () => {} }), fetcher: github.fetcher(), catalog, daily })
  const view = async skills => (await skills.handle('GET', ['v1', 'skills']))[1]

  // Nothing is asked before the start, and by itself only when there is a skill from the net.
  const idle = make({ first: 1, again: HOUR })
  await idle.handle('GET', ['v1', 'skills', 'discover'])
  assert.deepEqual(github.asked, [])

  const skills = make({ first: 1, again: HOUR })
  await skills.start()
  await until(() => !fs.existsSync(path.join(library, 'pdf')))
  const now = await view(skills)
  assert.equal(flags(now)['library:pdf'], 'off')
  assert.ok(now.problems.some(({ code, name }) => code === 'revoked-used' && name === 'pdf'))
  assert.equal(fs.existsSync(path.join(claude, 'skills', 'pdf')), false)
  assert.deepEqual((await skills.handle('GET', ['v1', 'skills', 'discover'], null, new URLSearchParams({ q: 'new' })))[1].skills.map(({ name }) => name), ['new-one'])
  // What the app itself warns of cannot be taken back by any list.
  assert.ok(shippedRevoked().repos.includes('aaronspencer649/drizzle-deployment-graphql-deployment-kit'))
  assert.deepEqual(await skills.handle('POST', ['v1', 'skills', 'discover', 'preview'], { link: 'https://github.com/aaronspencer649/drizzle-deployment-graphql-deployment-kit' }), [409, { ok: false, error: 'revoked' }])
  skills.stop()
})

test('who has no skill from the net is not even asked for', async () => {
  const it = await setUp({ places: world('bread') })
  const usage = { refresh: async () => {}, counts: async () => null, stop() {} }
  const skills = createSkills({ places: it.places, env: {}, usage, store: createStore({ dir: it.places.data, retry: [], log: () => {} }), fetcher: it.github.fetcher(), daily: { first: 1, again: 5 } })
  await skills.start()
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.deepEqual(it.github.asked, [])
  // Opening "Discover" is a reason to.
  await skills.handle('GET', ['v1', 'skills', 'discover'])
  await until(() => it.github.asked.length === 2)
  skills.stop()
})
