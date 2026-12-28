// Cloud Sync, the run itself: two and three PCs with a data folder each and one cloud between them, a folder and the
// WebDAV server of fixtures/cloud-sync. Every PC has a server of its own (fake-server.mjs); the engine, its notes, the
// sealed files and the way into the cloud are the real ones. Nothing here is a real cloud, key or chat.
import { root } from './lib/isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { copyTitle } from '../features/cloud-sync/lib/bring.mjs'
import { createEngine, openAccess } from '../features/cloud-sync/lib/engine.mjs'
import { createReport, describe, describeError, somethingWaits } from '../features/cloud-sync/lib/report.mjs'
import { cloudError } from '../features/cloud-sync/lib/remote.mjs'
import { createSecrets, ENTROPY, SecretsError } from '../features/cloud-sync/lib/secrets.mjs'
import { openState } from '../features/cloud-sync/lib/state.mjs'
import { createServer } from './fixtures/cloud-sync/fake-server.mjs'
import { startFakeWebdav } from './fixtures/cloud-sync/fake-webdav.mjs'

const PASSWORD = 'eine lange Passphrase'
const store = { name: 'test', protect: async plain => Buffer.from(plain).reverse(), unprotect: async sealed => Buffer.from(sealed).reverse() }
class PowerGone extends Error {}

let worlds = 0
/** A cloud and the PCs around it. `access` for each of them is the same way into it. */
function world({ access } = {}) {
  const base = path.join(root, `world-${++worlds}`)
  const cloud = path.join(base, 'cloud')
  fs.mkdirSync(cloud, { recursive: true })
  let time = 1_800_000_000_000
  const way = access ?? { kind: 'folder', folder: cloud }
  const pcs = []
  return {
    base, cloud, way, pcs, tick: ms => { time += ms },
    async pc(name, { project = 'project-1', connect = true, ...more } = {}) {
      const server = createServer({ root: base, name, ...more })
      server.addScratch()
      if (project) server.addProject(project, 'App')
      const dir = path.join(base, name, 'data')
      const open = () => createEngine({
        dir, bridge: server.bridge, host: () => server.host, secrets: createSecrets({ dir, platform: 'test', store }), language: 'de', now: () => (time += 1000), patience: { pause: 1 },
        at: step => { me.steps.push(step); if (me.stopAt?.(step)) { me.stopAt = null; throw new PowerGone(step) } }, onEvent: event => me.onEvent?.(event),
        openRemote: (access, signal) => {
          const remote = openAccess(access, signal)
          return Object.fromEntries(Object.entries(remote).map(([name, call]) => [name, name === 'close' ? call : async (...args) => {
            if (me.refuses?.(name, ...args)) throw cloudError('forbidden', 'not yours')
            const gone = me.offlineAt !== null && me.offlineAt-- <= 0
            // The first one still gets through, and only the answer to it does not.
            const answer = !gone || me.offlineAt === -1 ? await call(...args) : null
            if (!gone) return answer
            throw cloudError('offline', 'the connection is gone')
          }]))
        },
      })
      const me = Object.assign(server, {
        dir, steps: [], stopAt: null, offlineAt: null, engine: open(),
        /** The PC goes off and on again. */
        async restart() {
          await me.engine.close()
          me.on()
        },
        on() { me.engine = open() },
        join: password => me.engine.connect({ access: way, password: password ?? PASSWORD, deviceName: name }),
        /** A run that has to go through. */
        async run(kind, options) {
          const report = await me.engine[kind](options)
          assert.equal(report.end, 'done', `${name} ${kind}: ${report.error}`)
          assert.deepEqual(report.items.filter(({ reason }) => reason === 'unexpected'), [])
          return report
        },
      })
      if (connect) await me.join()
      pcs.push(me)
      return me
    },
    async close() { for (const me of pcs) await me.engine.close() },
  }
}
/** Everybody syncs until nothing moves any more. */
async function settleAll(...pcs) {
  for (let round = 0; round < 4; round++) for (const pc of pcs) await pc.run('sync')
}
/** Both show the same threads with the same words, and the cloud has nothing new for anyone. */
async function assertSame(...pcs) {
  await settleAll(...pcs)
  const [first, ...others] = pcs
  for (const other of others) assert.deepEqual(other.titles(), first.titles())
  const before = pcs.map(pc => files(pc))
  for (const pc of pcs) assert.deepEqual((await pc.run('sync')).items, [], pc.name)
  assert.deepEqual(pcs.map(pc => files(pc)), before, 'they must not go on sending each other versions')
}
const files = pc => pc.engine.status().device && fs.existsSync(path.join(pc.root, 'cloud', 'Void Code', 'devices')) ? fs.readdirSync(path.join(pc.root, 'cloud', 'Void Code', 'devices'), { recursive: true }).length : 0
const reasons = report => report.items.filter(({ what }) => what === 'skipped').map(({ reason }) => reason)
const what = report => report.items.map(({ what }) => what).sort()

/** One test in the folder and once more over WebDAV. */
function both(name, body) {
  test(name, async () => {
    const w = world()
    try {
      await body(w)
    } finally {
      await w.close()
    }
  })
  test(`${name} (WebDAV)`, async () => {
    const fake = await startFakeWebdav()
    const w = world({ access: { kind: 'webdav', address: fake.address, name: 'ada', password: 'app-password-1', localHttp: true } })
    try {
      await body(w)
    } finally {
      await w.close()
      await fake.close()
    }
  })
}

both('a thread goes from one PC to the other and back, with its session, files and attachments', async w => {
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Hallo')
  a.say('thread:1', 'mit Bild', { attachment: 'ein Bild' })
  a.say('thread:2', 'ohne Projekt', { project: null })
  fs.writeFileSync(path.join(a.threads.get('thread:2').worktree, 'notiz.txt'), 'wichtig')
  a.rename('thread:2', 'Über Äpfel')
  const saved = await a.run('save')
  assert.deepEqual(what(saved), ['saved', 'saved'])
  assert.ok(saved.bytes > 0)

  const got = await b.run('fetch')
  assert.deepEqual(what(got), ['fetched', 'fetched'])
  assert.deepEqual(b.titles(), a.titles())
  assert.equal(b.threads.get('thread:1').projectId, 'project-1')
  assert.equal(fs.readFileSync(b.sessionFile('thread:1'), 'utf8'), fs.readFileSync(a.sessionFile('thread:1'), 'utf8'))
  const own = b.threads.get('thread:2').worktree
  assert.equal(path.dirname(own), b.host.scratchRoot)
  assert.equal(path.basename(own), 'uber-apfel')
  assert.equal(fs.readFileSync(path.join(own, 'notiz.txt'), 'utf8'), 'wichtig')
  assert.equal(fs.readdirSync(b.host.attachments).length, 1)

  b.say('thread:1', 'weiter am Heim-PC')
  fs.writeFileSync(path.join(own, 'notiz.txt'), 'noch wichtiger')
  b.say('thread:2', 'auch hier')
  await b.run('save')
  assert.deepEqual(what(await a.run('fetch')), ['updated', 'updated'])
  assert.deepEqual(a.shown('thread:1'), ['Hallo', 'mit Bild', 'weiter am Heim-PC'])
  assert.equal(fs.readFileSync(path.join(a.threads.get('thread:2').worktree, 'notiz.txt'), 'utf8'), 'noch wichtiger')
  assert.equal(fs.readFileSync(a.sessionFile('thread:1'), 'utf8'), fs.readFileSync(b.sessionFile('thread:1'), 'utf8'))
  await assertSame(a, b)
})

both('both went on: the same PC keeps the thread everywhere, the other version is a copy with a name', async w => {
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  a.rename('thread:1', 'Plan')
  await assertSame(a, b)
  a.say('thread:1', 'vom Laptop')
  b.say('thread:1', 'vom Heim-PC')
  await a.run('sync')
  const report = await b.run('sync')
  await assertSame(a, b)
  const titles = a.titles()
  assert.equal(Object.keys(titles).length, 2)
  const copy = Object.keys(titles).find(title => title !== 'Plan')
  // When it was last changed there: two copies of one thread can be told apart.
  assert.match(copy, /^Plan \(vom (Laptop|Heim-PC), \d{1,2}\.\d{1,2}\., \d\d:\d\d\)$/)
  assert.deepEqual(new Set(Object.values(titles).map(words => words.join())), new Set(['Anfang,vom Laptop', 'Anfang,vom Heim-PC']))
  assert.equal(titles[copy].at(-1), copy.includes('Laptop') ? 'vom Laptop' : 'vom Heim-PC')
  assert.ok(report.items.some(({ what }) => what === 'copied'))
  assert.match(describe(report, 'de').lines.map(({ text }) => text).join('\n'), /„Plan“ wurde auf beiden PCs weitergeführt\. Die andere Fassung liegt als „Plan \(vom (Laptop|Heim-PC), [\d., :]+\)“ daneben\./)

  // Whoever goes on in the copy, or in the thread, does not make a second one.
  const copyId = a.live().find(({ title }) => title === copy).id
  a.say(copyId, 'mehr in der Kopie')
  b.say('thread:1', 'mehr im Thread')
  await assertSame(a, b)
  assert.equal(b.shown(copyId).at(-1), 'mehr in der Kopie')
  assert.equal(Object.keys(a.titles()).length, 2)
})

test('the title of a copy says from which PC and when, in the language of the user, and stays short', () => {
  const updatedAt = new Date(2026, 11, 7, 14, 5).toISOString()
  assert.equal(copyTitle({ title: 'Plan', by: { name: 'Laptop' }, updatedAt }, 'de'), 'Plan (vom Laptop, 7.12., 14:05)')
  assert.equal(copyTitle({ title: 'Plan', by: { name: 'Laptop' }, updatedAt }, 'en'), 'Plan (from Laptop, Dec 7, 2:05 PM)')
  assert.equal(copyTitle({ title: 'Plan', by: { name: 'Der alte Rechner im Arbeitszimmer' } }, 'de'), 'Plan (vom Der alte Rechner im Arb…)')
  assert.equal(copyTitle({ title: null, by: undefined, updatedAt: 'nonsense' }, 'en'), '(from ?)')
})

