// What a new T3 Code version brings, sorted ahead for the owner. The daily run of release.yml no longer builds a new
// T3 Code version on its own: it opens one issue per version with this text, a Void Code task on the owner's PC writes
// the assessment with a recommendation, and only the owner's OK switches the base. No packages, like the other tools.
//
//   node tools/t3-evaluate.mjs [report] --repo <T3 clone> --base v0.1.15 --target v0.1.16 --out body.md
//        [--probe probe.json] [--summary summary.md] [--title-out title.txt] [--run <url>] [--date 2026-12-12]
//        [--untranslated <count>]
//   node tools/t3-evaluate.mjs exists --target v0.1.17        prints "yes" when an evaluation issue for it exists
//   node tools/t3-evaluate.mjs open --title <title> --body body.md
//   node tools/t3-evaluate.mjs remind [--days 14]        also calls the PC again for what it has not picked up
//   node tools/t3-evaluate.mjs settle --tag v0.1.17 --version 0.1.17-void.1
//
// The GitHub commands go through `gh` with GH_REPO (or GITHUB_REPOSITORY) naming this repository.
// probe.json comes from `node void/apply-source.mjs <T3 checkout> --probe`.
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { compareVersions } from '../void/extensions/whats-new.mjs'

export const LABEL = 't3-auswertung'
// Setting this label is what calls the task on the owner's PC, and the task takes it off when its assessment is written.
// A PC that is off or asleep never hears of a call: T3 Connect answers 503 and GitHub does not send it again. So the
// daily run calls again as long as the label is still there.
export const WAKE = 't3-weckruf'
export const T3 = 'https://github.com/pingdotgg/t3code'
// GitHub cuts an issue body at 65,536 characters; a little room stays for safety.
export const BODY_LIMIT = 65000
// $GITHUB_STEP_SUMMARY takes up to 1 MiB per step.
export const SUMMARY_LIMIT = 1000000
export const REMINDER = 'Erinnerung: Diese Auswertung wartet seit 14 Tagen auf deine Entscheidung.'

const STABLE = /^v\d+\.\d+\.\d+$/
const MOBILE = new Set(['mobile', 'mobile-nitro', 'ios', 'android'])
const DESKTOP_APP = new Set(['web', 'server', 'desktop'])

// Pre-sorting by keywords in the commit title, not an assessment: the agent on the PC reads the titles.
export const MARKS = [
  { key: 'security', title: 'Sicherheit', count: 'Sicherheit',
    // "escape" in the sense of escaping input, not the Escape key or a Markdown escape; "secret" not T3's secret
    // request card.
    re: /\b(security|vulnerab\w*|cve(-\d+-\d+)?|xss|injections?|sanitiz\w*|sanitis\w*|unescaped|escap\w* (html|output|shell|user input|input|arguments?|paths?)|auth|authenticat\w*|authoriz\w*|token leaks?|leak\w* (an? |the |its )?(tokens?|secrets?|keys?|credentials?)|secrets?(?! (requests?|references?)\b)|sandbox\w*|permissions?)\b/i },
  { key: 'windows', title: 'Windows', count: 'Windows',
    // Path separators by name only: a bare backslash in a title is mostly a Markdown escape.
    re: /\b(windows|win32|powershell|cmd\.exe|wsl\d?|installers?|nsis|drive letters?|unc paths?)\b|\.exe\b|\bpath separators?\b/i },
  { key: 'claude', title: 'Claude', count: 'Claude', re: /\b(claude|anthropic)\b/i },
  { key: 'codex', title: 'Codex', count: 'Codex', re: /\b(codex|openai|gpt[\w.-]*)\b/i },
  { key: 'gemini', title: 'Gemini/Antigravity', count: 'Gemini/Antigravity', re: /\b(gemini|antigravity|google)\b/i },
]

// "feat(web,mobile)!: text (#123)" → type, scopes, breaking, text. Titles without a type keep type null.
export function parseSubject(subject) {
  const m = /^([a-z]+)(?:\(([^)]*)\))?(!)?:\s*(.*)$/i.exec(subject.trim())
  if (!m) return { type: null, scopes: [], breaking: false, text: subject.trim() }
  const scopes = (m[2] ?? '').split(/[,\s/]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
  return { type: m[1].toLowerCase(), scopes, breaking: Boolean(m[3]), text: m[4] }
}

