// Cloud Sync: a folder of a thread that got only a part of what came in, because it is closed to us, another program
// keeps a file or the power went. The old files in it must never go back into the cloud as if they were new, on no way:
// not when the thread goes on, not after a restart, not over a third PC or a new cloud, nor from an older Void Code.
import './lib/isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { arrived, cut, judge, notesOf, outgoing } from '../features/cloud-sync/lib/lines.mjs'
import { describe, somethingWaits } from '../features/cloud-sync/lib/report.mjs'
import { openState } from '../features/cloud-sync/lib/state.mjs'
import { assertSame, PowerGone, reasons, settleAll, what, world } from './fixtures/cloud-sync/world.mjs'

const ID = 'thread:free'
const at = (pc, name = '', id = ID) => path.join(pc.threads.get(id).worktree, name)
const write = (pc, name, text) => {
  fs.mkdirSync(path.dirname(at(pc, name)), { recursive: true })
  fs.writeFileSync(at(pc, name), text)
}
const read = (pc, name) => fs.existsSync(at(pc, name)) ? fs.readFileSync(at(pc, name), 'utf8') : null
const list = pc => fs.readdirSync(at(pc), { recursive: true }).map(name => name.replaceAll('\\', '/')).filter(name => fs.statSync(at(pc, name)).isFile()).sort()
const filesOf = report => report.items.filter(({ what }) => what === 'files').map(({ aside, blocked }) => ({ aside, blocked }))

/** As a folder made by root, or a file another program keeps: whatever writes there is refused. Reading works. */
const shut = new Set()
const isShut = file => typeof file === 'string' && [...shut].some(place => file === place || file.startsWith(place + path.sep))
for (const name of ['rename', 'link', 'copyFile', 'mkdir', 'open']) {
  const real = fs.promises[name]
  fs.promises[name] = (from, to, ...rest) => {
    const writes = name === 'mkdir' ? isShut(from) : name === 'open' ? to !== undefined && to !== 'r' && isShut(from) : isShut(to)
    return writes ? Promise.reject(Object.assign(new Error(`EACCES: ${name}`), { code: 'EACCES' })) : real.call(fs.promises, from, to, ...rest)
  }
}
const close = (pc, name) => {
  shut.add(at(pc, name))
  return () => shut.delete(at(pc, name))
}

/** A and B have the thread with three files. Then A goes on, and B gets the new version while out/ is closed there. */
async function halfway({ others = [], shutUp = pc => close(pc, 'out') } = {}) {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  const more = []
  for (const name of others) more.push(await w.pc(name))
  a.say(ID, 'los', { project: null })
  for (const name of ['a.txt', 'out/r.txt', 'z.txt']) write(a, name, 'v1')
  await settleAll(a, b, ...more)
  for (const name of ['out/r.txt', 'z.txt']) write(a, name, 'v2')
  a.say(ID, 'weiter auf A')
  await a.run('save')
  const open = await shutUp(b)
  const report = await b.run('sync')
  return { w, a, b, more, open, report }
}

test('one file that finds no place keeps none of the others from theirs, and is named with what to do', async () => {
  const { w, b, report, open } = await halfway()
  assert.deepEqual([read(b, 'a.txt'), read(b, 'z.txt'), read(b, 'out/r.txt')], ['v1', 'v2', 'v1'])
  assert.deepEqual(filesOf(report), [{ aside: [], blocked: ['r.txt'] }])
  assert.equal(somethingWaits(report), true)
  assert.match(describe(report, 'de').lines.map(({ text }) => text).join('\n'), /fehlt hier noch die neuere Fassung von: r\.txt.*Der nächste Abgleich/)
  assert.match(describe(report, 'en').lines.map(({ text }) => text).join('\n'), /newer version of these files here: r\.txt.*next sync/)
  // Said again as long as it is so, also after a restart, and nothing goes out for it.
  await b.restart()
  assert.deepEqual(filesOf(await b.run('sync')), [{ aside: [], blocked: ['r.txt'] }])
  open()
  assert.deepEqual((await b.run('sync')).items, [])
  assert.deepEqual([read(b, 'out/r.txt'), list(b)], ['v2', ['a.txt', 'out/r.txt', 'z.txt']])
  await w.close()
})

