// Skills & Plugins, changing things (void/extensions/skills/state.mjs, change.mjs): on, off, sharing, taking over and
// the way back, conflicts, and what must never be touched. Cut off at every write: skills-cut-*.test.mjs.
//   node --test void/tests/skills-change.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { adoptAll, baseOf, contents, fakeClaude, finish, flags, link, newPlaces, open, picture, shakyDisk, signIn, skill, twoDisks, world, write } from './lib/skills-world.mjs'

const ok = results => results.map(({ id, ok, error }) => `${id} ${ok ? 'ok' : error}`)
const stateOf = places => JSON.parse(fs.readFileSync(path.join(places.data, 'state.json'), 'utf8'))

test('off and on again: every kind of skill is back byte for byte, links included', async () => {
  const places = world()
  const app = open(places)
  const before = picture(places)
  const ids = ['library:bread', 'library:robot-arm', 'library:stamps', 'claude-own:routes', 'codex:birds', 'antigravity:charts', 'claude-cloud:docx']
  assert.deepEqual(ok(await app.changes.switch(ids, false)), ids.map(id => `${id} ok`))
  const view = await app.view()
  for (const id of ids) assert.equal(view.skills.find(s => s.id === id).on, false, id)
  const away = picture(places)
  for (const gone of ['.agents/skills/bread', '.claude/skills/bread', '.agents/skills/robot-arm', '.claude/skills/robot-arm', '.claude/skills/routes', '.codex/skills/birds']) assert.equal(away[gone], undefined, gone)
  // What a link led to is another program's.
  assert.equal(away['programs/robot-arm/SKILL.md'], before['programs/robot-arm/SKILL.md'])
  assert.deepEqual(ok(await app.changes.switch([...ids, 'library:bread'], true)), ids.map(id => `${id} ok`))
  // Antigravity's list included: switching alone does not bring it the library.
  assert.deepEqual(picture(places), before)
  assert.deepEqual(stateOf(places).skills, {})
  // Asked again: nothing to do, and nothing in the history.
  const lines = (await app.store.ledger()).length
  await app.changes.switch(ids, true)
  assert.equal((await app.store.ledger()).length, lines)
})

test('a skill that is not shared gets no link of Claude\'s by going off and on', async () => {
  const places = world('stamps')
  const app = open(places)
  await app.changes.switch(['claude-own:stamps', 'library:stamps'], false)
  await app.changes.switch(['library:stamps'], true)
  assert.equal(flags(await app.view())['library:stamps'], 'on')
  assert.equal(fs.existsSync(path.join(places.claude, 'skills', 'stamps')), false)
  // Shared while it is off: it gets one when it comes back.
  await app.changes.switch(['library:stamps'], false)
  await app.changes.share('library:stamps', true)
  assert.equal(flags(await app.view())['library:stamps'], 'off shared')
  await app.changes.switch(['library:stamps'], true)
  assert.equal(flags(await app.view())['library:stamps'], 'on shared')
  assert.ok(fs.lstatSync(path.join(places.claude, 'skills', 'stamps')).isSymbolicLink())
})

