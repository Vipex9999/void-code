// Taking a fix of T3 Code over (tools/t3-backport.mjs), on a small repository of its own.
//   node --test void/tests/t3-backport.test.mjs
import { root } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { catalogs, emptyList, LANGUAGES, lines, run, smallT3, write } from './lib/small-t3.mjs'
import { applyBackports } from '../apply-backports.mjs'
import { check, drop, own, take, Unfinished } from '../../tools/t3-backport.mjs'
import { kindOf, ourLines, phoneKind, pullRequest, splitPatch } from '../../tools/lib/t3-patch.mjs'

// The tool's throwaway folders, in a folder of this run: another run of it, or the tool itself, has its own in the usual one.
const temp = path.join(root, 'temp')
fs.mkdirSync(temp)
for (const name of ['TMPDIR', 'TMP', 'TEMP']) process.env[name] = temp

const t3 = smallT3(path.join(root, 't3'))
const RUN = 'apps/server/src/run.ts', TEST = 'apps/server/src/run.test.ts', REGISTRY = 'apps/server/src/persistence/Migrations.ts'
const swap = (from, to) => text => { assert.ok(text.includes(from), from); return text.replace(from, to) }

// T3 Code's main after our version, in this order.
const clean = t3.commit({ [RUN]: swap('run1 = 1;', 'run1 = 100;'), [TEST]: swap('runTest1 = 1;', 'runTest1 = 100;'), 'apps/mobile/src/phone.ts': lines('phone', 3), 'docs/run.md': 'Now\n' }, 'fix(server): one is a hundred (#101)')
const follow = t3.commit({ [RUN]: swap('run2 = 2;', 'run2 = 200;') }, 'fix(server): two follows (#102)')
const wording = t3.commit({ 'apps/web/src/page.tsx': swap('page1 = 1;', 'page1 = "Good night";'), ...catalogs('apps/web', { night: 'Good night', hello: 'Hello you' }) }, 'feat(web): says good night (#103)')
const noGerman = t3.commit({ 'apps/web/src/page.tsx': swap('page9 = 9;', 'page9 = "Fresh";'), ...catalogs('apps/web', { fresh: 'Fresh' }, LANGUAGES.filter(l => l !== 'de')) }, 'feat(web): says fresh (#104)')
const elsewhere = t3.commit({ 'apps/web/src/page.tsx': swap('page5 = 5;', 'page5 = "Good night";') }, 'fix(web): good night here too (#105)')
const newer = t3.commit({ [RUN]: swap('run8 = 8;', 'run8 = later();'), [TEST]: swap('runTest8 = 8;', 'runTest8 = later();') }, 'refactor(server): eight comes later (#106)')
const conflict = t3.commit({ [RUN]: swap('run8 = later();', 'run8 = later(1);'), [TEST]: swap('runTest8 = later();', 'runTest8 = later(1);'), 'apps/server/src/added.ts': 'export const added = 1;\n' }, 'fix(server): eight is called with one (#107)')
const other = t3.commit({
  [REGISTRY]: text => text.replace('\n\nconst', '\nimport Migration0136 from "./Migrations/136_Other.ts";\n\nconst').replace('\n] as', '\n  [136, "Other", Migration0136],\n] as'),
  'apps/server/src/persistence/Migrations/136_Other.ts': 'sql`CREATE INDEX IF NOT EXISTS other ON t(a)`;\n',
}, 'perf(server): an index (#108)')
const migration = t3.commit({
  'apps/server/src/old.ts': swap('old1 = 1;', 'old1 = mode;'),
  [REGISTRY]: text => text.replace('\n\nconst', '\nimport Migration0137 from "./Migrations/137_Mode.ts";\n\nconst').replace('\n] as', '\n  [137, "Mode", Migration0137],\n] as'),
  'apps/server/src/persistence/Migrations/137_Mode.ts': 'sql`ALTER TABLE t ADD COLUMN mode TEXT`;\n',
}, 'fix(server): a mode (#109)')
const rewritten = t3.commit({ 'apps/server/src/persistence/Migrations/135_Last.ts': 'export default 2;\n' }, 'fix(server): the last migration again (#114)')
const phone = t3.commit({ 'apps/mobile/src/phone.ts': lines('call') }, 'fix(mobile): calls (#110)')
const foreign = t3.commit({ [RUN]: swap('run8 = later(1);', 'run8 = later(2);') }, 'fix(server): eight is called with two (#111)')
t3.commit({ [RUN]: swap('run2 = 200;', 'run2 = 2;') }, 'revert(server): two follows (#102) (#112)')
const helper = t3.commit({ [RUN]: swap('const run5', 'const holdsRuntime = 1;\nconst run5') }, 'refactor(server): a helper (#115)')
const uses = t3.commit({ [RUN]: text => `${text}// holdsNothing\nconst last = holdsRuntime;\n` }, 'fix(server): asks the helper (#116)')
run(t3.root, 'checkout', '-q', '-b', 'aside')
const aside = t3.commit({ [RUN]: swap('run0 = 0;', 'run0 = 1;') }, 'fix: never merged (#113)')
run(t3.root, 'checkout', '-q', 'main')