for (const kind of ['save', 'sync']) {
  test(`the old file does not go back when the thread goes on here (${kind})`, async () => {
    const { w, a, b, more: [c], open } = await halfway({ others: ['C'] })
    b.say(ID, 'weiter auf B')
    write(b, 'neu.txt', 'von B')
    await b.restart()
    const saved = await b.run(kind)
    assert.ok(what(saved).includes('saved'))
    assert.deepEqual(filesOf(saved), [{ aside: [], blocked: ['r.txt'] }])
    // A keeps its newer file, and a PC that comes later gets it too, not the old one and not nothing.
    assert.deepEqual(filesOf(await a.run('sync')), [])
    await c.run('sync')
    for (const pc of [a, c]) assert.deepEqual([read(pc, 'out/r.txt'), read(pc, 'neu.txt'), list(pc)], ['v2', 'von B', ['a.txt', 'neu.txt', 'out/r.txt', 'z.txt']], pc.name)
    open()
    await b.run('sync')
    assert.deepEqual([read(b, 'out/r.txt'), list(b)], ['v2', ['a.txt', 'neu.txt', 'out/r.txt', 'z.txt']])
    await assertSame(a, b, c)
    await w.close()
  })
}

test('one that was changed here meanwhile is a conflict: both files stay', async () => {
  const { w, a, b, open } = await halfway()
  write(b, 'out/r.txt', 'von B')
  b.say(ID, 'weiter auf B')
  assert.deepEqual(filesOf(await b.run('sync')), [{ aside: [], blocked: ['r.txt'] }])
  await a.run('sync')
  assert.deepEqual(list(a), ['a.txt', 'out/r.txt', 'z.txt'])
  assert.equal(read(a, 'out/r.txt'), 'v2')
  open()
  assert.deepEqual(filesOf(await b.run('sync')), [{ aside: ['r.txt.void-backup'], blocked: [] }])
  assert.deepEqual([read(b, 'out/r.txt'), read(b, 'out/r.txt.void-backup')], ['v2', 'von B'])
  await assertSame(a, b)
  await w.close()
})

test('a file that never came is not deleted, and one the user puts there is taken for it', async () => {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  a.say(ID, 'los', { project: null })
  write(a, 'a.txt', 'v1')
  await settleAll(a, b)
  write(a, 'neu.txt', 'neu')
  write(a, 'zwei/neu.txt', 'neu')
  a.say(ID, 'mehr')
  await a.run('save')
  // A folder has the name here, with a file in it that would be in the way there.
  fs.mkdirSync(at(b, 'neu.txt'))
  fs.writeFileSync(at(b, 'neu.txt/drin.txt'), 'x')
  const open = close(b, 'zwei')
  assert.deepEqual(filesOf(await b.run('sync')), [{ aside: [], blocked: ['neu.txt', 'neu.txt'] }])
  b.say(ID, 'weiter')
  await b.run('sync')
  await a.run('sync')
  assert.deepEqual(list(a), ['a.txt', 'neu.txt', 'zwei/neu.txt'])
  const c = await w.pc('C')
  await c.run('fetch')
  assert.deepEqual(list(c), ['a.txt', 'neu.txt', 'zwei/neu.txt'])
  open()
  fs.unlinkSync(at(b, 'neu.txt/drin.txt'))
  fs.rmdirSync(at(b, 'neu.txt'))
  write(b, 'neu.txt', 'neu')
  assert.deepEqual((await b.run('sync')).items, [])
  assert.deepEqual(list(b), ['a.txt', 'neu.txt', 'zwei/neu.txt'])
  await assertSame(a, b, c)
  await w.close()
})

