// tools/retire-releases.mjs: the releases before a licence change go once enough newer ones are out.
//   node --test void/tests/retire-releases.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toRetire } from '../../tools/retire-releases.mjs'

const old = Array.from({ length: 9 }, (_, i) => `v0.1.13-void.${i + 1}`)

test('nothing goes while fewer than three releases are newer', () => {
  assert.deepEqual(toRetire([...old], 'v0.1.13-void.9', 3), [])
  assert.deepEqual(toRetire(['v0.1.13-void.10', 'v0.1.13-void.11', ...old], 'v0.1.13-void.9', 3), [])
})

test('with three newer releases, every release up to the last MIT one goes, and only those', () => {
  const tags = ['v0.1.14-void.1', 'v0.1.13-void.11', 'v0.1.13-void.10', ...old, '']
  assert.deepEqual(toRetire(tags, 'v0.1.13-void.9', 3), old)
})

test('void.10 is newer than void.9, and odd tags are left alone', () => {
  const tags = ['v0.1.13-void.10', 'v0.1.13-void.12', 'v0.1.13-void.11', 'v0.1.13-void.9', 'nightly', 'v0.1.13-void.9-test']
  assert.deepEqual(toRetire(tags, 'v0.1.13-void.9', 3), ['v0.1.13-void.9'])
})

test('the open-source releases up to 0.1.15-void.5 go with the first release after them', () => {
  const open = ['v0.1.15-void.5', 'v0.1.15-void.4', 'v0.1.15-void.1', 'v0.1.14-void.2', 'v0.1.13-void.10']
  assert.deepEqual(toRetire(open, 'v0.1.15-void.5', 1), [])
  assert.deepEqual(toRetire(['v0.1.15-void.6', ...open], 'v0.1.15-void.5', 1), open)
  assert.deepEqual(toRetire(['v0.1.16-void.1', ...open], 'v0.1.15-void.5', 1), open)
})