let count = 0
const newList = watch => emptyList(path.join(root, `list-${++count}`), t3.base, watch)
const listOf = dir => JSON.parse(fs.readFileSync(path.join(dir, 'backports.json'), 'utf8')).patches
/** take with the small repository and Void Code's anchors left out; `said` collects what it prints. */
function options(dir, more = {}) {
  const said = []
  return { said, repo: t3.root, dir, why: 'It works.', probe: () => [], say: line => said.push(line), ...more }
}
function unfinished(run, pattern) {
  let error
  assert.throws(run, e => { error = e; return e instanceof Unfinished && pattern.test(e.message) })
  assert.ok(fs.existsSync(error.folder))
  return error.folder
}
/** The list on a clean checkout, the way the build does it. */
function built(dir) {
  const src = path.join(root, `built-${++count}`)
  run(root, 'clone', '-q', '-c', 'core.autocrlf=false', t3.root, src)
  run(src, 'checkout', '-q', t3.base)
  applyBackports(src, { dir })
  return file => fs.readFileSync(path.join(src, file), 'utf8')
}
const leftovers = () => fs.readdirSync(temp).filter(name => name.startsWith('void-backport-')).length

test('what is code, what is a test, what stays with T3 Code', () => {
  for (const [file, kind] of Object.entries({
    'apps/server/src/a.ts': 'code', 'apps/web/src/i18n/useGt.ts': 'code', 'pnpm-lock.yaml': 'code', 'patches/x.patch': 'code',
    'apps/server/src/a.test.ts': 'test', 'apps/server/src/story/a.story.ts': 'test', 'apps/web/src/b.browser.test.tsx': 'test',
    'apps/web/src/i18n/translations/de.json': 'text', 'apps/desktop/src/i18n/translations/pt-BR.json': 'text',
    'apps/mobile/src/a.ts': 'phone', 'apps/mobile/src/i18n/translations/de.json': 'phone', 'apps/mobile/README.md': 'never', 'apps/mobile-nitro/a.ts': 'never', 'packages/mobile-ui/a.ts': 'never', 'apps/marketing/a.astro': 'never',
    'infra/relay/a.ts': 'never', 'docs/a.ts': 'never', '.github/workflows/ci.yml': 'never', 'apps/server/README.md': 'never', 'apps/web/_gt/x.json': 'never',
  })) assert.equal(kindOf(file), kind, file)
  for (const [file, kind] of Object.entries({
    'apps/mobile/src/a.tsx': 'code', 'apps/mobile/src/a.android.tsx': 'code', 'apps/mobile/modules/x/android/src/X.kt': 'code', 'apps/mobile/src/a.test.ts': 'test',
    'apps/mobile/src/i18n/translations/de.json': 'text', 'apps/mobile/src/a.ios.ts': 'ios', 'apps/mobile/modules/x/ios/X.swift': 'ios',
  })) assert.equal(phoneKind(file), kind, file)
  assert.equal(pullRequest('revert(server): it (#61232, #61457) (#62672)'), 62672)
  assert.equal(pullRequest('fix: no number'), null)
})

