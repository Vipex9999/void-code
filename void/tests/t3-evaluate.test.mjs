// tools/t3-evaluate.mjs and `apply-source.mjs --probe`: the daily run sorts what a new T3 Code version brings for the
// version Void Code stays on, and watches where that one grows old.
//   node --test void/tests/t3-evaluate.test.mjs
// With T3_PROBE_CLEAN=<clean T3 Code checkout of the base> and T3_PROBE_GAPS=<clean checkout with known gaps> the probe
// also runs against real T3 Code (in WSL: /root/void-build/probe-v0116 and probe-0117).
import { root } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { lines, run, smallT3, write } from './lib/small-t3.mjs'
import { judge, movedFiles, reach } from '../../tools/lib/t3-patch.mjs'
import {
  BODY_LIMIT, KEYS_CHANGE, LABEL, MINT_KEYS, REMINDER, WAKE, buildBody, buildSummary, classify, commitLine, de, deDate, evaluatedUpTo, fitOf,
  issueTitle, openEvaluation, parseArgs, parseSubject, readCommits, readMintKeys, readWatched, remind, report, safeText, settle, sideOf,
  versionsBetween, wake, warn, warnedOf, watchPoints,
} from '../../tools/t3-evaluate.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APPLY = path.join(HERE, '..', 'apply-source.mjs')
const SERVER = 'apps/server/src/a.ts', MOBILE = 'apps/mobile/src/a.ts', IOS = 'apps/mobile/ios/App.swift'
let n = 0
const sha = () => (++n).toString(16).padStart(40, 'a')
/** A judged commit, as judgeAll and the title give it; it changes the server and fits. */
const commit = (subject, more = {}, about) => classify({ sha: sha(), subject, result: 'fits', phone: 'none', tests: 'none', files: [SERVER], ...more }, about)
const onPhone = { result: 'none', phone: 'fits', files: [MOBILE] }

test('commit titles: type, scopes, breaking, text', () => {
  assert.deepEqual(parseSubject('feat(web,mobile): pick a model (#12)'), { type: 'feat', scopes: ['web', 'mobile'], breaking: false, text: 'pick a model (#12)' })
  assert.deepEqual(parseSubject('fix!: drop the old flag'), { type: 'fix', scopes: [], breaking: true, text: 'drop the old flag' })
  assert.deepEqual(parseSubject('fix(web, desktop): spaces'), { type: 'fix', scopes: ['web', 'desktop'], breaking: false, text: 'spaces' })
  assert.equal(parseSubject('Merge branch main').type, null)
  assert.equal(parseSubject('Merge branch main').text, 'Merge branch main')
})

test('marks: security, Windows, providers', () => {
  const marks = subject => commit(subject).marks
  assert.deepEqual(marks('fix(server): sanitize file names before writing'), ['security'])
  assert.deepEqual(marks('fix(server): fix an XSS in Markdown links'), ['security'])
  assert.deepEqual(marks('fix(web): escape HTML in thread titles'), ['security'])
  assert.deepEqual(marks('fix(server): on Windows, ending a session ends its processes'), ['windows'])
  assert.deepEqual(marks('fix(desktop): no false update error while the NSIS installer runs'), ['windows'])
  assert.deepEqual(marks('fix(server): tools start despite a broken powershell.exe on PATH'), ['windows'])
  assert.deepEqual(marks('fix(server): resuming a Claude thread keeps tool search'), ['claude'])
  assert.deepEqual(marks('fix(provider-core): Codex picks the GPT-5 default'), ['codex'])
  assert.deepEqual(marks('fix(clients): keep Antigravity slash commands'), ['gemini'])
  assert.deepEqual(marks('fix(server): Gemini and Claude share the browser guidance'), ['claude', 'gemini'])
  // Not security, not Windows: the Escape key, Markdown escapes, T3's secret request card.
  assert.deepEqual(marks('fix(web): Escape closes the model picker'), [])
  assert.deepEqual(marks('fix(web): escape literal dollar signs when copying as Markdown'), [])
  assert.deepEqual(marks('fix(web): keep line breaks in secret request reasons'), [])
  assert.deepEqual(marks('fix(shared): previews no longer garble \\[ display math'), [])
})

test('PC, phone or both: by the files, and in the shared packages by who imports them', () => {
  const S = 'packages/shared/src'
  const reached = { pc: new Set([`${S}/web.ts`, `${S}/all.ts`]), phone: new Set([`${S}/all.ts`, `${S}/phone.ts`]) }
  const side = (files, scopes = []) => sideOf({ files, scopes }, reached)
  assert.equal(side([SERVER, 'apps/server/src/a.test.ts']), 'pc')
  assert.equal(side([MOBILE]), 'phone')
  assert.equal(side(['apps/web/src/a.tsx', MOBILE]), 'both')
  assert.equal(side([`${S}/web.ts`]), 'pc')
  assert.equal(side([`${S}/all.ts`]), 'both')
  assert.equal(side([`${S}/phone.ts`]), 'phone')
  assert.equal(side([SERVER, `${S}/all.ts`]), 'both')
  // The contracts come along with nearly every change of the server; alone they are for both.
  assert.equal(side([SERVER, 'packages/contracts/src/a.ts']), 'pc')
  assert.equal(side(['packages/contracts/src/a.ts']), 'both')
  // A file we do not have yet: the title decides.
  assert.equal(side([`${S}/new.ts`]), 'pc')
  assert.equal(side([`${S}/new.ts`], ['clients']), 'both')
  // Nothing of ours: the iPhone's own files, tests, texts and papers of the phone app, its successor.
  assert.equal(side([IOS, 'apps/mobile/src/a.ios.tsx', 'apps/mobile/src/a.test.ts', 'apps/mobile/src/i18n/translations/de.json', 'apps/mobile/README.md', 'apps/mobile-nitro/src/a.ts']), null)
})

test('what an app imports from the packages, also through one another', () => {
  const dir = path.join(root, 'reach')
  write(dir, {
    'apps/mobile/src/a.ts': "import { one } from '@t3tools/shared/one'\nimport x from './b.ts'\nimport 'react-native'\n",
    'apps/mobile/src/a.test.ts': "import '@t3tools/shared/three'\n",
    'packages/shared/package.json': JSON.stringify({ exports: { './one': './src/one.ts', './two': { types: './src/two.ts', import: './src/two.ts' }, './three': './src/three.ts' } }),
    'packages/shared/src/one.ts': 'export * from "./lib/deep.ts";\n',
    'packages/shared/src/lib/deep.ts': 'const later = () => import("@t3tools/shared/two");\nimport "../one.ts";\n',
    'packages/shared/src/two.ts': '', 'packages/shared/src/three.ts': '',
  })
  assert.deepEqual([...reach(dir, 'apps/mobile')].sort(), ['packages/shared/src/lib/deep.ts', 'packages/shared/src/one.ts', 'packages/shared/src/two.ts'])
})

test('a commit is as good as its worse half, and only a part that is ours counts as work', () => {
  const fit = (result, phone) => fitOf({ result, phone })
  assert.equal(fit('fits', 'none'), 'fits')
  assert.equal(fit('none', 'adapt'), 'adapt')
  assert.equal(fit('fits', 'fits'), 'fits')
  assert.equal(fit('fits', 'foreign'), 'adapt')
  assert.equal(fit('foreign', 'adapt'), 'adapt')
  assert.equal(fit('foreign', 'unclear'), 'unclear')
  assert.equal(fit('none', 'none'), 'none')
})