test('a name that is taken, a folder that is held open: everything stays as it was, with a word for it', async () => {
  const places = world()
  const app = open(places)
  await app.changes.switch(['claude-own:routes'], false)
  // Someone puts a skill of that name there meanwhile, even the very same one.
  skill(path.join(places.claude, 'skills', 'routes'))
  const before = picture(places)
  assert.deepEqual(ok(await app.changes.switch(['claude-own:routes'], true)), ['claude-own:routes ok'], 'the one that is there is on')
  fs.rmSync(path.join(places.claude, 'skills', 'routes', 'SKILL.md'))
  const without = picture(places)
  assert.deepEqual(ok(await app.changes.switch(['claude-own:routes'], true)), ['claude-own:routes name-taken'])
  assert.deepEqual(picture(places), without)
  assert.notDeepEqual(without, before)
  // Claude's place for it is taken by a skill of its own.
  await assert.rejects(app.changes.share('library:stamps', true), { code: 'name-taken' })

  const held = shakyDisk({ at: 1e9 })
  held.fs = new Proxy(held.fs, { get: (target, name) => (name === 'rename' ? async (from, to) => (from.endsWith(`${path.sep}bread`) ? Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' })) : target.rename(from, to)) : target[name]) })
  const now = picture(places)
  assert.deepEqual(ok(await open(places, { fs: held.fs }).changes.switch(['library:bread', 'codex:birds'], false)), ['library:bread in-use', 'codex:birds ok'])
  assert.equal(picture(places)['.claude/skills/bread'], now['.claude/skills/bread'])
  assert.equal(stateOf(places).pending, undefined)
})

test('Windows holds a folder for a moment: it is tried again', async () => {
  const places = world('routes')
  let refused = 0
  const disk = new Proxy(shakyDisk().fs, { get: (target, name) => (name === 'rename' && refused < 2 ? (refused++, () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }))) : target[name]) })
  assert.deepEqual(ok(await open(places, { fs: disk, retry: [1, 1, 1] }).changes.switch(['claude-own:routes'], false)), ['claude-own:routes ok'])
  assert.equal(refused, 2)
})

test('a file that is open for real keeps the skill where it is', { skip: process.platform !== 'win32' }, async () => {
  const places = world('bread')
  const before = picture(places)
  const handle = fs.openSync(path.join(places.library, 'bread', 'SKILL.md'), 'r')
  const [result] = await open(places).changes.switch(['library:bread'], false)
  fs.closeSync(handle)
  if (result.ok) return
  assert.equal(result.error, 'in-use')
  assert.deepEqual(picture(places), before)
})

test('unknown ids and paths change nothing, not even the ones beside them', async () => {
  const places = world()
  const app = open(places)
  const before = picture(places)
  for (const id of ['library:nope', '../bread', path.join(places.library, 'bread'), 'claude-cloud:..', null]) await assert.rejects(app.changes.switch(['library:bread', id], false), { code: 'unknown-id' }, String(id))
  await assert.rejects(app.changes.share('claude-own:routes', true), { code: 'not-in-library' })
  assert.deepEqual(picture(places), before)
  assert.equal(fs.existsSync(places.data), false)
})

test('what claude.ai and Claude\'s own settings keep off can be switched on: a hand-made entry too', async () => {
  const places = world('cloud', 'routes', 'bread')
  const settings = path.join(places.claude, 'settings.json')
  write(settings, { skillOverrides: { routes: 'off', bread: 'off', letter: 'off', 'anthropic-skills:docx': 'name-only' }, theme: 'dark' })
  const app = open(places)
  assert.deepEqual(flags(await app.view()), { 'library:bread': 'on shared', 'claude-own:routes': 'off shared', 'claude-cloud:docx': 'on shared', 'claude-cloud:letter': 'off shared' })
  assert.equal((await app.view()).skills.find(s => s.id === 'library:bread').loaded, false)
  await app.changes.switch(['claude-cloud:docx'], false)
  assert.deepEqual(ok(await app.changes.switch(['claude-own:routes', 'library:bread', 'claude-cloud:letter', 'claude-cloud:docx'], true)).filter(line => !line.endsWith(' ok')), [])
  assert.deepEqual(new Set((await app.view()).skills.map(s => s.loaded)), new Set([true]))
  // docx is as it was before it was switched off here; letter's bare entry is the user's, so it is only outvoted.
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { skillOverrides: { letter: 'off', 'anthropic-skills:docx': 'name-only', 'anthropic-skills:letter': 'on' }, theme: 'dark' })
})

test('Claude\'s folder leads to the library as a whole', async () => {
  const places = newPlaces()
  skill(path.join(places.library, 'bread'))
  link(places.library, path.join(places.claude, 'skills'))
  const app = open(places)
  const before = picture(places)
  await app.changes.switch(['library:bread'], false)
  assert.deepEqual(ok(await app.changes.switch(['library:bread'], true)), ['library:bread ok'])
  assert.deepEqual(picture(places), before)
})