test('a patch falls into its files, also with unusual names and pictures', () => {
  const parts = splitPatch('diff --git a/a b.ts b/a b.ts\n--- a/a b.ts\n+++ b/a b.ts\n@@ -1 +1 @@\n-diff --git a/x b/x\n+y\n'
    + 'diff --git "a/\\303\\274.ts" "b/\\303\\274.ts"\nnew file mode 100644\n'
    + 'diff --git a/p.png b/p.png\ndeleted file mode 100644\nGIT binary patch\nliteral 0\nHcmV?d00001\n')
  assert.deepEqual(parts.map(p => [p.file, p.added, p.deleted]), [['a b.ts', false, false], ['ü.ts', true, false], ['p.png', false, true]])
  assert.deepEqual(ourLines(parts, () => 'x\n  diff --git a/x b/x\n'), { ours: 1, all: 1 })
})

test('a fix that fits: code and tests apart, the phone app and papers left out, and the list says all about it', () => {
  const dir = newList(), before = leftovers()
  const o = options(dir)
  take(clean.slice(0, 10), o)
  assert.deepEqual(listOf(dir), [{
    id: '0001', pr: 101, commit: clean, kind: 'fix', title: 'fix(server): one is a hundred', why: 'It works.', needs: [], adapted: false, testFiles: [TEST], tests: 'own',
  }])
  assert.deepEqual(fs.readdirSync(dir).sort(), ['0001-101.patch', '0001-101.tests.patch', 'LICENSE', 'backports.json'])
  assert.ok(o.said.some(line => /Left out: .*phone\.ts.*docs\/run\.md/.test(line)))
  const file = built(dir)
  assert.match(file(RUN), /run1 = 100;/)
  assert.match(file(TEST), /runTest1 = 100;/)
  assert.equal(file('docs/run.md'), 'How it runs\n')
  assert.equal(leftovers(), before, 'the throwaway folder is gone')
  assert.equal(run(t3.root, 'status', '--porcelain'), '')
  assert.throws(() => take(clean, options(dir)), /in the list already, as 0001/)

  // The next one names the first as needed: without it, it no longer fits. And its later revert is named.
  const next = options(dir)
  take(follow, next)
  assert.deepEqual(listOf(dir)[1].needs, ['0001'])
  assert.ok(next.said.some(line => /later commit of T3 Code: .*revert\(server\)/.test(line)))
  assert.throws(() => drop('0001', options(dir)), /0002 needs 0001/)
  drop('0002', options(dir))
  drop('0001', options(dir))
  assert.deepEqual(fs.readdirSync(dir).sort(), ['LICENSE', 'backports.json'])
  assert.deepEqual(listOf(dir), [])
})

test('texts come in every language, also those T3 Code wrote for another place later than our version', () => {
  const dir = newList()
  take(wording, options(dir))
  const texts = JSON.parse(fs.readFileSync(path.join(dir, 'i18n/0001.json'), 'utf8'))
  assert.deepEqual(Object.keys(texts['apps/web']).sort(), [...LANGUAGES].sort())
  assert.deepEqual(texts['apps/web'].de, { hello: 'de: Hello you', night: 'de: Good night' })
  assert.equal(listOf(dir)[0].kind, 'feature')
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '0001-103.patch'), 'utf8'), /translations/)
  assert.match(built(dir)('apps/web/src/i18n/translations/pt-BR.json'), /"night": "pt-BR: Good night"/)
  // This one changes no catalog, but shows a text our version does not have.
  const second = newList()
  take(elsewhere, options(second))
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(second, 'i18n/0001.json'), 'utf8'))['apps/web'].de, { night: 'de: Good night' })
})

test('a fix that fits but uses what T3 Code wrote after our version says so', () => {
  const dir = newList(), o = options(dir)
  take(uses, o)
  assert.deepEqual(o.said.filter(line => /does not have/.test(line)), ['Look closely: apps/server/src/run.ts uses what our version of it does not have: holdsRuntime'])
  // With the commit that brings it, there is nothing to say.
  const both = newList(), after = options(both)
  take(helper, options(both))
  take(uses, after)
  assert.ok(!after.said.some(line => /does not have/.test(line)))
})

test('a text without German is not taken over, and nothing is left behind', () => {
  const dir = newList(), before = leftovers()
  assert.throws(() => take(noGerman, options(dir)), /Texts without German, nothing written:\n {2}apps\/web: fresh "Fresh"/)
  assert.deepEqual(fs.readdirSync(dir).sort(), ['LICENSE', 'backports.json'])
  assert.equal(leftovers(), before)
})

