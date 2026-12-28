// Skills & Plugins over the extension host (void/extensions/skills/index.mjs, host.mjs): every answer in the form of the
// examples the page is built on, only for Void Code's own window, and nothing that comes in is ever taken for a path.
//   node --test void/tests/skills-host.test.mjs
import { root } from './lib/isolate.mjs'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createHost, listen, windowOrigin } from '../extensions/host.mjs'
import { createSkills, openFolder } from '../extensions/skills/index.mjs'
import { createCatalog } from '../extensions/skills/catalog.mjs'
import { createClaude } from '../extensions/skills/claude.mjs'
import { createStore } from '../extensions/skills/state.mjs'
import { MIT, skillMd, smallGithub } from './lib/small-github.mjs'
import { fakeClaude, picture, shakyDisk, signIn, skill, world, write } from './lib/skills-world.mjs'

const fixtures = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'web/apps/web/src/components/settings/void/skills/fixtures/skills.json'), 'utf8'))
const servers = []
after(() => servers.forEach(server => server.close()))

/** A host on a free port with everything in throwaway places; the counting is a stand-in. */
async function start(places = world(), { counted = { at: 5 }, failed = false, disk, ...more } = {}) {
  const usage = {
    asked: 0, looks: 0, failed, counted,
    refresh() { usage.asked++; return Promise.resolve(true) },
    async counts() { usage.looks++; return usage.counted && { at: usage.counted.at, skill: () => ({ uses: 1, lastUsedAt: 2 }), plugin: () => 0 } },
    stop() {},
  }
  const store = createStore({ dir: places.data, retry: [], log: () => {}, ...(disk ? { fs: disk } : {}) })
  const opened = []
  const skills = createSkills({ places, env: {}, usage, store, claude: createClaude({ store, places, findClaude: () => 'claude', claudeJson: fakeClaude(places) }), open: async folder => void opened.push(folder), ...more })
  const host = createHost({ featuresDir: root, features: [], stateFile: path.join(places.data, '..', 'extensions.json'), skills })
  const server = listen(host, 0)
  servers.push(server)
  await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const ask = async (route, body, headers = {}) => {
    const response = await fetch(`${base}${route}`, { headers: { ...(body === undefined ? {} : { 'Content-Type': 'text/plain' }), ...headers }, ...(body === undefined ? {} : { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }) })
    return [response.status, response.status === 403 ? null : await response.json()]
  }
  const settled = async () => {
    for (;;) {
      const [, view] = await ask('/v1/skills')
      if (view.operation?.phase !== 'running') return view
      await new Promise(resolve => setTimeout(resolve, 5))
    }
  }
  return { places, usage, skills, opened, base, ask, settled, server }
}

const shape = value => (value === null ? 'null' : Array.isArray(value) ? 'list' : typeof value === 'object' ? `{${Object.entries(value).map(([key, inner]) => `${key}:${shape(inner)}`).join()}}` : typeof value)
/** The same fields in the same order, and every value of a kind the examples have for it. */
function likeExample(answer, name) {
  const example = fixtures[name]
  assert.ok(example, name)
  assert.equal(Object.keys(answer).join(), Object.keys(example).join(), name)
  for (const [key, value] of Object.entries(answer)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value) && example[key]) assert.equal(Object.keys(value).join(), Object.keys(example[key]).join(), `${name} ${key}`)
    else assert.equal(shape(value), shape(example[key]), `${name} ${key}`)
  }
}

