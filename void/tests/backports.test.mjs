// The patches on T3 Code: the tool that applies them in every build, and the list in void/backports.
//   node --test void/tests/backports.test.mjs
import { root } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { addEntry, emptyList, LANGUAGES, run, smallT3, write } from './lib/small-t3.mjs'
import { applyBackports, BACKPORTS, browserInstall, drivesBrowser, fileNames, git, loadBackports, problems, testRuns } from '../apply-backports.mjs'
import { kindOf, runnable, splitPatch, watchedValues } from '../../tools/lib/t3-patch.mjs'

const t3 = smallT3(path.join(root, 't3'))
const TOOL = path.join(import.meta.dirname, '..', 'apply-backports.mjs')
let count = 0
const newList = () => emptyList(path.join(root, `list-${++count}`), t3.base)
/** A clean checkout of the base with a list of its own. */
function setup() {
  const src = path.join(root, `src-${++count}`)
  run(root, 'clone', '-q', '-c', 'core.autocrlf=false', t3.root, src)
  return { src, dir: newList() }
}
const bench = setup().src
/** The change of some files as a patch, on top of other changes. */
function patchOf(files, before = {}) {
  write(bench, before)
  run(bench, 'add', '-A')
  write(bench, files)
  const patch = git(bench, ['diff', '--binary', '--full-index', '--no-renames']).stdout
  run(bench, 'reset', '-q', '--hard')
  return patch
}
const status = src => run(src, 'status', '--porcelain')
const three = { 'apps/server/src/run.ts': s => s.replace('run3 = 3', 'run3 = 30') }
const first = patchOf(three)
// Builds on the first one: its context names run3 = 30.
const second = patchOf({ 'apps/server/src/run.ts': s => s.replace('run4 = 4', 'run4 = 40') }, three)

test('an empty list leaves the checkout exactly as T3 Code made it', () => {
  const { src, dir } = setup()
  assert.deepEqual(applyBackports(src, { dir }), [])
  assert.equal(status(src), '')
})

test('patches go in one after the other, each its code and then its tests, texts in all eleven languages', () => {
  const { src, dir } = setup()
  addEntry(dir, { id: '0001', pr: 5, testFiles: ['apps/server/src/run.test.ts'] }, {
    code: first,
    tests: patchOf({ 'apps/server/src/run.test.ts': s => s.replace('runTest3 = 3', 'runTest3 = 30') }),
    texts: { 'apps/web': Object.fromEntries(LANGUAGES.map(l => [l, { bye: ['Bye ', ['name']], hello: `${l} again` }])), 'apps/desktop': { de: { off: 'Aus' }, en: { off: 'Off' } } },
  })
  addEntry(dir, { id: '0002', pr: null, commit: null, kind: 'own', needs: ['0001'] }, { code: second })
  assert.equal(applyBackports(src, { dir }).length, 2)
  const source = fs.readFileSync(path.join(src, 'apps/server/src/run.ts'), 'utf8')
  assert.match(source, /run3 = 30;\nconst run4 = 40;/)
  assert.match(fs.readFileSync(path.join(src, 'apps/server/src/run.test.ts'), 'utf8'), /runTest3 = 30/)
  for (const language of LANGUAGES) {
    const catalog = JSON.parse(fs.readFileSync(path.join(src, 'apps/web/src/i18n/translations', `${language}.json`), 'utf8'))
    assert.deepEqual(catalog, { hello: `${language} again`, bye: ['Bye ', ['name']] }, language)
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(src, 'apps/desktop/src/i18n/translations/de.json'), 'utf8')), { hello: 'de: Hello', off: 'Aus' })
  // A second time on the same folder: refused, nothing is applied twice.
  assert.throws(() => applyBackports(src, { dir }), /not clean/)
})

test('--upto stops after a patch', () => {
  const { src, dir } = setup()
  addEntry(dir, { id: '0001' }, { code: first })
  addEntry(dir, { id: '0002' }, { code: second })
  applyBackports(src, { dir, upto: '0001' })
  assert.match(fs.readFileSync(path.join(src, 'apps/server/src/run.ts'), 'utf8'), /run3 = 30;\nconst run4 = 4;/)
  assert.throws(() => applyBackports(src, { dir, upto: '0009' }), /no patch 0009/)
})

test('a patch that does not fit stops everything before anything is written, and names itself and the file', () => {
  const { src, dir } = setup()
  addEntry(dir, { id: '0001', title: 'fix: fits' }, { code: first, texts: { 'apps/web': { de: { x: 'x' }, en: { x: 'x' } } } })
  addEntry(dir, { id: '0002', pr: 77, title: 'fix: the other one' }, { code: first })
  assert.throws(() => applyBackports(src, { dir }), e => /0002-77\.patch \(fix: the other one\) does not fit, nothing written/.test(e.message) && /apps\/server\/src\/run\.ts/.test(e.message))
  assert.equal(status(src), '')
  // A catalog that is not there is noticed before the patches go in.
  const other = setup()
  addEntry(other.dir, { id: '0001' }, { code: first, texts: { 'apps/web': { de: { x: 'x' }, it: { x: 'x' } } } })
  assert.throws(() => applyBackports(other.src, { dir: other.dir }), /no catalog .*it\.json/)
  assert.equal(status(other.src), '')
})

