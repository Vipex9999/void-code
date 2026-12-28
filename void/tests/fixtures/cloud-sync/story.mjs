// Two PCs that both went on, and one of the four runs between them cut off at a place of one's choice: what has to be
// there afterwards, once and on both. The tests that go through every place are in files of their own (cloud-sync-power,
// cloud-sync-cancel, cloud-sync-offline): together they take longer than one file of a release may.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { assertSame, PowerGone, settleAll, world } from './world.mjs'

/** What happens in the test with cuts, once with each step as the last one before the power goes. */
export async function story(stopAt, cutAt, endAt) {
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
export const EVERY = Number(process.env.VOID_CLOUD_SYNC_EVERY ?? 3)

/** Ends run by run at every place there is, by the user or because the connection goes. */
export async function endsAnywhere(t, how) {
  for (const run of [0, 1, 2, 3]) {
    await t.test(`run ${run + 1}`, async () => {
      let count = 0
      while ((await story(null, null, { run, how, count })).stopped !== null) count += EVERY + 2 * (EVERY > 1)
      assert.ok(count > 0)
    })
  }
}