test('every route answers in the form of its example', async () => {
  const { ask, opened, places, settled } = await start()
  const [, view] = await ask('/v1/skills')
  likeExample(view, 'GET /v1/skills')
  const id = 'claude-own:routes'
  const itemOf = async () => (await ask(`/v1/skills/item?id=${encodeURIComponent(id)}`))[1]
  const item = await itemOf()
  likeExample(item, 'GET /v1/skills/item?id=claude-own%3Abird-calls')
  assert.deepEqual(item.skill, view.skills.find(s => s.id === id))
  assert.equal(item.markdown, fs.readFileSync(path.join(places.claude, 'skills', 'routes', 'SKILL.md'), 'utf8'))
  const off = await ask('/v1/skills/switch', { ids: ['library:bread'], on: false })
  assert.equal(off[0], 200)
  likeExample(off[1], 'POST /v1/skills/switch')
  assert.deepEqual(off[1].results, [{ id: 'library:bread', ok: true, error: null }])
  // The very next answer has it.
  assert.equal((await ask('/v1/skills'))[1].skills.find(s => s.id === 'library:bread').on, false)
  likeExample((await ask('/v1/skills/share', { id: 'library:bread', on: false }))[1], 'POST /v1/skills/share')
  const [taken, takenBody] = await ask('/v1/skills/share', { id: 'library:stamps', on: true })
  assert.equal(taken, 409)
  assert.deepEqual(takenBody, fixtures['POST /v1/skills/share (Claude has another skill of that name, status 409)'])
  const [, saved] = await ask('/v1/skills/save', { id, markdown: `${item.markdown}More.`, baseHash: item.hash })
  likeExample(saved, 'POST /v1/skills/save')
  const [conflict, conflictBody] = await ask('/v1/skills/save', { id, markdown: 'x', baseHash: item.hash })
  assert.deepEqual([conflict, conflictBody], [409, fixtures['POST /v1/skills/save (changed meanwhile, status 409)']])
  const { history } = await itemOf()
  assert.equal(shape(history[0]), shape(fixtures['GET /v1/skills/item?id=claude-own%3Abird-calls'].history[0]))
  assert.deepEqual(history.map(line => [line.id, line.canUndo]), [[saved.changeId, true]])
  likeExample((await ask('/v1/skills/undo', { changeId: saved.changeId }))[1], 'POST /v1/skills/undo')
  assert.equal((await itemOf()).hash, item.hash)
  const [, putAway] = await ask('/v1/skills/archive', { id: 'codex:birds' })
  likeExample(putAway, 'POST /v1/skills/archive')
  likeExample((await ask('/v1/skills/open-folder', { id }))[1], 'POST /v1/skills/open-folder')
  assert.deepEqual(opened, [fs.realpathSync(path.join(places.claude, 'skills', 'routes'))])
  // What was put away is listed, its folder opens, and it comes back.
  const [entry] = (await ask('/v1/skills'))[1].archived
  assert.equal(shape(entry), shape(fixtures['GET /v1/skills'].archived[0]))
  assert.deepEqual([entry.name, entry.source, entry.changeId], ['birds', 'codex', putAway.changeId])
  likeExample((await ask('/v1/skills/open-folder', { changeId: entry.changeId }))[1], 'POST /v1/skills/open-folder')
  assert.equal(path.dirname(opened[1]), path.join(places.data, 'archive'))
  assert.match(path.basename(opened[1]), /^birds-\d{4}-\d\d-\d\d$/)
  for (const changeId of ['nope', '../../x', opened[1], saved.changeId]) assert.deepEqual(await ask('/v1/skills/open-folder', { changeId }), [404, { ok: false, error: 'unknown-id' }], changeId)
  assert.equal((await ask('/v1/skills/undo', { changeId: entry.changeId }))[0], 200)
  const [, back] = await ask('/v1/skills')
  assert.deepEqual([back.archived, back.skills.some(s => s.id === 'codex:birds')], [[], true])
  await ask('/v1/skills/archive', { id: 'codex:birds' })

  const [, setup] = await ask('/v1/skills/setup')
  const example = fixtures['GET /v1/skills/setup']
  likeExample(setup, 'GET /v1/skills/setup')
  assert.equal(Object.keys(setup.groups[0].items[0]).join(), Object.keys(example.groups[0].items[0]).join())
  likeExample((await ask('/v1/skills/setup/later', {}))[1], 'POST /v1/skills/setup/later')
  assert.equal((await ask('/v1/skills'))[1].setup.state, 'later')
  const [, began] = await ask('/v1/skills/setup', { choices: [{ id, action: 'adopt' }, { id: 'claude-cloud:docx', action: 'hide' }] })
  likeExample(began, 'POST /v1/skills/setup')
  const [, during] = await ask('/v1/skills')
  assert.equal(Object.keys(during.operation).join(), Object.keys(fixtures['GET /v1/skills (counting, while skills are being taken over)'].operation).join())
  const done = await settled()
  assert.deepEqual([done.operation.phase, done.operation.done, done.operation.results.map(result => result.ok), done.setup.state], ['done', 2, [true, true], 'done'])
  assert.ok(done.skills.some(s => s.id === 'library:routes'))
  likeExample((await ask('/v1/skills/setup/undo', {}))[1], 'POST /v1/skills/setup/undo')
  assert.ok((await settled()).skills.some(s => s.id === id))
  assert.deepEqual((await ask('/v1/skills/setup', { choices: [] }))[1], fixtures['POST /v1/skills/setup (nothing chosen)'])
  assert.deepEqual(await ask('/v1/skills/setup/undo', {}), [409, { ok: false, error: 'nothing-to-undo' }])
})

