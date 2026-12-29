// The settings page has words for every code the skills service can answer with (skillTexts.ts), so nobody ever reads
// "claude-failed" or the plain "Something went wrong" for something Void Code knows.
import './lib/isolate.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const VOID = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const texts = fs.readFileSync(path.join(VOID, 'web/apps/web/src/components/settings/void/skills/skillTexts.ts'), 'utf8')
const folder = path.join(VOID, 'extensions/skills')
const service = fs.readdirSync(folder).filter(name => name.endsWith('.mjs')).map(name => fs.readFileSync(path.join(folder, name), 'utf8')).join('\n')

const table = name => {
  const start = texts.indexOf(`const ${name}`)
  const body = texts.slice(texts.indexOf('= {', start), texts.indexOf('\n};', start))
  return new Set([...body.matchAll(/^ {2}"?([a-z-]+)"?:/gm)].map(match => match[1]))
}
const codes = (...patterns) => new Set(patterns.flatMap(pattern => [...service.matchAll(pattern)].map(match => match[1])))

test('every reason a change can fail for has a text', () => {
  const systemErrors = /const CODES = \{([^}]+)\}/.exec(service)[1]
  const found = new Set([...codes(/new SkillsError\('([a-z-]+)'/g), ...[...systemErrors.matchAll(/: '([a-z-]+)'/g)].map(match => match[1])])
  assert.ok(found.size > 20, `only ${found.size} codes found`)
  const known = table('ERROR_TEXTS')
  assert.deepEqual([...found].filter(code => !known.has(code)), [])
})

test('every problem the list can report has a text', () => {
  const found = codes(/code: '([a-z-]+)'/g, /problem: '([a-z-]+)'/g)
  assert.ok(found.size >= 8, `only ${found.size} codes found`)
  const known = table('PROBLEM_TEXTS')
  assert.deepEqual([...found].filter(code => !known.has(code)), [])
})

test('every change in the history of a skill has a text', () => {
  const found = codes(/change: \{ kind: '([a-z-]+)'/g, /^ +change: \{ kind: '([a-z-]+)'/gm, /kind: [^\n]*\? '([a-z-]+)' : '[a-z-]+'/g, /kind: [^\n]*\? '[a-z-]+' : '([a-z-]+)'/g)
  const known = table('HISTORY_TEXTS')
  assert.deepEqual([...found].filter(kind => !known.has(kind)), [])
  assert.deepEqual([...known].filter(kind => !found.has(kind)), [])
})

test('everything the check of a skill from the net can find has a text', () => {
  const found = codes(/found\.(?:stop|note)\('([a-z-]+)'/g, /weigh\('([a-z-]+)'/g, /(?:weigh|stop|note), '([a-z-]+)'\)/g, /noteOf\('([a-z-]+)'\)/g)
  const known = table('CHECK_TEXTS')
  assert.deepEqual([...found].filter(code => !known.has(code)), [])
  assert.deepEqual([...known].filter(code => !found.has(code)), [])
})

test('every reason to leave a skill as it is has a text', () => {
  const found = codes(/\['keep', '([a-z-]+)'\]/g, /\['hide', '([a-z-]+)'\]/g)
  assert.ok(found.size >= 7, `only ${found.size} reasons found`)
  const known = table('KEPT_REASONS')
  // "replaced" is offered without a tick instead of standing under "Stays as it is".
  assert.deepEqual([...found].filter(reason => reason !== 'replaced' && !known.has(reason)), [])
})