test('what is in the issue, in which section, and what is only counted', () => {
  const at = (subject, more, about) => { const c = commit(subject, more, about); return c.skip ?? c.section }
  assert.equal(at('fix(web): plain'), 'rest')
  assert.equal(at('feat(web): plain'), 'feat')
  assert.equal(at('feat(server): Claude on Windows'), 'windows')
  assert.equal(at('fix(server): sanitize what Codex says on Windows'), 'security')
  assert.equal(at('fix(mobile): Claude threads scroll', onPhone), 'phone')
  assert.equal(at('fix(mobile): sanitize links', onPhone), 'security')
  assert.equal(at('fix(web): plain', { result: 'foreign' }), 'foreign')
  assert.equal(at('fix(web): plain', { result: 'unclear' }), 'unclear')
  // Security that cannot be judged is read, not lost.
  assert.equal(at('fix(web): an XSS', { result: 'unclear' }), 'security')
  assert.equal(at('fix(web): an XSS', { result: 'foreign' }), 'foreign')
  assert.equal(at('test(web): more', {}), 'type')
  assert.equal(at('chore(deps): bump it for its security fixes'), 'security')
  assert.equal(at('docs: readme', { result: 'none', files: ['docs/a.md'] }), 'none')
  // The iPhone: its own files, or a title about it alone.
  assert.equal(at('fix(mobile): rotation', { result: 'none', files: [IOS] }), 'iphone')
  assert.equal(at('fix(mobile): the iPad keeps its columns', onPhone), 'iphone')
  assert.equal(at('fix(mobile): iOS and Android keep the draft', onPhone), 'phone')
  assert.equal(at('fix(web,mobile): copying works on iOS', { files: ['apps/web/src/a.ts'] }), 'rest')
  assert.equal(at('fix(mobile-nitro): scrolls', { files: ['packages/shared/src/new.ts'] }), 'nitro')
  assert.equal(at('fix(desktop): macOS menu bar'), 'mac')
  assert.equal(at('fix(desktop): macOS and Linux menus'), 'rest')
  const known = sha()
  const about = { taken: new Map([[known, '0007']]), ours: new Set([SERVER]) }
  assert.equal(at('fix(web): plain', { sha: known }, about), 'taken')
  assert.equal(commit('fix(web): plain', {}, about).touchesOurs, true)
  assert.deepEqual(commit('fix: x', { files: ['apps/server/src/persistence/Migrations/144_X.ts', 'pnpm-lock.yaml', 'apps/web/src/i18n/translations/de.json'] }).brings, ['database', 'packages', 'texts'])
})

test('numbers and dates the German way', () => {
  assert.equal(de(1360), '1.360')
  assert.equal(de(1234567), '1.234.567')
  assert.equal(de(12), '12')
  assert.equal(deDate('2026-12-12T03:06:50Z'), '12.12.2026')
  assert.equal(deDate(''), '')
})

/** What GitHub still reads in a text: everything outside of code, without the escaped signs. */
const alive = text => text.replace(/`[^`]*`/g, '').replace(/\\[^\w\s]/g, '')

test('words of T3 Code stay words: nobody is mentioned, nothing is linked, nothing is drawn', () => {
  const c = { sha: 'ed2fccbf22aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', subject: 'fix(server): on Windows, ending a session ends its processes (#52705)', side: 'pc', result: 'fits', phone: 'none' }
  assert.equal(commitLine(c), '- fix(server): on Windows, ending a session ends its processes `#52705` · [ed2fccbf22](https://github.com/pingdotgg/t3code/commit/ed2fccbf22aaaaaa) · PC')
  assert.match(commitLine({ ...c, side: 'both', phone: 'adapt' }), / · beide \(Handy-Teil passt nicht direkt\)$/)
  assert.match(commitLine({ ...c, side: 'both', result: 'adapt', phone: 'fits' }), / · beide \(PC-Teil passt nicht direkt\)$/)
  assert.match(commitLine({ ...c, side: 'phone', result: 'none', phone: 'fits' }), / · Handy$/)
  for (const nasty of [
    'revert #51000 and pingdotgg/t3code#40085, thanks @someone and (@t3tools/team) <b>',
    'see https://github.com/pingdotgg/t3code/pull/5 and www.example.com, GH-12, pingdotgg/t3code@abcdef1234',
    '![x](https://example.com/p.png) [y](//example.com) <img src=x> <!-- a',
    'one ` open @user, `@code` and ``#7`` &#64;user $x$ ~~gone~~ **bold** _it_ |',
    '- # \\@user \\#12',
    'thanks `a`.b/c#7 #7#8 @a@b `x`@user `y` #9@user',
  ]) {
    const text = alive(safeText(nasty))
    assert.doesNotMatch(text, /@|#\d|GH-\d|https?:|www\.|[<>[\]*~$|`]/, nasty)
  }
  assert.equal(safeText('keeps `code` as it is'), 'keeps `code` as it is')
  assert.equal(safeText('it`s #7#8 (`a`), `b`.'), "it's `#7` `#8` ('a'), 'b'.")
  assert.equal(safeText('a\u202eb\nc'), 'a b c')
})

test('titles: one version, several versions, and reading them back', () => {
  assert.equal(issueTitle(['v0.1.17']), 'T3 Code v0.1.17: Auswertung')
  assert.equal(issueTitle(['v0.1.17', 'v0.1.18']), 'T3 Code v0.1.17 bis v0.1.18: Auswertung')
  assert.equal(evaluatedUpTo('T3 Code v0.1.17: Auswertung'), 'v0.1.17')
  assert.equal(evaluatedUpTo('T3 Code v0.1.17 bis v0.1.18: Auswertung'), 'v0.1.18')
  for (const other of ['Void Code could not be built for v0.1.17', 'T3-Auswertung für v0.1.17 fehlgeschlagen', 'T3 Code v0.1.18: Achtung (Protokoll 3)']) assert.equal(evaluatedUpTo(other), null)
  assert.equal(warnedOf('T3 Code v0.1.18: Achtung (Protokoll 3)'), 'Protokoll 3')
  assert.equal(warnedOf('T3 Code v0.1.18: Auswertung'), null)
  assert.deepEqual(versionsBetween(['v0.1.18', 'v0.1.16', 'v0.1.17', 'v0.1.17-nightly.20261219.6451', 'v0.1.19', 'v0.1.10'], 'v0.1.16', 'v0.1.18'), ['v0.1.17', 'v0.1.18'])
})