test('discovering: every answer in the form of its example, and nothing is installed that was not looked at', async () => {
  const github = await smallGithub({
    'makers/skills': { files: { 'skills/pdf/SKILL.md': skillMd('pdf', 'allowed-tools: Read\n'), 'skills/pdf/scripts/merge.py': 'print(1)\n', 'skills/pdf/LICENSE.txt': MIT, 'skills/maps/SKILL.md': skillMd('maps'), 'skills/maps/sky.exe': Buffer.from('MZ\0\0'), 'skills/tides/SKILL.md': skillMd('tides') } },
  })
  const id = 'makers/skills/skills/pdf'
  const entry = { ...github.entry('makers/skills', 'skills/pdf'), name: 'pdf', description: 'Does things with pdf.', notes: ['scripts'] }
  const catalog = createCatalog({ shipped: { at: 5, skills: new Map([[id, entry]]) }, texts: {} })
  const { ask, places } = await start(world('bread'), { catalog, fetcher: github.fetcher() })
  const EXAMPLE = 'POST /v1/skills/discover/preview'
  const [, found] = await ask('/v1/skills/discover?q=pdf&lang=en')
  likeExample(found, 'GET /v1/skills/discover?q=pdf&lang=en')
  assert.equal(shape(found.skills[0]), shape(fixtures['GET /v1/skills/discover?q=pdf&lang=en'].skills[0]))
  assert.equal((await ask('/v1/skills/discover?category=nothing'))[0], 400)
  const [, report] = await ask('/v1/skills/discover/preview', { id })
  likeExample(report, EXAMPLE)
  assert.equal(shape(report.files[0]), shape(fixtures[EXAMPLE].files[0]))
  assert.equal(shape(report.scripts[0]), shape(fixtures[EXAMPLE].scripts[0]))
  const known = fixtures[`${EXAMPLE} (with something to know, and one of that name is there)`]
  assert.equal(shape(report.notes.find(note => note.code === 'allowed-tools')), shape(known.notes.find(note => note.code === 'allowed-tools')))
  likeExample((await ask('/v1/skills/discover/preview', { link: 'https://github.com/makers/skills' }))[1], `${EXAMPLE} (a link that names several)`)
  const [, stopped] = await ask('/v1/skills/discover/preview', { link: 'https://github.com/makers/skills/tree/main/skills/maps' })
  likeExample(stopped, `${EXAMPLE} (stopped, nothing to install)`)
  assert.equal(shape(stopped.stops[0]), shape(fixtures[`${EXAMPLE} (stopped, nothing to install)`].stops[0]))
  likeExample((await ask(`/v1/skills/discover/file?token=${report.token}&path=SKILL.md`))[1], 'GET /v1/skills/discover/file?token=…&path=SKILL.md')
  for (const file of ['../SKILL.md', path.join(places.library, 'bread', 'SKILL.md'), '']) assert.deepEqual(await ask(`/v1/skills/discover/file?token=${report.token}&path=${encodeURIComponent(file)}`), [404, { ok: false, error: 'unknown-id' }], file)
  const late = 'POST /v1/skills/discover/install (looked at too long ago, status 409)'
  for (const token of ['nothing', '../../x', '__proto__']) assert.deepEqual(await ask('/v1/skills/discover/install', { token }), [409, fixtures[late]], token)
  for (const body of [{}, { token: 5 }, { token: report.token, replace: 'x' }]) assert.equal((await ask('/v1/skills/discover/install', body))[0], 400)
  for (const body of [{}, { id, link: 'x' }, { id, path: 5 }]) assert.equal((await ask('/v1/skills/discover/preview', body))[0], 400)
  const [, installed] = await ask('/v1/skills/discover/install', { token: report.token })
  likeExample(installed, 'POST /v1/skills/discover/install')
  const [, view] = await ask('/v1/skills')
  const { origin } = view.skills.find(entry => entry.id === 'library:pdf')
  const example = fixtures['GET /v1/skills'].skills.find(entry => entry.origin?.update).origin
  assert.equal(shape({ ...origin, by: 'x' }), shape({ ...example, by: 'x', update: null }))

  // A newer version of it.
  likeExample((await ask('/v1/skills/discover/preview', { update: 'library:pdf' }))[1], `${EXAMPLE} (there is no newer version)`)
  Object.assign(github.repos['makers/skills'], { commit: 'd'.repeat(40), date: '2026-12-01' })
  github.repos['makers/skills'].files['skills/pdf/SKILL.md'] = skillMd('pdf', 'allowed-tools: Read\n', '# Newer\n')
  const newer = { ...entry, ...github.entry('makers/skills', 'skills/pdf', { date: Date.parse('2026-12-01') }) }
  catalog.take({ at: 6, skills: new Map([[id, newer]]) })
  const news = (await ask('/v1/skills'))[1].skills.find(entry => entry.id === 'library:pdf').origin
  assert.equal(shape({ ...news, by: 'x' }), shape({ ...example, by: 'x' }))
  assert.equal((await ask('/v1/skills/item?id=library%3Apdf'))[1].skill.origin.update.date, newer.date)
  const look = async () => (await ask('/v1/skills/discover/preview', { update: 'library:pdf' }))[1]
  const update = await look()
  likeExample(update, `${EXAMPLE} (a newer version of one that is here)`)
  assert.equal(shape(update.update), shape(fixtures[`${EXAMPLE} (a newer version of one that is here)`].update))
  likeExample((await ask(`/v1/skills/discover/file?token=${update.token}&path=SKILL.md&old=1`))[1], 'GET /v1/skills/discover/file?token=…&path=SKILL.md&old=1')
  for (const body of [{}, { token: 5 }, { token: update.token, mine: 'yes' }]) assert.equal((await ask('/v1/skills/discover/update', body))[0], 400)
  for (const body of [{}, { token: 5 }]) assert.equal((await ask('/v1/skills/discover/skip', body))[0], 400)
  likeExample((await ask('/v1/skills/discover/skip', { token: update.token }))[1], 'POST /v1/skills/discover/skip')
  assert.equal((await ask('/v1/skills'))[1].skills.find(entry => entry.id === 'library:pdf').origin.update.skipped, true)
  const text = path.join(places.library, 'pdf', 'SKILL.md')
  const before = fs.readFileSync(text)
  fs.appendFileSync(text, 'mine')
  const { token } = await look()
  assert.deepEqual(await ask('/v1/skills/discover/update', { token }), [409, fixtures['POST /v1/skills/discover/update (the user changed it, status 409)']])
  fs.writeFileSync(text, before)
  likeExample((await ask('/v1/skills/discover/update', { token: (await look()).token }))[1], 'POST /v1/skills/discover/update')
  const { history } = (await ask('/v1/skills/item?id=library%3Apdf'))[1]
  assert.deepEqual([history[0].kind, history[0].canUndo], ['updated', true])

  likeExample((await ask('/v1/skills/discover/forget', { token: 'x' }))[1], 'POST /v1/skills/discover/forget')
  github.answer = (url, res) => (res.destroy(), true)
  assert.deepEqual(await ask('/v1/skills/discover/preview', { id }), [409, fixtures[`${EXAMPLE} (no connection, status 409)`]])
})