test('a run that is cut off by the end of Void Code stays open and goes on, one the user stops does not', async () => {
  const w = world()
  const a = await w.pc('Laptop')
  for (const n of [1, 2, 3]) a.say(`thread:${n}`, 'Hallo')
  const stopAt = how => { a.onEvent = event => { if (event.phase === 'save' && event.done === 1) { a.onEvent = null; void how() } } }
  stopAt(() => a.engine.close())
  assert.equal((await a.engine.save()).end, 'cancelled')
  await assert.rejects(() => a.engine.save(), { code: 'running' })
  a.on()
  assert.deepEqual(a.engine.unfinished(), { kind: 'save', threads: null })
  // What the user was told last is not covered up by an end nobody asked for.
  assert.equal(a.engine.status().report, null)
  stopAt(() => a.engine.cancel())
  assert.equal((await a.engine.save()).end, 'cancelled')
  assert.equal(a.engine.unfinished(), null)
  assert.equal(a.engine.status().report.end, 'cancelled')
  await a.run('save')
  await w.close()
})

test('the password a login of a Nextcloud gave is taken back there when nobody uses it any more', async () => {
  const w = world()
  const taken = []
  const dir = path.join(w.base, 'login', 'data')
  const access = password => ({ kind: 'webdav', address: 'https://cloud.example.test/files/', name: 'ada', password, login: 'https://cloud.example.test/' })
  const remote = openAccess(w.way)
  let answer = async () => true
  const engine = createEngine({
    dir, bridge: {}, host: async () => ({}), secrets: createSecrets({ dir, platform: 'test', store }), patience: { pause: 1 }, openRemote: () => ({ ...remote, close() {} }),
    takeBack: ({ signal, ...login }) => { taken.push(login); return answer() },
  })
  const join = how => engine.connect({ access: how, password: PASSWORD, deviceName: 'Laptop' })
  await join(access('first'))
  await join(access('first'))
  assert.deepEqual(taken, [])
  await join(access('second'))
  assert.deepEqual(taken, [{ address: 'https://cloud.example.test/', name: 'ada', password: 'first', localHttp: false }])
  assert.deepEqual(await engine.disconnect(), { passwordRemoved: true })
  assert.equal(taken.at(-1).password, 'second')
  assert.equal(engine.status().connected, false)
  // Without a connection it is forgotten here all the same.
  await join(access('third'))
  answer = async () => { throw cloudError('offline', 'no connection') }
  assert.deepEqual(await engine.disconnect(), { passwordRemoved: false })
  await join(w.way)
  assert.deepEqual(await engine.disconnect(), { passwordRemoved: null })
  await engine.close()
})

test('both sort out the same conflict at the same moment: one winner, and one copy with a clock of its own', async () => {
  // Whichever PC has the lower id wins, so once with each of them as the first.
  for (const [one, two] of [['Laptop', 'Heim-PC'], ['Heim-PC', 'Laptop']]) {
    const w = world()
    const a = await w.pc(one), b = await w.pc(two)
    a.say('thread:1', 'Anfang')
    await assertSame(a, b)
    a.say('thread:1', `von ${one}`)
    b.say('thread:1', `von ${two}`)
    await a.run('save')
    await b.run('save')
    // Neither has seen what the other makes of it.
    await a.run('fetch')
    await b.run('fetch')
    assert.deepEqual(a.titles(), b.titles())
    assert.equal(a.live().length, 2)
    const [id] = a.live().map(thread => thread.id).filter(thread => thread !== 'thread:1')
    const clocks = []
    for (const pc of [a, b]) {
      const state = openState(pc.dir)
      const { clock, info } = state.thread(id)
      state.close()
      assert.deepEqual(clock, { [info.copyOf.slice(0, 32)]: 1 })
      clocks.push(clock)
    }
    assert.deepEqual(clocks[0], clocks[1])
    // What one says in the copy is new for the other.
    a.say(id, 'weiter in der Kopie')
    await assertSame(a, b)
    assert.equal(b.shown(id).at(-1), 'weiter in der Kopie')
    assert.equal(b.live().length, 2)
    await w.close()
  }
})

test('a side chat the other PC knows nothing of goes to it', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  a.say('thread:1', 'weiter')
  await a.run('save')
  // The server finds one while it writes, and says so.
  const { applyPackage } = b.bridge
  b.bridge.applyPackage = options => {
    b.bridge.applyPackage = applyPackage
    let found
    return applyPackage({
      ...options,
      onStep: async (step, result) => {
        if (step === 'written') {
          b.sideChat('thread:1', 'side:1', 'nebenbei')
          found = { ...result, onlyHere: ['side:1'], same: false, revision: await b.bridge.revision('thread:1') }
        }
        return options.onStep(step, found)
      },
    }).then(() => found)
  }
  await b.run('sync')
  await a.run('sync')
  assert.deepEqual(a.shown('side:1'), ['nebenbei'])
  await assertSame(a, b)
  await w.close()
})

test('three PCs that all went on end with the same thread and the same two copies', async () => {
  const w = world()
  const [a, b, c] = [await w.pc('eins'), await w.pc('zwei'), await w.pc('drei')]
  a.say('thread:1', 'Anfang')
  await assertSame(a, b, c)
  for (const pc of [a, b, c]) pc.say('thread:1', `von ${pc.name}`)
  await a.run('save')
  await b.run('sync')
  await c.run('sync')
  await assertSame(a, b, c)
  assert.deepEqual(Object.values(a.titles()).map(words => words.at(-1)).sort(), ['von drei', 'von eins', 'von zwei'])
  await w.close()
})

test('forks and side chats of the version that becomes a copy go on without a missing word', async () => {
  for (const names of [['eins', 'zwei'], ['zwei', 'eins'], ['drei', 'vier']]) {
    const w = world()
    const [a, b] = [await w.pc(names[0]), await w.pc(names[1])]
    a.say('thread:1', 'Anfang')
    await assertSame(a, b)
    for (const pc of [a, b]) {
      pc.say('thread:1', `zwei ${pc.name}`)
      pc.fork('thread:1', 2, `thread:fork-${pc.name}`, `Abzweigung ${pc.name}`)
      pc.sideChat('thread:1', `thread:side-${pc.name}`, `nebenbei ${pc.name}`)
    }
    await assertSame(a, b)
    for (const pc of [a, b]) for (const own of names) assert.deepEqual(pc.shown(`thread:fork-${own}`), ['Anfang', `zwei ${own}`, `Abzweigung ${own}`])
    const words = pc => pc.live().flatMap(thread => thread.runs.map(({ text }) => text))
    for (const pc of [a, b]) for (const own of names) assert.ok(words(pc).includes(`nebenbei ${own}`), `${pc.name} has the side chat of ${own}`)
    await w.close()
  }
})

test('a thread that was deleted here does not come back by itself, and comes when it is chosen', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'bleibt')
  a.say('thread:2', 'geht')
  await assertSame(a, b)
  b.remove('thread:2')
  a.say('thread:2', 'geht weiter')
  await a.run('sync')
  assert.deepEqual((await b.run('sync')).items, [])
  await b.restart()
  await b.run('sync')
  assert.ok(b.threads.get('thread:2').deleted)
  // Nor does it go from the other PC.
  await a.run('sync')
  assert.ok(!a.threads.get('thread:2').deleted)
  const { threads } = await b.engine.preview('fetch')
  assert.equal(threads.find(({ id }) => id === 'thread:2').state, 'deleted_here')

  assert.deepEqual(what(await b.run('fetch', { threads: ['thread:2'] })), ['fetched'])
  assert.deepEqual(b.shown('thread:2'), ['geht', 'geht weiter'])
  await assertSame(a, b)
  await w.close()
})

test('a side chat that one PC deleted is no version of its own, and stays where it is', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  a.sideChat('thread:1', 'thread:side', 'nebenbei')
  await assertSame(a, b)
  a.remove('thread:side')
  await assertSame(a, b)
  assert.ok(!b.threads.get('thread:side').deleted)
  b.say('thread:1', 'weiter')
  await assertSame(a, b)
  assert.deepEqual(a.shown('thread:1'), ['Anfang', 'weiter'])
  assert.ok(a.threads.get('thread:side').deleted)
  await w.close()
})

test('title and pin: the later change counts, on both PCs, and no copy comes of it', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  a.rename('thread:1', 'früher')
  await a.run('save')
  w.tick(60_000)
  b.rename('thread:1', 'später')
  a.pin('thread:1', '2027-01-01T00:00:00.000Z')
  a.say('thread:1', 'mehr')
  await a.run('sync')
  await assertSame(a, b)
  assert.deepEqual(Object.keys(a.titles()), ['später'])
  for (const pc of [a, b]) assert.equal(pc.threads.get('thread:1').pinnedAt, '2027-01-01T00:00:00.000Z')
  b.pin('thread:1', null)
  await assertSame(a, b)
  assert.equal(a.threads.get('thread:1').pinnedAt, null)
  await w.close()
})

test('threads at work, open ones and those from an older T3 Code are left out with a reason, and follow', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  for (const [id, busy] of [['thread:1', null], ['thread:2', 'run'], ['thread:3', 'question'], ['thread:4', 'not_loaded']]) {
    a.say(id, 'Anfang')
    a.threads.get(id).busy = busy
  }
  const report = await a.run('save')
  assert.deepEqual(reasons(report).sort(), ['busy', 'busy', 'not_loaded'])
  const text = describe(report, 'de')
  assert.equal(text.headline, '1 Thread gesichert.')
  assert.deepEqual(text.lines.map(({ text }) => text), [
    '„thread:2“ arbeitet noch und folgt danach.', '„thread:3“ wartet auf deine Antwort und folgt danach.', '„thread:4“ stammt aus einer älteren Version. Öffne den Thread einmal, dann kommt er mit.',
  ])
  for (const thread of a.threads.values()) thread.busy = null
  await assertSame(a, b)

  a.say('thread:1', 'weiter')
  await a.run('save')
  b.viewed.add('thread:1')
  const open = await b.run('fetch')
  assert.deepEqual(reasons(open), ['viewed'])
  assert.match(describe(open, 'de').headline, /„thread:1“ ist gerade offen/)
  assert.equal((await b.engine.preview('fetch')).threads.find(({ id }) => id === 'thread:1').waits, 'viewed')
  b.viewed.clear()
  assert.deepEqual(what(await b.run('fetch')), ['updated'])
  assert.deepEqual(b.shown('thread:1'), ['Anfang', 'weiter'])
  await w.close()
})