test('a fix that does not fit waits in a folder, and --continue makes the patch of what was finished there', () => {
  const dir = newList()
  const folder = unfinished(() => take(conflict, options(dir)), /run\.test\.ts: conflict\n.*\/run\.ts: conflict/)
  assert.deepEqual(listOf(dir), [])
  assert.equal(fs.readFileSync(path.join(folder, 'apps/server/src/added.ts'), 'utf8'), 'export const added = 1;\n', 'what fits is in already')
  const again = more => options(dir, { continue: folder, why: undefined, ...more })
  unfinished(() => take(conflict, again()), /Conflict markers are left in:\n {2}apps\/server\/src\/run\.test\.ts\n {2}apps\/server\/src\/run\.ts/)
  assert.throws(() => take(clean, again()), /belongs to/)
  const resolve = (file, line) => fs.writeFileSync(path.join(folder, file), fs.readFileSync(path.join(folder, file), 'utf8').replace(/<{7}[\s\S]*>{7}.*\n/, line))
  resolve(RUN, 'const run8 = 8 + 1;\n')
  resolve(TEST, 'const runTest8 = 8 + 1;\n')
  // Void Code's own anchors count too, and the work in the folder survives the stop.
  unfinished(() => take(conflict, again({ probe: () => [{ file: RUN, anchor: 'run8 = 8;', found: 0 }] })), /run\.ts: run8 = 8;/)
  take(conflict, again())
  assert.ok(!fs.existsSync(folder))
  const [entry] = listOf(dir)
  assert.deepEqual([entry.adapted, entry.tests, entry.testFiles, entry.why], [true, 'adapted', [TEST], 'It works.'])
  const file = built(dir)
  assert.match(file(RUN), /run8 = 8 \+ 1;/)
  assert.match(file(TEST), /runTest8 = 8 \+ 1;/)
  assert.equal(file('apps/server/src/added.ts'), 'export const added = 1;\n')
})