test('while skills are being taken over nothing else is changed, and the list from before is served at once', async () => {
  const { ask, skills, settled } = await start()
  await ask('/v1/skills')
  // In one go, so that the next request comes in the middle.
  const [[, began], busy, second] = await Promise.all([
    skills.handle('POST', ['v1', 'skills', 'setup'], { choices: [{ id: 'claude-own:routes', action: 'adopt' }, { id: 'antigravity:charts', action: 'adopt' }] }),
    new Promise(resolve => setTimeout(resolve, 1)).then(async () => {
      while ((await ask('/v1/skills'))[1].operation === null) await new Promise(resolve => setTimeout(resolve, 1))
      return ask('/v1/skills/switch', { ids: ['library:bread'], on: false })
    }),
    new Promise(resolve => setTimeout(resolve, 2)).then(() => skills.handle('POST', ['v1', 'skills', 'setup'], { choices: [{ id: 'claude-own:routes', action: 'adopt' }] })),
  ])
  assert.equal(began.ok, true)
  assert.deepEqual(second, [409, fixtures['POST /v1/skills/setup (while one is running, status 409)']])
  assert.ok(busy[0] === 409 ? busy[1].error === 'busy' : busy[1].results[0].ok)
  assert.ok((await settled()).operation.results.every(result => result.ok))
})

