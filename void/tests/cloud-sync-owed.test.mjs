// Cloud Sync: a folder of a thread that got only a part of what came in, because it is closed to us, another program
// keeps a file or the power went. The old files in it must never go back into the cloud as if they were new, on no way:
// not when the thread goes on, not after a restart, not over a third PC or a new cloud, nor from an older Void Code.
import './lib/isolate.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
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
  fs.promises.open = (file, ...rest) => file === at(b, 'z.txt') ? Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' })) : open.call(fs.promises, file, ...rest)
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

// ---- notes and PCs of void.11 ----

test('notes of void.11 that only say that something is missing are read, and the thread may have gone on', async () => {
  for (const goesOn of [false, true]) {
    const { w, a, b, open } = await halfway()
    await b.engine.close()
    const state = openState(b.dir)
    const { header, fingerprint } = state.thread(ID)
    const { owed, older, ...before } = header
    assert.equal(owed.length, 1)
    assert.ok(older)
    state.putThread(ID, { header: before })
    state.begin(`rest:${ID}`, { fingerprint })
    state.close()
    b.on()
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

test('an old file that another PC with void.11 sends does not take the newer one away', async () => {
  const w = world()
  const a = await w.pc('A'), b = await w.pc('B')
  a.say(ID, 'los', { project: null })
  write(a, 'z.txt', 'v1')
  await settleAll(a, b)
  write(a, 'z.txt', 'v2')
  a.say(ID, 'weiter auf A')
  await settleAll(a, b)
  // As void.11 leaves it: the old file, and no word about it.
  write(b, 'z.txt', 'v1')
  b.say(ID, 'weiter auf B')
  await b.run('sync')
  const got = await a.run('sync')
  assert.deepEqual(filesOf(got), [{ aside: ['z.txt.void-backup'], blocked: [] }])
  assert.deepEqual([read(a, 'z.txt'), read(a, 'z.txt.void-backup')], ['v1', 'v2'])
  await w.close()
})

test('the manifest is one void.11 can read: a file that is carried on looks like any other', async () => {
  const { w, b } = await halfway()
  b.say(ID, 'weiter auf B')
  await b.run('sync')
  await b.engine.close()
  const state = openState(b.dir)
  for (const part of state.thread(ID).entry.parts) assert.deepEqual(Object.keys(part).filter(key => !['role', 'name', 'size', 'blobs'].includes(key)), [])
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