test('the power goes at every place while the files come, the thread goes on, and nothing old goes out', async () => {
  for (let step = 0; ; step++) {
    const w = world()
    const a = await w.pc('A'), b = await w.pc('B')
    a.say(ID, 'los', { project: null })
    for (const name of ['a.txt', 'out/r.txt', 'z.txt']) write(a, name, 'v1')
    await settleAll(a, b)
    for (const name of ['out/r.txt', 'z.txt']) write(a, name, 'v2')
    a.say(ID, 'weiter auf A')
    await a.run('save')
    let seen = 0
    b.stopAt = () => seen++ === step
    const cut = await b.engine.sync().then(() => null, error => error instanceof PowerGone ? error.message : Promise.reject(error))
    b.stopAt = null
    if (cut) {
      await b.restart()
      if (b.shown(ID).length === 2) b.say(ID, 'weiter auf B')
      // Saving alone must know it too.
      await b.run(step % 2 ? 'save' : 'sync')
      await assertSame(a, b)
      for (const pc of [a, b]) assert.deepEqual([read(pc, 'out/r.txt'), read(pc, 'z.txt'), list(pc)], ['v2', 'v2', ['a.txt', 'out/r.txt', 'z.txt']], `${pc.name} ${cut}`)
    }
    await w.close()
    if (!cut) return assert.ok(step > 10, `${step} places`)
  }
})

test('both went on while a file was missing: the copy has the newer one as well', async () => {
  const { w, a, b, open } = await halfway()
  b.say(ID, 'nur auf B')
  a.say(ID, 'nur auf A')
  await a.run('sync')
  open()
  // Still closed at the start of the run that finds the conflict.
  const again = close(b, 'out')
  await b.run('sync')
  again()
  await assertSame(a, b)
  for (const pc of [a, b]) {
    for (const { id, worktree } of pc.live()) {
      assert.equal(fs.readFileSync(path.join(worktree, 'out', 'r.txt'), 'utf8'), 'v2', `${pc.name} ${id}`)
      assert.equal(fs.readFileSync(path.join(worktree, 'z.txt'), 'utf8'), 'v2', `${pc.name} ${id}`)
    }
    assert.equal(pc.live().length, 2)
  }
  await w.close()
})

test('a thread at work or open waits, and says so only while something is missing', async () => {
  const { w, b, open } = await halfway()
  open()
  b.threads.get(ID).busy = 'run'
  assert.deepEqual(reasons(await b.run('sync')), ['busy'])
  b.threads.get(ID).busy = null
  b.viewed.add(ID)
  assert.deepEqual(reasons(await b.run('sync')), ['viewed'])
  assert.equal(read(b, 'out/r.txt'), 'v1')
  b.viewed.delete(ID)
  assert.deepEqual((await b.run('sync')).items, [])
  assert.equal(read(b, 'out/r.txt'), 'v2')
  b.viewed.add(ID)
  assert.deepEqual((await b.run('sync')).items, [])
  await w.close()
})

test('a newer version that comes meanwhile takes the place of the one that was missing', async () => {
  const { w, a, b, open } = await halfway()
  write(a, 'out/r.txt', 'v3')
  a.say(ID, 'noch weiter')
  await a.run('save')
  assert.deepEqual(filesOf(await b.run('sync')), [{ aside: [], blocked: ['r.txt'] }])
  open()
  assert.deepEqual((await b.run('sync')).items, [])
  assert.equal(read(b, 'out/r.txt'), 'v3')
  await assertSame(a, b)
  await w.close()
})

test('contents that are gone from the cloud: neither the old file nor a hole takes their place', async () => {
  const { w, a, b, open } = await halfway()
  const blobs = path.join(b.root ?? w.base, 'cloud', 'Void Code', 'blobs')
  const kept = path.join(w.base, 'blobs-weg')
  await fs.promises.rename(blobs, kept)
  b.say(ID, 'weiter auf B')
  const saved = await b.run('save')
  assert.deepEqual(filesOf(saved), [{ aside: [], blocked: ['r.txt'] }])
  await a.run('sync')
  assert.equal(read(a, 'out/r.txt'), 'v2')
  await fs.promises.cp(kept, blobs, { recursive: true })
  open()
  await b.run('sync')
  assert.equal(read(b, 'out/r.txt'), 'v2')
  await assertSame(a, b)
  await w.close()
})