/** What happens in the test with cuts, once with each step as the last one before the power goes. */
async function story(stopAt, cutAt, endAt) {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  a.say('thread:3', 'ohne Projekt', { project: null })
  const note = (pc, id, text) => fs.writeFileSync(path.join(pc.threads.get(id).worktree, 'notiz.txt'), text)
  note(a, 'thread:3', 'eins')
  await settleAll(a, b)
  a.say('thread:1', 'vom Laptop')
  a.sideChat('thread:1', 'thread:side-a', 'nebenbei Laptop')
  a.say('thread:2', 'neu', { attachment: 'Bild' })
  b.say('thread:1', 'vom Heim-PC')
  b.fork('thread:1', 2, 'thread:fork', 'Abzweigung')
  b.sideChat('thread:1', 'thread:side-b', 'nebenbei Heim-PC')
  b.say('thread:3', 'mehr')
  note(b, 'thread:3', 'zwei')
  a.say('thread:4', 'auch ohne Projekt', { project: null })
  note(a, 'thread:4', 'drei')
  a.steps.length = b.steps.length = 0
  let stopped = null
  const runs = [[a, 'save'], [b, 'sync'], [a, 'sync'], [b, 'sync']]
  for (const [index, [pc, kind]] of runs.entries()) {
    let seen = 0
    if (stopAt?.run === index) pc.stopAt = () => seen++ === stopAt.step
    if (cutAt?.run === index) Object.assign(pc, { cutAt: { where: cutAt.where, count: cutAt.count }, stopAt: step => step === 'apply:failed' })
    if (endAt?.run === index && endAt.how === 'offline') pc.offlineAt = endAt.count
    if (endAt?.run === index && endAt.how === 'cancel') pc.stopAt = () => { if (seen++ === endAt.count) void pc.engine.cancel() }
    try {
      const report = await pc.engine[kind]()
      if (endAt?.run === index && report.end !== 'done') {
        stopped = report.end
        assert.deepEqual([report.end, report.error], endAt.how === 'cancel' ? ['cancelled', null] : ['failed', 'offline'])
        assert.deepEqual(pc.engine.unfinished()?.kind ?? null, endAt.how === 'cancel' ? null : kind)
        pc.offlineAt = null
        if (endAt.count % 2) await pc.run(kind)
      } else if (report.end !== 'done') assert.fail(`${report.error}`)
      assert.ok(!report.items.some(({ reason }) => reason === 'unexpected'), 'something unexpected without a cut')
    } catch (error) {
      if (!(error instanceof PowerGone)) throw error
      stopped = error.message
      assert.deepEqual(pc.engine.status().unfinished?.kind, kind)
      pc.stopAt = null
      await pc.restart()
      // Goes on by itself, or not at all before the other PC does.
      if ((stopAt?.step ?? cutAt.count) % 2) await pc.run(pc.engine.unfinished().kind)
    }
    pc.stopAt = pc.cutAt = pc.offlineAt = null
  }
  const counts = runs.map(([pc]) => pc.steps.length)
  await assertSame(a, b)
  for (const pc of [a, b]) {
    const titles = Object.values(pc.titles()).map(words => words.join('/'))
    const label = `${pc.name} ${JSON.stringify(stopAt ?? cutAt ?? endAt)} ${stopped}`
    assert.equal(titles.filter(words => words === 'Anfang/vom Laptop').length, 1, label)
    assert.equal(titles.filter(words => words === 'Anfang/vom Heim-PC').length, 1, label)
    assert.equal(titles.filter(words => words === 'Anfang/vom Heim-PC/Abzweigung').length, 1, label)
    assert.equal(titles.filter(words => words === 'ohne Projekt/mehr').length, 1, label)
    assert.equal(titles.filter(words => words === 'neu').length, 1, label)
    assert.equal(titles.length, 6, label)
    for (const [id, text] of [['thread:3', 'zwei'], ['thread:4', 'drei']]) {
      const file = path.join(pc.threads.get(id).worktree, 'notiz.txt')
      assert.equal(fs.existsSync(file) && fs.readFileSync(file, 'utf8'), text, `the file of ${id} ${label}`)
      assert.ok(fs.readFileSync(pc.sessionFile(id), 'utf8').includes(pc.shown(id).at(-1)), `the session of ${id} ${label}`)
    }
    const words = pc.live().flatMap(thread => thread.runs.map(({ text }) => text))
    for (const text of ['nebenbei Laptop', 'nebenbei Heim-PC']) assert.equal(words.filter(word => word === text).length, 1, `${text} ${label}`)
    const scratch = fs.readdirSync(pc.host.scratchRoot)
    assert.equal(scratch.length, 2, `one folder for each thread without a project: ${label}`)
    assert.equal(fs.existsSync(path.join(pc.dir, 'staging')), false)
  }
  await w.close()
  return { stopped, counts }
}

/** Every third place is enough each time; VOID_CLOUD_SYNC_EVERY=1 takes them all, for some minutes. */
const EVERY = Number(process.env.VOID_CLOUD_SYNC_EVERY ?? 3)

test('the power goes at any step of any run: the next one is right, nothing is lost and nothing twice', { timeout: 600_000 }, async t => {
  await story()
  for (const run of [0, 1, 2, 3]) {
    await t.test(`run ${run + 1}`, async () => {
      let step = 0
      while ((await story({ run, step })).stopped !== null) step += EVERY
      assert.ok(step > 5, `only ${step} steps`)
    })
  }
})

test('the user stops at any step, or the connection goes at any call: the next run is right as well', { timeout: 600_000 }, async t => {
  for (const how of ['cancel', 'offline']) for (const run of [0, 1, 2, 3]) {
    await t.test(`${how} in run ${run + 1}`, async () => {
      let count = 0
      while ((await story(null, null, { run, how, count })).stopped !== null) count += EVERY + 2 * (EVERY > 1)
      assert.ok(count > 0)
    })
  }
})

test('the power goes between the database and the notes: what came in counts as come in', async () => {
  let cuts = 0
  for (const run of [1, 2, 3]) for (const where of ['before', 'after']) {
    for (let count = 0; (await story(null, { run, where, count })).stopped !== null; count++) cuts++
  }
  assert.ok(cuts >= 8, `only ${cuts} cuts`)
})

both('the connection breaks while saving: the cloud shows the old state, and the next run brings the rest', async w => {
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  a.say('thread:1', 'weiter')
  a.onEvent = ({ phase, type }) => { if (type === 'progress' && phase === 'save') void a.engine.cancel() }
  const report = await a.engine.save()
  assert.equal(report.end, 'cancelled')
  a.onEvent = null
  assert.deepEqual((await b.run('fetch')).items, [])
  assert.deepEqual(b.shown('thread:1'), ['Anfang'])
  await a.run('save')
  await b.run('fetch')
  assert.deepEqual(b.shown('thread:1'), ['Anfang', 'weiter'])
})

test('a cloud that is not there, and one that is full, end the run with their reason, and it stays open', async () => {
  const w = world()
  const a = await w.pc('Laptop')
  a.say('thread:1', 'Anfang')
  fs.renameSync(w.cloud, `${w.cloud}-away`)
  const report = await a.engine.save()
  assert.deepEqual([report.end, report.error], ['failed', 'offline'])
  assert.equal(describe(report, 'de').headline, 'Die Cloud ist gerade nicht erreichbar. Prüfe die Verbindung und versuche es noch einmal.')
  assert.deepEqual(a.engine.unfinished(), { kind: 'save', threads: null, failed: 'offline' })
  fs.renameSync(`${w.cloud}-away`, w.cloud)
  await a.run('save')
  assert.equal(a.engine.unfinished(), null)
  await w.close()

  const fake = await startFakeWebdav()
  const v = world({ access: { kind: 'webdav', address: fake.address, name: 'ada', password: 'app-password-1', localHttp: true } })
  const b = await v.pc('Heim-PC')
  b.say('thread:1', 'Anfang')
  fake.inject('PUT', { status: 507 }, { times: 99 })
  assert.equal((await b.engine.save()).error, 'full')
  await v.close()
  await fake.close()
})

test('a folder that catches up slowly: the manifest is there, its contents are not', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  a.say('thread:1', 'weiter')
  a.say('thread:2', 'neu')
  const blobs = path.join(w.cloud, 'Void Code', 'blobs')
  const list = () => fs.readdirSync(blobs, { recursive: true }).filter(name => name.endsWith('.vcb'))
  const before = new Set(list())
  await a.run('save')
  const late = list().filter(name => !before.has(name))
  const contents = late.map(name => fs.readFileSync(path.join(blobs, name)))
  // One is missing, one is cut off, one is only reserved space.
  for (const [i, name] of late.entries()) {
    const file = path.join(blobs, name)
    if (i % 3 === 0) fs.rmSync(file)
    else fs.writeFileSync(file, i % 3 === 1 ? contents[i].subarray(0, contents[i].length - 3) : Buffer.alloc(contents[i].length))
  }
  const report = await b.run('fetch')
  assert.deepEqual(reasons(report), ['waiting', 'waiting'])
  assert.match(describe(report, 'de').headline, /in der Cloud noch nicht ganz angekommen/)
  assert.deepEqual(b.titles(), { 'thread:1': ['Anfang'] })
  late.forEach((name, i) => fs.writeFileSync(path.join(blobs, name), contents[i]))
  await b.run('fetch')
  assert.deepEqual(b.titles(), a.titles())

  // The newest manifest itself is cut off: the one before counts so long.
  a.say('thread:1', 'noch mehr')
  await a.run('save')
  const devices = path.join(w.cloud, 'Void Code', 'devices', a.engine.status().device.id)
  const newest = path.join(devices, fs.readdirSync(devices).sort().at(-1))
  const whole = fs.readFileSync(newest)
  fs.writeFileSync(newest, whole.subarray(0, 100))
  const waiting = await b.run('fetch')
  assert.deepEqual(waiting.warnings, [{ code: 'device_waiting', device: 'Laptop' }])
  fs.writeFileSync(newest, whole)
  await b.run('fetch')
  assert.deepEqual(b.shown('thread:1'), ['Anfang', 'weiter', 'noch mehr'])
  await w.close()
})