test('another version of T3 Code is refused', () => {
  const { src, dir } = setup()
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'backports.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, 'backports.json'), JSON.stringify({ ...data, base: { ...data.base, commit: 'b'.repeat(40) } }))
  assert.throws(() => applyBackports(src, { dir }), /the patches are for v0\.1\.16 \(b{40}\)/)
})

test('a folder inside the checkout is refused: git would leave out everything around it without a word', () => {
  const { src, dir } = setup()
  addEntry(dir, { id: '0001' }, { code: first })
  assert.throws(() => applyBackports(path.join(src, 'apps/web'), { dir }), /apps\/web\/ is a folder inside a checkout/)
  assert.equal(status(src), '')
})

test('--only applies nothing outside a folder, so a checkout of only that folder works', () => {
  const { src, dir } = setup()
  addEntry(dir, { id: '0001' }, { code: patchOf({ ...three, 'native/resource-monitor/src/main.rs': 'fn main() { loop {} }\n' }), texts: { 'apps/web': { de: { x: 'x' }, en: { x: 'x' } } } })
  addEntry(dir, { id: '0002' }, { code: second })
  // As on GitHub's Windows, where git writes CRLF unless .gitattributes says otherwise, and that is not checked out here.
  run(src, 'config', 'core.autocrlf', 'true')
  run(src, 'sparse-checkout', 'set', '--no-cone', 'native/resource-monitor/')
  assert.ok(!fs.existsSync(path.join(src, 'apps')))
  applyBackports(src, { dir, only: 'native/resource-monitor' })
  assert.equal(status(src), 'M native/resource-monitor/src/main.rs')
  assert.equal(fs.readFileSync(path.join(src, 'native/resource-monitor/src/main.rs'), 'utf8'), 'fn main() { loop {} }\n')
  assert.ok(!fs.existsSync(path.join(src, 'apps')))
})

test('a list that does not hold together is refused', () => {
  const wrong = (entries, pattern) => {
    const dir = newList()
    for (const [entry, files] of entries) addEntry(dir, entry, files)
    assert.throws(() => loadBackports(dir), pattern)
  }
  const code = 'x'
  wrong([[{ id: '0001', needs: ['0007'] }, { code }]], /0001: needs 0007/)
  wrong([[{ id: '0001', needs: ['0002'] }, { code }], [{ id: '0002' }, { code }]], /0001: needs 0002/)
  wrong([[{ id: '0001' }, { code }], [{ id: '0001' }, { code }]], /0001: listed twice/)
  wrong([[{ id: '0002' }, { code }], [{ id: '0001' }, { code }]], /0001: comes after 0002/)
  wrong([[{ id: '0001' }, {}]], /0001-1\.patch is missing/)
  wrong([[{ id: '0001', tests: 'skipped' }, { code }]], /testsWhy/)
  wrong([[{ id: '0001', tests: 'own' }, { code }]], /0001-1\.tests\.patch is missing/)
  wrong([[{ id: '0001', kind: 'own' }, { code }]], /null for both/)
  wrong([[{ id: '0001', commit: 'abc' }, { code }]], /full commit/)
  wrong([[{ id: '0001', why: '' }, { code }]], /title and why/)
  const dir = newList()
  fs.writeFileSync(path.join(dir, '0003-9.patch'), 'x')
  assert.throws(() => loadBackports(dir), /0003-9\.patch belongs to no entry/)
})

