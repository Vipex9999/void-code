// Skills & Plugins, counting uses (void/extensions/skills/usage.mjs and usage-worker.mjs) in invented session files.
//   node --test void/tests/skills-usage.test.mjs
import { root } from './lib/isolate.mjs'
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createUsage } from '../extensions/skills/usage.mjs'
import { countUses, usesIn } from '../extensions/skills/usage-worker.mjs'

let projects
let target
let run = 0
beforeEach(() => {
  projects = path.join(root, `run-${++run}`, 'projects')
  target = path.join(root, `run-${run}`, 'void', 'skills', 'usage.json')
})

let nextId = 0
const at = '2026-12-01T10:00:00.000Z'
const tool = (name, input = {}, { id = `toolu_${++nextId}`, timestamp = at } = {}) =>
  JSON.stringify({ type: 'assistant', uuid: `line-${++nextId}`, timestamp, message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id, name, input }] } })
const uses = (skill, more) => tool('Skill', { skill }, more)
const typed = (content, uuid = `user-${++nextId}`) => JSON.stringify({ type: 'user', uuid, timestamp: at, message: { role: 'user', content } })
const session = (name, lines, end = '\n') => {
  const file = path.join(projects, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, lines.join('\n') + end)
  return file
}
const add = (file, text) => fs.appendFileSync(file, text)
const kept = () => JSON.parse(fs.readFileSync(target, 'utf8'))
const skills = () => Object.fromEntries(Object.entries(kept().skills).map(([name, [count]]) => [name, count]))

test('what counts in a line, and what does not', () => {
  const names = line => usesIn(line).map(use => `${use.kind} ${use.name}`)
  assert.deepEqual(names(uses('bird-calls')), ['skills bird-calls'])
  assert.deepEqual(names(uses('/anthropic-skills:docx')), ['skills anthropic-skills:docx'])
  assert.deepEqual(names(uses('Größe')), ['skills Größe'])
  assert.deepEqual(names(tool('mcp__plugin_robot-arm_motor__move_to')), ['servers robot-arm_motor'])
  assert.deepEqual(names(typed('<command-name>/bird-calls</command-name>\n<command-message>bird-calls</command-message>')), ['skills bird-calls'])
  assert.deepEqual(names(typed('<command-message>legal:brief</command-message>\n<command-name>/legal:brief</command-name>')), ['skills legal:brief'])
  assert.deepEqual(names(typed([{ type: 'text', text: '<command-name>/bird-calls</command-name>' }])), ['skills bird-calls'])
  assert.equal(usesIn(uses('x'))[0].time, Date.parse(at))
  for (const line of [
    typed('I read about <command-name>/bird-calls</command-name>'),
    JSON.stringify({ type: 'user', uuid: 'r', message: { content: [{ type: 'tool_result', content: uses('bird-calls') }] } }),
    JSON.stringify({ type: 'user', uuid: 'r', message: { content: [{ type: 'tool_use', id: 'x', name: 'Skill', input: { skill: 'bird-calls' } }] } }),
    typed('<command-name>/not a name, but text</command-name>'),
    uses('a\nb'), tool('Skill', {}), tool('Skill', { skill: { a: 1 } }), tool('mcp__mail__send'), tool('Read', { file: '"Skill"' }), 'null', '[]', '{"type":"assistant"}', '{ "type": "assistant", "Skill"',
  ]) assert.deepEqual(names(line), [], line)
})

test('each use counts once, also when resumed and forked sessions repeat it', async () => {
  const once = uses('bird-calls', { id: 'toolu_same' })
  const command = typed('<command-name>/bird-calls</command-name>', 'user-same')
  session('a/one.jsonl', [once, command, once])
  session('a/one/subagents/two.jsonl', [once, uses('bird-calls', { timestamp: '2026-12-02T10:00:00.000Z' })])
  session('b/three.jsonl', [command, once])
  session('b/notes.txt', [uses('bird-calls')])
  assert.equal((await countUses(projects, target)).files, 3)
  assert.deepEqual(kept().skills, { 'bird-calls': [3, Date.parse('2026-12-02T10:00:00.000Z')] })
})

test('a second run reads only what is new', async () => {
  const file = session('a/one.jsonl', [uses('x'), uses('y')])
  session('a/two.jsonl', [uses('x')])
  await countUses(projects, target)
  assert.equal((await countUses(projects, target)).bytes, 0)
  const more = `${uses('x')}\n`
  add(file, more)
  assert.equal((await countUses(projects, target)).bytes, Buffer.byteLength(more))
  assert.deepEqual(skills(), { x: 3, y: 1 })
})

