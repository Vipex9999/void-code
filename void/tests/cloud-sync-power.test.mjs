// Cloud Sync when the power goes in the middle of a run, at every place: see fixtures/cloud-sync/story.mjs.
import './lib/isolate.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { EVERY, story } from './fixtures/cloud-sync/story.mjs'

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

test('the power goes between the database and the notes: what came in counts as come in', async () => {
  let cuts = 0
  for (const run of [1, 2, 3]) for (const where of ['before', 'after']) {
    for (let count = 0; (await story(null, { run, where, count })).stopped !== null; count++) cuts++
  }
  assert.ok(cuts >= 8, `only ${cuts} cuts`)
})
