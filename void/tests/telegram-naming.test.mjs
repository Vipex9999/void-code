// V9: the feature is called "Telegram Remote" everywhere; a plain "Telegram" only where the messenger is meant
// ("Open in Telegram", "Pair with your Telegram", "Telegram can't be reached", …).
//   node --test void/tests/telegram-naming.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SETTINGS = path.join(HERE, '..', 'web', 'apps', 'web', 'src', 'components', 'settings', 'void')

// The messenger: Telegram the app, its servers, its chats.
const MESSENGER_BEFORE = /(?:\bin|\byour|\bwith|\bon|\bto|\bfrom|\bOnly|\bChecking with) $/
const MESSENGER_AFTER = /^(?: can't| doesn't know| Desktop| has not|'s tabs| sees)/

/** Each "Telegram" in a text that names neither the feature nor the messenger. */
export function featureWithoutRemote(text) {
  const wrong = []
  for (const m of text.matchAll(/Telegram/g)) {
    const before = text.slice(0, m.index)
    const after = text.slice(m.index + m[0].length)
    if (after.startsWith(' Remote')) continue
    if (MESSENGER_BEFORE.test(before) || MESSENGER_AFTER.test(after)) continue
    wrong.push(text)
  }
  return wrong
}

const textsOf = source => [...source.matchAll(/\bgt(?:\(\s*\{[^}]*\}\s*\))?`((?:[^`\\]|\\.)*)`/g)].map(m => m[1])

test('the rule: the feature says "Telegram Remote", the messenger stays "Telegram"', () => {
  for (const ok of ['Telegram Remote is on', 'Lock Telegram Remote', 'Open in Telegram', 'Pair with your Telegram',
    "Telegram can't be reached right now", "Telegram doesn't know this token.", 'Telegram Desktop on this PC?',
    'Only Telegram sees the messages.', 'Checking with Telegram…', 'Every answer goes to Telegram.']) {
    assert.deepEqual(featureWithoutRemote(ok), [], ok)
  }
  for (const wrong of ['Telegram is on', 'Lock Telegram', "The Telegram service doesn't answer.", 'Connect Telegram',
    "Couldn't turn Telegram on.", 'Telegram works on Windows for now.']) {
    assert.equal(featureWithoutRemote(wrong).length, 1, wrong)
  }
})

test('every Telegram text on the settings pages follows the rule', () => {
  const files = fs.readdirSync(SETTINGS).filter(f => /^(?:Telegram|telegram|Extension).*\.tsx?$/.test(f) && !/\.test\./.test(f))
  assert.ok(files.length >= 4, files.join(', '))
  const wrong = files.flatMap(f => textsOf(fs.readFileSync(path.join(SETTINGS, f), 'utf8')).flatMap(featureWithoutRemote))
  assert.deepEqual(wrong, [])
})
