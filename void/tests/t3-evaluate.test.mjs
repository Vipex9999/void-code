// tools/t3-evaluate.mjs and `apply-source.mjs --probe`: the daily run evaluates a new T3 Code version instead of
// building it.
//   node --test void/tests/t3-evaluate.test.mjs
// With T3_PROBE_CLEAN=<clean T3 Code checkout of the base> and T3_PROBE_GAPS=<clean checkout with known gaps> the probe
// also runs against real T3 Code (in WSL: /root/void-build/probe-v0116 and probe-0117).
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  BODY_LIMIT, LABEL, REMINDER, buildBody, buildSummary, classify, commitLine, de, deDate, evaluatedUpTo,
  evaluationExists, isMobileOnly, issueTitle, openEvaluation, parseArgs, parseSubject, readCommits, remind, settle, wake, WAKE,
  versionsBetween,
} from '../../tools/t3-evaluate.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APPLY = path.join(HERE, '..', 'apply-source.mjs')
let n = 0
const sha = () => (++n).toString(16).padStart(40, 'a')
const commit = (subject, ours) => classify({ sha: sha(), subject }, ours)

test('commit titles: type, scopes, breaking, text', () => {
  assert.deepEqual(parseSubject('feat(web,mobile): pick a model (#12)'), { type: 'feat', scopes: ['web', 'mobile'], breaking: false, text: 'pick a model (#12)' })
  assert.deepEqual(parseSubject('fix!: drop the old flag'), { type: 'fix', scopes: [], breaking: true, text: 'drop the old flag' })
  assert.deepEqual(parseSubject('perf(server)!: faster'), { type: 'perf', scopes: ['server'], breaking: true, text: 'faster' })
  assert.deepEqual(parseSubject('fix(web, desktop): spaces'), { type: 'fix', scopes: ['web', 'desktop'], breaking: false, text: 'spaces' })
  assert.equal(parseSubject('Merge branch main').type, null)
  assert.equal(parseSubject('Merge branch main').text, 'Merge branch main')
})

test('phone app: its scopes only, unless web, server or desktop is named too', () => {
  assert.equal(isMobileOnly(['mobile']), true)
  assert.equal(isMobileOnly(['mobile-nitro', 'ios']), true)
  assert.equal(isMobileOnly(['android', 'shared']), true)
  assert.equal(isMobileOnly(['mobile', 'web']), false)
  assert.equal(isMobileOnly(['ios', 'server']), false)
  assert.equal(isMobileOnly(['web']), false)
  assert.equal(isMobileOnly([]), false)
  // A phone-only commit is counted, never marked.
  assert.deepEqual(commit('fix(mobile): Claude threads on Windows scroll').marks, [])
  assert.equal(commit('fix(mobile): Claude threads on Windows scroll').mobile, true)
})

test('marks: security, Windows, providers, our files', () => {
  const ours = new Set()
  const mine = { sha: sha(), subject: 'fix(web): the composer keeps its height' }
  ours.add(mine.sha)
  assert.deepEqual(classify(mine, ours).marks, ['ours'])
  assert.deepEqual(commit('fix(server): sanitize file names before writing').marks, ['security'])
  assert.deepEqual(commit('fix(server): fix an XSS in Markdown links').marks, ['security'])
  assert.deepEqual(commit('fix(web): escape HTML in thread titles').marks, ['security'])
  assert.deepEqual(commit('fix(server): on Windows, ending a session ends its processes').marks, ['windows'])
  assert.deepEqual(commit('fix(desktop): no false update error while the NSIS installer runs').marks, ['windows'])
  assert.deepEqual(commit('fix(server): tools start despite a broken powershell.exe on PATH').marks, ['windows'])
  assert.deepEqual(commit('fix(server): resuming a Claude thread keeps tool search').marks, ['claude'])
  assert.deepEqual(commit('fix(provider-core): Codex picks the GPT-5 default').marks, ['codex'])
  assert.deepEqual(commit('fix(clients): keep Antigravity slash commands').marks, ['gemini'])
  assert.deepEqual(commit('fix(server): Gemini and Claude share the browser guidance').marks.sort(), ['claude', 'gemini'])
  // Not security, not Windows: the Escape key, Markdown escapes, T3's secret request card.
  assert.deepEqual(commit('fix(web): Escape closes the model picker').marks, [])
  assert.deepEqual(commit('fix(web): escape literal dollar signs when copying as Markdown').marks, [])
  assert.deepEqual(commit('fix(web): keep line breaks in secret request reasons').marks, [])
  assert.deepEqual(commit('fix(shared): previews no longer garble \\[ display math').marks, [])
  assert.equal(commit('fix(desktop): Windows tray icon').desktop, true)
})