test('tests that do not fit can stay out, with the reason in the list', () => {
  const dir = newList()
  const folder = unfinished(() => take(newer, options(dir, { skipTests: 'they test what our version does not have', probe: () => [{ file: RUN, anchor: 'x', found: 0 }] })), /Void Code's own edits/)
  take(newer, options(dir, { continue: folder }))
  const [entry] = listOf(dir)
  assert.deepEqual([entry.adapted, entry.tests, entry.testsWhy, entry.testFiles], [false, 'skipped', 'they test what our version does not have', []])
  assert.ok(!fs.existsSync(path.join(dir, '0001-106.tests.patch')))
})

test('a list that changed meanwhile: --continue starts over instead of guessing', () => {
  const dir = newList()
  const folder = unfinished(() => take(conflict, options(dir)), /conflict/)
  take(clean, options(dir))
  assert.throws(() => take(conflict, options(dir, { continue: folder })), /The list of patches changed/)
  fs.rmSync(folder, { recursive: true, force: true })
})

test('a migration gets a number of ours, and has to look itself whether it ran already', () => {
  const dir = newList()
  assert.throws(() => take(migration, options(dir)), /database migration \(137\).*--migration 100001/)
  assert.throws(() => take(migration, options(dir, { migration: '137' })), /a number of our own: 100001/)
  const folder = unfinished(() => take(migration, options(dir, { migration: '100001' })), /100001_VoidT3_137_Mode\.ts: adds a column without looking first/)
  const file = 'apps/server/src/persistence/Migrations/100001_VoidT3_137_Mode.ts'
  write(folder, { [file]: 'if (!sql`PRAGMA table_info(t)`.some(isMode)) sql`ALTER TABLE t ADD COLUMN mode TEXT`;\n' })
  take(migration, options(dir, { continue: folder }))
  const [entry] = listOf(dir)
  assert.deepEqual([entry.migrations, entry.adapted], [[100001], true])
  const read = built(dir)
  assert.match(read(REGISTRY), /135_Last\.ts";\nimport Migration100001 from "\.\/Migrations\/100001_VoidT3_137_Mode\.ts";\n/)
  assert.match(read(REGISTRY), /\n {2}\[135, "Last", Migration0135\],\n {2}\[100001, "VoidT3_137_Mode", Migration100001\],\n\] as const;/)
  assert.match(read('apps/server/src/old.ts'), /old1 = mode;/)
  // T3 Code's earlier one, taken over later, still gets the next number; a harmless one needs no hand.
  assert.throws(() => take(other, options(dir, { migration: '100001' })), /a number of our own: 100002/)
  take(other, options(dir, { migration: '100002' }))
  assert.match(built(dir)(REGISTRY), /\[100001, .*\n {2}\[100002, "VoidT3_136_Other", Migration100002\],\n\]/)
  assert.throws(() => drop('0002', options(dir)), /Once released it stays/)
  drop('0002', options(dir, { unpublished: true }))
  assert.deepEqual(listOf(dir).map(p => p.id), ['0001'])
})

test('what cannot be taken over says why', () => {
  const dir = newList()
  assert.throws(() => take(phone, options(dir)), /changes nothing that goes into Void Code/)
  assert.throws(() => take(aside, options(dir)), /not on T3 Code's main branch/)
  assert.throws(() => take(t3.base, options(dir)), /part of v0\.1\.16 already/)
  assert.throws(() => take('--upload-pack=x', options(dir)), /not a commit hash/)
  assert.throws(() => take(clean, options(dir, { why: undefined })), /--why/)
  assert.throws(() => take(clean, options(dir, { needs: ['0004'] })), /no such patch/)
  const tool = path.join(import.meta.dirname, '../../tools/t3-backport.mjs')
  assert.equal(spawnSync(process.execPath, [tool, 'take', clean, '--wy', 'x'], { encoding: 'utf8' }).stderr, 'unknown option --wy\n')
})

test('a change of our own comes from a prepared checkout, and a version in it moves "watch" along', () => {
  const dir = newList({ node: '26.14.0', electronEnd: '2027-03-02' })
  take(clean, options(dir))
  const src = path.join(root, 'prepared')
  run(root, 'clone', '-q', '-c', 'core.autocrlf=false', t3.root, src)
  run(src, 'sparse-checkout', 'set', '--no-cone', '/*', '!/.repos/')
  run(src, 'checkout', '-q', t3.base)
  const newNode = { 'package.json': swap('26.14.0', '26.15.1'), 'icon.png': 'x', 'node_modules/a.js': 'x', 'build/a.js': 'x' }
  write(src, newNode)
  assert.throws(() => own('Node 26.15.1', options(dir, { from: src })), /lacks our patches in .*run\.ts/)
  run(src, 'checkout', '-q', '.')
  run(src, 'clean', '-fdq')
  applyBackports(src, { dir })
  write(src, newNode)
  own('Node 26.15.1', options(dir, { from: src }))
  const [, entry] = listOf(dir)
  assert.deepEqual([entry.id, entry.kind, entry.pr, entry.commit, entry.adapted, entry.needs, entry.tests], ['0002', 'own', null, null, false, [], 'none'])
  assert.deepEqual(splitPatch(fs.readFileSync(path.join(dir, '0002-own.patch'), 'latin1')).map(p => p.file), ['icon.png', 'package.json'])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'backports.json'), 'utf8')).watch, { node: '26.15.1', electronEnd: '2027-03-02' })
  assert.match(built(dir)('package.json'), /26\.15\.1/)
})

test('drop --repo: a patch another one silently builds on stays', () => {
  const dir = newList()
  take(clean, options(dir))
  take(follow, options(dir))
  const file = path.join(dir, 'backports.json')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  data.patches[1].needs = []
  fs.writeFileSync(file, JSON.stringify(data))
  assert.throws(() => drop('0001', options(dir)), /Without 0001, 0002-102\.patch no longer fits/)
  assert.equal(listOf(dir).length, 2)
})

test('check: what fits, what needs a hand, what is not ours', async () => {
  const dir = newList()
  take(clean, options(dir))
  const o = options(dir)
  const results = await check([clean, wording, newer, foreign, phone, migration], o)
  assert.deepEqual(results.slice(1).map(r => r.result), ['fits', 'fits', 'foreign', 'none', 'adapt'])
  assert.match(o.said.join('\n'), /in the list as 0001/)
  assert.match(o.said.join('\n'), /changes the database: 137_Mode\.ts/)
  assert.equal(results[2].tests, 'fits')
  // A migration our version has already ran on every database: its change reaches nobody who has Void Code.
  const again = options(dir)
  await check([rewritten], again)
  assert.match(again.said.join('\n'), /changes an older migration.*: 135_Last\.ts/)
})