test('a library link into Claude\'s own folder: the folder is never touched', async () => {
  const places = newPlaces()
  link(skill(path.join(places.claude, 'skills', 'birds')), path.join(places.library, 'birds'))
  const app = open(places)
  const before = picture(places)
  await assert.rejects(app.changes.share('library:birds', false), { code: 'lies-in-claude' })
  await app.changes.switch(['library:birds'], false)
  assert.equal(picture(places)['.claude/skills/birds/SKILL.md'], before['.claude/skills/birds/SKILL.md'])
  await app.changes.switch(['library:birds'], true)
  assert.deepEqual(picture(places), before)
})

// ---- taking over ----

test('the proposal: what to take over, what to leave, and why', async () => {
  const places = world()
  skill(path.join(places.claude, 'skills', 'find-skills'))
  skill(path.join(places['gemini-cli'], 'same'))
  skill(path.join(places.opencode, 'same'))
  link(skill(path.join(baseOf(places), 'programs', 'tool')), path.join(places.codex, 'tool'))
  const cloud = signIn(places)
  for (const name of ['computer-use', 'morning', 'learn']) skill(path.join(cloud, name))
  const plugins = signIn(places, path.join(places.claude, 'plugins', 'synced'))
  const plugin = (name, more = {}) => {
    write(path.join(plugins, name, '.claude-plugin', 'plugin.json'), { name })
    skill(path.join(plugins, name, 'skills', 'x'))
    for (const [file, value] of Object.entries(more)) write(path.join(plugins, name, file), value)
  }
  plugin('unused')
  plugin('off-already')
  plugin('guard', { 'hooks/hooks.json': { hooks: { Stop: [] } } })
  plugin('busy')
  write(path.join(plugins, 'manifest.json'), { plugins: ['unused', 'off-already', 'guard', 'busy'].map(name => ({ pluginId: name, name })) })
  write(path.join(places.claude, 'settings.json'), { skillOverrides: { 'anthropic-skills:learn': 'off' }, enabledPlugins: { 'off-already@synced': false } })
  const usage = { at: 1, skill: () => ({ uses: 0, lastUsedAt: null }), plugin: name => (name === 'busy' ? 9 : 0) }
  const proposal = await open(places, { usage }).changes.setupView()
  assert.equal(proposal.state, 'open')
  assert.deepEqual(proposal.groups.map(group => group.source), ['claude-own', 'claude-cloud', 'codex', 'antigravity', 'gemini-cli', 'opencode', 'library', 'plugin'])
  const items = Object.fromEntries(proposal.groups.flatMap(group => group.items).map(item => [item.id, [item.suggestion, item.reason, item.conflict, item.keep].filter(Boolean).join(' ')]))
  assert.deepEqual(items, {
    'claude-own:birds': 'adopt own different codex:birds', 'claude-own:find-skills': 'keep replaced', 'claude-own:routes': 'adopt own', 'claude-own:stamps': 'adopt own different claude-own:stamps',
    'claude-cloud:computer-use': 'hide claude-app-needs-it', 'claude-cloud:docx': 'keep kept-up-to-date', 'claude-cloud:learn': 'keep already-off', 'claude-cloud:letter': 'adopt made-by-you', 'claude-cloud:morning': 'off claude-app-only',
    'codex:birds': 'adopt own different codex:birds', 'codex:tool': 'keep linked', 'antigravity:charts': 'adopt own', 'gemini-cli:same': 'adopt own same gemini-cli:same', 'opencode:same': 'adopt own same gemini-cli:same',
    'library:bread': 'keep in-library', 'library:robot-arm': 'keep in-library', 'library:stamps': 'keep in-library different claude-own:stamps',
    'unused@synced': 'off unused', 'off-already@synced': 'keep already-off', 'guard@synced': 'keep has-hooks', 'busy@synced': 'keep in-use',
  })
  // Before anything is counted nothing is called unused.
  const early = (await open(places).changes.setupView()).groups.flatMap(group => group.items)
  assert.deepEqual(early.filter(item => item.suggestion === 'off'), [])
  assert.equal(early.find(item => item.id === 'unused@synced').reason, 'not-counted')
  assert.equal(fs.existsSync(places.data), false, 'looking changes nothing')
})

const EVERYTHING = [...adoptAll('claude-own:birds', 'codex:birds', 'claude-own:routes', 'claude-own:stamps', 'antigravity:charts', 'claude-cloud:letter'), { id: 'claude-cloud:docx', action: 'off' }, { id: 'library:bread', action: 'keep' }]