test('a file that cannot be read now is not deleted: what the cloud has of it stays', async () => {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  a.say(ID, 'los', { project: null })
  for (const name of ['a.txt', 'z.txt']) write(a, name, 'v1')
  await settleAll(a, b)
  const { open } = fs.promises
  fs.promises.open = (file, ...rest) => file === at(b, 'z.txt') ? Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' })) : open.call(fs.promises, file, ...rest)
  b.say(ID, 'weiter auf B')
  write(b, 'a.txt', 'v2')
  const saved = await b.run('sync')
  fs.promises.open = open
  assert.deepEqual(saved.items.find(({ what }) => what === 'saved').left, [{ what: 'parts', names: ['z.txt'] }])
  const c = await w.pc('C')
  for (const pc of [a, c]) {
    await pc.run('sync')
    assert.deepEqual([read(pc, 'a.txt'), read(pc, 'z.txt')], ['v2', 'v1'], pc.name)
  }
  await w.close()
})

test('a file another program keeps for itself: what was changed in it is not taken for saved', async () => {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  a.say(ID, 'los', { project: null })
  for (const name of ['a.txt', 'z.txt']) write(a, name, 'v1')
  await settleAll(a, b)
  const { open } = fs.promises
  const hold = () => { fs.promises.open = (file, ...rest) => file === at(b, 'z.txt') ? Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' })) : open.call(fs.promises, file, ...rest) }
  const letGo = () => { fs.promises.open = open }
  try {
    write(b, 'z.txt', 'von B')
    b.say(ID, 'weiter auf B')
    hold()
    const waits = await b.run('sync')
    assert.deepEqual([what(waits), reasons(waits), waits.items[0].names], [['skipped'], ['in_use'], ['z.txt']])
    assert.match(describe(waits, 'de').headline, /noch nicht gesichert.*ganz für sich hält: z\.txt/)
    assert.match(describe(waits, 'en').headline, /not saved yet.*all to itself: z\.txt/)
    letGo()
    assert.deepEqual(what(await b.run('sync')), ['saved'])
    await a.run('sync')
    assert.equal(read(a, 'z.txt'), 'von B')
    // One that is as the cloud has it keeps nothing back, and nobody hears that it stays here.
    hold()
    write(b, 'a.txt', 'v2')
    b.say(ID, 'noch weiter')
    const saved = await b.run('sync')
    assert.deepEqual([what(saved), saved.items[0].left], [['saved'], []])
    letGo()
    await a.run('sync')
    assert.deepEqual([read(a, 'a.txt'), read(a, 'z.txt'), list(a)], ['v2', 'von B', ['a.txt', 'z.txt']])
  } finally {
    letGo()
  }
  await w.close()
})

// ---- where a file comes from ----

test('only a file made from exactly what is here takes its place', () => {
  const hash = name => Buffer.from(name.padEnd(32, '.')).toString('hex')
  const note = (name, from) => ({ hash: hash(name), ...outgoing(hash(name), from ?? null) })
  const one = note('eins'), two = note('zwei', one), back = note('eins', two), three = note('drei', two)
  const verdict = (file, here, now = here) => judge(file, here, now.hash)
  assert.deepEqual([verdict(two, one), verdict(three, one), verdict(back, two)], ['replace', 'replace', 'replace'])
  // The old one of somebody who missed the new one, and one that a PC with void.12 went back to, are the same bytes.
  assert.deepEqual([one.hash === back.hash, verdict(one, two), verdict(one, back, two)], [true, 'keep', 'ahead'])
  // Changed on both sides, or here only.
  assert.deepEqual([verdict(note('andere', one), two), verdict(two, one, note('hier')), verdict(one, one, note('hier'))], ['keep', 'keep', 'ahead'])
  // Without notes only the very first state is known again.
  assert.deepEqual([judge(two, null, one.hash), judge(three, null, two.hash)], ['replace', 'keep'])
  // Without a line nobody knows, whatever it is. From the one old PC whose own file this was, a new one was made from it.
  const old = (name, more) => ({ hash: hash(name), ...more })
  assert.deepEqual([verdict(old('eins'), two), verdict(old('drei'), two), verdict(old('drei', { via: 'b' }), two)], ['keep', 'keep', 'keep'])
  const fromB = arrived(old('zwei', { via: 'b' }), one)
  assert.deepEqual(['b', 'c'].map(via => judge(old('drei', { via }), fromB, fromB.hash)), ['replace', 'keep'])
  assert.deepEqual([judge(old('eins', { via: 'b' }), fromB, fromB.hash), judge(old('drei', { via: 'b' }), fromB, hash('hier'))], ['keep', 'keep'])
  // What void.12 has written counts, and a line that no longer belongs to it does not.
  assert.deepEqual(notesOf({ files: { 'A.txt': two.hash }, lines: { 'a.txt': one } })('a.TXT'), { hash: two.hash, line: [two.hash.slice(0, 16)] })
  // A file that changes with every message has a line that ends somewhere, and many files have short ones.
  let long = one
  for (let i = 0; i < 100; i++) long = { ...note(`n${i}`, long) }
  assert.deepEqual([cut(long.line).length, cut(long.line, 1000).length, cut(long.line, 5000).length], [60, 20, 4])
})

test('a file that goes back and forth, or is new each time, leaves no copies on the PC that only looks on', async () => {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  a.say(ID, 'los', { project: null })
  write(a, 'status.txt', 'fertig')
  write(a, 'protokoll.txt', '0')
  await settleAll(a, b)
  for (let i = 1; i <= 6; i++) {
    write(a, 'status.txt', i % 2 ? 'läuft' : 'fertig')
    write(a, 'protokoll.txt', String(i))
    a.say(ID, `Schritt ${i}`)
    // B sees only some of them.
    await a.run('sync')
    if (i !== 3) assert.deepEqual(filesOf(await b.run('sync')), [])
  }
  assert.deepEqual([read(b, 'status.txt'), read(b, 'protokoll.txt'), list(b)], ['fertig', '6', ['protokoll.txt', 'status.txt']])
  // Now both write into it in turn, each after it has seen the other.
  for (const [i, pc] of [b, a, b, a].entries()) {
    write(pc, 'protokoll.txt', `im Wechsel ${i}`)
    pc.say(ID, `Wechsel ${i}`)
    for (const other of [pc, a, b]) assert.deepEqual(filesOf(await other.run('sync')), [])
  }
  assert.deepEqual([list(a), list(b)], [['protokoll.txt', 'status.txt'], ['protokoll.txt', 'status.txt']])
  await w.close()
})

test('both went on: what the copy of the thread has does not lie beside the files once more', async () => {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  a.say(ID, 'los', { project: null })
  write(a, 'z.txt', 'v1')
  await settleAll(a, b)
  for (const pc of [a, b]) {
    write(pc, 'z.txt', `von ${pc.name}`)
    pc.say(ID, `nur auf ${pc.name}`)
  }
  await settleAll(a, b)
  await assertSame(a, b)
  for (const pc of [a, b]) {
    const all = pc.live().flatMap(({ worktree }) => fs.readdirSync(worktree).map(name => `${name}: ${fs.readFileSync(path.join(worktree, name), 'utf8')}`))
    assert.deepEqual(all.sort(), ['z.txt: von A', 'z.txt: von B'], pc.name)
  }
  await w.close()
})

for (const how of ['gone', 'broken']) {
  for (const changes of [false, true]) {
    test(`the notes of a PC are ${how} while it has an old file${changes ? ', and it changes that' : ''}`, async () => {
      const { w, a, b, open } = await halfway()
      open()
      await b.engine.close()
      const file = path.join(b.dir, 'state.sqlite')
      if (how === 'gone') for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true })
      else fs.writeFileSync(file, 'A'.repeat(8192))
      b.on()
      if (changes) {
        // Before it goes on there, a sync takes the thread for the same one on both.
        write(b, 'out/r.txt', 'von B, aus v1')
        await b.run('sync')
      }
      b.say(ID, 'weiter auf B')
      await settleAll(b, a)
      // The newer file is there on both. What B wrote is beside it, or in the copy when the other version counts.
      for (const pc of [a, b]) assert.equal(read(pc, 'out/r.txt'), 'v2', pc.name)
      const all = b.live().flatMap(({ worktree }) => ['', '.void-backup'].map(end => path.join(worktree, `out/r.txt${end}`))).filter(file => fs.existsSync(file)).map(file => fs.readFileSync(file, 'utf8'))
      assert.equal(all.includes('von B, aus v1'), changes)
      await w.close()
    })
  }
}