const SECTIONS = ['Kurzfassung', 'Achtung-Punkte', 'Sicherheit', 'Windows', 'Claude', 'Codex', 'Gemini/Antigravity', 'Neue Funktionen', 'Nur Handy-App', 'Übrige Fehlerbehebungen', 'So geht es weiter']
const headings = body => [...body.matchAll(/^## (.+)$/gm)].map(m => m[1])
/** The text under one heading. */
const under = (body, title) => body.split(/^## /m).find(part => part.startsWith(`${title}\n`))

test('the issue: counts, the points to watch, sections in order, what fits before what makes work, no recommendation', () => {
  const taken = sha()
  const commits = [
    commit('fix(server): on Windows, by hand (#1)', { result: 'adapt' }),
    commit('fix(server): on Windows, as it is (#2)'),
    commit('fix(server): resuming a Claude thread (#3)'),
    commit('feat(web): show tokens (#4)', { files: ['apps/web/src/a.ts', MOBILE], phone: 'fits' }),
    commit('perf(server): stream transcripts (#5)'),
    commit('fix(web): a plain fix (#6)'),
    commit('fix(mobile): phone alone (#7)', onPhone),
    commit('fix(mobile): iPad alone (#8)', onPhone),
    commit('fix(web): something newer (#9)', { result: 'foreign' }),
    commit('fix(web): who knows (#10)', { result: 'unclear' }),
    commit('docs: readme (#11)', { result: 'none', files: ['docs/a.md'] }),
    classify({ sha: taken, subject: 'fix(web): ours already (#12)', result: 'fits', phone: 'none', files: [SERVER] }, { taken: new Map([[taken, '0001']]) }),
  ]
  const points = [{ text: 'Electron: wir 1, neueste 2', alarm: 'Electron 2' }, { text: 'Node: gleich', alarm: null }]
  const body = buildBody({ commits, base: 'v0.1.16', versions: ['v0.1.18', 'v0.1.19'], date: '03.01.2027', points, run: 'https://example.invalid/run/1' })
  assert.match(body, /^## Kurzfassung\n- Void Code bleibt auf T3 Code v0\.1\.16\. Geprüft: v0\.1\.18 bis v0\.1\.19 \(03\.01\.2027\), 12 Commits\n/)
  assert.match(body, /- Passt direkt: 6 · Mit Anpassung: 1 · Eher nicht unser Code: 1 · Unklar: 1 · Ohne Code: 1\n- Nur iPhone: 1 · Schon übernommen: 1\n- Vorschläge: 7, davon PC 5 · Handy 1 · beide 1\n- Achtung-Punkte: 1 von 2 braucht einen Blick\n/)
  assert.match(body, /## Achtung-Punkte\n- \*\*Achtung:\*\* Electron: wir 1, neueste 2\n- Node: gleich\n/)
  assert.deepEqual(headings(body), SECTIONS)
  assert.match(under(body, 'Windows'), /### Passt direkt\n- .*as it is.*\n\n### Mit Anpassung\n- .*by hand/)
  assert.match(under(body, 'Neue Funktionen'), /show tokens `#4` .* · beide\n/)
  assert.match(under(body, 'Nur Handy-App'), /phone alone `#7` .* · Handy\n/)
  // The other fixes before what is only faster, folded.
  assert.match(under(body, 'Übrige Fehlerbehebungen'), /<details>\n<summary>2, [\s\S]*a plain fix[\s\S]*stream transcripts[\s\S]*<\/details>/)
  assert.match(under(body, 'Codex'), /Nichts\./)
  assert.doesNotMatch(body, /iPad alone|something newer|who knows|readme|ours already/)
  assert.match(body, /Eingebaut wird erst nach deinem OK, veröffentlicht erst nach einem zweiten\. Vollständige Liste \(Datei `t3-auswertung`\): https:\/\/example\.invalid\/run\/1/)
  assert.doesNotMatch(body, /pingdotgg\/t3code#|Empfehlung/)
  const quiet = buildBody({ commits: [], base: 'v0.1.16', versions: ['v0.1.17'], points: [points[1]] })
  assert.match(quiet, /Geprüft: v0\.1\.17, 0 Commits/)
  assert.match(quiet, /- Achtung-Punkte: nichts Auffälliges/)
})

test('too long for an issue: the other fixes go first, then new features, security and the points to watch never', () => {
  const many = (count, text, more) => Array.from({ length: count }, (_, i) => commit(`${text} number ${i} with a fairly long description of what changed (#${60000 + i})`, more))
  const security = many(100, 'fix(server): sanitize'), windows = many(120, 'fix(server): a Windows fix')
  const rest = many(400, 'fix(web): plain'), feat = many(300, 'feat(web): new'), phone = many(40, 'fix(mobile): handheld', onPhone)
  const points = [{ text: 'Der eine Punkt', alarm: 'X' }]
  const make = commits => buildBody({ commits, base: 'v0.1.16', versions: ['v0.1.17'], points })
  const listed = (body, text) => body.split('\n').filter(l => l.startsWith('- ') && l.includes(`${text} number `)).length
  let body = make([...rest, ...feat, ...phone, ...windows, ...security])
  assert.ok(body.length <= BODY_LIMIT, `${body.length} characters`)
  assert.deepEqual([listed(body, 'sanitize'), listed(body, 'a Windows fix'), listed(body, 'handheld'), listed(body, 'plain')], [100, 120, 40, 0])
  assert.ok(listed(body, 'new') > 0 && listed(body, 'new') < 300)
  assert.match(under(body, 'Neue Funktionen'), new RegExp(`… und ${300 - listed(body, 'new')} weitere, vollständig in der Datei am Lauf\\.`))
  assert.match(under(body, 'Übrige Fehlerbehebungen'), /… und 400 weitere/)
  assert.deepEqual(headings(body), SECTIONS)
  // With less to say, only the other fixes are cut, and what fits comes first.
  body = make([...many(300, 'fix(web): by hand', { result: 'adapt' }), ...rest.slice(0, 200), ...security.slice(0, 50)])
  assert.equal(listed(body, 'plain'), 200)
  assert.ok(listed(body, 'by hand') < 300)
  // Security over the limit all by itself: GitHub would refuse the issue, so it says what is missing.
  body = make(many(900, 'fix(server): sanitize'))
  assert.ok(body.length <= BODY_LIMIT, `${body.length} characters`)
  assert.match(under(body, 'Sicherheit'), /… und \d+ weitere, vollständig/)
  assert.match(body, /Der eine Punkt/)
  assert.deepEqual(headings(body), SECTIONS)
})

test('the run summary lists every commit and stays under its limit', () => {
  const commits = [commit('fix(web): a (#1)'), commit('feat(mobile): b (#2)', onPhone), commit('chore: c', { result: 'none', files: [] })]
  const summary = buildSummary({ commits, from: 'v0.1.16', versions: ['v0.1.17'] })
  assert.match(summary, /v0\.1\.16 → v0\.1\.17: alle 3 Commits/)
  assert.match(summary, /Nur der Teil für den PC: Passt direkt 1 · .* Ohne Code 2/)
  assert.match(summary, /## Passt direkt \(2\)[\s\S]*## Ohne Code \(1\)/)
  const big = buildSummary({ commits: Array.from({ length: 50 }, (_, i) => commit(`fix(web): ${i} ${'y'.repeat(100)}`)), from: 'v0.1.16', versions: ['v0.1.17'], limit: 2000 })
  assert.ok(big.length <= 2000)
  assert.match(big, /gekürzt/)
})

// ---- The whole way on a small repository.

test('from the clone to the files: judged on our version with its patches, PC and phone apart', async () => {
  const t3 = smallT3(path.join(root, 't3'))
  const swap = (from, to) => text => { assert.ok(text.includes(from), from); return text.replace(from, to) }
  const RUN = 'apps/server/src/run.ts', PAGE = 'apps/web/src/page.tsx', PHONE = 'apps/mobile/src/phone.ts'
  run(t3.root, 'tag', 'v0.1.16')
  const at = {
    fits: t3.commit({ [RUN]: swap('run1 = 1;', 'run1 = 100;') }, 'fix(server): one (#101)'),
    newer: t3.commit({ [RUN]: swap('run8 = 8;', 'run8 = later();') }, 'refactor(server): eight (#102)'),
    foreign: t3.commit({ [RUN]: swap('run8 = later();', 'run8 = later(1);') }, 'fix(server): eight again (#103)'),
    adapt: t3.commit({ [RUN]: text => text.replace('run7 = 7;', 'run7 = 70;') }, 'fix(server): seven (#104)'),
    unclear: t3.commit({ [RUN]: swap('run8 = later(1);', 'run8 = later(1);\nconst more = 1;') }, 'fix(server): more (#105)'),
    both: t3.commit({ [PAGE]: swap('page1 = 1;', 'page1 = 10;'), [PHONE]: swap('phone1 = 1;', 'phone1 = 10;') }, 'feat(web,mobile): both (#106)'),
    phone: t3.commit({ [PHONE]: swap('phone9 = 9;', 'phone9 = 90;') }, 'fix(mobile): nine (#107)'),
    paper: t3.commit({ 'docs/run.md': 'Now\n', 'apps/mobile/src/i18n/translations/de.json': '{}' }, 'docs: now (#108)'),
  }
  // T3 Code gives a file another name, and repairs it there.
  t3.commit({ 'apps/server/src/old.ts': null, 'apps/server/src/new.ts': lines('old', 3) }, 'refactor(server): another name (#109)')
  at.moved = t3.commit({ 'apps/server/src/new.ts': swap('old1 = 1;', 'old1 = 10;') }, 'fix(server): under its new name (#110)')
  run(t3.root, 'tag', 'v0.1.17')
  run(t3.root, 'tag', 'v0.1.17-nightly.1')
  const dir = path.join(root, 'ours')
  run(root, 'clone', '-q', '-c', 'core.autocrlf=false', t3.root, dir)
  run(dir, 'checkout', '-q', t3.base)
  const verdict = async hash => { const { result, phone } = await judge(t3.root, dir, hash); return [result, phone] }
  assert.deepEqual(await verdict(at.fits), ['fits', 'none'])
  assert.deepEqual(await verdict(at.foreign), ['foreign', 'none'])
  assert.deepEqual(await verdict(at.adapt), ['adapt', 'none'])
  assert.deepEqual(await verdict(at.unclear), ['unclear', 'none'])
  assert.deepEqual(await verdict(at.both), ['fits', 'fits'])
  assert.deepEqual(await verdict(at.phone), ['none', 'fits'])
  assert.deepEqual(await verdict(at.paper), ['none', 'none'])
  assert.deepEqual(await verdict(at.moved), ['foreign', 'none'])
  const moved = movedFiles(t3.root, t3.base, 'v0.1.17')
  assert.deepEqual([...moved], [['apps/server/src/new.ts', 'apps/server/src/old.ts']])
  assert.equal((await judge(t3.root, dir, at.moved, moved)).result, 'adapt', 'ours, but not without a hand on it')

  const out = name => path.join(root, name)
  fs.writeFileSync(out('probe.json'), JSON.stringify({ files: [PAGE], missing: [] }))
  fs.writeFileSync(out('watch.json'), JSON.stringify({ points: [{ text: 'Ein Punkt', alarm: null }] }))
  const backports = { base: { tag: 'v0.1.16', commit: t3.base }, patches: [{ id: '0001', commit: null }, { id: '0002', commit: at.newer }] }
  const { title, commits } = await report({
    repo: t3.root, dir, from: 'v0.1.16', target: 'v0.1.17', probe: out('probe.json'), watch: out('watch.json'), date: '2026-12-19T03:00:00Z',
    out: out('body.md'), 'title-out': out('title.txt'), json: out('commits.json'), summary: out('summary.md'), backports,
  })
  assert.equal(title, 'T3 Code v0.1.17: Auswertung')
  assert.equal(fs.readFileSync(out('title.txt'), 'utf8'), 'T3 Code v0.1.17: Auswertung\n')
  const body = fs.readFileSync(out('body.md'), 'utf8')
  assert.match(body, /Geprüft: v0\.1\.17 \(19\.12\.2026\), 10 Commits\n- Passt direkt: 4 · Mit Anpassung: 2 · Eher nicht unser Code: 1 · Unklar: 1 · Ohne Code: 1\n- Nur iPhone: 0 · Schon übernommen: 1/)
  assert.match(body, /Ein Punkt/)
  const saved = JSON.parse(fs.readFileSync(out('commits.json'), 'utf8'))
  assert.equal(saved.commits.length, 10)
  const both = saved.commits.find(c => c.sha === at.both)
  assert.deepEqual([both.side, both.section, both.touchesOurs, both.files], ['both', 'feat', true, [PHONE, PAGE]])
  assert.equal(commits.find(c => c.sha === at.newer).taken, '0002')
  assert.match(fs.readFileSync(out('summary.md'), 'utf8'), /eight `#102` .* · übernommen als 0002/)

  // T3 Code rewrote its history: no list of thousands of old commits as new ones.
  run(t3.root, 'checkout', '-q', '--orphan', 'other')
  run(t3.root, 'commit', '-q', '-m', 'feat: from the start')
  run(t3.root, 'tag', 'v0.1.18')
  assert.throws(() => readCommits(t3.root, 'v0.1.17', 'v0.1.18'), /v0\.1\.17 is not in the history of v0\.1\.18/)
  assert.throws(() => readCommits(t3.root, 'v0.1.17', 'v0.1.19'), /not in the history/)
})

// A stand-in for gh: records the calls and answers from a list of issues.
function fakeGh(issues, { comments = {}, nextNumber = 100 } = {}) {
  const calls = []
  const gh = args => {
    calls.push(args)
    const [a, b] = args
    if (a === 'issue' && b === 'list') {
      const state = args[args.indexOf('--state') + 1]
      assert.equal(args[args.indexOf('--label') + 1], LABEL, 'only what the owner and the workflows labelled')
      return JSON.stringify(issues.filter(i => state === 'all' || i.state.toLowerCase() === state))
    }
    if (a === 'issue' && b === 'view') return JSON.stringify({ comments: comments[args[2]] ?? [] })
    if (a === 'issue' && b === 'create') {
      const title = args[args.indexOf('--title') + 1]
      issues.push({ number: nextNumber, title, state: 'OPEN', createdAt: new Date().toISOString(), labels: [{ name: LABEL }] })
      return `https://github.com/Vipex9999/void-code/issues/${nextNumber++}\n`
    }
    if (a === 'issue' && b === 'close') {
      const issue = issues.find(i => i.number === Number(args[2]))
      if (issue) issue.state = 'CLOSED'
      return ''
    }
    return ''
  }
  return { gh, calls }
}

const day = 86400000
const NOW = Date.parse('2026-12-19T12:00:00Z')

test('opening one: labels, issue, the call for the PC last; an older open evaluation stays, it is about other versions', () => {
  const { gh, calls } = fakeGh([{ number: 5, title: 'T3 Code v0.1.17: Auswertung', state: 'OPEN', createdAt: '2026-12-10T00:00:00Z' }], { nextNumber: 9 })
  assert.equal(openEvaluation(gh, 'T3 Code v0.1.18: Auswertung', 'body.md'), 9)
  assert.deepEqual(calls.filter(c => c[0] === 'label').map(c => c[2]), [LABEL, WAKE])
  assert.deepEqual(calls.filter(c => c[0] === 'issue'), [
    ['issue', 'create', '--title', 'T3 Code v0.1.18: Auswertung', '--body-file', 'body.md', '--label', LABEL],
    ['issue', 'edit', '9', '--add-label', WAKE],
  ])
  assert.deepEqual([LABEL, WAKE], ['t3-auswertung', 't3-weckruf'], 'the task on the PC waits for these')
})

test('a PC that was off is called again: only for open evaluations and warnings that nobody has picked up', () => {
  const at = '2026-12-10T00:00:00Z'
  const { gh, calls } = fakeGh([
    { number: 1, title: 'T3 Code v0.1.19: Auswertung', state: 'OPEN', createdAt: at, labels: [{ name: LABEL }, { name: WAKE }] },
    { number: 2, title: 'T3 Code v0.1.18: Auswertung', state: 'OPEN', createdAt: at, labels: [{ name: LABEL }] },
    { number: 3, title: 'T3 Code v0.1.17: Auswertung', state: 'CLOSED', createdAt: at, labels: [{ name: WAKE }] },
    { number: 4, title: 'Something else', state: 'OPEN', createdAt: at, labels: [{ name: WAKE }] },
    { number: 5, title: 'T3 Code v0.1.18: Achtung (Protokoll 3)', state: 'OPEN', createdAt: at, labels: [{ name: WAKE }] },
  ])
  assert.deepEqual(wake(gh), [1, 5])
  assert.deepEqual(calls.filter(c => c[1] === 'edit').map(c => c.slice(2)), ['1', '5'].flatMap(n => [[n, '--remove-label', WAKE], [n, '--add-label', WAKE]]))
})

test('the reminder: once, only after 14 days, only for open evaluations', () => {
  const issues = [
    { number: 1, title: 'T3 Code v0.1.17: Auswertung', state: 'OPEN', createdAt: new Date(NOW - 15 * day).toISOString() },
    { number: 2, title: 'T3 Code v0.1.18: Auswertung', state: 'OPEN', createdAt: new Date(NOW - 13 * day).toISOString() },
    { number: 3, title: 'T3 Code v0.1.16: Auswertung', state: 'OPEN', createdAt: new Date(NOW - 30 * day).toISOString() },
    { number: 4, title: 'T3 Code v0.1.15: Auswertung', state: 'CLOSED', createdAt: new Date(NOW - 60 * day).toISOString() },
    { number: 5, title: 'T3 Code v0.1.18: Achtung (Protokoll 3)', state: 'OPEN', createdAt: new Date(NOW - 60 * day).toISOString() },
  ]
  const { gh, calls } = fakeGh(issues, { comments: { 3: [{ body: REMINDER }] } })
  assert.deepEqual(remind(gh, { now: NOW }), [1])
  assert.deepEqual(calls.filter(c => c[1] === 'comment'), [['issue', 'comment', '1', '--body', REMINDER]])
  assert.equal(REMINDER, 'Erinnerung: Diese Auswertung wartet seit 14 Tagen auf deine Entscheidung.')
})

test('after a release: only evaluations the owner has decided on are closed', () => {
  const issues = [
    { number: 1, title: 'T3 Code v0.1.17: Auswertung', state: 'OPEN', createdAt: '2026-12-10T00:00:00Z' },
    { number: 2, title: 'T3 Code v0.1.18 bis v0.1.19: Auswertung', state: 'OPEN', createdAt: '2026-12-10T00:00:00Z' },
    { number: 3, title: 'T3 Code v0.1.17: Achtung (Protokoll 3)', state: 'OPEN', createdAt: '2026-12-01T00:00:00Z' },
  ]
  const { gh, calls } = fakeGh(issues)
  assert.deepEqual(settle(gh, { version: '0.1.16-void.13' }), [])
  assert.deepEqual(settle(gh, { decidedUpTo: 'v0.1.18', version: '0.1.16-void.13' }), [1])
  assert.deepEqual(calls.filter(c => c[1] === 'close'), [['issue', 'close', '1', '--comment', 'Entschieden. Was wir übernommen haben, steht in den Neuigkeiten von 0.1.16-void.13.']])
})

// ---- The watch

const LIST = { base: { tag: 'v0.1.16' }, watch: { protocol: 2, manifest: 1, electron: '44.13.3', electronEnd: '2027-03-02', node: '26.15.1', previewBrowser: '159.0.1' }, patches: [58464, 63006, 62996, 63019].map(pr => ({ pr })) }
const SIGN_IN = { T3CODE_CLERK_PUBLISHABLE_KEY: 'pk_live_1', T3CODE_RELAY_URL: 'https://relay.example' }
const seen = (more = {}) => ({
  latest: 'v0.1.18', theirs: { protocol: 2, manifest: 1, electron: '44.13.3', node: '26.15.1', previewBrowser: '159.0.1' },
  electron: [{ version: '44.13.2', date: '2026-12-17T00:00:00Z' }, { version: '44.13.3', date: '2026-12-18T00:00:00Z' }],
  signIn: [SIGN_IN, { ...SIGN_IN }], redirects: [['clerk://a.callback'], ['clerk://a.callback']], phoneApp: '2026-12-18T00:00:00Z', keys: 'none', ...more,
})
const alarms = (more, now = NOW, list = LIST) => watchPoints(seen(more), list, now).map(p => p.alarm).filter(Boolean)

test('the watch: nothing changed is no alarm, each place that grows old is one with its new value', () => {
  assert.deepEqual(alarms(), [])
  const theirs = seen().theirs
  assert.deepEqual(alarms({ theirs: { ...theirs, protocol: 3 } }), ['Protokoll 3'])
  assert.deepEqual(alarms({ theirs: { ...theirs, manifest: 2 } }), ['Modell-Liste Format 2'])
  assert.deepEqual(alarms({ theirs: { ...theirs, manifest: null, node: null } }), ['Format der Modell-Liste nicht gefunden', 'Node nicht gefunden'])
  // Node, the preview browser and T3 Code's own Electron are only named.
  assert.deepEqual(alarms({ theirs: { ...theirs, node: '27.0.0', previewBrowser: '160', electron: '45.0.0' } }), [])
  const newer = [...seen().electron, { version: '44.13.4', date: '2027-01-01T00:00:00Z' }, { version: '44.14.0', date: '2027-01-20T00:00:00Z' }]
  const january = Date.parse('2026-12-31T00:00:00Z')
  assert.deepEqual(alarms({ electron: newer, phoneApp: '2027-01-29T00:00:00Z' }, Date.parse('2027-01-30T00:00:00Z')), ['Electron 44 endet am 02.03.2027'])
  assert.deepEqual(alarms({ electron: newer, phoneApp: '2027-02-01T00:00:00Z' }, Date.parse('2027-02-05T00:00:00Z')), ['Electron 44.13.4', 'Electron 44 endet am 02.03.2027'])
  assert.deepEqual(alarms({}, january), [], '61 days before the end')
  assert.deepEqual(alarms({}, january + 2 * day), ['Electron 44 endet am 02.03.2027'])
  assert.match(watchPoints(seen({ electron: newer }), LIST, NOW).map(p => p.text).join('\n'), /Electron: wir 44\.13\.3, neueste 44er 44\.14\.0, T3 44\.13\.3/)
})

test('the watch for the phone app: given up, its sign-in, and where that may lead back to', () => {
  assert.deepEqual(alarms({ phoneApp: null }), ['T3 gibt die Handy-App auf'])
  assert.deepEqual(alarms({ phoneApp: '2026-10-01T00:00:00Z' }), ['Handy-App ruht bei T3 seit 01.10.2026'])
  const [one] = alarms({ signIn: [SIGN_IN, { ...SIGN_IN, T3CODE_CLERK_PUBLISHABLE_KEY: 'pk_live_2' }] }), [two] = alarms({ signIn: [SIGN_IN, { ...SIGN_IN, T3CODE_CLERK_PUBLISHABLE_KEY: 'pk_live_3' }] })
  assert.match(one, /^Anmeldung bei T3 Connect geändert, [0-9a-f]{8}$/)
  assert.notEqual(one, two, 'the next change is reported again')
  const changed = watchPoints(seen({ redirects: [['clerk://a.callback'], ['clerk://b.callback', 'clerk://c.callback']] }), LIST, NOW).find(p => p.alarm)
  assert.match(changed.text, /^Freigabeliste der Anmeldung: geändert \(2 neu, 1 weg\)$/)
  assert.deepEqual(alarms({ redirects: [['clerk://a.callback'], null] }), ['Freigabeliste der Anmeldung geändert, nicht gefunden'])
  assert.deepEqual(alarms({ redirects: [['clerk://a.callback'], []] }), ['Freigabeliste der Anmeldung geändert, nicht gefunden'])
})

test('the relay changes its keys: only a list with a key in it says so, every other answer says nothing', async () => {
  const answer = (body, status = 200) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  assert.equal(await readMintKeys(answer({ manifests: [] })), 'none')
  assert.equal(await readMintKeys(answer({ manifests: ['eyJ'] })), 'some')
  for (const strange of [answer('<html>'), answer(''), answer('null'), answer([]), answer({}), answer({ manifests: 'x' }), answer({ manifests: ['eyJ'] }, 503), async () => { throw new TypeError('fetch failed') }]) {
    assert.equal(await readMintKeys(strange), null)
  }
  // Nothing about us goes along.
  let asked
  await readMintKeys(async (url, options) => { asked = { url, ...options }; return new Response('{"manifests":[]}') })
  assert.equal(asked.url, MINT_KEYS)
  assert.deepEqual(asked.headers, { 'user-agent': 'http-client', accept: 'application/json' })
  assert.equal(asked.method ?? 'GET', 'GET')

  assert.deepEqual(alarms({ keys: 'some' }), [KEYS_CHANGE])
  assert.deepEqual(alarms({ keys: null }), [])
  const text = (keys, list = LIST) => watchPoints(seen({ keys }), list, NOW).at(-1).text
  assert.equal(text(null), 'Schlüsseltausch bei T3 Connect: heute nicht zu erfahren. Unsere Version folgt dem Tausch')
  assert.match(text('some', { ...LIST, patches: LIST.patches.slice(1) }), /hat begonnen\. Unsere Version folgt dem Tausch noch nicht/)
})

test('a warning: one issue per point and value, also when closed; it closes itself, but not when nobody could look', () => {
  const issues = [{ number: 1, title: 'T3 Code v0.1.17: Achtung (Protokoll 3)', state: 'CLOSED', createdAt: '2026-12-01T00:00:00Z' }]
  const { gh, calls } = fakeGh(issues, { nextNumber: 20 })
  const theirs = protocol => ({ theirs: { ...seen().theirs, protocol } })
  const today = more => warn(gh, watchPoints(seen(more), LIST, NOW), 'v0.1.18')
  assert.deepEqual(today(theirs(3)), { opened: [], closed: [] }, 'reported before')
  assert.deepEqual(today({ ...theirs(4), keys: 'some' }), { opened: [20, 21], closed: [] })
  assert.deepEqual(issues.slice(1).map(i => i.title), ['T3 Code v0.1.18: Achtung (Protokoll 4)', `T3 Code v0.1.18: Achtung (${KEYS_CHANGE})`])
  const create = calls.find(c => c[1] === 'create' && c[0] === 'issue')
  assert.deepEqual([create[4], create.at(-2), create.at(-1)], ['--body', '--label', LABEL])
  assert.match(create[5], /wir 2, T3 4[\s\S]*Handy-Browser/)
  assert.deepEqual(calls.filter(c => c.includes('--add-label')).map(c => c[2]), ['20', '21'])
  assert.deepEqual(today({ ...theirs(4), keys: 'some' }), { opened: [], closed: [] }, 'the second day')
  // The relay does not answer: that point is not over. The protocol is.
  assert.deepEqual(today({ keys: null }), { opened: [], closed: [20] })
  assert.deepEqual(today({ keys: 'none' }), { opened: [], closed: [21] })
  assert.ok(calls.some(c => c[1] === 'close' && c[2] === '20' && /^Erledigt/.test(c.at(-1))))
})

test('what the watch reads: T3 Code\'s main and the same files of our version; a file that is gone is a point, a failing GitHub is an error', async () => {
  const files = {
    'packages/contracts/src/environment.ts': 'export const ORCHESTRATION_PROTOCOL_VERSION = 2;', 'apps/server/src/provider/model-manifest.json': '{ "version": 1 }',
    'apps/desktop/package.json': '{ "electron": "44.13.3" }', 'package.json': '{ "node": "26.15.1" }', 'apps/server/src/preview/PreviewBrowser.ts': 'const VERSION = "159.0.1"',
    '.env.example': '# x\nT3CODE_CLERK_PUBLISHABLE_KEY=pk_live_1\n# T3CODE_RELAY_URL=no\nT3CODE_RELAY_URL=https://relay.example\n', 'docs/operations/02_connect-setup.md': 'add `t3code://app/` and `clerk://com.t3tools.t3code.callback`',
    'apps/mobile/package.json': '{}',
  }
  let calls = []
  const gh = args => {
    calls.push(args)
    const file = /contents\/(.+)\?ref=(main|v0\.1\.16)$/.exec(args.at(-1))
    if (file) {
      if (files[file[1]] === undefined) throw Object.assign(new Error('gh failed'), { stderr: 'gh: Not Found (HTTP 404)' })
      return files[file[1]]
    }
    return args[1].endsWith('/latest') ? 'v0.1.18\n' : '2026-12-18T00:00:00Z\n'
  }
  const get = async url => new Response(url === MINT_KEYS ? '{"manifests":[]}' : JSON.stringify({ time: { modified: 'x', '44.13.4': '2026-12-19T00:00:00Z', '44.13.3': '2026-12-18T00:00:00Z', '45.0.0': 'x', '44.14.0-beta.1': 'x' } }))
  const found = await readWatched(gh, LIST, { get, pause: 0 })
  assert.deepEqual(found, { ...seen(), signIn: [SIGN_IN, SIGN_IN], redirects: [['clerk://com.t3tools.t3code.callback', 't3code://app'], ['clerk://com.t3tools.t3code.callback', 't3code://app']], electron: [{ version: '44.13.3', date: '2026-12-18T00:00:00Z' }, { version: '44.13.4', date: '2026-12-19T00:00:00Z' }] })
  assert.ok(calls.every(args => args[0] === 'api' && !args.some(a => /^-(X|f|F)$|--method/.test(a))), 'it only reads')
  delete files['apps/mobile/package.json']
  delete files['packages/contracts/src/environment.ts']
  const later = await readWatched(gh, LIST, { get, pause: 0 })
  assert.deepEqual([later.phoneApp, later.theirs.protocol], [null, null])
  calls = []
  const down = args => { calls.push(args); throw Object.assign(new Error('gh failed'), { stderr: 'HTTP 502' }) }
  await assert.rejects(readWatched(down, LIST, { get, pause: 0 }), /environment\.ts: HTTP 502/)
  assert.equal(calls.length, 3)
  await assert.rejects(readWatched(gh, LIST, { get: async () => new Response('', { status: 500 }), pause: 0 }), /npm: HTTP 500/)
})

test('arguments', () => {
  assert.deepEqual(parseArgs(['report', '--repo', 'r', '--from', 'v1', '--flag', '--out', 'o']), { _: ['report'], repo: 'r', from: 'v1', flag: true, out: 'o' })
})

// ---- apply-source.mjs --probe

function probe(checkout) {
  const r = spawnSync(process.execPath, [APPLY, checkout, '--probe'], { encoding: 'utf8' })
  return { status: r.status, json: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr }
}

test('the probe on a checkout without our files: every file named as gone, nothing written, exit 0', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-probe-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'scripts'))
  fs.writeFileSync(path.join(dir, 'scripts/build-desktop-artifact.ts'), '// stand-in\n')
  const { status, json } = probe(dir)
  assert.equal(status, 0)
  // The stand-in exists (its anchors are missing); everything else is gone.
  assert.deepEqual(json.files, ['scripts/build-desktop-artifact.ts'])
  assert.ok(json.missing.some(m => m.file === 'scripts/build-desktop-artifact.ts' && m.found === 0 && m.anchor))
  assert.ok(json.missing.some(m => m.file === 'apps/web/src/components/T3Wordmark.tsx' && m.anchor === null))
  assert.ok(json.missing.some(m => m.file === 'apps/web/src/session-logic.ts' && m.anchor === null))
  assert.ok(json.missing.some(m => m.file === 'apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts' && m.anchor === null))
  // Each gone file once, not once per anchor.
  const files = json.missing.filter(m => m.anchor === null).map(m => m.file)
  assert.equal(new Set(files).size, files.length)
  // Nothing written: still only the stand-in.
  const all = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? all(path.join(d, e.name)) : [path.join(d, e.name)])
  assert.deepEqual(all(dir).map(f => path.relative(dir, f).split(path.sep).join('/')), ['scripts/build-desktop-artifact.ts'])
})

test('without --probe a missing file still stops the build', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-probe-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(path.join(dir, 'scripts'))
  fs.writeFileSync(path.join(dir, 'scripts/build-desktop-artifact.ts'), '// stand-in\n')
  const r = spawnSync(process.execPath, [APPLY, dir], { encoding: 'utf8' })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /ENOENT/)
})

const dirty = dir => execFileSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).trim()

test('the probe on the base: no missing anchor, nothing written', { skip: !process.env.T3_PROBE_CLEAN && 'set T3_PROBE_CLEAN' }, () => {
  const dir = process.env.T3_PROBE_CLEAN
  assert.equal(dirty(dir), '', 'the checkout must be clean before')
  const { status, json } = probe(dir)
  assert.equal(status, 0)
  assert.deepEqual(json.missing, [])
  assert.ok(json.files.includes('apps/web/src/components/chat/ChatComposer.tsx'))
  assert.equal(dirty(dir), '')
})

test('the probe on a version with gaps: they are named, nothing written', { skip: !process.env.T3_PROBE_GAPS && 'set T3_PROBE_GAPS' }, () => {
  const dir = process.env.T3_PROBE_GAPS
  assert.equal(dirty(dir), '', 'the checkout must be clean before')
  const { status, json } = probe(dir)
  assert.equal(status, 0)
  assert.ok(json.missing.length > 0)
  assert.equal(dirty(dir), '')
})

// ---- release.yml: the check job decides for real, with a stand-in for gh.

const WORKFLOW = fs.readFileSync(path.join(HERE, '..', '..', '.github', 'workflows', 'release.yml'), 'utf8')

// The run script of the check job's step "v", as bash.
function checkScript() {
  const start = WORKFLOW.indexOf('\n  check:\n')
  const job = WORKFLOW.slice(start, WORKFLOW.indexOf('\n  evaluate:\n'))
  const run = job.slice(job.indexOf('        run: |\n') + '        run: |\n'.length)
  return run.split('\n').map(l => l.replace(/^ {10}/, '')).join('\n')
}

const bash = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok'

function runCheck(t, { base = 'v0.1.16', sha = 'f'.repeat(40), latest = 'v0.1.16', automatic, force = false, evaluate = false, from = '', voidTags = ['v0.1.16-void.6'], titles = [], fails }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-check-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const stable = ['v0.1.14', 'v0.1.15', 'v0.1.16', 'v0.1.17', 'v0.1.18']
  fs.writeFileSync(path.join(dir, 'gh.mjs'), `
const a = process.argv.slice(2).join(' ')
const out = s => process.stdout.write(s + '\\n')
if (a.includes('contents/void/backports/backports.json')) out(${JSON.stringify(`${base} ${'f'.repeat(40)}`)})
else if (a.includes('releases/latest')) out(${JSON.stringify(latest)})
else if (a.includes('repos/pingdotgg/t3code/releases?per_page=100')) out(${JSON.stringify(stable.join('\n'))})
else if (a.includes('repos/pingdotgg/t3code/commits/')) out(${JSON.stringify(sha)})
else if (a.includes('issues?state=all&labels=t3-auswertung')) { if (${JSON.stringify((titles ?? []).join('\n'))}) out(${JSON.stringify((titles ?? []).join('\n'))}); else if (${titles === null}) process.exit(1) }
else if (a.includes('releases?per_page=100')) out(${JSON.stringify(voidTags.join('\n'))})
else if (a.includes('git/matching-refs')) {}
else if (a.includes('releases?per_page=20')) out(${JSON.stringify(voidTags[0] ?? '')})
else { process.stderr.write('unexpected gh call: ' + a + '\\n'); process.exit(3) }
`)
  fs.writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash\nexec "${process.execPath.split(path.sep).join('/')}" "$(dirname "$0")/gh.mjs" "$@"\n`, { mode: 0o755 })
  const output = path.join(dir, 'out'), summary = path.join(dir, 'summary')
  // From a file: on Windows a script passed with -c loses backslashes on the way to bash.
  const script = path.join(dir, 'check.sh')
  fs.writeFileSync(script, checkScript())
  const r = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, UPSTREAM: 'pingdotgg/t3code', GITHUB_REPOSITORY: 'Vipex9999/void-code',
      GITHUB_SHA: 'abc', GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, FORCE: String(force),
      EVALUATE: String(evaluate), FROM: from, AUTOMATIC: String(automatic), GH_TOKEN: 'x',
    },
  })
  if (fails) {
    assert.equal(r.status, 1, r.stdout)
    assert.match(r.stderr, fails)
    return null
  }
  assert.equal(r.status, 0, r.stderr)
  return Object.fromEntries(fs.readFileSync(output, 'utf8').trim().split('\n').map(l => l.split('=')))
}

test('release.yml: an automatic run never builds; it evaluates what came after the last evaluation', { skip: !bash && 'needs bash' }, t => {
  const look = more => { const o = runCheck(t, { automatic: true, ...more }); return [o.build, o.evaluate, o.from, o.latest] }
  assert.deepEqual(look({ latest: 'v0.1.16' }), ['false', 'false', 'v0.1.16', 'v0.1.16'])
  // No evaluation yet: from the base on. Even without any void release of the base (that used to build).
  assert.deepEqual(look({ latest: 'v0.1.17' }), ['false', 'true', 'v0.1.16', 'v0.1.17'])
  assert.deepEqual(look({ latest: 'v0.1.17', voidTags: [] }), ['false', 'true', 'v0.1.16', 'v0.1.17'])
  assert.deepEqual(look({ latest: 'v0.1.17', titles: ['T3 Code v0.1.17: Auswertung'] }), ['false', 'false', 'v0.1.17', 'v0.1.17'])
  assert.deepEqual(look({ latest: 'v0.1.18', titles: ['T3 Code v0.1.17: Auswertung'] }), ['false', 'true', 'v0.1.17', 'v0.1.18'])
  // The highest one counts, whatever the order; by number, not by letter.
  assert.deepEqual(look({ latest: 'v0.1.18', titles: ['T3 Code v0.1.9: Auswertung', 'T3 Code v0.1.17 bis v0.1.18: Auswertung', 'T3 Code v0.1.17: Auswertung'] }), ['false', 'false', 'v0.1.18', 'v0.1.18'])
  // Other titles with the label say nothing about versions.
  assert.deepEqual(look({ latest: 'v0.1.17', titles: ['T3 Code v0.1.18: Achtung (Protokoll 3)', 'T3 Code v0X1Y17: Auswertung', 'x T3 Code v0.1.17: Auswertung'] }), ['false', 'true', 'v0.1.16', 'v0.1.17'])
  // An older "latest" than the last evaluation (a release pulled back upstream) is nothing new.
  assert.equal(look({ latest: 'v0.1.17', titles: ['T3 Code v0.1.18: Auswertung'] })[1], 'false')
  // Without the list of issues everything since the base would look new.
  const { status } = runCheck(t, { automatic: true, latest: 'v0.1.18', titles: null, fails: /^/ }) ?? { status: 1 }
  assert.equal(status, 1)
})

test('release.yml: evaluating by hand can start earlier, but only at a stable version from the base on', { skip: !bash && 'needs bash' }, t => {
  const titles = ['T3 Code v0.1.17 bis v0.1.18: Auswertung']
  const o = runCheck(t, { evaluate: true, from: 'v0.1.16', latest: 'v0.1.18', titles })
  assert.deepEqual([o.build, o.evaluate, o.from], ['false', 'true', 'v0.1.16'])
  assert.equal(runCheck(t, { evaluate: true, latest: 'v0.1.18', titles }).evaluate, 'false')
  for (const from of ['v0.1.15', 'main', '$(id)', 'v0.1.17; id', 'v0.1.17-nightly.1']) runCheck(t, { evaluate: true, from, latest: 'v0.1.18', titles, fails: /Not a stable version of T3 Code from v0\.1\.16 on/ })
})

test('release.yml: a manual run builds the base and nothing else', { skip: !bash && 'needs bash' }, t => {
  let o = runCheck(t, { automatic: false, latest: 'v0.1.17', force: true })
  assert.deepEqual([o.build, o.evaluate, o.tag, o.version], ['true', 'false', 'v0.1.16', '0.1.16-void.7'])
  o = runCheck(t, { automatic: false, latest: 'v0.1.17' })
  assert.deepEqual([o.build, o.tag], ['false', 'v0.1.16'])
  o = runCheck(t, { automatic: false, latest: 'v0.1.17', voidTags: [] })
  assert.deepEqual([o.build, o.tag, o.version, o.previous], ['true', 'v0.1.16', '0.1.16-void.1', 'v0.1.15'])
  o = runCheck(t, { automatic: false, latest: 'v0.1.17', evaluate: true, force: true })
  assert.deepEqual([o.build, o.evaluate], ['false', 'true'])
  // The patches are made for one commit: a tag T3 Code moved, or no base at all, stops the run.
  runCheck(t, { automatic: false, force: true, sha: 'e'.repeat(40), fails: /tag v0\.1\.16 is at e{40} now/ })
  runCheck(t, { automatic: false, force: true, base: '', fails: /No stable base/ })
  assert.doesNotMatch(WORKFLOW, /inputs\.upstream|INPUT_TAG/)
})

test('release.yml: the patches go in before the packages, T3 Code\'s tests of them run before our own changes', () => {
  const job = (name, next) => WORKFLOW.slice(WORKFLOW.indexOf(`\n  ${name}:\n`), WORKFLOW.indexOf(`\n  ${next}:\n`))
  const build = job('build', 'smoke')
  const order = ['git -C src checkout -q "$TAG"', 'run: node overlay/void/apply-backports.mjs src\n', 'voidzero-dev/setup-vp@', '- run: vp install', 'apply-backports.mjs . --tests', 'void/apply-source.mjs .'].map(s => build.indexOf(s))
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), order.join())
  assert.match(job('monitor', 'build'), /sparse-checkout: void\/backports\n[\s\S]*apply-backports\.mjs src --only native\/resource-monitor\n[\s\S]*cargo build/)
})

test('release.yml: the failure report never wakes "issue → fix" nor the evaluation task', () => {
  const report = WORKFLOW.slice(WORKFLOW.indexOf('\n  report:\n'))
  assert.doesNotMatch(report, /title="Void Code could not be built/)
  assert.match(report, /title="T3-Auswertung für \$\{LATEST:-die neueste T3-Version\} fehlgeschlagen"/)
  assert.doesNotMatch(report, /--label/)
  assert.match(report, /needs: \[check, monitor, build, smoke, first-run, update, cloud-sync, linux-build, linux-tests, release-files, publish, evaluate, remind\]/)
  const publish = WORKFLOW.slice(WORKFLOW.indexOf('\n  publish:\n'), WORKFLOW.indexOf('\n  keepalive:\n'))
  assert.match(publish, /t3-evaluate\.mjs settle --version "\$VERSION"/)
  const evaluate = WORKFLOW.slice(WORKFLOW.indexOf('\n  evaluate:\n'), WORKFLOW.indexOf('\n  remind:\n'))
  assert.match(evaluate, /if: needs\.check\.outputs\.evaluate == 'true'/)
  assert.doesNotMatch(evaluate, /contents: write|--filter/)
  // Our version with the patches, then the list, then the issue, and that not in a dry run.
  const order = ['apply-backports.mjs ours\n', 'apply-source.mjs ours --probe', 'mjs watch --out', 'mjs report --repo t3 --dir ours', 'actions/upload-artifact', 'if: ${{ !inputs.dry }}', 'mjs open --title'].map(s => evaluate.indexOf(s))
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), order.join())
  assert.match(evaluate, /name: t3-auswertung\n[\s\S]*retention-days: 90/)
  const remind = WORKFLOW.slice(WORKFLOW.indexOf('\n  remind:\n'), WORKFLOW.indexOf('\n  clock:\n'))
  assert.match(remind, /void\/backports\n[\s\S]*mjs remind --days 14\n[\s\S]*mjs watch --issues\n/)
  for (const job of ['monitor', 'build', 'smoke', 'update', 'cloud-sync']) {
    const text = WORKFLOW.slice(WORKFLOW.indexOf(`\n  ${job}:\n`))
    assert.match(text.slice(0, 400), job === 'monitor' ? /if: needs\.check\.outputs\.build == 'true'/ : /needs: \[check, (monitor|build)\]/)
  }
})

test('release.yml: nothing somebody else wrote becomes part of a command', () => {
  // GitHub puts ${{ … }} into a script before the shell sees it; there only our own words may stand.
  const scripts = [...WORKFLOW.matchAll(/^( *)(?:- )?run: (\|\n(?:(?:\1 +.*)?\n)*|.*\n)/gm)].map(m => m[2])
  assert.ok(scripts.length > 30)
  for (const script of scripts) assert.doesNotMatch(script, /\$\{\{(?!\s*matrix\.)/, script.slice(0, 200))
  assert.match(WORKFLOW, /^ {10}FROM: \$\{\{ inputs\.from \}\}$/m)
})
