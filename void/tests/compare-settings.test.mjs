// The inventory of Settings and its comparison (tools/lib/settings-rows.mjs, tools/compare-settings.mjs).
//   node --test void/tests/compare-settings.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compareInventories, reportText } from '../../tools/compare-settings.mjs'
import { OPEN_FOLDS, READ_ROWS, settledRows } from '../../tools/lib/settings-rows.mjs'

const TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools', 'compare-settings.mjs')

const inventory = (pages, lang = 'de') => ({
  lang,
  pages: Object.fromEntries(Object.entries(pages).map(([page, [rows, sections = []]]) => [`/settings/${page}`, { rows, sections }])),
})
const BEFORE = inventory({
  general: [['Sprache', 'Uhrzeitformat'], ['Anzeige']],
  about: [['Version', 'Lizenzen'], ['App']],
  'void-about': [['Version', 'Lizenzen'], ['Void Code']],
})

test('the same rows on other pages are no difference, only named as moved', () => {
  const after = inventory({ basics: [['Uhrzeitformat', 'Sprache'], ['Anzeige']], about: [['Version', 'Lizenzen']], 'void-about': [['Version', 'Lizenzen']] })
  const { rows, sections, counts } = compareInventories(BEFORE, after)
  assert.deepEqual([rows.gone, rows.added], [[], []])
  assert.deepEqual(rows.moved.map(r => r.title), ['Sprache', 'Uhrzeitformat'])
  assert.deepEqual(sections.gone.map(s => s.title), ['App', 'Void Code'])
  assert.deepEqual(counts, { before: 6, after: 6 })
})

test('a missing row, a new one and one that is there less often than before', () => {
  const after = inventory({ general: [['Sprache', 'Neue Zeile'], ['Anzeige']], 'void-about': [['Version', 'Lizenzen', 'Lizenzen']] })
  const { rows } = compareInventories(BEFORE, after)
  assert.deepEqual(rows.gone, [
    { title: 'Uhrzeitformat', before: ['/settings/general'], after: [] },
    { title: 'Version', before: ['/settings/about', '/settings/void-about'], after: ['/settings/void-about'] },
  ])
  assert.deepEqual(rows.added.map(r => r.title), ['Neue Zeile'])
  // Two on one page instead of one on each of two: moved, not missing.
  assert.deepEqual(rows.moved.map(r => r.title), ['Lizenzen'])
  const text = reportText(compareInventories(BEFORE, after))
  assert.match(text, /^Rows: 6 before, 5 now\.\nMissing rows \(2\):\n {2}Uhrzeitformat {3}1 -> 0 {3}before: general {3}now: nowhere/)
  assert.match(text, /Version {3}2 -> 1 {3}before: about, void-about {3}now: void-about/)
})

test('a row whose title names the version is the same row in the next release', () => {
  const run = (about, own) => inventory({ about: [[about]], 'void-about': [[own, 'Void Code']] })
  const before = run('Version0.1.16-void.9', 'Void Code 0.1.16-void.9')
  const { rows } = compareInventories(before, run('Version0.1.16-void.10', 'Void Code 0.1.16-void.10'))
  assert.deepEqual(rows, { gone: [], added: [], moved: [] })
  // The row itself still counts, apart from the one that is only called "Void Code".
  assert.deepEqual(compareInventories(before, run('Version0.1.16-void.10', 'Void Code')).rows.gone.map(r => r.title), ['Void Code <version>'])
})

test('the command: 0 without a loss, 1 with one, 2 when the runs cannot be compared', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-rows-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const write = (name, value) => {
    fs.mkdirSync(path.join(dir, name))
    fs.writeFileSync(path.join(dir, name, 'settings-rows.json'), JSON.stringify(value))
    return path.join(dir, name)
  }
  const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' })
  const before = write('before', BEFORE)
  let r = run(before, path.join(before, 'settings-rows.json'))
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /No row is missing/)
  r = run(before, write('less', inventory({ general: [['Sprache']] })))
  assert.equal(r.status, 1)
  assert.match(r.stdout, /Uhrzeitformat/)
  r = run(before, write('english', inventory({ general: [['Language']] }, 'en')))
  assert.equal(r.status, 2)
  assert.match(r.stderr, /one run was in de, the other in en/)
  // A walk that read nothing must not pass as "nothing is missing".
  r = run(write('empty', inventory({ general: [[]] })), before)
  assert.equal(r.status, 2)
  assert.match(r.stderr, /holds no rows/)
  assert.equal(run(before).status, 2)
  assert.equal(run(before, path.join(dir, 'none')).status, 2)
})

test('the page is read until it no longer changes', async () => {
  const pages = [{ rows: ['A'], sections: [] }, { rows: ['A', 'B'], sections: [] }, { rows: ['A', 'B'], sections: [] }, { rows: ['too late'], sections: [] }]
  let asked = 0
  const js = async code => { assert.equal(code, READ_ROWS); return pages[asked++] }
  assert.deepEqual(await settledRows(js, { pause: 1 }), pages[1])
  assert.equal(asked, 3)
  assert.deepEqual(await settledRows(async () => null, { pause: 1, tries: 2 }), { rows: [], sections: [] })
})

test('what runs in the window is complete on its own', () => {
  const none = { querySelectorAll: () => [] }
  assert.equal(new Function('document', `return ${OPEN_FOLDS}`)(none), 0)
  assert.deepEqual(new Function('document', `return ${READ_ROWS}`)(none), { rows: [], sections: [] })
  // Only closed "Advanced" folds, in either language.
  const clicked = []
  const fold = text => ({ textContent: text, click: () => clicked.push(text) })
  const page = { querySelectorAll: selector => { assert.match(selector, /aria-expanded="false"/); return [fold('Erweitert'), fold('Laufzeit'), fold(' Advanced ')] } }
  assert.equal(new Function('document', `return ${OPEN_FOLDS}`)(page), 2)
  assert.deepEqual(clicked, ['Erweitert', ' Advanced '])
})