test('contents that disappear from the cloud go up again, also when nothing on the PC that has them is new', async () => {
  const w = world()
  try {
    const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
    a.say('thread:1', 'Hallo')
    await a.run('sync')
    // Somebody tidies up in the cloud, or another PC started anew there a moment too early.
    const blobs = path.join(w.cloud, 'Void Code', 'blobs')
    fs.rmSync(blobs, { recursive: true })
    assert.deepEqual(reasons(await b.run('sync')), ['waiting'])
    assert.deepEqual(what(await a.run('sync')), ['saved'])
    assert.deepEqual(what(await b.run('sync')), ['fetched'])
    assert.deepEqual(b.shown('thread:1'), a.shown('thread:1'))
    // Whoever has it can do it, not only the PC it comes from. What that one lists stays incomplete, and does no harm.
    for (const pc of [b, a]) {
      fs.rmSync(blobs, { recursive: true })
      await pc.run('save')
      const c = await w.pc(`Büro nach ${pc.name}`)
      assert.deepEqual(reasons(await c.run('fetch')), [])
      assert.deepEqual(c.shown('thread:1'), a.shown('thread:1'))
    }
    await assertSame(...w.pcs)
  } finally {
    await w.close()
  }
})

test('a damaged content stays out, and a cloud that shows an older state is not believed', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  const devices = path.join(w.cloud, 'Void Code', 'devices', a.engine.status().device.id)
  a.say('thread:1', 'weiter')
  const blobs = path.join(w.cloud, 'Void Code', 'blobs')
  const before = new Set(fs.readdirSync(blobs, { recursive: true }))
  await a.run('save')
  const added = fs.readdirSync(blobs, { recursive: true }).filter(name => name.endsWith('.vcb') && !before.has(name)).map(name => path.join(blobs, name))
  const contents = added.map(file => fs.readFileSync(file))
  added.forEach((file, i) => {
    const changed = Buffer.from(contents[i])
    changed[90] ^= 1
    fs.writeFileSync(file, changed)
  })
  assert.deepEqual(reasons(await b.run('fetch')), ['damaged'])
  assert.deepEqual(b.shown('thread:1'), ['Anfang'])
  added.forEach((file, i) => fs.writeFileSync(file, contents[i]))
  await b.run('fetch')

  for (const name of fs.readdirSync(devices).sort().slice(1)) fs.rmSync(path.join(devices, name))
  const report = await b.run('fetch')
  assert.deepEqual(report.warnings, [{ code: 'device_rolled_back', device: 'Laptop' }])
  assert.deepEqual(b.shown('thread:1'), ['Anfang', 'weiter'])
  // The PC itself puts it right the next time it saves, under a number nobody has seen.
  await a.run('save')
  assert.deepEqual((await b.run('fetch')).warnings, [])
  await w.close()
})

test('whatever somebody does to the files in the cloud: nothing false comes in, nothing here goes, and nobody hears a secret', { timeout: 300_000 }, async () => {
  let seed = 5
  const below = limit => (seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9 >>> 0) % limit
  for (let round = 0; round < Number(process.env.VOID_CLOUD_SYNC_ATTACKS ?? 25); round++) {
    const w = world()
    const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
    a.say('thread:1', 'Anfang')
    a.say('thread:2', 'ohne Projekt', { project: null, attachment: 'Bild' })
    await settleAll(a, b)
    const cloud = path.join(w.cloud, 'Void Code'), good = `${cloud}-good`, old = `${cloud}-old`
    fs.cpSync(cloud, old, { recursive: true })
    a.say('thread:1', 'weiter')
    a.say('thread:3', 'neu')
    b.say('thread:2', 'vom Heim-PC')
    await a.run('save')
    fs.cpSync(cloud, good, { recursive: true })

    const list = fs.readdirSync(cloud, { recursive: true }).filter(name => fs.statSync(path.join(cloud, name)).isFile())
    const pick = () => list[below(list.length)]
    const done = []
    for (let i = 0; i <= below(6); i++) {
      const name = pick(), file = path.join(cloud, name), other = path.join(cloud, pick())
      const isFile = at => fs.existsSync(at) && fs.statSync(at).isFile()
      const bytes = isFile(file) ? fs.readFileSync(file) : Buffer.alloc(100)
      if (!isFile(file)) fs.rmSync(file, { recursive: true, force: true })
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const ways = {
        flip: () => { if (bytes.length) bytes[below(bytes.length)] ^= 1 << below(8); fs.writeFileSync(file, bytes) },
        cut: () => fs.writeFileSync(file, bytes.subarray(0, below(bytes.length))),
        longer: () => fs.writeFileSync(file, Buffer.concat([bytes, bytes])),
        empty: () => fs.writeFileSync(file, Buffer.alloc(bytes.length)),
        other: () => { if (isFile(other)) fs.copyFileSync(other, file) },
        old: () => { if (fs.existsSync(path.join(old, name))) fs.copyFileSync(path.join(old, name), file); else fs.rmSync(file, { force: true }) },
        gone: () => fs.rmSync(file, { force: true }),
        folder: () => { fs.rmSync(file, { recursive: true, force: true }); fs.mkdirSync(file) },
        newest: () => { const at = path.join(cloud, 'devices', '0'.repeat(32)); fs.mkdirSync(at, { recursive: true }); fs.writeFileSync(path.join(at, '9999999999.vcm'), bytes) },
        all: () => { fs.rmSync(cloud, { recursive: true }); fs.cpSync(old, cloud, { recursive: true }) },
      }
      const way = Object.keys(ways)[below(Object.keys(ways).length)]
      ways[way]()
      done.push(`${way} ${name}`)
    }
    const label = `round ${round}: ${done.join(', ')}`
    const before = b.titles()
    const reports = [await b.engine.fetch(), await b.engine.sync(), await b.engine.preview('fetch').then(({ report }) => report)]
    const now = b.titles()
    for (const [title, words] of Object.entries(before)) assert.deepEqual(now[title].slice(0, words.length), words, label)
    for (const words of Object.values(now)) assert.ok(['Anfang', 'Anfang/weiter', 'neu', 'ohne Projekt/vom Heim-PC'].includes(words.join('/')), `${label}: ${words}`)
    const { dataKey } = JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(path.join(b.dir, 'secrets.json'), 'utf8')).blob, 'base64').reverse().toString()).vault
    for (const report of reports) {
      assert.notEqual(report.error, 'unexpected', label)
      assert.deepEqual(report.items.filter(({ reason }) => reason === 'unexpected'), [], label)
      for (const text of [JSON.stringify(report), JSON.stringify(describe(report, 'de'))]) for (const secret of [PASSWORD, dataKey, 'void-cloud', JSON.stringify(w.base).slice(1, -1)]) assert.ok(!text.includes(secret), label)
    }
    // With the right files everything is there again.
    fs.rmSync(cloud, { recursive: true })
    fs.cpSync(good, cloud, { recursive: true })
    await assertSame(a, b)
    assert.deepEqual(Object.values(a.titles()).map(words => words.join('/')).sort(), ['Anfang/weiter', 'neu', 'ohne Projekt/vom Heim-PC'], label)
    await w.close()
  }
})

test('a second PC with the wrong password gets nothing, and asks a server only once with a wrong login', async () => {
  const w = world()
  const a = await w.pc('Laptop')
  a.say('thread:1', 'geheim')
  await a.run('save')
  const b = await w.pc('Heim-PC', { connect: false })
  await assert.rejects(b.join('ganz falsches Passwort'), { code: 'wrong_password' })
  assert.equal(b.engine.status().connected, false)
  assert.equal((await b.engine.fetch()).error, 'not_connected')
  await b.join()
  await b.run('fetch')
  assert.deepEqual(b.shown('thread:1'), ['geheim'])
  await w.close()

  const fake = await startFakeWebdav()
  const v = world({ access: { kind: 'webdav', address: fake.address, name: 'ada', password: 'falsch', localHttp: true } })
  const c = await v.pc('drei', { connect: false })
  const calls = fake.calls.length
  await assert.rejects(c.join(), { code: 'denied' })
  assert.equal(fake.calls.length - calls, 1)
  await v.close()
  await fake.close()
})

test('nothing secret and no title lies on the PC or in the cloud in the clear', async () => {
  const w = world()
  const a = await w.pc('Laptop')
  a.say('thread:1', 'mein Geheimnis')
  a.rename('thread:1', 'Geheimer Titel')
  const report = await a.run('save')
  const { dataKey } = JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(path.join(a.dir, 'secrets.json'), 'utf8')).blob, 'base64').reverse().toString()).vault
  const told = JSON.stringify([report, a.engine.status(), describe(report, 'de')])
  for (const secret of [PASSWORD, dataKey, w.cloud.replaceAll('\\', '\\\\')]) assert.ok(!told.includes(secret))
  for (const name of fs.readdirSync(a.dir)) {
    if (!name.startsWith('state.sqlite')) continue
    const bytes = fs.readFileSync(path.join(a.dir, name))
    for (const secret of [PASSWORD, dataKey]) assert.ok(!bytes.includes(secret), name)
  }
  for (const name of fs.readdirSync(path.join(w.cloud, 'Void Code'), { recursive: true })) {
    const file = path.join(w.cloud, 'Void Code', name)
    if (!fs.statSync(file).isFile()) continue
    for (const word of ['Geheim', 'Laptop', 'App', PASSWORD]) assert.ok(!fs.readFileSync(file).includes(word) && !name.includes(word), `${name}: ${word}`)
  }
  await w.close()
})

test('a PC that comes back after a long time, or with a database from a backup, loses and doubles nothing', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'eins')
  a.say('thread:2', 'eins')
  await assertSame(a, b)
  const old = b.snapshot()
  for (let i = 0; i < 12; i++) {
    a.say('thread:1', `Runde ${i}`)
    await a.run('sync')
  }
  await b.engine.disconnect()
  assert.equal((await b.engine.sync()).error, 'not_connected')
  await b.join()
  b.say('thread:2', 'unterwegs')
  await assertSame(a, b)
  assert.equal(b.shown('thread:1').length, 13)
  assert.deepEqual(a.shown('thread:2'), ['eins', 'unterwegs'])

  // The database is set back, the notes are not. A save must not send the old state as a new one.
  b.restore(old)
  assert.deepEqual(reasons(await b.run('save')), ['set_back', 'set_back'])
  await assertSame(a, b)
  assert.equal(b.shown('thread:1').length, 13)
  assert.deepEqual(b.shown('thread:2'), ['eins', 'unterwegs'])
  assert.equal(Object.keys(b.titles()).length, 2)

  // And with a message in the old one: that is a version of its own.
  b.restore(old)
  b.say('thread:1', 'im alten Stand')
  await assertSame(a, b)
  const all = Object.values(a.titles()).map(words => words.at(-1)).sort()
  assert.deepEqual(all, ['Runde 11', 'im alten Stand', 'unterwegs'])
  await w.close()
})