// ---- notes and PCs up to void.12 ----

/** Changes the notes of a PC while it is off. */
async function rewrite(pc, change) {
  await pc.engine.close()
  const state = openState(pc.dir)
  change(state)
  state.close()
  pc.on()
}
/** Saves as void.11 and void.12 do it: no line in the manifest, nor in the notes. */
async function saveAsOld(pc) {
  await pc.run('save')
  await rewrite(pc, state => {
    const { entry } = state.thread(ID)
    state.putThread(ID, { entry: { ...entry, parts: entry.parts.map(({ line, via, ...part }) => part) } })
  })
  await pc.run('save')
}
const asOldNotes = pc => rewrite(pc, state => {
  const { lines, owed, unmet, ...header } = state.thread(ID).header
  state.putThread(ID, { header })
})

test('right after the update nothing is said of threads that have everything, also while one is at work', async () => {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  a.say(ID, 'los', { project: null })
  for (const name of ['a.txt', 'z.txt']) write(a, name, 'v1')
  await settleAll(a, b)
  await saveAsOld(a)
  for (const pc of [a, b]) await asOldNotes(pc)
  // Changed since, without a word in the thread.
  write(b, 'z.txt', 'v2')
  b.threads.get(ID).busy = 'run'
  for (const pc of [a, b]) assert.deepEqual((await pc.run('fetch')).items, [], pc.name)
  b.threads.get(ID).busy = null
  for (const pc of [a, b, a]) assert.deepEqual((await pc.run('sync')).items, [], pc.name)
  assert.deepEqual([list(a), read(b, 'z.txt'), list(b)], [['a.txt', 'z.txt'], 'v2', ['a.txt', 'z.txt']])
  await w.close()
})