test('taking over and undoing it gives the very same tree back', async () => {
  const places = world()
  const app = open(places)
  const before = picture(places)
  const all = contents(places)
  const operation = await app.changes.setup(EVERYTHING)
  assert.equal(operation.phase, 'running')
  await assert.rejects(async () => app.changes.switch(['library:bread'], false), { code: 'busy' })
  await assert.rejects(async () => app.changes.setup(EVERYTHING), { code: 'busy' })
  await finish(operation)
  assert.deepEqual([operation.phase, operation.done, operation.total, operation.results.filter(result => !result.ok)], ['done', 7, 7, []])
  assert.deepEqual(Object.fromEntries(Object.entries(flags(await app.view())).filter(([id]) => !id.startsWith('claude-cloud:'))), Object.fromEntries(['birds', 'bread', 'charts', 'letter', 'robot-arm', 'routes', 'stamps'].map(name => [`library:${name}`, 'on shared'])))
  const after = picture(places)
  // The newer text won, and the older one lies in the backup.
  assert.equal(after['.agents/skills/birds/SKILL.md'], before['.codex/skills/birds/SKILL.md'])
  assert.equal(after['.agents/skills/stamps/SKILL.md'], before['.claude/skills/stamps/SKILL.md'])
  assert.equal(after['.claude/skills/birds'], '-> .agents/skills/birds')
  assert.equal(after['.claude/skills/routes'], '-> .agents/skills/routes')
  assert.equal(after['.codex/skills/birds'], undefined)
  // The copies from claude.ai stay where Claude renews them.
  assert.equal(after['.claude/skills/synced/11111111-1111-4111-8111-111111111111_22222222-2222-4222-8222-222222222222/letter/SKILL.md'], before['.claude/skills/synced/11111111-1111-4111-8111-111111111111_22222222-2222-4222-8222-222222222222/letter/SKILL.md'])
  assert.deepEqual(JSON.parse(after['.claude/settings.json']).skillOverrides, { 'anthropic-skills:other': 'off', 'anthropic-skills:letter': 'off', 'anthropic-skills:docx': 'off' })
  assert.equal(after['.agents/.skill-lock.json'], before['.agents/.skill-lock.json'])
  const { setup } = await app.view()
  assert.equal(setup.state, 'done')
  assert.ok(fs.existsSync(path.join(places.data, 'backup', String(setup.backupAt), 'originals', 'claude-own', 'birds', 'SKILL.md')))
  assert.equal(stateOf(places).skills['library:letter'].adoptedFrom, 'claude-cloud:letter')

  const undo = await finish(await app.changes.undoSetup())
  assert.deepEqual([undo.kind, undo.phase, undo.results.filter(result => !result.ok)], ['undo', 'done', []])
  assert.deepEqual(picture(places), before)
  assert.deepEqual((await app.view()).setup, { state: 'declined', backupAt: null })
  assert.deepEqual(stateOf(places).skills, {})
  const left = contents(places)
  assert.deepEqual([...all].filter(hash => !left.has(hash)), [])
  await assert.rejects(app.changes.undoSetup(), { code: 'nothing-to-undo' })
})

test('on a computer without a library, taking over makes it, and undoing takes it away again', async () => {
  const places = newPlaces()
  skill(path.join(places.codex, 'birds'))
  fs.mkdirSync(places.claude)
  const before = picture(places)
  const app = open(places)
  assert.equal((await finish(await app.changes.setup(adoptAll('codex:birds')))).results[0].ok, true)
  assert.equal(picture(places)['.claude/skills/birds'], '-> .agents/skills/birds')
  await finish(await app.changes.undoSetup())
  assert.deepEqual(picture(places), before)
})

test('without Claude on this computer a skill can still be shared, and nothing is made for Claude', async () => {
  const places = newPlaces()
  skill(path.join(places.library, 'birds'))
  const app = open(places)
  assert.equal(flags(await app.view())['library:birds'], 'on')
  await app.changes.share('library:birds', true)
  assert.equal(flags(await app.view())['library:birds'], 'on shared')
  for (const on of [false, true]) await app.changes.switch(['library:birds'], on)
  assert.equal(flags(await app.view())['library:birds'], 'on shared')
  await app.changes.share('library:birds', false)
  assert.equal(flags(await app.view())['library:birds'], 'on')
  assert.equal(fs.existsSync(places.claude), false)
})