// Only the phone app: one of its scopes, and none of web, server or desktop.
export function isMobileOnly(scopes) {
  return scopes.some(s => MOBILE.has(s)) && !scopes.some(s => DESKTOP_APP.has(s))
}

export function classify(commit, ourShas = new Set()) {
  const parsed = parseSubject(commit.subject)
  const mobile = isMobileOnly(parsed.scopes)
  const marks = []
  if (!mobile) {
    for (const mark of MARKS) if (mark.re.test(commit.subject)) marks.push(mark.key)
    if (ourShas.has(commit.sha)) marks.push('ours')
  }
  return { ...commit, ...parsed, mobile, marks, desktop: parsed.scopes.includes('desktop') }
}

// 1360 → "1.360"
export function de(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

// 2026-12-12T… → 12.12.2026
export function deDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m ? `${m[3]}.${m[2]}.${m[1]}` : ''
}

// One commit as a list line. No cross-references at T3 Code: pull request numbers (and mentions) only as code, links
// only to commits, so no "mentioned this" lands under T3 Code's pull requests.
export function commitLine(c) {
  let s = c.subject.trim().replace(/</g, '&lt;')
  s = s.replace(/\s*\((#\d+)\)\s*$/, ' $1')
  s = s.replace(/(^|[^\w`])((?:[\w.-]+\/[\w.-]+)?#\d+)\b/g, '$1`$2`')
  s = s.replace(/(^|[^\w`/])@([a-z\d](?:[a-z\d-]*[a-z\d])?)\b/gi, '$1`@$2`')
  return `- ${s} · [${c.sha.slice(0, 10)}](${T3}/commit/${c.sha})`
}

export function issueTitle(versions) {
  if (!versions.length) throw new Error('no version to evaluate')
  const first = versions[0], last = versions[versions.length - 1]
  return first === last ? `T3 Code ${last}: Auswertung` : `T3 Code ${first} bis ${last}: Auswertung`
}

// "T3 Code v0.1.17 bis v0.1.18: Auswertung" → "v0.1.18", other titles → null.
export function evaluatedUpTo(title) {
  const m = /^T3 Code (v\d+\.\d+\.\d+)(?: bis (v\d+\.\d+\.\d+))?: Auswertung$/.exec(title ?? '')
  return m ? (m[2] ?? m[1]) : null
}

// The stable versions after base up to target, oldest first.
export function versionsBetween(tags, base, target) {
  return [...new Set(tags.map(t => t.trim()))]
    .filter(t => STABLE.test(t) && compareVersions(t, base) > 0 && compareVersions(t, target) <= 0)
    .sort(compareVersions)
}

function countTypes(list) {
  const fix = list.filter(c => c.type === 'fix').length
  const feat = list.filter(c => c.type === 'feat').length
  const perf = list.filter(c => c.type === 'perf').length
  return { fix, feat, perf, other: list.length - fix - feat - perf }
}

function plural(n, one, many) { return `${de(n)} ${n === 1 ? one : many}` }

function probeLines(probe) {
  if (!probe) return { short: 'nicht gelaufen', lines: ['Die Anker-Probe ist nicht gelaufen.'] }
  const missing = probe.missing ?? []
  if (!missing.length) {
    return { short: 'alle Anker passen', lines: [`Alle Anker passen (${de(probe.files?.length ?? 0)} T3-Dateien, die Void Code anpasst).`] }
  }
  const short = missing.length === 1 ? '1 Anker passt nicht mehr' : `${de(missing.length)} Anker passen nicht mehr`
  const lines = missing.map(m => {
    if (m.note) return `- \`${m.file}\`: ${m.note === 'exists upstream now; ours needs another name' ? 'gibt es jetzt auch bei T3, unsere Datei braucht einen anderen Namen' : m.note}`
    if (m.anchor == null) return `- \`${m.file}\`: Datei gibt es nicht mehr`
    const first = m.anchor.split('\n').map(l => l.trim()).find(Boolean) ?? ''
    const where = m.found === 0 ? 'nicht gefunden' : `${de(m.found)}-mal gefunden`
    return `- \`${m.file}\`: Anker ${where}: \`${first.replace(/`/g, "'").slice(0, 160)}\``
  })
  return { short, lines }
}

// The issue text: German headings and counts, English commit titles, no recommendation.
export function buildBody({ commits, base, versions, date, probe, run, untranslated, limit = BODY_LIMIT }) {
  const target = versions[versions.length - 1]
  const relevant = commits.filter(c => !c.mobile)
  const mobile = commits.filter(c => c.mobile)
  const all = countTypes(commits)
  const mob = countTypes(mobile)
  const marked = key => relevant.filter(c => c.marks.includes(key))
  const markCounts = [...MARKS.map(m => [m.count, marked(m.key).length]), ['in Dateien, die Void Code anpasst', marked('ours').length]]
  const probeInfo = probeLines(probe)
  const newVersions = versions.length === 1
    ? `neue T3-Version: ${target}${date ? ` (${date})` : ''}`
    : `neue T3-Versionen: ${versions.join(', ')} (${target}${date ? ` vom ${date}` : ''})`

  const head = [
    '## Kurzfassung',
    `- Basis von Void Code: ${base} · ${newVersions}`,
    `- ${plural(commits.length, 'Commit', 'Commits')}: ${de(all.fix)} Fehlerbehebungen, ${de(all.feat)} neue Funktionen, ${de(all.perf)} Leistung, ${de(all.other)} sonstige`,
    `- Markiert: ${markCounts.filter(([, n]) => n).map(([name, n]) => `${de(n)} ${name}`).join(' · ') || 'nichts'}`,
    `- Nur Handy-App (betrifft uns nicht): ${de(mob.fix)} Fehlerbehebungen, ${de(mob.feat)} neue Funktionen`,
    ...(untranslated == null ? [] : [`- Neue T3-Texte ohne Deutsch: ${de(untranslated)}`]),
    `- Anker-Probe: ${probeInfo.short}`,
    '',
  ]
  const section = (title, list, empty = 'Keine.') => [`## ${title}`, ...(list.length ? list.map(commitLine) : [empty]), '']

  const windows = marked('windows')
  const markedPart = [
    ...section('Sicherheit', marked('security')),
    `## Windows`,
    ...(windows.length ? [`${plural(windows.length, 'Commit', 'Commits')}, davon ${de(windows.filter(c => c.desktop).length)} im Bereich \`desktop\`.`, '', ...windows.map(commitLine)] : ['Keine.']),
    '',
    ...section('Claude', marked('claude')),
    ...section('Codex', marked('codex')),
    ...section('Gemini/Antigravity', marked('gemini')),
    ...section('In Dateien, die Void Code anpasst', marked('ours')),
  ].join('\n')
  const tests = relevant.filter(c => c.type === 'test').length
  const docs = relevant.filter(c => c.type === 'docs').length
  const notUs = [
    '## Betrifft uns nicht',
    `- Handy-App: ${de(mob.fix)} Fehlerbehebungen, ${de(mob.feat)} neue Funktionen, ${de(mob.perf + mob.other)} sonstige`,
    `- Tests: ${de(tests)}`,
    `- Doku: ${de(docs)}`,
    '',
  ].join('\n')
  const probePart = ['## Anker-Probe', ...probeInfo.lines, ''].join('\n')
  const tail = [
    '## Vergleich',
    `${T3}/compare/${base}...${target}`,
    '',
    '## So geht es weiter',
    'Der Agent auf dem PC schreibt die Bewertung mit Empfehlung ins Vault, Telegram Remote meldet sie. Übernommen wird nur nach deinem OK.',
    ...(run ? ['', `Alle Commits stehen in der Zusammenfassung des Laufs: ${run}`] : []),
    '',
  ].join('\n')

  // Marked commits are always complete. New features, performance and the other fixes share the room that is left,
  // in that order, as many as fit; the run's summary keeps every commit.
  const flex = [
    { title: 'Neue Funktionen', list: relevant.filter(c => c.type === 'feat'), one: 'neue Funktion', many: 'neue Funktionen', fold: false },
    { title: 'Leistung', list: relevant.filter(c => c.type === 'perf'), one: 'Verbesserung', many: 'Verbesserungen', fold: true },
    { title: 'Alle übrigen Fehlerbehebungen', list: relevant.filter(c => c.type === 'fix' && !c.marks.length), one: 'Fehlerbehebung', many: 'Fehlerbehebungen', fold: true },
  ]
  // Headings, <details> and the "… und N weitere" lines of the three sections.
  const frame = 3 * 160
  let budget = limit - [head.join('\n'), markedPart, notUs, probePart, tail].reduce((n, p) => n + p.length + 1, 0) - frame
  let marks = markedPart
  // Marked commits alone over the limit (GitHub would refuse the issue): they are cut, nothing else is.
  if (budget < 0) {
    const note = '\n… gekürzt: Die vollständige Liste steht in der Zusammenfassung des Laufs.\n'
    marks = markedPart.slice(0, Math.max(0, markedPart.length + budget - note.length)).replace(/\n[^\n]*$/, '') + note
    budget = 0
  }
  const flexText = flex.map(f => {
    const lines = []
    for (const c of f.list) {
      const line = commitLine(c)
      if (line.length + 1 > budget) break
      lines.push(line)
      budget -= line.length + 1
    }
    const left = f.list.length - lines.length
    if (!f.list.length) return [`## ${f.title}`, 'Keine.', ''].join('\n')
    const more = left > 0 ? ['', `… und ${de(left)} weitere, vollständig in der Zusammenfassung des Laufs.`] : []
    const parts = f.fold
      ? ['<details>', `<summary>${plural(f.list.length, f.one, f.many)}</summary>`, '', ...lines, ...more, '', '</details>']
      : [...lines, ...more]
    return [`## ${f.title}`, ...parts, ''].join('\n')
  })
  const body = [head.join('\n'), marks, flexText[0], flexText[1], notUs, flexText[2], probePart, tail].join('\n')
  return body
}

// Every commit, grouped by type, for $GITHUB_STEP_SUMMARY.
export function buildSummary({ commits, base, versions, limit = SUMMARY_LIMIT }) {
  const target = versions[versions.length - 1]
  const groups = [
    ['Fehlerbehebungen', c => c.type === 'fix'],
    ['Neue Funktionen', c => c.type === 'feat'],
    ['Leistung', c => c.type === 'perf'],
    ['Sonstige', c => !['fix', 'feat', 'perf'].includes(c.type)],
  ]
  const lines = [`# T3 Code ${base} → ${target}: alle ${de(commits.length)} Commits`, '']
  for (const [title, test] of groups) {
    const list = commits.filter(test)
    lines.push(`## ${title} (${de(list.length)})`, '', ...list.map(c => `${commitLine(c)}${c.mobile ? ' · Handy-App' : ''}${c.marks.length ? ` · ${c.marks.join(', ')}` : ''}`), '')
  }
  let text = lines.join('\n')
  if (text.length > limit) text = text.slice(0, limit - 80) + '\n\n… gekürzt (Grenze der Zusammenfassung).\n'
  return text
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

// Reads the commits base..target from a T3 Code clone (a blob-less clone is enough).
export function readCommits(repo, base, target, files = []) {
  const raw = git(repo, ['log', '--no-color', '--format=%H%x1f%s%x1e', `${base}..${target}`])
  const commits = raw.split('\x1e').map(r => r.trim()).filter(Boolean).map(r => {
    const [sha, subject] = r.split('\x1f')
    return { sha, subject }
  })
  let ours = new Set()
  if (files.length) {
    ours = new Set(git(repo, ['log', '--no-color', '--format=%H', `${base}..${target}`, '--', ...files]).split('\n').map(s => s.trim()).filter(Boolean))
  }
  return commits.map(c => classify(c, ours))
}

export function report(opts) {
  const { repo, base, target } = opts
  if (!repo || !base || !target) throw new Error('report needs --repo, --base and --target')
  const probe = opts.probe ? JSON.parse(fs.readFileSync(opts.probe, 'utf8')) : null
  const versions = versionsBetween(git(repo, ['tag', '-l', 'v*']).split('\n'), base, target)
  if (!versions.includes(target)) versions.push(target)
  const commits = readCommits(repo, base, target, probe?.files ?? [])
  const date = opts.date ? deDate(opts.date) : deDate(git(repo, ['log', '-1', '--format=%cI', target]).trim())
  const untranslated = opts.untranslated == null ? null : Number(opts.untranslated)
  const body = buildBody({ commits, base, versions, date, probe, run: opts.run, untranslated })
  const title = issueTitle(versions)
  if (opts.out) fs.writeFileSync(opts.out, body)
  else process.stdout.write(body)
  if (opts['title-out']) fs.writeFileSync(opts['title-out'], `${title}\n`)
  if (opts.summary) fs.appendFileSync(opts.summary, buildSummary({ commits, base, versions }))
  return { title, body, commits }
}

// ---- GitHub: the issue, the reminder, settling after a release. `gh` is a function (args → stdout), so the tests
// can stand in for the real CLI.

export function realGh(args) {
  const repo = process.env.GH_REPO || process.env.GITHUB_REPOSITORY
  return execFileSync('gh', [...args, ...(repo ? ['-R', repo] : [])], { encoding: 'utf8' })
}

export function listEvaluations(gh, state = 'all') {
  const raw = gh(['issue', 'list', '--state', state, '--limit', '300', '--search', 'Auswertung in:title', '--json', 'number,title,state,createdAt,labels'])
  return JSON.parse(raw || '[]').filter(i => evaluatedUpTo(i.title))
}

export function evaluationExists(gh, target) {
  return listEvaluations(gh).some(i => evaluatedUpTo(i.title) === target)
}

export function openEvaluation(gh, title, bodyFile) {
  gh(['label', 'create', LABEL, '--force', '--color', 'e0a74e', '--description', 'Neue T3-Code-Version, vorsortiert zur Auswertung'])
  const url = gh(['issue', 'create', '--title', title, '--body-file', bodyFile, '--label', LABEL]).trim()
  const number = Number(/\/issues\/(\d+)/.exec(url)?.[1])
  if (!number) throw new Error(`no issue number in: ${url}`)
  gh(['label', 'create', WAKE, '--force', '--color', 'c5c5cc', '--description', 'Wartet darauf, dass der PC die Auswertung schreibt'])
  gh(['issue', 'edit', String(number), '--add-label', WAKE])
  // The new one sums up everything since the base; an older open one is done with that.
  const older = listEvaluations(gh, 'open').filter(i => i.number !== number)
  for (const i of older) gh(['issue', 'close', String(i.number), '--comment', `Ersetzt durch #${number}.`])
  return { number, closed: older.map(i => i.number) }
}

// Only a label that is set anew makes GitHub report it.
export function wake(gh) {
  const waiting = listEvaluations(gh, 'open').filter(i => (i.labels ?? []).some(l => l.name === WAKE)).map(i => i.number)
  for (const n of waiting) for (const change of ['--remove-label', '--add-label']) gh(['issue', 'edit', String(n), change, WAKE])
  return waiting
}

export function remind(gh, { now = Date.now(), days = 14 } = {}) {
  const reminded = []
  for (const i of listEvaluations(gh, 'open')) {
    if (now - Date.parse(i.createdAt) < days * 86400000) continue
    const comments = JSON.parse(gh(['issue', 'view', String(i.number), '--json', 'comments']) || '{}').comments ?? []
    if (comments.some(c => (c.body ?? '').startsWith('Erinnerung:'))) continue
    gh(['issue', 'comment', String(i.number), '--body', REMINDER])
    reminded.push(i.number)
  }
  return reminded
}

// After a release on T3 Code version <tag>: the evaluations up to it are taken over.
export function settle(gh, { tag, version }) {
  const done = listEvaluations(gh, 'open').filter(i => compareVersions(evaluatedUpTo(i.title), tag) <= 0)
  for (const i of done) gh(['issue', 'close', String(i.number), '--comment', `Übernommen in ${version}.`])
  return done.map(i => i.number)
}

export function parseArgs(argv) {
  const opts = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) opts[key] = true
      else { opts[key] = next; i++ }
    } else opts._.push(a)
  }
  return opts
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const opts = parseArgs(process.argv.slice(2))
  const command = opts._[0] ?? 'report'
  try {
    if (command === 'report') {
      const { title, commits } = report(opts)
      console.error(`${title}: ${commits.length} commits`)
    } else if (command === 'exists') {
      console.log(evaluationExists(realGh, opts.target) ? 'yes' : 'no')
    } else if (command === 'open') {
      const { number, closed } = openEvaluation(realGh, opts.title, opts.body)
      console.log(`#${number}${closed.length ? `, closed ${closed.map(n => `#${n}`).join(', ')}` : ''}`)
    } else if (command === 'remind') {
      const reminded = remind(realGh, { days: Number(opts.days ?? 14) })
      console.log(reminded.length ? `reminded ${reminded.map(n => `#${n}`).join(', ')}` : 'nothing to remind')
      const woken = wake(realGh)
      console.log(woken.length ? `called the PC again for ${woken.map(n => `#${n}`).join(', ')}` : 'nothing waits for the PC')
    } else if (command === 'settle') {
      const closed = settle(realGh, { tag: opts.tag, version: opts.version })
      console.log(closed.length ? `closed ${closed.map(n => `#${n}`).join(', ')}` : 'nothing to settle')
    } else {
      throw new Error(`unknown command: ${command}`)
    }
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}