test('notes of void.11 and void.12 do not say what is missing: it is compared once, also when the thread went on', async () => {
  for (const [goesOn, says] of [[false, true], [true, true], [true, false]]) {
    const { w, a, b, open } = await halfway()
    await rewrite(b, state => {
      const { header, fingerprint } = state.thread(ID)
      assert.deepEqual([header.owed.length, typeof header.lines], [1, 'object'])
      // Whoever fetched once more under void.12 has lost this one too.
      if (says) state.begin(`rest:${ID}`, { fingerprint })
    })
    await asOldNotes(b)
    if (goesOn) b.say(ID, 'weiter auf B')
    assert.deepEqual(filesOf(await b.run('sync')), [{ aside: [], blocked: ['r.txt'] }])
    await a.run('sync')
    assert.equal(read(a, 'out/r.txt'), 'v2')
    open()
    await assertSame(a, b)
    assert.deepEqual([read(b, 'out/r.txt'), list(b)], ['v2', ['a.txt', 'out/r.txt', 'z.txt']])
    await w.close()
  }
})

// The old one again, or something made from it. A is new for long, or has the notes of void.12 itself.
for (const sent of ['v1', 'von B, aus v1']) {
  for (const isNew of [true, false]) {
    test(`a PC with void.12 missed the newer file and sends "${sent}", and ${isNew ? 'this one is new for long' : 'this one was updated just now'}`, async () => {
      const w = world()
      const a = await w.pc('A'), b = await w.pc('B')
      a.say(ID, 'los', { project: null })
      write(a, 'z.txt', 'v1')
      await settleAll(a, b)
      write(a, 'z.txt', 'v2')
      a.say(ID, 'weiter auf A')
      await settleAll(a, b)
      if (!isNew) await asOldNotes(a)
      // As void.12 leaves it: the old file, and no word about it.
      write(b, 'z.txt', sent)
      b.say(ID, 'weiter auf B')
      await saveAsOld(b)
      const got = await a.run('sync')
      assert.deepEqual(filesOf(got), [{ aside: ['z.txt.void-backup'], blocked: [] }])
      assert.match(describe(got, 'de').lines.map(({ text }) => text).join('\n'), /kamen von „B“ mit einer älteren Version.*daneben als z\.txt\.void-backup\. Aktualisiere/)
      assert.match(describe(got, 'en').lines.map(({ text }) => text).join('\n'), /came from “B” with an older version.*next to it as z\.txt\.void-backup\. Update/)
      assert.deepEqual([read(a, 'z.txt'), read(a, 'z.txt.void-backup')], [sent, 'v2'])
      await w.close()
    })
  }
}