test('what is not there, not allowed or not understood', async () => {
  const { ask, places, opened } = await start()
  const before = picture(places)
  const ids = ['library:nope', '../../x', path.join(places.library, 'bread'), 'library:../bread', '__proto__', '']
  for (const id of ids) {
    assert.deepEqual(await ask(`/v1/skills/item?id=${encodeURIComponent(id)}`), [404, { ok: false, error: 'unknown-id' }], id)
    for (const [route, body] of [['switch', { ids: [id], on: false }], ['share', { id, on: true }], ['save', { id, markdown: 'x', baseHash: 'x' }], ['undo', { changeId: id }], ['archive', { id }], ['open-folder', { id }], ['setup', { choices: [{ id, action: 'adopt' }] }]]) {
      assert.deepEqual(await ask(`/v1/skills/${route}`, body), [404, { ok: false, error: 'unknown-id' }], `${route} ${id}`)
    }
  }
  for (const [route, body] of [['switch', {}], ['switch', { ids: 'library:bread', on: true }], ['switch', { ids: [], on: true }], ['switch', { ids: [1], on: true }], ['share', { id: 'library:bread' }], ['save', { id: 'library:bread' }], ['undo', null], ['archive', []], ['setup', { choices: {} }]]) {
    assert.deepEqual(await ask(`/v1/skills/${route}`, body ?? 'null'), [400, { ok: false, error: 'bad-request' }], `${route} ${JSON.stringify(body)}`)
  }
  assert.deepEqual(await ask('/v1/skills/item'), [404, { ok: false, error: 'unknown-id' }])
  assert.deepEqual(await ask('/v1/skills/nothing'), [404, { ok: false, error: 'not-found' }])
  assert.deepEqual(await ask('/v1/skills/switch'), [405, { ok: false, error: 'method' }])
  assert.deepEqual(await ask('/v1/skills', {}), [405, { ok: false, error: 'method' }])
  assert.deepEqual(opened, [])
  assert.deepEqual(picture(places), before)
  assert.equal(fs.existsSync(places.data), false)
})