test('what is in a skill folder comes along: files only for reading, empty folders, dots, links; a link that would break stops it', async () => {
  const places = world('routes', 'birds')
  const inside = path.join(places.claude, 'skills', 'routes')
  const locked = write(path.join(inside, '.git', 'objects', 'ab'), 'x')
  fs.chmodSync(locked, 0o444)
  fs.mkdirSync(path.join(inside, 'empty'))
  link(path.join(baseOf(places), 'elsewhere'), path.join(inside, 'data'))
  link(path.join(places.codex, 'birds', 'references'), path.join(places.codex, 'birds', 'again'))
  const before = picture(places)
  for (const disk of [undefined, shakyDisk({ otherDisk: twoDisks }).fs]) {
    const app = open(places, { fs: disk })
    assert.deepEqual(ok((await finish(await app.changes.setup(adoptAll('claude-own:routes', 'codex:birds')))).results), ['claude-own:routes ok', 'codex:birds linked-parts'])
    const after = picture(places)
    for (const [name, value] of Object.entries(before)) if (name.startsWith('.claude/skills/routes/')) assert.equal(after[name.replace('.claude', '.agents')], value, name)
    await finish(await app.changes.undoSetup())
    assert.deepEqual(picture(places), before)
  }
  fs.chmodSync(locked, 0o666)
})

test('undoing leaves a skill alone that was changed since, and says so', async () => {
  const places = world('routes', 'birds')
  const app = open(places)
  const before = picture(places)
  await finish(await app.changes.setup(adoptAll('claude-own:routes', 'codex:birds', 'claude-own:birds')))
  const changed = write(path.join(places.library, 'routes', 'SKILL.md'), '---\nname: routes\n---\nMy own words.')
  const undo = await finish(await app.changes.undoSetup())
  assert.deepEqual(ok(undo.results).sort(), ['claude-own:birds ok', 'claude-own:routes changed', 'codex:birds ok'])
  assert.match(fs.readFileSync(changed, 'utf8'), /My own words/)
  const now = picture(places)
  assert.equal(now['.codex/skills/birds/SKILL.md'], before['.codex/skills/birds/SKILL.md'])
  // It is still there to be undone, once the text is the old one again.
  assert.equal((await app.view()).setup.state, 'done')
  write(changed, before['.claude/skills/routes/SKILL.md'].replace('Ã¤', 'ä'))
  assert.deepEqual(ok((await finish(await app.changes.undoSetup())).results), ['claude-own:routes ok'])
  assert.deepEqual(picture(places), before)
})

test('undoing after more was done: switched off, name taken again, original gone', async () => {
  const places = world('routes', 'birds', 'stamps')
  const app = open(places)
  const before = picture(places)
  await finish(await app.changes.setup([...adoptAll('claude-own:routes', 'codex:birds', 'claude-own:birds'), { id: 'claude-own:stamps', action: 'adopt', keep: 'library:stamps' }]))
  assert.equal(picture(places)['.agents/skills/stamps/SKILL.md'], before['.agents/skills/stamps/SKILL.md'])
  await app.changes.switch(['library:routes', 'library:stamps'], false)
  skill(path.join(places.codex, 'birds'), 'another')
  const undo = await finish(await app.changes.undoSetup())
  assert.deepEqual(ok(undo.results).sort(), ['claude-own:birds name-taken', 'claude-own:routes ok', 'claude-own:stamps ok', 'codex:birds name-taken'])
  // Routes is back where it was; the library's stamps stays off, as the user wanted, and is not Claude's any more.
  assert.deepEqual(flags(await app.view()), { 'library:birds': 'on shared', 'library:stamps': 'off', 'claude-own:routes': 'on shared', 'claude-own:stamps': 'on shared', 'codex:birds': 'on' })
  fs.rmSync(path.join(places.codex, 'birds'), { recursive: true })
  fs.rmSync(path.join(places.data, 'backup', String((await app.view()).setup.backupAt), 'originals', 'codex'), { recursive: true })
  assert.deepEqual(ok((await finish(await app.changes.undoSetup())).results).sort(), ['claude-own:birds backup-missing', 'codex:birds backup-missing'])
  assert.equal(flags(await app.view())['library:birds'], 'on shared')
})

