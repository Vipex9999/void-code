// The judgements of tools/cloud-sync-two-pcs.mjs, each against the fault it is there for: a test that cannot see lost
// messages would stay green when they are lost. The two PCs themselves only run on GitHub.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { agent, promptsOf } from '../../tools/lib/fake-agent.mjs'
import { doubles, fillDatabase, noise, picture, readableIn, saidProblems, threadProblems, threadsIn } from '../../tools/lib/two-pcs.mjs'

const folder = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-two-pcs-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const said = (...texts) => texts.map((text, i) => ({ id: `m${i}`, who: i % 2 ? 'agent' : 'user', text, attachments: [] }))

test('messages that are lost, doubled, added, moved or changed are seen', () => {
  const wanted = said('one', 'two', 'three')
  assert.deepEqual(saidProblems(wanted, said('one', 'two', 'three')), [])
  assert.match(saidProblems(wanted, wanted.slice(0, 2)).join(), /1 messages are missing: "three"/)
  assert.match(saidProblems(wanted, [...wanted, wanted[0]]).join(), /1 messages are there twice: "one"/)
  assert.match(saidProblems(wanted.slice(0, 2), wanted).join(), /1 messages are new: "three"/)
  assert.match(saidProblems(wanted, [wanted[0], wanted[2], wanted[1]]).join(), /another order from message 2 on/)
  assert.match(saidProblems(wanted, said('one', 'TWO', 'three')).join(), /message 2 says something else/)
  assert.match(saidProblems(wanted, wanted.map(one => ({ ...one, attachments: ['a'] }))).join(), /message 1 says something else/)
})

test('a thread that is only on one PC, or has another name there, is seen', () => {
  const thread = (title, ...texts) => ({ title, said: said(...texts) })
  const one = { a: thread('A', 'x'), b: thread('B', 'y') }
  assert.deepEqual(threadProblems(one, structuredClone(one)), [])
  assert.match(threadProblems(one, { a: one.a }).join(), /"B" is only on the first PC/)
  assert.match(threadProblems({ a: one.a }, one).join(), /"B" is only on the second PC/)
  assert.match(threadProblems(one, { ...one, b: thread('C', 'y') }).join(), /"B" is called "C"/)
  assert.deepEqual(threadProblems(one, { a: one.a }, ['a']), [], 'only the ones asked for')
})

test('the same conversation under two ids is a double, two empty threads are none', () => {
  assert.deepEqual(doubles({ a: { title: 'A', said: said('x', 'y') }, b: { title: 'B', said: said('x', 'y') } }), ['"A" and "B"'])
  assert.deepEqual(doubles({ a: { title: 'A', said: said('x') }, b: { title: 'B', said: said('x', 'y') }, c: { title: 'C', said: [] }, d: { title: 'D', said: [] } }), [])
})

test('readable text is found in contents and names, also packed, escaped or in two bytes for each letter', t => {
  const dir = folder(t)
  const word = 'Grüße aus Köln'
  const files = {
    plain: Buffer.from(`before ${word} after`),
    packed: Buffer.concat([Buffer.from('head'), zlib.gzipSync(`{"title":"${word}"}`), Buffer.from('tail')]),
    wide: Buffer.from(word, 'utf16le'),
    [`${word}.bin`]: Buffer.from('nothing'),
    [encodeURIComponent(word)]: Buffer.from('nothing'),
    closed: Buffer.from(noise(5000)),
  }
  const names = Object.entries(files).map(([name, bytes]) => {
    fs.writeFileSync(path.join(dir, name), bytes)
    return path.join(dir, name)
  })
  assert.deepEqual(readableIn(names, [word, 'Pirol']).map(({ word: found, file }) => [found, path.basename(file)]), Object.keys(files).filter(name => name !== 'closed').map(name => [word, name]))
})

test('the agent of a PC knows only its own conversations and writes down what it is told', async t => {
  const memory = folder(t), project = folder(t), sent = []
  const talk = agent(message => sent.push(message), { memory })
  const call = async (method, params) => {
    await talk({ id: sent.length + 1, method, params })
    return sent.at(-1)
  }
  const { sessionId } = (await call('session/new', { cwd: project })).result
  await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Hello' }] })
  assert.deepEqual(promptsOf(memory), [{ session: sessionId, cwd: project, text: 'Hello' }])
  assert.equal(sent.at(-2).params.update.content.text, 'Done with: Hello')
  await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: '<user_request>\nContext handoff (manual_context): Provider context handoff.\n\n[Historical user] What was before\n\nUser message:\nAnd now\n</user_request>' }] })
  assert.equal(sent.at(-2).params.update.content.text, 'Done with: And now', 'without the history in front of it')
  assert.ok((await call('session/load', { sessionId, cwd: project })).result)
  assert.equal((await call('session/load', { sessionId: 'of-another-pc', cwd: project })).error.code, -32002)

  const waits = call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Later [[wait:late]]' }] })
  const count = sent.length
  await new Promise(resolve => setTimeout(resolve, 250))
  assert.equal(sent.length, count, 'it still works')
  fs.writeFileSync(path.join(memory, 'go-late'), '')
  assert.equal((await waits).result.stopReason, 'end_turn')
})

const seed = process.env.T3_CHECKOUT && path.join(process.env.T3_CHECKOUT, 'scripts', 'fixtures', 'desktop-launch', 'statev2.sqlite')
test('what is put into the database is what is read from it', { skip: !(seed && fs.existsSync(seed)) && 'needs the database of a T3 checkout (T3_CHECKOUT)' }, t => {
  const file = path.join(folder(t), 'statev2.sqlite')
  fs.copyFileSync(seed, file)
  const attachments = [{ type: 'image', id: 'a-1', name: 'a.png', mimeType: 'image/png', sizeBytes: picture().length }]
  fillDatabase(file, {
    model: { instanceId: 'fx', model: 'default' },
    projects: [{ id: 'p', title: 'Grüße', folder: 'C:\\Grüße' }],
    threads: [{ id: 't1', project: 'p', title: 'One', messages: [{ text: 'a', attachments }, { text: 'b' }] }, { id: 't2', project: 'p', title: 'Two', folder: 'C:\\free', messages: [{ text: 'c' }] }],
  })
  assert.deepEqual(threadsIn(file), {
    t1: { title: 'One', project: 'Grüße', worktree: null, said: [{ id: 't1-m0', who: 'user', text: 'a', attachments: ['a-1'] }, { id: 't1-m1', who: 'agent', text: 'b', attachments: [] }] },
    t2: { title: 'Two', project: 'Grüße', worktree: 'C:\\free', said: [{ id: 't2-m0', who: 'user', text: 'c', attachments: [] }] },
  })
})