test('a half line counts once it is complete', async () => {
  const line = uses('x')
  const file = session('a/one.jsonl', [uses('y'), line.slice(0, 80)], '')
  await countUses(projects, target)
  assert.deepEqual(skills(), { y: 1 })
  add(file, line.slice(80))
  await countUses(projects, target)
  assert.deepEqual(skills(), { y: 1 })
  add(file, '\r\n')
  await countUses(projects, target)
  assert.deepEqual(skills(), { y: 1, x: 1 })
})

test('a shortened, rewritten, broken or removed file loses and doubles nothing', async () => {
  const [a, b, c] = [uses('a'), uses('b'), uses('c')]
  const file = session('a/one.jsonl', [a, b])
  await countUses(projects, target)
  session('a/one.jsonl', [b])
  await countUses(projects, target)
  assert.deepEqual(skills(), { a: 1, b: 1 })
  // Longer than before, but not the same file with something added.
  session('a/one.jsonl', [typed('x'.repeat(500)), c, '{ broken "Skill"', '', b, a])
  await countUses(projects, target)
  assert.deepEqual(skills(), { a: 1, b: 1, c: 1 })
  fs.rmSync(file)
  await countUses(projects, target)
  assert.deepEqual(skills(), { a: 1, b: 1, c: 1 })
  assert.deepEqual(kept().files, {})
})

test('lines longer than one piece, and pieces that end anywhere', async () => {
  const lines = [uses('a'), typed('ä'.repeat(3000)), uses('b'), typed(`${'x'.repeat(2500)}"Skill"`), typed('<command-name>/c</command-name>'), tool('mcp__plugin_p_s__t')]
  session('a/one.jsonl', lines)
  for (const chunk of [7, 64, 1000, 1 << 20]) {
    fs.rmSync(target, { force: true })
    await countUses(projects, target, { chunk })
    assert.deepEqual(skills(), { a: 1, b: 1, c: 1 }, `pieces of ${chunk}`)
    assert.deepEqual(kept().servers, { p_s: [1, Date.parse(at)] })
  }
})

test('only names, numbers and times are kept, no text, no path, no id', async () => {
  session('C--Users-someone-secret-project/one.jsonl', [typed('my secret text'), typed('<command-name>/x</command-name>', 'line-id-1'), uses('y', { id: 'toolu_secret' })])
  await countUses(projects, target)
  const text = fs.readFileSync(target, 'utf8')
  for (const secret of ['secret', 'someone', 'one.jsonl', 'line-id', 'toolu']) assert.ok(!text.includes(secret), secret)
  assert.deepEqual(Object.keys(kept()).sort(), ['at', 'files', 'seen', 'servers', 'skills', 'version'])
})

test('a run that was cut off anywhere goes on, says it is not done, and counts nothing twice', async () => {
  for (let i = 0; i < 6; i++) session(`a/${i}.jsonl`, Array.from({ length: 20 }, () => uses('x')))
  // Every state a run writes on its way is one it could have been cut off in.
  const states = []
  await countUses(projects, target, { chunk: 1500, saveEveryMs: 0, onSaved: () => states.push(fs.readFileSync(target, 'utf8')) })
  assert.deepEqual(skills(), { x: 120 })
  assert.ok(states.length > 10, String(states.length))
  for (const text of states) {
    const state = JSON.parse(text)
    assert.equal(state.at, null)
    assert.equal(state.seen.length, state.skills.x?.[0] ?? 0)
    fs.writeFileSync(target, text)
    assert.equal(await createUsage({ projects, file: target }).counts(), null)
    await countUses(projects, target)
    assert.deepEqual(skills(), { x: 120 })
  }
  assert.equal(typeof kept().at, 'number')
})

test('what a run left that was ended while it wrote goes away, one of right now stays', async () => {
  const folder = path.dirname(target)
  fs.mkdirSync(folder, { recursive: true })
  for (const name of ['usage.json.11.tmp', 'usage.json.12.tmp', 'usage.json.bak', 'state.json.11.tmp']) fs.writeFileSync(path.join(folder, name), 'x')
  for (const name of ['usage.json.11.tmp', 'usage.json.bak', 'state.json.11.tmp']) fs.utimesSync(path.join(folder, name), new Date(0), new Date(0))
  await countUses(projects, target)
  assert.deepEqual(fs.readdirSync(folder).sort(), ['state.json.11.tmp', 'usage.json', 'usage.json.12.tmp', 'usage.json.bak'])
})