test('only Void Code\'s own window: a page on another port of this computer gets nothing', async () => {
  const { ask, base, places } = await start()
  const before = picture(places)
  for (const origin of ['http://localhost:5173', 'http://127.0.0.1:3000', 'https://evil.example', 'null', 't3code://x/<script>']) {
    for (const route of ['/v1/skills', '//v1//skills', '/v1/skills/item?id=library:bread']) assert.equal((await ask(route, undefined, { Origin: origin }))[0], 403, `${origin} ${route}`)
    assert.equal((await ask('/v1/skills/switch', { ids: ['library:bread'], on: false }, { Origin: origin }))[0], 403, origin)
    assert.equal((await fetch(`${base}/v1/skills/switch`, { method: 'OPTIONS', headers: { Origin: origin } })).status, 403, origin)
  }
  assert.deepEqual(picture(places), before)
  assert.equal((await ask('/v1/skills', undefined, { Origin: 't3code://app' }))[0], 200)
  // A name of someone else's that points here.
  const port = Number(new URL(base).port)
  const status = await new Promise((resolve, reject) => http.get({ port, host: '127.0.0.1', path: '/v1/skills', headers: { Host: 'evil.example' } }, response => resolve(response.statusCode)).on('error', reject))
  assert.equal(status, 403)
  assert.equal(windowOrigin(undefined, {}), true)
  assert.equal(windowOrigin('http://localhost:5733', {}), false)
  assert.equal(windowOrigin('http://localhost:5733', { VITE_DEV_SERVER_URL: 'http://localhost:5733/' }), true)
  assert.equal(windowOrigin('https://evil.example', { VITE_DEV_SERVER_URL: 'https://evil.example' }), false)
  assert.equal(windowOrigin('http://localhost:5733', { VITE_DEV_SERVER_URL: 'broken' }), false)
})

test('a long text arrives letter by letter; one far too long is refused', async () => {
  const { ask, places } = await start()
  const id = 'claude-own:routes'
  const { hash } = (await ask(`/v1/skills/item?id=${id}`))[1]
  const markdown = `x${'ä€'.repeat(80_000)}`
  assert.equal((await ask('/v1/skills/save', { id, markdown, baseHash: hash }))[0], 200)
  assert.equal(fs.readFileSync(path.join(places.claude, 'skills', 'routes', 'SKILL.md'), 'utf8'), markdown)
  // Too long gets an answer the window has words for, and nothing is written.
  assert.deepEqual(await ask('/v1/skills/save', { id, markdown: 'x'.repeat(1_100_000), baseHash: hash }), [413, fixtures['POST /v1/skills/save (too long, status 413)']])
  // What would be short enough as letters but not as the request counts as too long as well.
  assert.deepEqual((await ask('/v1/skills/save', { id, markdown: '\n'.repeat(600_000), baseHash: hash }))[0], 413)
  assert.equal(fs.readFileSync(path.join(places.claude, 'skills', 'routes', 'SKILL.md'), 'utf8'), markdown)
  // Nothing without an end is read.
  await assert.rejects(ask('/v1/skills/save', 'x'.repeat(20_000_000)))
  // Everything else keeps the small limit.
  await assert.rejects(ask('/v1/extensions/x/enabled', { x: 'x'.repeat(70_000) }))
  assert.equal((await ask('/v1/skills'))[0], 200)
})

test('asked again and again the disk is looked at once; after a change, a new count or a few seconds, anew', async () => {
  const { ask, places, usage } = await start(world(), { freshMs: 60_000 })
  await Promise.all([ask('/v1/skills'), ask('/v1/skills'), ask('/v1/skills')])
  const first = (await ask('/v1/skills'))[1]
  assert.equal((await ask('/v1/skills'))[1].scannedAt, first.scannedAt)
  skill(path.join(places.codex, 'new-one'))
  assert.equal((await ask('/v1/skills'))[1].skills.some(s => s.name === 'new-one'), false)
  usage.counted = { at: 6 }
  const counted = (await ask('/v1/skills'))[1]
  assert.deepEqual([counted.usageAt, counted.skills.some(s => s.name === 'new-one')], [6, true])
  await ask('/v1/skills/switch', { ids: ['codex:new-one'], on: false })
  assert.equal((await ask('/v1/skills'))[1].skills.find(s => s.name === 'new-one').on, false)
  assert.ok(usage.asked >= 7)
  const short = await start(places, { freshMs: 0 })
  await short.ask('/v1/skills')
  skill(path.join(places.codex, 'newer'))
  assert.ok((await short.ask('/v1/skills'))[1].skills.some(s => s.name === 'newer'))
})