test('the command: an error is one message and exit code 1', () => {
  const { src } = setup()
  const r = spawnSync(process.execPath, [TOOL, src], { encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /^The checkout is at [0-9a-f]{40}, the patches are for v0\.1\.16/)
  assert.equal(spawnSync(process.execPath, [TOOL], { encoding: 'utf8' }).status, 1)
  assert.equal(spawnSync(process.execPath, [TOOL, src, '--only'], { encoding: 'utf8' }).status, 1)
})

test("T3 Code's tests start in the folder their settings are in", () => {
  assert.deepEqual(testRuns([]), [])
  assert.deepEqual(testRuns(['apps/server/src/a.test.ts', 'packages/shared/src/b.test.ts', 'apps/web/src/c.test.tsx', 'apps/server/src/d.test.ts', 'apps/server/src/a.test.ts', 'apps/web/src/f.browser.test.tsx', 'apps/desktop/src/e.test.ts']), [
    ['apps/server', ['test', 'run', 'src/a.test.ts', 'src/d.test.ts']],
    ['.', ['test', 'run', 'packages/shared/src/b.test.ts', 'apps/desktop/src/e.test.ts']],
    ['apps/web', ['test', 'run', '--project', 'unit', 'src/c.test.tsx']],
    ['apps/web', ['test', 'run', '--project', 'browser', '--retry=2', 'src/f.browser.test.tsx']],
  ])
})

test('the browser is fetched only for tests that drive a real page', () => {
  const folder = path.join(root, 'browser')
  // apps/web has a folder named like the first word of the command.
  write(folder, { 'test/a.ts': '', 'src/page.test.ts': 'const browser = await chromium.launch({ headless: true })\n', 'src/plain.test.ts': 'launch()\n' })
  assert.equal(drivesBrowser(folder, ['test', 'run', 'src/plain.test.ts', 'src/page.test.ts']), true)
  assert.equal(drivesBrowser(folder, ['test', 'run', 'src/plain.test.ts', 'src/gone.test.ts']), false)
  assert.equal(drivesBrowser(folder, ['test', 'run', '--project', 'browser', 'src/part.browser.test.tsx']), true)
  assert.equal(browserInstall(folder)[1], 'playwright-core')
  write(folder, { 'node_modules/playwright/cli.js': '' })
  assert.equal(browserInstall(folder)[1], 'playwright')
})

// ---- The real list

test('every test file that comes with a fix runs before a release', () => {
  for (const p of loadBackports().patches) {
    const file = path.join(BACKPORTS, fileNames(p).tests)
    const there = fs.existsSync(file) ? splitPatch(fs.readFileSync(file, 'latin1')).filter(part => !part.deleted && runnable(part.file)).map(part => part.file) : []
    assert.deepEqual(p.testFiles, there, `${p.id}: testFiles`)
  }
})

test('release.yml: the fixes whose tests only Windows can run are tested there', () => {
  const workflow = fs.readFileSync(path.join(import.meta.dirname, '..', '..', '.github', 'workflows', 'release.yml'), 'utf8')
  const job = /^  windows-fixes:\n[\s\S]*?(?=^  \S)/m.exec(workflow)[0]
  const tests = [...job.matchAll(/^ +only (\S+) '([^']+)'$/gm)].map(([, file, name]) => ({ file, name }))
  assert.equal(tests.length, 4)
  // Whole files: the ones with the links between folders, and how the background service takes an update.
  assert.match(job, /^ +whole src\/vcs\/checkpointFolderLinks\.test\.ts 14$/m)
  assert.match(job, /numPassedTests === r\.numTotalTests/)
  assert.match(job, /^ +vp test run src\/serviceLauncher\.test\.ts$/m)
  // -t with a name nobody has skips every test and ends with 0: the job counts the ones that ran itself.
  assert.match(job, /numPassedTests[\s\S]*process\.exit\(n === 1 \? 0 : 1\)/)
  const lines = loadBackports().patches.map(p => path.join(BACKPORTS, fileNames(p).tests)).filter(f => fs.existsSync(f)).map(f => fs.readFileSync(f, 'utf8'))
  for (const { file, name } of tests) {
    const patch = lines.find(text => text.split('\n').some(line => line.startsWith('+') && line.includes(name)))
    assert.ok(patch, `no patch brings a test named "${name}"`)
    assert.ok(patch.includes(` b/apps/server/${file}\n`), `the job does not start the file of "${name}"`)
  }
  assert.match(workflow, /^    name: Publish\n    needs: \[.*windows-fixes.*\]$/m)
})

test('void/backports: every file has an entry and every entry its files, and nothing is in there that Void Code never takes', () => {
  const data = JSON.parse(fs.readFileSync(path.join(BACKPORTS, 'backports.json'), 'utf8'))
  assert.deepEqual(problems(data, BACKPORTS), [])
  assert.deepEqual(data.base, { tag: 'v0.1.16', commit: '64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff' }, 'Void Code stays on this version for good')
  for (const p of data.patches) {
    const names = fileNames(p)
    for (const [name, kind] of [[names.code, 'code'], [names.tests, 'test']]) {
      const file = path.join(BACKPORTS, name)
      if (!fs.existsSync(file)) continue
      for (const part of splitPatch(fs.readFileSync(file, 'latin1'))) assert.equal(kindOf(part.file), kind, `${name}: ${part.file}`)
    }
    const texts = path.join(BACKPORTS, names.texts)
    if (fs.existsSync(texts)) for (const [app, all] of Object.entries(JSON.parse(fs.readFileSync(texts, 'utf8')))) {
      assert.deepEqual(Object.keys(all.en ?? {}).filter(key => all.de?.[key] === undefined), [], `${names.texts}: ${app} without German`)
    }
  }
  const release = JSON.parse(fs.readFileSync(path.join(BACKPORTS, '../../release.json'), 'utf8'))
  assert.equal(release.upstream, data.base.tag, 'release.json names the same T3 Code, for the README and the tours')
})

test('the versions to watch are those of the patched T3 Code', { skip: !process.env.T3_CHECKOUT && 'set T3_CHECKOUT' }, () => {
  const { electronEnd, ...watch } = loadBackports().watch
  assert.match(electronEnd, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(watchedValues(file => fs.readFileSync(path.join(process.env.T3_CHECKOUT, file), 'utf8')), watch)
})