test('one that fails does not stop the others, and two take-overs are undone one after the other', async () => {
  const places = world()
  const before = picture(places)
  const app = open(places)
  // Claude's own "birds" stays, so there is no place for the link.
  const first = await finish(await app.changes.setup([...adoptAll('codex:birds', 'claude-own:routes'), { id: 'claude-own:birds', action: 'keep' }]))
  assert.deepEqual(ok(first.results), ['codex:birds name-taken', 'claude-own:routes ok'])
  const between = picture(places)
  assert.equal(between['.codex/skills/birds/SKILL.md'], before['.codex/skills/birds/SKILL.md'])
  await finish(await app.changes.setup(adoptAll('antigravity:charts')))
  await finish(await app.changes.undoSetup())
  assert.deepEqual(picture(places), between)
  assert.equal((await app.view()).setup.state, 'done')
  await finish(await app.changes.undoSetup())
  assert.deepEqual(picture(places), before)
})

test('taken over while it was off it stays off; off in the library but on elsewhere it comes back', async () => {
  const places = world('routes', 'stamps')
  const app = open(places)
  await app.changes.switch(['claude-own:routes', 'library:stamps'], false)
  const before = picture(places)
  const state = stateOf(places).skills
  await finish(await app.changes.setup([...adoptAll('claude-own:routes'), { id: 'claude-own:stamps', action: 'adopt', keep: 'library:stamps' }]))
  assert.deepEqual(flags(await app.view()), { 'library:routes': 'off shared', 'library:stamps': 'on shared' })
  await finish(await app.changes.undoSetup())
  assert.deepEqual(picture(places), before)
  assert.deepEqual(stateOf(places).skills, state)
  await finish(await app.changes.setup(adoptAll('claude-own:routes')))
  await app.changes.switch(['library:routes'], true)
  assert.equal(flags(await app.view())['library:routes'], 'on shared')
})

test('nothing chosen is an answer; "later" is asked again; nothing worked is asked again', async () => {
  const places = world('birds')
  const app = open(places)
  await app.changes.later()
  assert.equal((await app.view()).setup.state, 'later')
  await finish(await app.changes.setup([{ id: 'codex:birds', action: 'adopt' }]))
  assert.deepEqual((await app.view()).setup, { state: 'later', backupAt: null })
  assert.equal(await app.changes.setup([{ id: 'codex:birds', action: 'keep' }]), null)
  assert.equal((await app.view()).setup.state, 'declined')
  await app.changes.later()
  assert.equal((await app.view()).setup.state, 'declined')
  for (const choices of [[{ id: 'codex:birds', action: 'delete' }], [{ id: 'codex:birds', action: 'adopt', keep: 'claude-own:birds' }], [null]]) await assert.rejects(app.changes.setup(choices), /bad-request|unknown-id/)
})

test('an ended take-over: what was through stays and can be undone, the rest is as it was', async () => {
  const places = world('routes', 'birds', 'charts')
  const before = picture(places)
  const whole = shakyDisk()
  const choices = adoptAll('claude-own:routes', 'antigravity:charts')
  const probe = world('routes', 'birds', 'charts')
  await finish(await open(probe, { fs: whole.fs }).changes.setup(choices))
  await finish(await open(places, { fs: shakyDisk({ at: Math.round(whole.writes * 0.55) }).fs }).changes.setup(choices))
  assert.equal(stateOf(places).setup.state, 'running')
  const app = open(places)
  await app.changes.start()
  const { setup } = await app.view()
  assert.equal(setup.state, 'done')
  assert.deepEqual([flags(await app.view())['library:routes'], flags(await app.view())['antigravity:charts']], ['on shared', 'on'])
  await finish(await app.changes.undoSetup())
  assert.deepEqual(picture(places), before)
})

