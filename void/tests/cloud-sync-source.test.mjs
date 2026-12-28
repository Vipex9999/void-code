// Cloud Sync: where T3 Code's files call our code (void/sync-source.mjs). That the anchors are found is checked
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
const WEB = 'apps/web/src/components'
const edits = new Map()
applySync((file, ...pairs) => {
  assert.ok(!edits.has(file), `${file} is edited twice`)
  edits.set(file, pairs)
})

test('four files of the server and three of the window call Cloud Sync, and the overlay applies them once', () => {
  assert.deepEqual([...edits.keys()].sort(), [
    `${SERVER}/orchestration-v2/ProviderTurnStartService.ts`,
    `${SERVER}/orchestration-v2/runtimeLayer.ts`,
    `${SERVER}/relay/AgentAwarenessRelay.ts`,
    `${SERVER}/serverRuntimeStartup.ts`,
    `${WEB}/BackgroundThreadAnnouncer.tsx`,
    `${WEB}/ThreadNotificationCoordinator.logic.ts`,
    `${WEB}/ThreadNotificationCoordinator.tsx`,
  ])
  const overlay = fs.readFileSync(path.join(VOID, 'apply-source.mjs'), 'utf8')
  assert.equal(overlay.split('sync-source.mjs\')').length, 2)
})

test('every change keeps all of T3 Code\'s code in its order and only adds to it', () => {
  // Words and signs, not lines, for a condition gets a bracket around it.
  const parts = code => code.match(/\w+|[^\s\w]/g)
  for (const [file, pairs] of edits) {
    for (const [from, to] of pairs) {
      const left = parts(to)
      for (const part of parts(from)) {
        const at = left.indexOf(part)
        assert.notEqual(at, -1, `${file} loses "${part}" of: ${from}`)
        left.splice(0, at + 1)
      }
      assert.ok(to.length > from.length)
    }
  }
})

test('what they import is there', () => {
  for (const [file, pairs] of edits) {
    const added = pairs.flatMap(([from, to]) => [...to.replace(from, '').matchAll(/^import (?:\* as (\w+)|\{ (\w+) \}) from "([^"]+)";$/gm)])
    // The rules of the notifications are told by the file beside them, which asks.
    if (file.endsWith('.logic.ts')) continue
    assert.ok(added.length > 0, file)
    for (const [, all, one, from] of added) {
      const source = fs.readFileSync(path.join(VOID, 'web', path.posix.join(path.posix.dirname(file), from)).replace(/(?<!\.ts)$/, '.ts'), 'utf8')
      const name = one ?? 'layer'
      assert.match(source, new RegExp(`^export (?:const|function) ${name}\\b`, 'm'), `${from} has no ${name}`)
      assert.ok(pairs.some(([, to]) => to.includes(one ?? `${all}.layer`)))
    }
  }
})