for (const isShutFirst of [false, true]) {
  test(`a file that a PC with void.12 went back to is not taken for the old one after its update${isShutFirst ? ', also when it finds no place at first' : ''}`, async () => {
    const w = world()
    const a = await w.pc('A'), b = await w.pc('B')
    b.say(ID, 'los', { project: null })
    write(b, 'z.txt', 'aus')
    await settleAll(b, a)
    a.say(ID, 'weiter auf A')
    write(a, 'z.txt', 'an')
    await settleAll(a, b)
    write(b, 'z.txt', 'aus')
    b.say(ID, 'zurück auf B')
    await saveAsOld(b)
    // B is updated and goes on, before A has seen any of it.
    await asOldNotes(b)
    b.say(ID, 'weiter auf B')
    await b.run('sync')
    const open = isShutFirst ? close(a, 'z.txt') : null
    const got = await a.run('sync')
    if (open) {
      // Nothing A sends meanwhile takes back what B did.
      assert.deepEqual([filesOf(got), read(a, 'z.txt')], [[{ aside: [], blocked: ['z.txt'] }], 'an'])
      a.say(ID, 'weiter auf A, noch ohne die Datei')
      await a.run('sync')
      await b.run('sync')
      assert.equal(read(b, 'z.txt'), 'aus')
      open()
    }
    const last = open ? await a.run('sync') : got
    assert.deepEqual(filesOf(last), [{ aside: ['z.txt.void-backup'], blocked: [] }])
    assert.deepEqual([read(a, 'z.txt'), read(a, 'z.txt.void-backup')], ['aus', 'an'])
    a.say(ID, 'weiter auf A')
    await settleAll(a, b)
    assert.deepEqual([read(a, 'z.txt'), read(b, 'z.txt'), list(b)], ['aus', 'aus', ['z.txt']])
    await w.close()
  })
}

test('a PC with void.12 that changes a file each time does not fill this one with copies', async () => {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  a.say(ID, 'los', { project: null })
  write(a, 'z.txt', '0')
  await settleAll(a, b)
  for (let i = 1; i <= 5; i++) {
    write(b, 'z.txt', String(i))
    b.say(ID, `Schritt ${i}`)
    await saveAsOld(b)
    // Once nobody can say what the first was made from.
    assert.deepEqual(filesOf(await a.run('sync')), i === 1 ? [{ aside: ['z.txt.void-backup'], blocked: [] }] : [])
  }
  assert.deepEqual([read(a, 'z.txt'), list(a)], ['5', ['z.txt', 'z.txt.void-backup']])
  await w.close()
})

test('the manifest is one void.11 and void.12 can read: a file has one thing more, which they pass over', async () => {
  const { w, b } = await halfway()
  b.say(ID, 'weiter auf B')
  await b.run('sync')
  await b.engine.close()
  const state = openState(b.dir)
  for (const part of state.thread(ID).entry.parts) assert.deepEqual(Object.keys(part).filter(key => !['role', 'name', 'size', 'blobs'].includes(key)), part.role === 'file' ? ['line'] : [])
  assert.deepEqual(state.thread(ID).entry.parts.filter(({ role }) => role === 'file').map(({ name }) => name).sort(), ['a.txt', 'out/r.txt', 'z.txt'])
  state.close()
  b.on()
  await w.close()
})