test('a copy somebody worked on before an ended take-over was taken back is kept', async () => {
  const whole = shakyDisk()
  await finish(await open(world('routes'), { fs: whole.fs }).changes.setup(adoptAll('claude-own:routes')))
  let kept = 0
  for (let at = 1; at <= whole.writes; at++) {
    const places = world('routes')
    await finish(await open(places, { fs: shakyDisk({ at }).fs }).changes.setup(adoptAll('claude-own:routes')).catch(() => null))
    const text = path.join(places.library, 'routes', 'SKILL.md')
    // Codex reads the library too, so it may have been used and changed there while Void Code was closed.
    if (!fs.existsSync(text)) continue
    fs.appendFileSync(text, 'worked on since\n')
    const changed = fs.readFileSync(text)
    await open(places).changes.start()
    const files = fs.readdirSync(baseOf(places), { withFileTypes: true, recursive: true }).filter(entry => entry.isFile() && entry.name === 'SKILL.md')
    assert.ok(files.some(entry => fs.readFileSync(path.join(entry.parentPath, entry.name)).equals(changed)), `write ${at}`)
    if (fs.existsSync(path.join(places.data, 'backup', 'changed'))) kept++
  }
  assert.ok(kept > 0)
})

test('a copy that does not come out right is never used: the skill stays where it is, on one disk and on two', async () => {
  for (const otherDisk of [null, twoDisks]) {
    const places = world('routes', 'bread')
    const before = picture(places)
    const disk = shakyDisk({ otherDisk }).fs
    // Every copy of a text ends early and nobody is told, as with a drive that is going bad.
    const bad = new Proxy(disk, {
      get: (target, name) => (name !== 'copyFile' ? target[name] : async (from, to) => fs.writeFileSync(to, fs.readFileSync(from).subarray(0, 10))),
    })
    const app = open(places, { fs: bad })
    const { results } = await finish(await app.changes.setup(adoptAll('claude-own:routes')))
    assert.deepEqual(ok(results), ['claude-own:routes changed'])
    assert.deepEqual(ok(await app.changes.switch(['library:bread', 'claude-own:routes'], false)), ['library:bread changed', 'claude-own:routes changed'])
    assert.deepEqual(picture(places), before)
  }
})

test('moved to another disk: the original only goes once the copy there is right', async () => {
  const places = world('bread')
  const before = picture(places)
  const disk = shakyDisk({ otherDisk: twoDisks }).fs
  const bad = new Proxy(disk, {
    get: (target, name) => (name !== 'copyFile' ? target[name] : async (from, to) => (to.includes('.void-part-') ? fs.writeFileSync(to, 'half') : target.copyFile(from, to))),
  })
  assert.deepEqual(ok(await open(places, { fs: bad }).changes.switch(['library:bread'], false)), ['library:bread changed'])
  assert.deepEqual(picture(places), before)
})

test('plugins switched off by a take-over come back with it', async () => {
  const places = world('routes')
  const plugins = signIn(places, path.join(places.claude, 'plugins', 'synced'))
  for (const name of ['legal', 'data']) write(path.join(plugins, name, '.claude-plugin', 'plugin.json'), { name })
  write(path.join(plugins, 'manifest.json'), { plugins: [{ pluginId: 'a', name: 'legal' }, { pluginId: 'b', name: 'data' }] })
  const asked = []
  const app = open(places, { claudeJson: fakeClaude(places, asked) })
  await app.changes.switch(['data@synced'], false)
  await finish(await app.changes.setup([{ id: 'legal@synced', action: 'off' }, { id: 'data@synced', action: 'off' }]))
  assert.deepEqual((await app.view()).plugins.map(p => p.on), [false, false])
  await finish(await app.changes.undoSetup())
  // The one that was off before stays off.
  assert.deepEqual((await app.view()).plugins.map(p => [p.id, p.on]), [['legal@synced', true], ['data@synced', false]])
  assert.deepEqual(asked, ['plugin disable data@synced', 'plugin disable legal@synced', 'plugin enable legal@synced'])
})

// ---- the record ----