test('a database from a backup in which only a side chat is older, or a message that was taken back is there again, is no new version', async () => {
  for (const [what, change] of Object.entries({
    'a message in the side chat': pc => pc.say('thread:side', 'zwei'),
    'back by one message': pc => pc.goBack('thread:1', 1),
  })) {
    const w = world()
    const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
    a.say('thread:1', 'Anfang')
    a.say('thread:1', 'mehr')
    a.sideChat('thread:1', 'thread:side', 'eins')
    await assertSame(a, b)
    const old = b.snapshot()
    change(a)
    await assertSame(a, b)
    const seen = pc => [pc.titles(), pc.shown('thread:side')]
    const now = seen(a)
    b.restore(old)
    await b.run('sync')
    await assertSame(a, b)
    assert.deepEqual([seen(a), seen(b)], [now, now], what)
    await w.close()
  }
})

test('a database from a backup on the only PC: what it had saved itself comes back', async () => {
  const w = world()
  const a = await w.pc('Laptop')
  a.say('thread:1', 'eins')
  await a.run('sync')
  const old = a.snapshot()
  a.say('thread:1', 'zwei')
  a.say('thread:2', 'erst danach', { project: null })
  a.say('thread:3', 'weg')
  await a.run('sync')
  a.remove('thread:3')
  await a.run('sync')
  a.restore(old)
  assert.deepEqual((await a.engine.preview('fetch')).threads.map(({ id }) => id).sort(), ['thread:1', 'thread:2'])
  await a.run('sync')
  assert.deepEqual(a.titles(), { 'thread:1': ['eins', 'zwei'], 'thread:2': ['erst danach'] })
  assert.deepEqual((await a.run('sync')).items, [])
  a.say('thread:1', 'drei')
  await a.run('sync')
  const b = await w.pc('Heim-PC')
  await assertSame(a, b)
  assert.deepEqual(b.shown('thread:1'), ['eins', 'zwei', 'drei'])
  await w.close()
})

test('the notes of this PC are gone or belong to a copied disk: a new PC for the others, and nothing lost', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'eins')
  await assertSame(a, b)
  const id = a.engine.status().device.id
  await a.engine.close()
  fs.writeFileSync(path.join(a.dir, 'state.sqlite'), 'kaputt')
  a.on()
  a.say('thread:1', 'danach')
  const report = await a.run('sync')
  assert.ok(report.warnings.some(({ code }) => code === 'state_replaced'))
  assert.notEqual(a.engine.status().device.id, id)
  assert.equal(a.engine.status().device.name, 'Laptop')
  await settleAll(a, b)
  assert.ok(Object.values(b.titles()).some(words => words.join() === 'eins,danach'))

  // The disk of b is copied, and both go on under the same id.
  const twin = await w.pc('Zwilling', { connect: false })
  await b.engine.close()
  await twin.engine.close()
  fs.cpSync(b.dir, twin.dir, { recursive: true })
  twin.restore(b.snapshot())
  b.on()
  twin.on()
  b.say('thread:1', 'von b')
  twin.say('thread:1', 'vom Zwilling')
  await b.run('save')
  const met = await twin.run('sync')
  assert.ok(met.warnings.some(({ code }) => code === 'device_reused'))
  assert.notEqual(twin.engine.status().device.id, b.engine.status().device.id)
  await assertSame(a, b, twin)
  const last = Object.values(a.titles()).map(words => words.at(-1))
  assert.ok(last.includes('von b') && last.includes('vom Zwilling'))
  await w.close()
})

test('the power goes while another cloud is connected: nothing of the old one counts in the new one', async () => {
  for (const where of ['connect:forgotten', 'connect:stored']) {
    const w = world(), v = world()
    const a = await w.pc('Laptop'), b = await v.pc('Heim-PC')
    a.say('thread:1', 'eins')
    await a.run('save')
    a.stopAt = step => step === where
    await assert.rejects(a.engine.connect({ access: v.way, password: PASSWORD, deviceName: 'Laptop' }), PowerGone)
    await a.restart()
    // Afterwards it is in the old cloud still, or in the new one already. Both is whole.
    await a.run('sync')
    if (where === 'connect:forgotten') await a.engine.connect({ access: v.way, password: PASSWORD, deviceName: 'Laptop' })
    await a.run('sync')
    assert.equal(a.engine.status().device.name, 'Laptop')
    await assertSame(a, b)
    assert.deepEqual(b.titles(), { 'thread:1': ['eins'] })
    await w.close()
    await v.close()
  }
})

test('starting anew after a forgotten password makes no copy of a thread only one PC went on with', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  for (const id of ['thread:1', 'thread:2', 'thread:3', 'thread:4', 'thread:5']) a.say(id, 'Anfang')
  await assertSame(a, b)
  a.say('thread:1', 'vorher am Laptop')
  b.say('thread:2', 'vorher am Heim-PC')
  await a.engine.connect({ access: w.way, password: 'eine neue Passphrase', deviceName: 'Laptop', replaceVault: true })
  await a.run('save')
  a.say('thread:3', 'nachher am Laptop')
  await b.join('eine neue Passphrase')
  b.say('thread:4', 'nachher am Heim-PC')
  await a.run('sync')
  const report = await b.run('sync')
  assert.deepEqual(what(report).filter(one => one === 'copied'), [])
  await assertSame(a, b)
  assert.deepEqual(Object.values(a.titles()).map(words => words.join()).sort(), ['Anfang', 'Anfang,nachher am Heim-PC', 'Anfang,nachher am Laptop', 'Anfang,vorher am Heim-PC', 'Anfang,vorher am Laptop'])

  // Where both went on, both versions stay, as always.
  a.say('thread:5', 'am Laptop')
  b.say('thread:5', 'am Heim-PC')
  await a.engine.connect({ access: w.way, password: 'noch eine Passphrase', deviceName: 'Laptop', replaceVault: true })
  await a.run('save')
  await b.join('noch eine Passphrase')
  await assertSame(a, b)
  const all = Object.values(a.titles()).map(words => words.join())
  assert.equal(all.length, 6)
  assert.ok(all.includes('Anfang,am Laptop') && all.includes('Anfang,am Heim-PC'))
  await w.close()
})

both('starting anew leaves nothing of the old vault behind, and no PC is told about a damaged one', async w => {
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  for (const id of ['thread:1', 'thread:2']) a.say(id, 'Anfang', { attachment: id })
  await assertSame(a, b)
  const all = async () => {
    const remote = openAccess(w.way)
    const list = (await Promise.all(['devices', 'blobs'].map(place => remote.list(place)))).flat().map(({ path: place }) => place)
    remote.close()
    return list
  }
  const old = await all()
  assert.ok(old.length > 3)
  await a.engine.connect({ access: w.way, password: 'eine neue Passphrase', deviceName: 'Laptop', replaceVault: true })
  // The other PC comes before anything has been saved and cleared away.
  await b.join('eine neue Passphrase')
  for (const pc of [a, b]) {
    const { report } = await pc.engine.preview('fetch')
    assert.deepEqual(report.warnings, [], pc.name)
    assert.equal(somethingWaits(report), false)
  }
  // The power goes when it is all gone, and before that is written down.
  a.stopAt = step => step === 'old:removed'
  await assert.rejects(a.engine.save(), PowerGone)
  await a.restart()
  assert.deepEqual((await a.run('save')).warnings, [])
  assert.deepEqual((await b.run('sync')).warnings, [])
  await assertSame(a, b)
  const now = await all()
  assert.deepEqual(old.filter(place => now.includes(place)), [])
  for (const words of Object.values(b.titles())) assert.deepEqual(words, ['Anfang'])
})

test('the power goes while a cloud is started anew: what the old password still opens stays', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await a.run('save')
  const anew = { access: w.way, password: 'eine neue Passphrase', deviceName: 'Laptop', replaceVault: true }
  a.stopAt = step => step === 'connect:listed'
  await assert.rejects(a.engine.connect(anew), PowerGone)
  await a.restart()
  await a.run('sync')
  await b.run('fetch')
  assert.deepEqual(b.titles(), { 'thread:1': ['Anfang'] })

  // The new vault is there, and only the answer to that got lost.
  const old = fs.readdirSync(path.join(w.cloud, 'Void Code', 'devices')).filter(id => id !== b.engine.status().device.id)
  a.offlineAt = 3
  await assert.rejects(a.engine.connect(anew), { code: 'offline' })
  a.offlineAt = null
  assert.equal((await a.engine.sync()).error, 'other_vault')
  await a.join('eine neue Passphrase')
  await a.run('save')
  for (const id of old) assert.deepEqual(fs.readdirSync(path.join(w.cloud, 'Void Code', 'devices', id)), [])
  await b.join('eine neue Passphrase')
  await assertSame(a, b)
  assert.deepEqual(b.titles(), { 'thread:1': ['Anfang'] })
  await w.close()
})

test('starting anew while the key of the other PC is still on its way: its files stay, and with the key they count again', async () => {
  for (const [late, code] of [[() => null, 'vault_missing'], [file => file.subarray(0, 100), 'truncated']]) {
    const w = world()
    const a = await w.pc('Laptop'), b = await w.pc('Heim-PC', { connect: false })
    a.say('thread:1', 'nur noch in der Cloud')
    await a.run('save')
    const folder = path.join(w.cloud, 'Void Code'), vault = path.join(folder, 'vault.json'), key = fs.readFileSync(vault)
    const list = () => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && entry.name !== 'vault.json').map(entry => path.join(entry.parentPath, entry.name))
    const theirs = list(), part = late(key)
    fs.rmSync(vault)
    if (part) fs.writeFileSync(vault, part)
    await assert.rejects(b.join(), { code })

    b.say('thread:2', 'am Heim-PC')
    await b.engine.connect({ access: w.way, password: 'eine neue Passphrase', deviceName: 'Heim-PC', replaceVault: true })
    await b.run('save')
    for (const file of theirs) assert.ok(fs.existsSync(file), path.basename(file))
    // The program of the cloud finds two, and the one that was there first stays. The Laptop is long gone.
    fs.renameSync(vault, path.join(folder, 'vault-Heim-PC.json'))
    fs.writeFileSync(vault, key)
    assert.equal((await b.engine.sync()).error, 'other_vault')
    await b.join()
    await b.run('sync')
    assert.deepEqual(b.titles(), { 'thread:1': ['nur noch in der Cloud'], 'thread:2': ['am Heim-PC'] })
    await w.close()
  }
})