// ---- another cloud ----

for (const kind of ['save', 'sync']) {
  test(`in a new cloud no PC takes its files for the newest unseen (${kind})`, async () => {
    const w = world()
    const a = await w.pc('A'), b = await w.pc('B')
    a.say(ID, 'los', { project: null })
    for (const name of ['nur-a.txt', 'nur-b.txt', 'beide.txt', 'gleich.txt']) write(a, name, 'v1')
    await settleAll(a, b)
    // Changed without another word in the thread: nobody else has heard of it.
    write(a, 'nur-a.txt', 'von A')
    write(b, 'nur-b.txt', 'von B')
    write(a, 'beide.txt', 'von A')
    write(b, 'beide.txt', 'von B')
    await a.engine.connect({ access: w.way, password: 'eine andere Passphrase', deviceName: 'A', replaceVault: true, unseen: true })
    await a.run('save')
    await b.engine.connect({ access: w.way, password: 'eine andere Passphrase', deviceName: 'B' })
    b.say(ID, 'weiter auf B')
    await b.run(kind)
    await a.run('sync')
    await settleAll(a, b)
    for (const pc of [a, b]) assert.deepEqual(['nur-a.txt', 'nur-b.txt', 'gleich.txt'].map(name => read(pc, name)), ['von A', 'von B', 'v1'], pc.name)
    // Whichever counts now, the other one lies beside it where it was written.
    const both = [a, b].flatMap(pc => [read(pc, 'beide.txt'), read(pc, 'beide.txt.void-backup')]).filter(Boolean)
    assert.ok(both.includes('von A') && both.includes('von B'), String(both))
    await w.close()
  })
}

// ---- for real ----

/** Closes out/r.txt as the system does it. @returns {Promise<() => Promise<void>>} opens it again */
async function reallyShut(pc) {
  if (process.platform !== 'win32') {
    fs.chmodSync(at(pc, 'out'), 0o555)
    return async () => fs.chmodSync(at(pc, 'out'), 0o755)
  }
  // Another program that lets others read the file, and nothing else.
  const script = "$f = [IO.File]::Open($env:VOID_TEST_FILE, 'Open', 'Read', 'Read'); 'open'; [void][Console]::In.ReadLine(); $f.Close()"
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, VOID_TEST_FILE: at(pc, 'out/r.txt') }, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  const gone = new Promise(resolve => holder.once('exit', resolve))
  await Promise.race([new Promise(resolve => holder.stdout.once('data', resolve)), gone.then(() => assert.fail('nobody holds the file'))])
  return async () => {
    holder.stdin.end('\n')
    await gone
  }
}

test('a file that the system itself does not let go', { skip: process.getuid?.() === 0 && 'nothing is closed to root' }, async () => {
  const { w, a, b, open, report } = await halfway({ shutUp: reallyShut })
  try {
    assert.deepEqual(filesOf(report), [{ aside: [], blocked: ['r.txt'] }])
    assert.deepEqual([read(b, 'z.txt'), read(b, 'out/r.txt')], ['v2', 'v1'])
    b.say(ID, 'weiter auf B')
    assert.deepEqual(filesOf(await b.run('sync')), [{ aside: [], blocked: ['r.txt'] }])
    assert.deepEqual(filesOf(await a.run('sync')), [])
    assert.equal(read(a, 'out/r.txt'), 'v2')
  } finally {
    await open()
  }
  assert.deepEqual((await b.run('sync')).items, [])
  // No second copy of anything is left behind.
  assert.deepEqual([read(b, 'out/r.txt'), list(b)], ['v2', ['a.txt', 'out/r.txt', 'z.txt']])
  await assertSame(a, b)
  await w.close()
})