test('a broken record is put aside, not written over, and the skills still show', async () => {
  const places = world('bread')
  const app = open(places)
  await app.changes.switch(['library:bread'], false)
  write(path.join(places.data, 'state.json'), '{"version":1,"skills":{"libr')
  assert.deepEqual(flags(await app.view()), { 'library:bread': 'off' })
  assert.deepEqual(ok(await app.changes.switch(['library:bread'], true)), ['library:bread ok'])
  assert.ok(fs.readdirSync(places.data).some(name => name.startsWith('state.broken-')))
  write(path.join(places.data, 'state.json'), { version: 2, skills: { later: 1 } })
  await assert.rejects(app.changes.switch(['library:bread'], false), { code: 'newer-version' })
  assert.deepEqual(stateOf(places), { version: 2, skills: { later: 1 } })
})

test('a change that cannot be taken back yet blocks every other one until it is', async () => {
  const places = world('bread', 'routes')
  const before = picture(places)
  // From the second folder move on nothing can be moved any more, back neither.
  let moves = 0
  const stuck = new Proxy(shakyDisk().fs, {
    get: (target, name) => {
      if (name === 'symlink') return () => Promise.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' }))
      if (name === 'appendFile') return () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }))
      if (name === 'rename') return (...args) => (moves++, target.rename(...args))
      return target[name]
    },
  })
  const app = open(places, { fs: stuck })
  assert.deepEqual(ok(await app.changes.switch(['library:bread'], false)), ['library:bread in-use'])
  assert.ok(stateOf(places).pending)
  assert.ok((await app.view()).problems.some(problem => problem.code === 'change-unfinished'))
  await assert.rejects(app.changes.switch(['claude-own:routes'], false), { code: 'unfinished' })
  assert.ok(fs.existsSync(path.join(places.claude, 'skills', 'routes')))
  // Then it works again, and the next change does both.
  const next = open(places)
  assert.deepEqual(ok(await next.changes.switch(['claude-own:routes'], false)), ['claude-own:routes ok'])
  await next.changes.switch(['claude-own:routes'], true)
  assert.deepEqual(picture(places), before)
  assert.ok(moves > 0)
})

test('changes asked for at the same time run one after the other', async () => {
  const places = world()
  const app = open(places)
  const before = picture(places)
  await Promise.all([app.changes.switch(['library:bread'], false), app.changes.switch(['library:bread'], true), app.changes.switch(['claude-own:routes'], false), app.changes.switch(['claude-own:routes'], true)])
  assert.deepEqual(picture(places), before)
  assert.deepEqual((await app.store.ledger()).map(line => line.kind), ['switched-off', 'switched-on', 'switched-off', 'switched-on'])
})

test('another program\'s link to a skill that is switched off is not broken: nothing is said, and it works again', async () => {
  const places = world('bread', 'routes')
  const app = open(places)
  // Codex links into the library, Gemini CLI to Claude's link there, OpenCode to one of Claude's own.
  link(path.join(places.library, 'bread'), path.join(places.codex, 'bread'))
  link(path.join(places.claude, 'skills', 'bread'), path.join(places['gemini-cli'], 'bread'))
  link(path.join(places.claude, 'skills', 'routes'), path.join(places.opencode, 'routes'))
  link(path.join(places.codex, 'never-there'), path.join(places.antigravity, 'gone'))
  const gone = { source: 'antigravity', name: 'gone', code: 'broken-link' }
  const before = flags(await app.view())
  assert.deepEqual((await app.view()).problems, [gone])
  await app.changes.switch(['library:bread', 'claude-own:routes'], false)
  const off = await app.view()
  // A link that leads somewhere else is still reported.
  assert.deepEqual(off.problems, [gone])
  assert.deepEqual(off.skills.map(s => s.id), ['library:bread', 'claude-own:routes'])
  await app.changes.switch(['library:bread', 'claude-own:routes'], true)
  const on = await app.view()
  assert.deepEqual([on.problems, flags(on)], [[gone], before])
  // A folder that somebody took away for good is reported, switched off by Void Code or not.
  fs.rmSync(path.join(places.library, 'bread'), { recursive: true })
  assert.deepEqual((await app.view()).problems.map(p => p.name).sort(), ['bread', 'bread', 'bread', 'gone'])
})