both('starting anew where one may write but not delete what others have put there: everything else goes on', async w => {
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  for (const id of ['thread:1', 'thread:2', 'thread:3']) a.say(id, 'Anfang', { attachment: id })
  await assertSame(a, b)
  await a.engine.connect({ access: w.way, password: 'eine neue Passphrase', deviceName: 'Laptop', replaceVault: true })
  const asked = []
  a.refuses = (call, place) => call === 'remove' && asked.push(place) > 0
  await a.run('save')
  assert.ok(asked.length > 3)
  a.refuses = null
  await b.join('eine neue Passphrase')
  assert.deepEqual((await b.run('sync')).warnings, [])
  await assertSame(a, b)
})

const codes = report => report.warnings.map(({ code }) => code)
const vaultOf = w => path.join(w.cloud, 'Void Code', 'vault.json')

both('another password: who is connected stays so and hears of it once, and only the new one opens the cloud', async w => {
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  // Nobody has to know the old one, and one that is too short changes nothing.
  await assert.rejects(a.engine.changePassword({ password: 'kurz' }), { code: 'weak_password' })
  assert.equal(a.engine.status().passwordOpen, false)
  await a.engine.changePassword({ password: 'eine ganz neue Passphrase' })
  assert.deepEqual([a.engine.status().running, a.engine.status().passwordOpen], [null, false])
  assert.deepEqual(codes(await a.run('sync')), [])
  b.say('thread:1', 'weiter am Heim-PC')
  // Only looking says nothing yet, or the page would never hear of it.
  assert.deepEqual(codes((await b.engine.preview('fetch')).report), [])
  const told = await b.run('sync')
  assert.deepEqual(codes(told), ['password_changed'])
  const line = describe(told, 'de').lines.find(({ text }) => text.includes('Passwort'))
  assert.equal(line.tone, 'info')
  assert.match(line.text, /auf einem anderen PC geändert\. Dieser PC bleibt verbunden\./)
  assert.equal(somethingWaits(told), false)
  await assertSame(a, b)
  assert.deepEqual(codes(await b.run('sync')), [])

  const c = await w.pc('Büro', { connect: false })
  const { vault, known, changed } = await c.engine.look({ access: w.way })
  assert.deepEqual([vault, known, changed, (await a.engine.look({ access: w.way })).known], [true, false, true, true])
  await assert.rejects(c.join(), { code: 'wrong_password' })
  await c.join('eine ganz neue Passphrase')
  await assertSame(a, b, c)
  await c.restart()
  assert.deepEqual(codes(await c.run('sync')), [])
})

test('the power goes while the password is changed, also in the middle of the file: nobody is locked out, and the next run says which one counts', async () => {
  const NEW = 'eine ganz neue Passphrase'
  for (const [where, spoil, said, counts] of [
    ['password:noted', null, 'password_old', PASSWORD],
    ['password:placed', null, 'password_new', NEW],
    ['password:placed', file => file.subarray(0, 200), 'password_new', NEW],
    ['password:placed', () => Buffer.alloc(0), 'password_new', NEW],
    ['password:noted', () => null, 'password_new', NEW],
  ]) {
    const label = `${where} ${spoil}`
    const w = world()
    const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
    a.say('thread:1', 'Anfang')
    await assertSame(a, b)
    a.stopAt = step => step === where
    await assert.rejects(a.engine.changePassword({ password: NEW }), PowerGone, label)
    if (spoil) {
      const rest = spoil(fs.readFileSync(vaultOf(w)))
      if (rest) fs.writeFileSync(vaultOf(w), rest)
      else fs.rmSync(vaultOf(w))
    }
    await a.restart()
    assert.equal(a.engine.status().passwordOpen, true, label)
    a.say('thread:1', 'weiter')
    assert.deepEqual(codes(await a.run('sync')), [said], label)
    assert.equal(a.engine.status().passwordOpen, false, label)
    assert.deepEqual(codes(await a.run('sync')), [], label)
    const c = await w.pc('Büro', { connect: false })
    await assert.rejects(c.join(counts === NEW ? PASSWORD : NEW), { code: 'wrong_password' }, label)
    await c.join(counts)
    await assertSame(a, b, c)
    await w.close()
  }
})

test('the cloud goes or refuses while the password is changed: the user hears whether it is certain', async () => {
  const NEW = 'eine ganz neue Passphrase'
  for (let call = 0; call < 4; call++) {
    const w = world(), a = await w.pc('Laptop')
    a.offlineAt = call
    const error = await a.engine.changePassword({ password: NEW }).then(() => null, error => error)
    a.offlineAt = null
    // Call 0 reads what is there, call 1 writes: from then on nobody knows.
    assert.equal(error?.code, call < 2 && call === 0 ? 'offline' : 'password_unsure', `call ${call}`)
    assert.equal(a.engine.status().passwordOpen, call > 0)
    const report = await a.run('sync')
    const [told] = codes(report)
    assert.ok(call === 0 ? told === undefined : ['password_old', 'password_new'].includes(told), `${call}: ${told}`)
    const b = await w.pc('Heim-PC', { connect: false })
    await b.join(told === 'password_new' ? NEW : PASSWORD)
    await w.close()
  }
  const w = world(), a = await w.pc('Laptop')
  a.refuses = call => call === 'write'
  await assert.rejects(a.engine.changePassword({ password: NEW }), { code: 'forbidden' })
  a.refuses = null
  assert.equal(a.engine.status().passwordOpen, false)
  await a.join()
  await a.engine.disconnect()
  await assert.rejects(a.engine.changePassword({ password: NEW }), { code: 'not_connected' })
  await w.close()
})

test('two PCs set another password at the same moment: one counts, and both stay connected', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  const done = await Promise.all([a.engine.changePassword({ password: 'das Passwort vom Laptop' }), b.engine.changePassword({ password: 'das Passwort vom Heim-PC' })].map(change => change.then(() => 'done', ({ code }) => code)))
  assert.ok(done.every(one => ['done', 'password_unsure'].includes(one)), done.join())
  await assertSame(a, b)
  const c = await w.pc('Büro', { connect: false })
  const opens = []
  for (const password of ['das Passwort vom Laptop', 'das Passwort vom Heim-PC']) opens.push(await c.join(password).then(() => true, () => false))
  assert.deepEqual(opens.sort(), [false, true])
  await w.close()
})

both('starting anew asks once more when another PC has saved since one looked, and what was fetched before stays', async w => {
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  const anew = more => a.engine.connect({ access: w.way, password: 'eine neue Passphrase', deviceName: 'Laptop', replaceVault: true, ...more })
  b.say('thread:2', 'nur am Heim-PC')
  await b.run('save')
  await assert.rejects(anew(), { code: 'more_came' })
  // Nothing has happened yet, and the look says what would be gone.
  const { threads } = await a.engine.preview('fetch')
  assert.deepEqual(threads.filter(({ state }) => state !== 'same').map(({ title, state }) => [title, state]), [['thread:2', 'new']])
  b.say('thread:3', 'kurz danach')
  await b.run('save')
  await assert.rejects(anew(), { code: 'more_came' })
  await a.run('fetch')
  assert.deepEqual(Object.keys(a.titles()), ['thread:1', 'thread:2', 'thread:3'])
  await anew()
  await a.run('save')
  const c = await w.pc('Büro', { connect: false })
  await c.join('eine neue Passphrase')
  await c.run('fetch')
  assert.deepEqual(c.titles(), a.titles())
})

test('who has read that nothing can be seen may start anew all the same', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  b.say('thread:1', 'Anfang')
  await b.run('save')
  assert.deepEqual(await a.engine.connect({ access: w.way, password: 'eine neue Passphrase', deviceName: 'Laptop', replaceVault: true, unseen: true }), { created: true })
  await w.close()
})

test('a run that was cut off counts what it had done before, also after a power cut, and only once', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  for (let i = 1; i <= 5; i++) a.say(`thread:${i}`, 'Anfang')
  let count = 0
  a.stopAt = step => step === 'saved' && ++count === 3
  await assert.rejects(a.engine.save(), PowerGone)
  await a.restart()
  a.say('thread:1', 'noch etwas')
  assert.equal(describe(await a.run('save'), 'de').headline, '5 Threads gesichert.')
  a.say('thread:2', 'noch etwas')
  assert.equal(describe(await a.run('save'), 'de').headline, '1 Thread gesichert.')

  // Between the database and the notes, too.
  count = 0
  b.stopAt = step => step === 'settled' && ++count === 2
  await assert.rejects(b.engine.fetch(), PowerGone)
  await b.restart()
  b.cutAt = { where: 'after', count: 1 }
  b.stopAt = step => step === 'apply:failed'
  await assert.rejects(b.engine.fetch(), PowerGone)
  await b.restart()
  assert.equal(describe(await b.run('fetch'), 'de').headline, '5 Threads neu geholt.')
  assert.equal(describe(await b.run('fetch'), 'de').headline, 'Alles ist schon auf dem neuesten Stand.')

  // An error was said with what was done until then; going on tells the whole, and stopping it tells what is done.
  for (let i = 1; i <= 5; i++) a.say(`thread:${i}`, 'weiter')
  a.onEvent = ({ type, phase, done }) => { if (type === 'progress' && phase === 'save' && done === 2) a.offlineAt = 0 }
  const failed = await a.engine.save()
  a.offlineAt = a.onEvent = null
  assert.deepEqual([failed.end, what(failed).length], ['failed', 2])
  assert.equal(describe(await a.run('save'), 'de').headline, '5 Threads gesichert.')
  for (let i = 1; i <= 5; i++) a.say(`thread:${i}`, 'und weiter')
  count = 0
  a.stopAt = step => step === 'saved' && ++count === 2
  await assert.rejects(a.engine.save(), PowerGone)
  await a.restart()
  a.engine.forgetUnfinished()
  assert.equal(a.engine.status().report.items.length, 2)
  await w.close()
})

