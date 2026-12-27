// Z2 picture comparison (tools/compare-screens.mjs), Z3 language check (tools/lib/screens.mjs, void/untranslated.mjs).
//   node --test void/tests/screens.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  compareDirs, comparePictures, decodePng, encodePng, findBaseline, formatPercent, summaryTable,
} from '../../tools/compare-screens.mjs'
import { VIEWS, WIDTHS, germanHits, germanTexts, languageFindings, serverTexts, shotName, textMatcher } from '../../tools/lib/screens.mjs'
import { AREAS } from '../../tools/lib/settings-menu.mjs'
import { added, flatText, summary, untranslated } from '../untranslated.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const COMPARE = path.join(HERE, '..', '..', 'tools', 'compare-screens.mjs')
const UNTRANSLATED = path.join(HERE, '..', 'untranslated.mjs')

function picture(width, height, paint = () => [255, 255, 255, 255]) {
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) Buffer.from(paint(x, y)).copy(data, (y * width + x) * 4)
  return { width, height, data }
}

const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-screens-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('PNG: written and read back pixel for pixel', () => {
  const p = picture(7, 5, (x, y) => [x * 30, y * 50, (x + y) * 10, 255 - x])
  const back = decodePng(encodePng(p))
  assert.equal(back.width, 7)
  assert.equal(back.height, 5)
  assert.ok(back.data.equals(p.data))
})

test('PNG: RGB with every filter type, as Chrome writes them', () => {
  // One line per filter (0 none, 1 sub, 2 up, 3 average, 4 Paeth), built by hand: all decode to the same colours.
  const width = 3, height = 5, rows = []
  const pixel = (x, y) => [10 + x * 40, 20 + y * 30, 200 - x * 20]
  const raw = Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => pixel(x, y)).flat())
  for (let y = 0; y < height; y++) {
    const line = raw[y], prev = y ? raw[y - 1] : new Array(width * 3).fill(0)
    const enc = line.map((v, i) => {
      const a = i >= 3 ? line[i - 3] : 0, b = prev[i], c = i >= 3 ? prev[i - 3] : 0
      const pred = [0, a, b, (a + b) >> 1, (() => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c })()][y]
      return (v - pred) & 0xff
    })
    rows.push(Buffer.from([y, ...enc]))
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2
  const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length); h.write(type, 4, 'latin1'); return Buffer.concat([h, data, Buffer.alloc(4)]) }
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
  const back = decodePng(png)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const o = (y * width + x) * 4
    assert.deepEqual([...back.data.subarray(o, o + 4)], [...pixel(x, y), 255], `pixel ${x},${y}`)
  }
})

test('same pictures differ by 0 %, one changed pixel in a hundred by 1 %', () => {
  const a = picture(10, 10)
  assert.equal(comparePictures(a, picture(10, 10)).percent, 0)
  const b = picture(10, 10, (x, y) => (x === 3 && y === 4 ? [0, 0, 0, 255] : [255, 255, 255, 255]))
  const r = comparePictures(a, b)
  assert.equal(r.changed, 1)
  assert.equal(r.percent, 1)
  // The difference picture marks it red.
  const o = (4 * 10 + 3) * 4
  assert.deepEqual([...r.diff.data.subarray(o, o + 4)], [230, 40, 40, 255])
  // Antialiasing noise below the threshold is no change.
  assert.equal(comparePictures(a, picture(10, 10, () => [245, 250, 240, 255])).changed, 0)
  // Another size: 100 %, no difference picture.
  assert.deepEqual(comparePictures(a, picture(12, 10)), { percent: 100, changed: 120, sizeChanged: true, diff: null })
})