test('nothing is counted yet, or counting failed: the page can tell the two apart', async () => {
  const waiting = await start(world(), { counted: null })
  const [, view] = await waiting.ask('/v1/skills')
  assert.deepEqual([view.usageAt, view.problems], [null, []])
  waiting.usage.failed = true
  const [, broken] = await waiting.ask('/v1/skills')
  assert.deepEqual(broken.problems, [{ source: 'usage', name: 'usage.json', code: 'usage-failed' }])
  assert.deepEqual(fixtures['GET /v1/skills (the uses could not be counted, after a take-over of which one failed)'].problems[0], broken.problems[0])
})

test('Antigravity\'s list cannot be written: the skill is shared all the same, and the page hears of it', async () => {
  const { ask, places } = await start(world('bread', 'stamps'))
  write(path.join(path.dirname(places.antigravity), 'skills.json'), '{ broken')
  await ask('/v1/skills/switch', { ids: ['claude-own:stamps'], on: false })
  assert.deepEqual(await ask('/v1/skills/share', { id: 'library:stamps', on: true }), [200, { ok: true }])
  assert.deepEqual((await ask('/v1/skills'))[1].problems, [{ source: 'antigravity', name: 'skills.json', code: 'not-connected' }])
})

test('the next start, or only opening the page, takes back what an ended run left', async () => {
  for (const by of ['start', 'page']) {
    const places = world('bread')
    const before = picture(places)
    const calm = shakyDisk()
    const probe = await start(world('bread'), { disk: calm.fs })
    await probe.ask('/v1/skills/switch', { ids: ['library:bread'], on: false })
    const ended = await start(places, { disk: shakyDisk({ at: Math.round(calm.writes * 0.75) }).fs })
    await ended.ask('/v1/skills/switch', { ids: ['library:bread'], on: false })
    assert.notDeepEqual(picture(places), before)
    const next = await start(places)
    if (by === 'start') await next.skills.start()
    const [, view] = await next.ask('/v1/skills')
    assert.deepEqual(picture(places), before, by)
    assert.deepEqual([view.skills.map(s => s.on), view.problems], [[true], []], by)
  }
})

test('a fault in here never takes the host along', async () => {
  const { ask } = await start(world('bread'), { open: async () => { throw new Error('no such thing') } })
  const [status, answer] = await ask('/v1/skills/open-folder', { id: 'library:bread' })
  assert.deepEqual([status, answer], [500, { ok: false, error: 'failed' }])
  assert.equal((await ask('/v1/skills/save', '{ broken'))[0], 500)
  assert.equal((await ask('/v1/extensions'))[0], 200)
})

test('a synced plugin and its page: switched over the same route, never through a path', async () => {
  const places = world('routes')
  const plugins = signIn(places, path.join(places.claude, 'plugins', 'synced'))
  write(path.join(plugins, 'law', '.claude-plugin', 'plugin.json'), { name: 'law' })
  write(path.join(plugins, 'manifest.json'), { plugins: [{ pluginId: 'a', name: 'law' }] })
  const { ask } = await start(places)
  assert.deepEqual((await ask('/v1/skills/switch', { ids: ['law@synced'], on: false }))[1].results, [{ id: 'law@synced', ok: true, error: null }])
  assert.equal((await ask('/v1/skills'))[1].plugins[0].on, false)
  assert.equal((await ask('/v1/skills/item?id=law@synced'))[0], 404)
})

test('the folder opens in the file manager of the system, whatever its name', async () => {
  const calls = []
  const spawn = (command, args, options) => {
    calls.push([command, args, options.windowsVerbatimArguments ?? false])
    const child = Object.assign(new EventEmitter(), { unref() {} })
    setImmediate(() => child.emit(command === 'xdg-open' ? 'error' : 'spawn', new Error('missing')))
    return child
  }
  await openFolder('C:\\a, b\\c', { platform: 'win32', spawn })
  await openFolder('/a b', { platform: 'darwin', spawn })
  await assert.rejects(openFolder('/a b', { platform: 'linux', spawn }), { code: 'no-file-manager' })
  assert.deepEqual(calls, [['explorer.exe', ['"C:\\a, b\\c"'], true], ['open', ['/a b'], false], ['xdg-open', ['/a b'], false]])
})