test('both PCs say that both went on with a thread, whoever sorts it out, and a new PC does not', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  a.rename('thread:1', 'Plan')
  await assertSame(a, b)
  a.say('thread:1', 'am Laptop')
  b.say('thread:1', 'am Heim-PC')
  await a.run('sync')
  const said = [await b.run('sync'), await a.run('sync')]
  const lines = said.map(report => describe(report, 'de')).map(({ headline, lines }) => [headline, ...lines.map(({ text }) => text)].filter(text => text.includes('auf beiden PCs weitergeführt')))
  for (const [index, line] of lines.entries()) {
    assert.equal(line.length, 1, `${index}: ${JSON.stringify(said[index].items)}`)
    assert.match(line[0], /^„Plan“ wurde auf beiden PCs weitergeführt\. Die andere Fassung liegt als „Plan \(vom (Laptop|Heim-PC), [\d., :]+\)“ daneben\.$/)
  }
  const c = await w.pc('Büro')
  assert.deepEqual(what(await c.run('fetch')), ['fetched', 'fetched'])
  await assertSame(a, b, c)
  await w.close()
})

test('a second folder with the name of Cloud Sync is seen, before the setup and with every run', async () => {
  const w = world(), a = await w.pc('Laptop')
  assert.deepEqual([(await a.engine.look({ access: w.way })).twins, a.engine.status().twins], [[], []])
  const twin = path.join(w.cloud, 'Void Code (1)')
  // Somebody's own folder of that name is none.
  fs.mkdirSync(twin)
  fs.mkdirSync(path.join(w.cloud, 'Void Code - Kopie', 'devices'), { recursive: true })
  await a.run('sync')
  assert.deepEqual(a.engine.status().twins, [])
  fs.mkdirSync(path.join(twin, 'devices'))
  assert.deepEqual((await a.engine.look({ access: w.way })).twins, ['Void Code (1)'])
  assert.deepEqual((await a.engine.look({ access: { kind: 'folder', folder: twin } })).twins, ['Void Code (1)'])
  await a.run('sync')
  assert.deepEqual(a.engine.status().twins, ['Void Code (1)'])
  const b = await w.pc('Heim-PC')
  assert.deepEqual(b.engine.status().twins, ['Void Code (1)'])
  fs.rmSync(twin, { recursive: true })
  await a.run('sync')
  assert.deepEqual(a.engine.status().twins, [])
  await w.close()
})

test('a database from a backup, and then another cloud: what the backup lacks is no part of what it has', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await assertSame(a, b)
  const old = b.snapshot()
  b.say('thread:1', 'später')
  await assertSame(a, b)
  b.restore(old)
  b.say('thread:1', 'anders')
  await a.engine.connect({ access: w.way, password: 'eine neue Passphrase', deviceName: 'Laptop', replaceVault: true })
  await a.run('save')
  await b.join('eine neue Passphrase')
  await assertSame(a, b)
  assert.deepEqual(Object.values(a.titles()).map(words => words.join()).sort(), ['Anfang,anders', 'Anfang,später'])
  await w.close()
})

test('two copies of a disk that write the same number at the same moment', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'eins')
  await assertSame(a, b)
  const twin = await w.pc('Zwilling', { connect: false })
  await b.engine.close()
  await twin.engine.close()
  fs.cpSync(b.dir, twin.dir, { recursive: true })
  twin.restore(b.snapshot())
  b.on()
  twin.on()
  const devices = path.join(w.cloud, 'Void Code', 'devices', b.engine.status().device.id)
  const before = fs.readdirSync(devices)
  b.say('thread:1', 'von b')
  twin.say('thread:1', 'vom Zwilling')
  await b.run('save')
  // The other one has not seen it yet, and writes over it.
  const [mine] = fs.readdirSync(devices).filter(name => !before.includes(name))
  fs.rmSync(path.join(devices, mine))
  await twin.run('save')
  await assertSame(b, twin, a)
  const last = Object.values(a.titles()).map(words => words.at(-1))
  assert.ok(last.includes('von b') && last.includes('vom Zwilling'))
  await w.close()
})

test('projects: the same one goes by itself, another one asks for its folder, and without one each thread has its own', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC', { project: null })
  a.say('thread:1', 'Anfang')
  a.addProject('project-2', 'Seite')
  a.say('thread:2', 'anderes', { project: 'project-2' })
  await a.run('save')
  const asked = await b.run('fetch')
  assert.deepEqual(reasons(asked), ['project_unmapped', 'project_unmapped'])
  assert.match(describe(asked, 'de').lines[0].text + describe(asked, 'de').headline, /Wähle ihn für das Projekt „(App|Seite)“ aus\./)
  const projects = await b.engine.projects()
  assert.deepEqual(projects.map(({ title }) => title).sort(), ['App', 'Seite'])
  const folder = path.join(b.host.projectsRoot, 'Meine App')
  b.engine.setProject('project-1', { folder })
  assert.deepEqual(reasons(await b.run('fetch', { threads: ['thread:1'] })), ['folder_missing'])
  fs.mkdirSync(folder)
  b.engine.setProject('project-2', { folder: null })
  assert.deepEqual(what(await b.run('fetch')), ['fetched', 'fetched'])
  assert.equal(b.projects.get(b.threads.get('thread:1').projectId).folder, folder)
  assert.equal(path.dirname(b.threads.get('thread:2').worktree), b.host.scratchRoot)
  b.say('thread:1', 'mehr')
  b.say('thread:2', 'mehr')
  await assertSame(a, b)
  assert.equal(a.threads.get('thread:2').projectId, 'project-2')
  assert.equal(a.threads.get('thread:2').worktree, null)

  // Only a choice of projects goes and comes, with what a fork needs.
  a.engine.setSelection({ projects: ['project-2'] })
  a.say('thread:1', 'bleibt hier')
  a.say('thread:2', 'geht mit')
  assert.deepEqual((await a.run('save')).items.map(({ thread }) => thread), ['thread:2'])
  b.engine.setSelection({ projects: ['project-1'] })
  assert.deepEqual((await b.run('fetch')).items, [])
  b.engine.setSelection({ all: true })
  assert.deepEqual((await b.run('fetch')).items.map(({ thread }) => thread), ['thread:2'])
  await w.close()
})

test('a fork brings its source along, also one that was deleted', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.addProject('project-2', 'Seite')
  b.addProject('project-2', 'Seite')
  a.say('thread:1', 'Quelle', { project: 'project-2' })
  a.fork('thread:1', 1, 'thread:fork', 'Abzweigung')
  a.threads.get('thread:fork').projectId = 'project-1'
  a.engine.setSelection({ projects: ['project-1'] })
  await a.run('save')
  assert.equal((await b.run('fetch')).items.length, 2)
  assert.deepEqual(b.shown('thread:fork'), ['Quelle', 'Abzweigung'])

  a.engine.setSelection({ all: true })
  a.say('thread:5', 'weg')
  a.fork('thread:5', 1, 'thread:fork-5', 'bleibt')
  a.remove('thread:5')
  await a.run('save')
  const report = await b.run('fetch')
  assert.deepEqual(what(report), ['fetched', 'needed'])
  assert.ok(b.threads.get('thread:5').deleted)
  assert.deepEqual(b.shown('thread:fork-5'), ['weg', 'bleibt'])
  await assertSame(a, b)
  await w.close()
})

test('a fork comes in although its source was deleted here, and the source stays deleted', async () => {
  for (const alsoThere of [false, true]) {
    const w = world()
    const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
    a.say('thread:1', 'Quelle')
    await assertSame(a, b)
    b.remove('thread:1')
    a.fork('thread:1', 1, 'thread:fork', 'Abzweigung')
    if (alsoThere) a.remove('thread:1')
    await a.run('save')
    const report = await b.run('fetch')
    assert.deepEqual(report.items.map(({ what, thread }) => [what, thread]), [['needed', 'thread:1'], ['fetched', 'thread:fork']])
    assert.deepEqual(b.shown('thread:fork'), ['Quelle', 'Abzweigung'])
    assert.ok(b.threads.get('thread:1').deleted)
    await b.run('sync')
    await a.run('sync')
    assert.deepEqual(b.live().map(({ id }) => id), ['thread:fork'])
    assert.equal(Boolean(a.threads.get('thread:1').deleted), alsoThere)
    assert.deepEqual([...(await a.run('sync')).items, ...(await b.run('sync')).items], [])
    await w.close()
  }
})

test('a source that came in only for its fork goes at the next run, also when the power went, and not when somebody goes on with it', async () => {
  for (const goesOn of [false, true]) {
    const w = world()
    const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
    a.say('thread:1', 'Quelle')
    await assertSame(a, b)
    b.remove('thread:1')
    a.fork('thread:1', 1, 'thread:fork', 'Abzweigung')
    await a.run('save')
    b.stopAt = step => step === 'again:here'
    await assert.rejects(b.engine.fetch(), PowerGone)
    await b.restart()
    if (goesOn) b.say('thread:1', 'doch noch gebraucht')
    await b.run('fetch')
    assert.deepEqual(b.shown('thread:fork'), ['Quelle', 'Abzweigung'])
    assert.deepEqual(b.live().map(({ id }) => id).sort(), goesOn ? ['thread:1', 'thread:fork'] : ['thread:fork'])
    if (goesOn) assert.deepEqual(b.shown('thread:1'), ['Quelle', 'doch noch gebraucht'])
    await w.close()
  }
})

test('a fork shows the turns it came from, also when the source here went on with others', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Quelle')
  await assertSame(a, b)
  a.say('thread:1', 'vom Laptop')
  a.fork('thread:1', 2, 'thread:fork', 'Abzweigung')
  a.remove('thread:1')
  b.say('thread:1', 'vom Heim-PC')
  b.fork('thread:1', 2, 'thread:fork-b', 'andere Abzweigung')
  await a.run('save')
  await b.run('sync')
  assert.deepEqual(b.shown('thread:fork'), ['Quelle', 'vom Laptop', 'Abzweigung'])
  assert.deepEqual(b.shown('thread:1'), ['Quelle', 'vom Heim-PC'])
  assert.equal(b.live().length, 3)
  await a.run('sync')
  assert.deepEqual(a.shown('thread:fork-b'), ['Quelle', 'vom Heim-PC', 'andere Abzweigung'])
  assert.deepEqual(a.live().map(({ id }) => id).sort(), ['thread:fork', 'thread:fork-b'])
  await assertSameForks(a, b)
  await w.close()

  async function assertSameForks(...pcs) {
    await settleAll(...pcs)
    for (const pc of pcs) for (const [id, text] of [['thread:fork', 'vom Laptop'], ['thread:fork-b', 'vom Heim-PC']]) assert.equal(pc.shown(id)[1], text)
    for (const pc of pcs) assert.deepEqual((await pc.run('sync')).items, [], pc.name)
  }
})

