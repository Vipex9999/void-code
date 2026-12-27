// Cloud Sync: where T3 Code's files call our server code (void/sync-source.mjs). That the anchors are found is checked
// by the build itself; here it is what they may do: add calls, and take nothing of T3 Code away.
//   node --test void/tests/cloud-sync-source.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applySync } from '../sync-source.mjs'

const VOID = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SERVER = 'apps/server/src'
const edits = new Map()
applySync((file, ...pairs) => {
  assert.ok(!edits.has(file), `${file} is edited twice`)
  edits.set(file, pairs)
})

test('three files of the server call Cloud Sync, and the overlay applies them once', () => {
  assert.deepEqual([...edits.keys()].sort(), [
    `${SERVER}/orchestration-v2/ProviderTurnStartService.ts`,
    `${SERVER}/orchestration-v2/runtimeLayer.ts`,
    `${SERVER}/relay/AgentAwarenessRelay.ts`,
  ])
  const overlay = fs.readFileSync(path.join(VOID, 'apply-source.mjs'), 'utf8')
  assert.equal(overlay.split('sync-source.mjs\')').length, 2)
})

test('every change keeps all lines of T3 Code and only adds to them', () => {
  for (const [file, pairs] of edits) {
    for (const [from, to] of pairs) {
      // Lines, for a condition gets a bracket around it.
      const left = to.split('\n')
      for (const line of from.split('\n')) {
        const at = left.findIndex(next => next === line || next.replace('(projection', 'projection') === line || next === line.replace(/\);$/, '));'))
        assert.notEqual(at, -1, `${file} loses: ${line}`)
        left.splice(0, at + 1)
      }
      assert.ok(to.length > from.length)
    }
  }
})

test('what they import is there', () => {
  for (const [file, pairs] of edits) {
    const added = pairs.flatMap(([from, to]) => [...to.replace(from, '').matchAll(/^import (?:\* as (\w+)|\{ (\w+) \}) from "([^"]+)";$/gm)])
    assert.ok(added.length > 0, file)
    for (const [, all, one, from] of added) {
      const source = fs.readFileSync(path.join(VOID, 'web', path.posix.join(path.posix.dirname(file), from)), 'utf8')
      const name = one ?? 'layer'
      assert.match(source, new RegExp(`^export const ${name}\\b`, 'm'), `${from} has no ${name}`)
      assert.ok(pairs.some(([, to]) => to.includes(one ?? `${all}.layer`)))
    }
  }
})