test('the process: numbers only after the first full run, and a killed one leaves nothing half', async () => {
  const lines = Array.from({ length: 400 }, () => typed('y'.repeat(20_000)))
  for (let i = 0; i < 8; i++) session(`a/${i}.jsonl`, [uses('x'), ...lines])
  const usage = createUsage({ projects, file: target, gapMs: 0 })
  assert.equal(await usage.counts(), null)
  const first = usage.refresh()
  assert.equal(usage.counting, true)
  assert.equal(usage.refresh(), first)
  usage.stop()
  assert.equal(await first, false)
  assert.equal(usage.failed, true)
  assert.equal(await usage.refresh(), true)
  assert.equal(usage.failed, false)
  const counts = await usage.counts()
  assert.deepEqual(counts.skill(['x']), { uses: 8, lastUsedAt: Date.parse(at) })
  assert.ok(Date.now() - counts.at < 60_000)
  assert.equal(await usage.counts(), counts)
  assert.deepEqual(fs.readdirSync(path.dirname(target)), ['usage.json'])
})

test('counting starts only when asked, not again within a minute, and a worker that cannot start is no problem', async () => {
  const started = []
  const spawn = (...args) => {
    const child = Object.assign(new EventEmitter(), { pid: 1, unref() {}, kill: () => child.emit('exit', null) })
    started.push({ args, child })
    return child
  }
  const usage = createUsage({ projects, file: target, spawn, execPath: 'program' })
  assert.equal(started.length, 0)
  const running = usage.refresh()
  const [program, args, options] = started[0].args
  assert.deepEqual([program, ...args.slice(1), options.env.ELECTRON_RUN_AS_NODE, options.windowsHide], ['program', projects, target, '1', true])
  started[0].child.emit('exit', 0)
  assert.equal(await running, true)
  assert.equal(await usage.refresh(), true)
  assert.equal(started.length, 1)
  const missing = createUsage({ projects, file: target, execPath: path.join(root, 'no-such-program') })
  assert.equal(await missing.refresh(), false)
  assert.equal(missing.failed, true)
  const throwing = createUsage({ projects, file: target, spawn: () => { throw new Error('no') } })
  assert.equal(await throwing.refresh(), false)
  // Without any session, and over a file that is broken.
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, '{ broken')
  assert.equal(await usage.counts(), null)
  await countUses(projects, target)
  assert.deepEqual([kept().skills, kept().files], [{}, {}])
})

test('a run too long is stopped', async () => {
  const worker = path.join(root, 'sleeps.mjs')
  fs.writeFileSync(worker, 'setInterval(() => {}, 1000)')
  assert.equal(await createUsage({ projects, file: target, worker, timeoutMs: 200 }).refresh(), false)
})

test('a name counts for exactly one thing', async () => {
  const call = (name, times) => Array.from({ length: times }, () => (name.startsWith('mcp__') ? tool(name) : uses(name)))
  session('a/one.jsonl', [
    ...call('docx', 1), ...call('anthropic-skills:docx', 2), ...call('legal:docx', 4), ...call('legal:brief', 8), ...call('mcp__plugin_legal_mail__send', 16), ...call('mcp__plugin_legal_box_mail__send', 32),
    ...call('mcp__plugin_odd_name_x__y', 64), ...call('constructor', 1),
  ])
  await countUses(projects, target)
  const counts = await createUsage({ projects, file: target }).counts()
  const names = ['legal', 'legal_box', 'odd.name']
  assert.equal(counts.skill(['docx']).uses, 1)
  assert.equal(counts.skill(['anthropic-skills:docx']).uses, 2)
  assert.equal(counts.skill(['docx', 'anthropic-skills:docx']).uses, 3)
  assert.deepEqual(counts.skill(['never']), { uses: 0, lastUsedAt: null })
  assert.deepEqual(counts.skill(['toString']), { uses: 0, lastUsedAt: null })
  assert.equal(counts.skill(['constructor']).uses, 1)
  assert.deepEqual(names.map(name => counts.plugin(name, names)), [28, 32, 64])
  assert.equal(counts.plugin('other', names), 0)
})