test('numbers and dates the German way', () => {
  assert.equal(de(1360), '1.360')
  assert.equal(de(65536), '65.536')
  assert.equal(de(1234567), '1.234.567')
  assert.equal(de(12), '12')
  assert.equal(deDate('2026-12-12T03:06:50Z'), '12.12.2026')
  assert.equal(deDate(''), '')
})

test('no cross-references at T3 Code: PR numbers and mentions as code, links only to commits', () => {
  const c = { sha: 'ed2fccbf22aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', subject: 'fix(server): on Windows, ending a session ends its processes (#52705)' }
  assert.equal(commitLine(c), '- fix(server): on Windows, ending a session ends its processes `#52705` · [ed2fccbf22](https://github.com/pingdotgg/t3code/commit/ed2fccbf22aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)')
  const other = commitLine({ sha: sha(), subject: 'fix(web): revert #51000 and pingdotgg/t3code#40085, thanks @someone <b>' })
  assert.match(other, /revert `#51000` and `pingdotgg\/t3code#40085`, thanks `@someone` &lt;b>/)
  assert.doesNotMatch(other.replace(/`[^`]*`/g, ''), /#\d|@\w/)
  assert.doesNotMatch(other, /\/pull\/|\/issues\//)
})

test('titles: one version, several versions, and reading them back', () => {
  assert.equal(issueTitle(['v0.1.17']), 'T3 Code v0.1.17: Auswertung')
  assert.equal(issueTitle(['v0.1.17', 'v0.1.18']), 'T3 Code v0.1.17 bis v0.1.18: Auswertung')
  assert.equal(evaluatedUpTo('T3 Code v0.1.17: Auswertung'), 'v0.1.17')
  assert.equal(evaluatedUpTo('T3 Code v0.1.17 bis v0.1.18: Auswertung'), 'v0.1.18')
  assert.equal(evaluatedUpTo('Void Code could not be built for v0.1.17'), null)
  assert.equal(evaluatedUpTo('T3-Auswertung für v0.1.17 fehlgeschlagen'), null)
  assert.deepEqual(versionsBetween(['v0.1.18', 'v0.1.16', 'v0.1.17', 'v0.1.17-nightly.20261219.6451', 'v0.1.19', 'v0.1.10'], 'v0.1.16', 'v0.1.18'), ['v0.1.17', 'v0.1.18'])
})

test('the issue: summary, sections in order, compare link, no recommendation', () => {
  const ours = new Set()
  const commits = [
    commit('fix(server): on Windows, ending a session ends its processes (#52705)'),
    commit('fix(server): resuming a Claude thread keeps tool search (#51746)'),
    commit('feat(web): show tokens (#50351)'),
    commit('perf(server): stream transcripts (#53710)'),
    commit('fix(web): a plain fix (#1)'),
    commit('fix(mobile): phone only (#2)'),
    commit('feat(mobile-nitro): phone feature (#3)'),
    commit('test(web): more tests (#4)'),
    commit('docs: readme (#5)'),
  ]
  const probe = { files: ['a.ts', 'b.ts'], missing: [{ file: 'apps/server/src/ws.ts', anchor: '"Delete the imported T3 thread"', found: 0 }, { file: 'gone.ts', anchor: null, found: 0 }] }
  const body = buildBody({ commits, base: 'v0.1.15', versions: ['v0.1.16'], date: '12.12.2026', probe, run: 'https://example.invalid/run/1' })
  assert.match(body, /^## Kurzfassung\n- Basis von Void Code: v0\.1\.15 · neue T3-Version: v0\.1\.16 \(12\.12\.2026\)\n/)
  assert.match(body, /- 9 Commits: 4 Fehlerbehebungen, 2 neue Funktionen, 1 Leistung, 2 sonstige/)
  assert.match(body, /- Markiert: 1 Windows · 1 Claude\n/)
  assert.match(body, /- Nur Handy-App \(betrifft uns nicht\): 1 Fehlerbehebungen, 1 neue Funktionen/)
  assert.match(body, /- Anker-Probe: 2 Anker passen nicht mehr/)
  const order = ['Kurzfassung', 'Sicherheit', 'Windows', 'Claude', 'Codex', 'Gemini/Antigravity', 'In Dateien, die Void Code anpasst', 'Neue Funktionen', 'Leistung', 'Betrifft uns nicht', 'Alle übrigen Fehlerbehebungen', 'Anker-Probe', 'Vergleich', 'So geht es weiter']
  assert.deepEqual([...body.matchAll(/^## (.+)$/gm)].map(m => m[1]), order)
  assert.match(body, /https:\/\/github\.com\/pingdotgg\/t3code\/compare\/v0\.1\.15\.\.\.v0\.1\.16/)
  assert.match(body, /`apps\/server\/src\/ws\.ts`: Anker nicht gefunden: `"Delete the imported T3 thread"`/)
  assert.match(body, /`gone\.ts`: Datei gibt es nicht mehr/)
  assert.match(body, /- Handy-App: 1 Fehlerbehebungen, 1 neue Funktionen, 0 sonstige\n- Tests: 1\n- Doku: 1/)
  assert.match(body, /Alle Commits stehen in der Zusammenfassung des Laufs: https:\/\/example\.invalid\/run\/1/)
  assert.doesNotMatch(body, /phone only|phone feature/)
  assert.doesNotMatch(body, /Empfehlung:/)
  assert.match(body, /Übernommen wird nur nach deinem OK/)
  const clean = buildBody({ commits: [], base: 'v0.1.15', versions: ['v0.1.16'], date: '', probe: { files: ['a'], missing: [] } })
  assert.match(clean, /- Anker-Probe: alle Anker passen/)
  assert.match(clean, /- Markiert: nichts/)
  assert.match(buildBody({ commits: [], base: 'v0.1.15', versions: ['v0.1.16'], untranslated: 42 }), /- Neue T3-Texte ohne Deutsch: 42\n/)
  assert.match(buildBody({ commits: [], base: 'v0.1.15', versions: ['v0.1.16', 'v0.1.17'], date: '19.12.2026' }), /neue T3-Versionen: v0\.1\.16, v0\.1\.17 \(v0\.1\.17 vom 19\.12\.2026\)/)
})

test('the length limit: marked commits stay complete, the rest is cut with a note, the end always stays', () => {
  const commits = []
  for (let i = 0; i < 150; i++) commits.push(commit(`fix(server): a Windows fix number ${i} with a fairly long description of what changed (#${60000 + i})`))
  for (let i = 0; i < 400; i++) commits.push(commit(`perf(web): faster thing number ${i} with a fairly long description (#${61000 + i})`))
  for (let i = 0; i < 2000; i++) commits.push(commit(`fix(web): plain fix number ${i} with a fairly long description of what changed (#${62000 + i})`))
  const body = buildBody({ commits, base: 'v0.1.16', versions: ['v0.1.17'], probe: { files: [], missing: [] } })
  assert.ok(body.length <= BODY_LIMIT, `${body.length} characters`)
  for (let i = 0; i < 150; i++) assert.ok(body.includes(`a Windows fix number ${i} `), `Windows fix ${i} missing`)
  assert.match(body, /… und [\d.]+ weitere, vollständig in der Zusammenfassung des Laufs\./)
  assert.match(body, /## Anker-Probe\n/)
  assert.match(body, /## So geht es weiter\n/)
  // Marked commits alone over the limit: they are cut, and the end still stays.
  const huge = Array.from({ length: 900 }, (_, i) => commit(`fix(server): Windows ${i} ${'x'.repeat(80)} (#${i})`))
  const cut = buildBody({ commits: huge, base: 'v0.1.16', versions: ['v0.1.17'], probe: null })
  assert.ok(cut.length <= BODY_LIMIT, `${cut.length} characters`)
  assert.match(cut, /… gekürzt: Die vollständige Liste steht in der Zusammenfassung des Laufs\./)
  assert.match(cut, /## So geht es weiter\n/)
  assert.match(cut, /Die Anker-Probe ist nicht gelaufen/)
})

test('the run summary lists every commit and stays under its limit', () => {
  const commits = [commit('fix(web): a (#1)'), commit('feat(mobile): b (#2)'), commit('chore: c')]
  const summary = buildSummary({ commits, base: 'v0.1.15', versions: ['v0.1.16'] })
  assert.match(summary, /alle 3 Commits/)
  assert.match(summary, /feat\(mobile\): b `#2` .* · Handy-App/)
  assert.match(summary, /## Sonstige \(1\)/)
  const big = buildSummary({ commits: Array.from({ length: 50 }, (_, i) => commit(`fix(web): ${i} ${'y'.repeat(100)}`)), base: 'v0.1.15', versions: ['v0.1.16'], limit: 2000 })
  assert.ok(big.length <= 2000)
  assert.match(big, /gekürzt/)
})

// A stand-in for gh: records the calls and answers from a list of issues.
function fakeGh(issues, { comments = {}, nextNumber = 100 } = {}) {
  const calls = []
  const gh = args => {
    calls.push(args)
    const [a, b] = args
    if (a === 'issue' && b === 'list') {
      const state = args[args.indexOf('--state') + 1]
      return JSON.stringify(issues.filter(i => state === 'all' || i.state.toLowerCase() === state))
    }
    if (a === 'issue' && b === 'view') return JSON.stringify({ comments: comments[args[2]] ?? [] })
    if (a === 'issue' && b === 'create') {
      const title = args[args.indexOf('--title') + 1]
      issues.push({ number: nextNumber, title, state: 'OPEN', createdAt: new Date().toISOString() })
      return `https://github.com/Vipex9999/void-code/issues/${nextNumber}\n`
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

test('an evaluation per version: exists, also when closed; other issues do not count', () => {
  const { gh } = fakeGh([
    { number: 1, title: 'T3 Code v0.1.17: Auswertung', state: 'CLOSED', createdAt: '2026-12-01T00:00:00Z' },
    { number: 2, title: 'Void Code could not be built for v0.1.18', state: 'OPEN', createdAt: '2026-12-01T00:00:00Z' },
    { number: 3, title: 'T3 Code v0.1.18 bis v0.1.19: Auswertung', state: 'OPEN', createdAt: '2026-12-01T00:00:00Z' },
  ])
  assert.equal(evaluationExists(gh, 'v0.1.17'), true)
  assert.equal(evaluationExists(gh, 'v0.1.18'), false)
  assert.equal(evaluationExists(gh, 'v0.1.19'), true)
  assert.equal(evaluationExists(gh, 'v0.1.20'), false)
})

test('opening one: label, issue, and an older open evaluation is replaced', () => {
  const issues = [
    { number: 5, title: 'T3 Code v0.1.17: Auswertung', state: 'OPEN', createdAt: '2026-12-10T00:00:00Z' },
    { number: 6, title: 'T3 Code v0.1.15: Auswertung', state: 'CLOSED', createdAt: '2026-11-10T00:00:00Z' },
    { number: 7, title: 'Something else', state: 'OPEN', createdAt: '2026-11-10T00:00:00Z' },
  ]
  const { gh, calls } = fakeGh(issues, { nextNumber: 9 })
  const result = openEvaluation(gh, 'T3 Code v0.1.17 bis v0.1.18: Auswertung', 'body.md')
  assert.deepEqual(result, { number: 9, closed: [5] })
  assert.deepEqual(calls[0].slice(0, 4), ['label', 'create', LABEL, '--force'])
  const create = calls.find(c => c[0] === 'issue' && c[1] === 'create')
  assert.deepEqual(create, ['issue', 'create', '--title', 'T3 Code v0.1.17 bis v0.1.18: Auswertung', '--body-file', 'body.md', '--label', LABEL])
  assert.deepEqual(calls.find(c => c[1] === 'close'), ['issue', 'close', '5', '--comment', 'Ersetzt durch #9.'])
  assert.equal(calls.filter(c => c[1] === 'close').length, 1)
  // The call for the PC comes last on the new issue, when the label that marks an evaluation is there already.
  assert.deepEqual(calls.filter(c => c[1] === 'edit'), [['issue', 'edit', '9', '--add-label', WAKE]])
  assert.ok(calls.findIndex(c => c[1] === 'edit') > calls.findIndex(c => c[0] === 'issue' && c[1] === 'create'))
})

test('a PC that was off is called again: only for open evaluations that nobody has picked up', () => {
  const at = '2026-12-10T00:00:00Z'
  const { gh, calls } = fakeGh([
    { number: 1, title: 'T3 Code v0.1.19: Auswertung', state: 'OPEN', createdAt: at, labels: [{ name: LABEL }, { name: WAKE }] },
    { number: 2, title: 'T3 Code v0.1.18: Auswertung', state: 'OPEN', createdAt: at, labels: [{ name: LABEL }] },
    { number: 3, title: 'T3 Code v0.1.17: Auswertung', state: 'CLOSED', createdAt: at, labels: [{ name: WAKE }] },
    { number: 4, title: 'Something else', state: 'OPEN', createdAt: at, labels: [{ name: WAKE }] },
  ])
  assert.deepEqual(wake(gh), [1])
  assert.deepEqual(calls.filter(c => c[1] === 'edit').map(c => c.slice(2)), [['1', '--remove-label', WAKE], ['1', '--add-label', WAKE]])
})

test('the reminder: once, only after 14 days, only for open evaluations', () => {
  const issues = [
    { number: 1, title: 'T3 Code v0.1.17: Auswertung', state: 'OPEN', createdAt: new Date(NOW - 15 * day).toISOString() },
    { number: 2, title: 'T3 Code v0.1.18: Auswertung', state: 'OPEN', createdAt: new Date(NOW - 13 * day).toISOString() },
    { number: 3, title: 'T3 Code v0.1.16: Auswertung', state: 'OPEN', createdAt: new Date(NOW - 30 * day).toISOString() },
    { number: 4, title: 'T3 Code v0.1.15: Auswertung', state: 'CLOSED', createdAt: new Date(NOW - 60 * day).toISOString() },
    { number: 5, title: 'Void Code could not be built for v0.1.17', state: 'OPEN', createdAt: new Date(NOW - 60 * day).toISOString() },
  ]
  const { gh, calls } = fakeGh(issues, { comments: { 3: [{ body: REMINDER }] } })
  assert.deepEqual(remind(gh, { now: NOW }), [1])
  assert.deepEqual(calls.find(c => c[1] === 'comment'), ['issue', 'comment', '1', '--body', REMINDER])
  assert.equal(calls.filter(c => c[1] === 'comment').length, 1)
  assert.equal(REMINDER, 'Erinnerung: Diese Auswertung wartet seit 14 Tagen auf deine Entscheidung.')
})

test('after a release: evaluations up to its T3 Code version are closed as taken over', () => {
  const issues = [
    { number: 1, title: 'T3 Code v0.1.17: Auswertung', state: 'OPEN', createdAt: '2026-12-10T00:00:00Z' },
    { number: 2, title: 'T3 Code v0.1.18 bis v0.1.19: Auswertung', state: 'OPEN', createdAt: '2026-12-10T00:00:00Z' },
    { number: 3, title: 'T3 Code v0.1.16: Auswertung', state: 'CLOSED', createdAt: '2026-12-01T00:00:00Z' },
  ]
  const { gh, calls } = fakeGh(issues)
  assert.deepEqual(settle(gh, { tag: 'v0.1.17', version: '0.1.17-void.1' }), [1])
  assert.deepEqual(calls.find(c => c[1] === 'close'), ['issue', 'close', '1', '--comment', 'Übernommen in 0.1.17-void.1.'])
  assert.deepEqual(settle(gh, { tag: 'v0.1.16', version: '0.1.16-void.7' }), [])
})

test('arguments', () => {
  assert.deepEqual(parseArgs(['report', '--repo', 'r', '--base', 'v1', '--flag', '--out', 'o']), { _: ['report'], repo: 'r', base: 'v1', flag: true, out: 'o' })
})

function git(dir, ...args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_COMMITTER_DATE: '2026-12-12T03:00:00Z', GIT_AUTHOR_DATE: '2026-12-12T03:00:00Z' } })
}

test('reading a clone: commits base..target and which of them change our files', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-t3-eval-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  git(dir, 'init', '-q')
  const put = (file, text, subject) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
    git(dir, 'add', '-A')
    git(dir, 'commit', '-q', '-m', subject)
  }
  put('apps/web/a.ts', '1', 'chore: start')
  git(dir, 'tag', 'v0.1.1')
  put('apps/web/a.ts', '2', 'fix(web): ours changed (#10)')
  put('apps/web/b.ts', '1', 'feat(server): something else (#11)')
  put('apps/mobile/c.ts', '1', 'fix(mobile): phone (#12)')
  git(dir, 'tag', 'v0.1.2')
  const commits = readCommits(dir, 'v0.1.1', 'v0.1.2', ['apps/web/a.ts'])
  assert.equal(commits.length, 3)
  assert.deepEqual(commits.map(c => c.marks), [[], [], ['ours']])
  assert.deepEqual(commits.map(c => c.mobile), [true, false, false])
  const out = path.join(dir, 'body.md')
  const title = path.join(dir, 'title.txt')
  const probe = path.join(dir, 'probe.json')
  fs.writeFileSync(probe, JSON.stringify({ files: ['apps/web/a.ts'], missing: [] }))
  const run = spawnSync(process.execPath, [path.join(HERE, '..', '..', 'tools', 't3-evaluate.mjs'), '--repo', dir, '--base', 'v0.1.1', '--target', 'v0.1.2', '--probe', probe, '--out', out, '--title-out', title], { encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(fs.readFileSync(title, 'utf8'), 'T3 Code v0.1.2: Auswertung\n')
  const body = fs.readFileSync(out, 'utf8')
  assert.match(body, /neue T3-Version: v0\.1\.2 \(12\.12\.2026\)/)
  assert.match(body, /- 3 Commits: 2 Fehlerbehebungen, 1 neue Funktionen, 0 Leistung, 0 sonstige/)
  assert.match(body, /- Markiert: 1 in Dateien, die Void Code anpasst/)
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

function runCheck(t, { base = 'v0.1.16', sha = 'f'.repeat(40), latest = 'v0.1.16', automatic, force = false, evaluate = false, voidTags = ['v0.1.16-void.6'], titles = [], fails }) {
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
else if (a.includes('issues?state=all&labels=t3-auswertung')) { if (${JSON.stringify(titles.join('\n'))}) out(${JSON.stringify(titles.join('\n'))}) }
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
      EVALUATE: String(evaluate), AUTOMATIC: String(automatic), GH_TOKEN: 'x',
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

test('release.yml: an automatic run never builds; a newer T3 Code is evaluated once', { skip: !bash && 'needs bash' }, t => {
  let o = runCheck(t, { automatic: true, latest: 'v0.1.16' })
  assert.deepEqual([o.build, o.evaluate, o.tag], ['false', 'false', 'v0.1.16'])
  o = runCheck(t, { automatic: true, latest: 'v0.1.17' })
  assert.deepEqual([o.build, o.evaluate, o.base, o.latest, o.tag], ['false', 'true', 'v0.1.16', 'v0.1.17', 'v0.1.16'])
  // Even without any void release of the base (that used to build).
  o = runCheck(t, { automatic: true, latest: 'v0.1.17', voidTags: [] })
  assert.deepEqual([o.build, o.evaluate], ['false', 'true'])
  o = runCheck(t, { automatic: true, latest: 'v0.1.17', titles: ['T3 Code v0.1.17: Auswertung'] })
  assert.equal(o.evaluate, 'false')
  o = runCheck(t, { automatic: true, latest: 'v0.1.18', titles: ['T3 Code v0.1.17: Auswertung'] })
  assert.equal(o.evaluate, 'true')
  o = runCheck(t, { automatic: true, latest: 'v0.1.18', titles: ['T3 Code v0.1.17 bis v0.1.18: Auswertung'] })
  assert.equal(o.evaluate, 'false')
  // v0.1.1 is not v0.1.10: the dots are literal.
  o = runCheck(t, { automatic: true, base: 'v0.1.16', latest: 'v0.1.17', titles: ['T3 Code v0X1Y17: Auswertung'] })
  assert.equal(o.evaluate, 'true')
  // An older "latest" than the base (a release pulled back upstream) is nothing new.
  o = runCheck(t, { automatic: true, base: 'v0.1.17', latest: 'v0.1.16', voidTags: ['v0.1.17-void.1'] })
  assert.equal(o.evaluate, 'false')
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
  assert.match(publish, /t3-evaluate\.mjs settle --tag "\$TAG" --version "\$VERSION"/)
  const evaluate = WORKFLOW.slice(WORKFLOW.indexOf('\n  evaluate:\n'), WORKFLOW.indexOf('\n  remind:\n'))
  assert.match(evaluate, /if: needs\.check\.outputs\.evaluate == 'true'/)
  assert.match(evaluate, /apply-source\.mjs t3 --probe/)
  assert.match(evaluate, /git clone -q --filter=blob:none --no-checkout/)
  assert.doesNotMatch(evaluate, /contents: write/)
  for (const job of ['monitor', 'build', 'smoke', 'update', 'cloud-sync']) {
    const text = WORKFLOW.slice(WORKFLOW.indexOf(`\n  ${job}:\n`))
    assert.match(text.slice(0, 400), job === 'monitor' ? /if: needs\.check\.outputs\.build == 'true'/ : /needs: \[check, (monitor|build)\]/)
  }
})