test('folders: compared by name, new and gone ones named, difference pictures only where something changed', t => {
  const root = tmp(t)
  const [base, current, diff] = ['base', 'current', 'diff'].map(d => path.join(root, d))
  fs.mkdirSync(base); fs.mkdirSync(current)
  fs.writeFileSync(path.join(base, 'same-1280.png'), encodePng(picture(4, 4)))
  fs.writeFileSync(path.join(current, 'same-1280.png'), encodePng(picture(4, 4)))
  fs.writeFileSync(path.join(base, 'changed-900.png'), encodePng(picture(4, 4)))
  fs.writeFileSync(path.join(current, 'changed-900.png'), encodePng(picture(4, 4, x => (x === 0 ? [0, 0, 0, 255] : [255, 255, 255, 255]))))
  fs.writeFileSync(path.join(current, 'new-600.png'), encodePng(picture(4, 4)))
  fs.writeFileSync(path.join(base, 'gone-600.png'), encodePng(picture(4, 4)))
  const rows = compareDirs(base, current, diff)
  assert.deepEqual(rows.map(r => [r.name, r.state, r.percent]), [
    ['changed-900.png', 'compared', 25], ['new-600.png', 'new', undefined], ['same-1280.png', 'compared', 0], ['gone-600.png', 'gone', undefined],
  ])
  assert.deepEqual(fs.readdirSync(diff), ['changed-900.png'])
  const table = summaryTable(rows, { title: 'Bildvergleich Deutsch' })
  assert.match(table, /^### Bildvergleich Deutsch\n/)
  assert.match(table, /\| changed-900\.png \| 25,00 % \|/)
  assert.match(table, /\| new-600\.png \| neu, kein Vergleich \|/)
  assert.match(table, /\| gone-600\.png \| fehlt jetzt \|/)
  assert.equal(formatPercent(0.001), '< 0,01 %')
})

test('the command never fails a build: without a base it says so, a broken picture is reported', t => {
  const root = tmp(t)
  const current = path.join(root, 'current')
  fs.mkdirSync(current)
  fs.writeFileSync(path.join(current, 'thread-1280.png'), encodePng(picture(3, 3)))
  const summaryFile = path.join(root, 'summary.md')
  let r = spawnSync(process.execPath, [COMPARE, 'compare', path.join(root, 'none'), current, path.join(root, 'diff'), '--summary', summaryFile], { encoding: 'utf8' })
  assert.equal(r.status, 0)
  assert.match(fs.readFileSync(summaryFile, 'utf8'), /Kein Vergleich: Es gibt noch keine Vergleichsbasis/)
  const base = path.join(root, 'base')
  fs.mkdirSync(base)
  fs.writeFileSync(path.join(base, 'thread-1280.png'), 'not a png')
  r = spawnSync(process.execPath, [COMPARE, 'compare', base, current, path.join(root, 'diff')], { encoding: 'utf8' })
  assert.equal(r.status, 0)
  assert.match(r.stdout, /Fehler: not a PNG/)
})

test('the base: the last run that published, else the last successful one with pictures', () => {
  const runs = { workflow_runs: [{ id: 30 }, { id: 20 }, { id: 10 }, { id: 5 }] }
  const artifacts = { 30: ['screens-en'], 20: ['screens-de'], 10: ['screens-de'], 5: [] }
  const published = { 20: false, 10: true }
  const api = ([url]) => {
    if (url.includes('/workflows/')) return runs
    const id = Number(/runs\/(\d+)/.exec(url)[1])
    if (url.endsWith('artifacts?per_page=100')) return { artifacts: (artifacts[id] ?? []).map(name => ({ name, expired: false })) }
    return { jobs: [{ name: 'Publish', conclusion: published[id] ? 'success' : 'skipped' }] }
  }
  assert.deepEqual(findBaseline({ lang: 'de', api }), { id: '10', published: true })
  published[10] = false
  assert.deepEqual(findBaseline({ lang: 'de', api }), { id: '20', published: false })
  assert.deepEqual(findBaseline({ lang: 'de', exclude: '20', api }), { id: '10', published: false })
  assert.equal(findBaseline({ lang: 'fr', api }), null)
})

test('views and widths: three widths, Void Code pages marked, names stable', () => {
  assert.deepEqual(WIDTHS, [1280, 900, 600])
  assert.equal(shotName('computer-use', 600), 'computer-use-600.png')
  assert.ok(VIEWS.find(v => v.id === 'computer-use').voidPage)
  for (const id of ['new-thread', 'thread', 'sidebar', 'appearance', 'settings-general', 'settings-models', 'settings-sidebar', 'skills', 'void-about']) assert.ok(VIEWS.some(v => v.id === id), id)
  assert.equal(new Set(VIEWS.map(v => v.id)).size, VIEWS.length)
  // Every settings page in the pictures is one of the menu.
  const tabs = AREAS.flatMap(area => area.tabs.map(tab => `#${tab.path}`))
  for (const { id, hash } of VIEWS) if (hash?.startsWith('#/settings/')) assert.ok(tabs.includes(hash), id)
})

test('catalog texts on screen: whole lines, placeholders, long texts inside a line', () => {
  const match = textMatcher(['Open', 'Resumed thread', '{count} files changed', 'Run interrupted before provider start'])
  assert.deepEqual(match('Öffnen\nResumed thread\n3 files changed'), ['Resumed thread', '{count} files changed'])
  // Short words never inside a line, long ones do.
  assert.deepEqual(match('Open in Telegram'), [])
  assert.deepEqual(match('Lauf unterbrochen · Run interrupted before provider start'), ['Run interrupted before provider start'])
  assert.deepEqual(match(''), [])
})

test('German on an English page: umlauts, ß, or a whole German line of ours', () => {
  assert.deepEqual(germanHits('Extensions\nTurn on\nGrößer\nErweiterungen', ['Erweiterungen']), ['Größer', 'Erweiterungen'])
  assert.deepEqual(germanHits('Extensions\nTurn on', ['Erweiterungen']), [])
  const de = germanTexts()
  assert.ok(de.includes('Lizenzen'))
  assert.ok(!de.includes('Token Optimizer'))
})

test('findings: what fails and what is only reported', () => {
  const untranslatedMatch = textMatcher(['Some new T3 text'])
  const serverMatch = textMatcher(['Resumed thread'])
  const t3 = { id: 'thread' }, ours = { id: 'computer-use', voidPage: true }
  let f = languageFindings({ lang: 'de', view: t3, visible: 'Some new T3 text', untranslatedMatch, serverMatch, german: [] })
  assert.deepEqual(f, { failures: [], report: ['thread: Some new T3 text'] })
  f = languageFindings({ lang: 'de', view: t3, visible: 'Resumed thread', untranslatedMatch, serverMatch, german: [] })
  assert.deepEqual(f.failures, ['thread: server text left in English: Resumed thread'])
  f = languageFindings({ lang: 'de', view: ours, visible: 'Some new T3 text', untranslatedMatch, serverMatch, german: [] })
  assert.deepEqual(f, { failures: ['computer-use: English on a Void Code page: Some new T3 text'], report: [] })
  f = languageFindings({ lang: 'en', view: ours, visible: 'Erweiterungen', untranslatedMatch, serverMatch, german: ['Erweiterungen'] })
  assert.deepEqual(f.failures, ['computer-use: German on an English page: Erweiterungen'])
  f = languageFindings({ lang: 'en', view: t3, visible: 'Erweiterungen', untranslatedMatch, serverMatch, german: ['Erweiterungen'] })
  assert.deepEqual(f.failures, [])
})

test('server texts come from serverTexts.ts once it exists', t => {
  const dir = tmp(t)
  assert.deepEqual(serverTexts(path.join(dir, 'none.ts')), [])
  const file = path.join(dir, 'serverTexts.ts')
  fs.writeFileSync(file, 'const TEXTS = {\n  "Resumed thread": msg("Resumed thread"),\n  "Codex CLI is not signed in. \\"x\\"": msg("y"),\n}\n')
  assert.deepEqual(serverTexts(file), ['Resumed thread', 'Codex CLI is not signed in. "x"'])
})

test('catalog check: English texts without a German entry', () => {
  assert.equal(flatText([['name'], ' is on.']), '{name} is on.')
  const en = { a: 'Hello', b: [['n'], ' files'], c: '{x}', d: 'Done', e: 'Hello' }
  assert.deepEqual(untranslated(en, { d: 'Fertig' }), ['{n} files', 'Hello'])
  assert.match(summary([]), /Alle Texte haben einen deutschen Eintrag/)
  assert.match(summary(['A', 'B']), /2 Texte ohne deutschen Eintrag[\s\S]*<details>[\s\S]*- A\n- B/)
  assert.match(summary(Array.from({ length: 5 }, (_, i) => `T${i}`), 2), /… und 3 weitere/)
})

test('catalog check: only what a new version adds without German (--base)', t => {
  assert.deepEqual(added(['A', 'B', 'C'], ['B']), ['A', 'C'])
  const dir = tmp(t)
  const catalog = (name, en, de) => {
    const d = path.join(dir, name, 'apps/web/src/i18n/translations')
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, 'en.json'), JSON.stringify(en))
    fs.writeFileSync(path.join(d, 'de.json'), JSON.stringify(de))
  }
  catalog('old', { a: 'Old text', b: 'Done' }, { b: 'Fertig' })
  catalog('new', { a: 'Old text', b: 'Done', c: 'New text', d: 'Also new' }, { b: 'Fertig', d: 'Auch neu' })
  const out = path.join(dir, 'list.json')
  const run = spawnSync(process.execPath, [UNTRANSLATED, path.join(dir, 'new'), '--base', path.join(dir, 'old'), '--out', out], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), ['New text'])
  assert.match(run.stdout, /1 texts of T3 Code without German/)
  const all = spawnSync(process.execPath, [UNTRANSLATED, path.join(dir, 'new')], { encoding: 'utf8' })
  assert.match(all.stdout, /2 texts of T3 Code without German/)
})