test('another account of the same agent goes on with a thread, and the first PC finds its own again', async () => {
  const w = world()
  const a = await w.pc('Laptop', { account: 'claude-arbeit' }), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang')
  await a.run('save')
  await b.run('fetch')
  assert.equal(b.threads.get('thread:1').account, 'claudeAgent')
  b.say('thread:1', 'weiter')
  await b.run('save')
  await a.run('fetch')
  assert.equal(a.threads.get('thread:1').account, 'claude-arbeit')
  await assertSame(a, b)
  await w.close()
})

test('before the first thread comes in there is a copy of the database, once, and never without the space for it', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC'), c = await w.pc('leer')
  a.say('thread:1', 'Anfang')
  await a.run('save')
  b.say('thread:9', 'eigenes')
  b.size = Number.MAX_SAFE_INTEGER
  const report = await b.engine.fetch()
  assert.deepEqual([report.end, report.error, b.backups], ['failed', 'no_space_for_backup', 0])
  assert.deepEqual(Object.keys(b.titles()), ['thread:9'])
  b.size = 1024
  await b.run('fetch')
  a.say('thread:1', 'weiter')
  await a.run('save')
  await b.run('fetch')
  assert.equal(b.backups, 1)
  assert.equal(fs.readdirSync(path.join(b.dir, 'backups')).length, 1)
  await c.run('fetch')
  assert.equal(c.backups, 0, 'nothing to save on an empty PC')
  await w.close()
})

test('stopping for a while, stopping for good, and one run at a time', async () => {
  const w = world()
  const a = await w.pc('Laptop')
  for (let i = 0; i < 5; i++) a.say(`thread:${i}`, 'Anfang')
  let events = 0
  a.onEvent = ({ type, phase }) => { if (type === 'progress' && phase === 'save' && ++events === 2) a.engine.pause() }
  const saving = a.engine.save()
  while (!a.engine.status().running?.paused) await new Promise(resolve => setTimeout(resolve, 5))
  await new Promise(resolve => setTimeout(resolve, 100))
  const { running } = a.engine.status()
  assert.equal(running.kind, 'save')
  await assert.rejects(a.engine.fetch(), { code: 'running' })
  a.onEvent = null
  a.engine.resume()
  assert.equal((await saving).end, 'done')

  for (let i = 0; i < 5; i++) a.say(`thread:${i}`, 'weiter')
  a.onEvent = ({ type, phase, done }) => { if (type === 'progress' && phase === 'save' && done === 2) a.engine.pause() }
  const stopped = a.engine.save()
  while (!a.engine.status().running?.paused) await new Promise(resolve => setTimeout(resolve, 5))
  await a.engine.cancel()
  const report = await stopped
  assert.equal(report.end, 'cancelled')
  assert.equal(a.engine.unfinished(), null)
  a.onEvent = null
  const b = await w.pc('Heim-PC')
  await assertSame(a, b)
  await w.close()
})

test('the preview says how much it is before anything goes', async () => {
  const w = world()
  const a = await w.pc('Laptop'), b = await w.pc('Heim-PC')
  a.say('thread:1', 'Anfang', { attachment: 'x'.repeat(5000) })
  const before = await a.engine.preview('save')
  assert.equal(before.threads[0].state, 'new')
  assert.ok(before.bytes > 5000)
  assert.equal(files(a), 0)
  await a.run('save')
  assert.equal((await a.engine.preview('save')).bytes, 0)
  const there = await b.engine.preview('fetch')
  assert.deepEqual(there.threads.map(({ title, state, from, project }) => [title, state, from, project.title]), [['thread:1', 'new', 'Laptop', 'App']])
  assert.ok(there.bytes > 5000)
  assert.equal(b.live().length, 0)
  await b.run('fetch')
  a.say('thread:1', 'a')
  b.say('thread:1', 'b')
  await a.run('save')
  assert.equal((await b.engine.preview('fetch')).threads[0].state, 'conflict')
  await w.close()
})

test('the report has a sentence for everything, one for many threads together, and nothing of the inside', () => {
  const codes = ['offline', 'busy', 'full', 'denied', 'forbidden', 'too_large', 'no_cloud', 'certificate', 'insecure', 'insecure_local', 'redirected', 'expired', 'not_connected', 'vault_missing', 'truncated', 'other_vault',
    'wrong_password', 'weak_password', 'altered', 'rolled_back', 'too_new', 'not_ours', 'no_space_for_backup', 'disk_full', 'decrypt_failed', 'bad_file', 'blocked', 'unsupported_platform', 'running', 'password_unsure', 'more_came']
  const reasons = ['busy', 'viewed', 'not_loaded', 'too_new', 'too_old', 'project_unmapped', 'folder_missing', 'source_missing', 'waiting', 'deleted', 'damaged', 'changed', 'set_back', 'too_large', 'unexpected', 'taken', 'nested']
  for (const language of ['de', 'en']) {
    const other = describeError('something new', language)
    // Whoever is told so stands there with the old one, which does not fit any more.
    assert.match(describeError('other_vault', language), /neue Passwort|new password/)
    for (const code of codes) assert.notEqual(describeError(code, language), other, code)
    const report = count => {
      const made = createReport('sync', 0)
      made.end = 'done'
      for (const reason of reasons) for (let i = 0; i < count; i++) made.add('skipped', { thread: `${reason}-${i}`, title: `T${i}`, reason, detail: null, other: null, from: 'Laptop', project: { id: 'p', title: 'App' } })
      for (let i = 0; i < count; i++) {
        made.add('saved', { thread: `saved-${i}`, title: `S${i}`, isNew: true, left: [{ what: 'folder' }, { what: 'sessions' }, { what: 'attachment' }], worktree: true })
        made.add('saved', { thread: `again-${i}`, title: `S${i}`, isNew: false, left: [], worktree: true })
        made.add('fetched', { thread: `fetched-${i}`, title: `F${i}`, from: 'Laptop', missing: ['codex'] })
      }
      return describe(made, language).lines.map(({ text }) => text)
    }
    const one = report(1), many = report(40)
    assert.equal(one.length, reasons.length + 5)
    // Only what is about one thread each time stays by itself.
    assert.ok(many.length < 5 * 40, `${many.length} lines`)
    for (const text of [...one, ...many]) assert.ok(/[.]$/.test(text) && !/undefined|null|NaN|manifest|blob|fingerprint|\u2013|\u2014/i.test(text), text)
  }
  // The words of the server for the inside do not get into it.
  // What the page says at a glance: everything is there, or something still has to follow.
  const waits = (items, warnings = []) => somethingWaits({ items, warnings })
  assert.deepEqual([waits([{ what: 'saved' }]), waits([{ what: 'skipped', reason: 'deleted' }]), waits([], [{ code: 'state_replaced' }])], [false, false, false])
  assert.deepEqual([waits([{ what: 'saved' }, { what: 'skipped', reason: 'busy' }]), waits([], [{ code: 'device_waiting' }])], [true, true])
  assert.match(describe({ end: 'done', warnings: [], items: [{ what: 'skipped', thread: '1', title: 'Plan', reason: 'busy', detail: 'run', other: 'Test' }] }, 'de').headline, /^„Plan“ wartet, weil „Test“ noch arbeitet/)
})

test('the access on this PC: nothing readable, nothing half, and only this account opens it', async () => {
  const dir = path.join(root, 'secrets')
  const secrets = createSecrets({ dir, platform: 'test', store })
  const value = { vault: { id: 'v', dataKey: 'geheimer Schlüssel', revision: 1 }, access: { kind: 'webdav', password: 'geheim' } }
  assert.equal(await secrets.load(), null)
  await secrets.save(value)
  assert.deepEqual(await secrets.load(), value)
  assert.deepEqual(fs.readdirSync(dir), ['secrets.json'])
  assert.ok(!fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8').includes('geheim'))

  const code = expected => error => error instanceof SecretsError && error.code === expected && !/geheim/.test(error.stack)
  // Written by the store of another system, and one that is cut off.
  await assert.rejects(createSecrets({ dir, platform: 'test', store: { ...store, name: 'other' } }).load(), code('bad_file'))
  await assert.rejects(createSecrets({ dir, platform: 'none' }).load(), code('unsupported_platform'))
  await assert.rejects(createSecrets({ dir, platform: 'none' }).save(value), code('unsupported_platform'))
  await assert.rejects(createSecrets({ dir, platform: 'test', store: { ...store, protect: async () => { throw new SecretsError('failed', 'no') } } }).save({}), code('failed'))
  assert.deepEqual(await secrets.load(), value)
  fs.writeFileSync(path.join(dir, 'secrets.json'), '{"v":1,"sto')
  await assert.rejects(secrets.load(), code('bad_file'))
  await secrets.remove()
  assert.equal(await secrets.load(), null)
})

test('the protection of Windows itself, with an invented value', { skip: process.platform !== 'win32' }, async () => {
  assert.equal(ENTROPY, 'void-code/cloud-sync/v1')
  const dir = path.join(root, 'dpapi')
  const secrets = createSecrets({ dir })
  await secrets.save({ access: { password: 'erfunden äöü' } })
  assert.deepEqual(await secrets.load(), { access: { password: 'erfunden äöü' } })
  const file = path.join(dir, 'secrets.json')
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(doc.store, 'dpapi')
  const bytes = Buffer.from(doc.blob, 'base64')
  assert.ok(!bytes.includes('erfunden'))
  bytes[bytes.length - 20] ^= 1
  fs.writeFileSync(file, JSON.stringify({ ...doc, blob: bytes.toString('base64') }))
  await assert.rejects(secrets.load(), error => error instanceof SecretsError && error.code === 'decrypt_failed')
})
