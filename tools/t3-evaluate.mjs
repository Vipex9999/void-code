// Void Code stays on one T3 Code version (void/backports/backports.json). This sorts what newer versions bring, commit
// by commit, for single fixes to take over from: does it fit on our version with our patches, is the code it repairs
// ours at all, and does it concern the app for the PC, the one for the phone, or both? The daily run of release.yml
// opens one issue per version with the result, and a Void Code task on the owner's PC reads the code and writes what is
// worth taking over. A watch looks every day at the places where our version can grow old. No packages.
//
//   node tools/t3-evaluate.mjs report --repo <T3 clone> --dir <our version with our patches> --from v0.1.18
//        --target v0.1.19 [--probe probe.json] [--watch watch.json] [--date 2026-12-26] [--run <url>]
//        [--out body.md] [--title-out title.txt] [--json commits.json] [--summary summary.md]
//   node tools/t3-evaluate.mjs open --title <title> --body body.md
//   node tools/t3-evaluate.mjs watch [--out watch.json] [--issues]     with --issues it opens and closes its own issues
//   node tools/t3-evaluate.mjs remind [--days 14]        also calls the PC again for what it has not picked up
//   node tools/t3-evaluate.mjs settle --version 0.1.16-void.12         closes what is decided ("decidedUpTo")
//
// The clone needs T3 Code's history with file contents. The GitHub commands go through `gh` with GH_REPO (or
// GITHUB_REPOSITORY) naming this repository. probe.json comes from `node void/apply-source.mjs <our version> --probe`.
//
// Titles and files of T3 Code are other people's words: they end up in an issue as text that mentions nobody and links
// to nothing (safeText), and never in a command.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { loadBackports } from '../void/apply-backports.mjs'
import { compareVersions } from '../void/extensions/whats-new.mjs'
import { judgeAll, kindOf, movedFiles, phoneKind, reach, WATCHED, watchedValues } from './lib/t3-patch.mjs'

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
const DAY = 86400000

// ---- Words

// 1360 → "1.360"
export function de(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

// 2026-12-12T… → 12.12.2026
export function deDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '')
  return m ? `${m[3]}.${m[2]}.${m[1]}` : ''
}

// What GitHub would turn into a link, a mention or a "mentioned this" under T3 Code's pull requests.
const LIVE = /(?:https?:\/\/|www\.)[^\s`]+|(?:[\w.-]+\/[\w.-]+)?#\d+\b|[\w.-]+\/[\w.-]+@[\da-f]{7,40}\b|\bGH-\d+\b|(?<!\w)@[a-z\d](?:[\w-]*\w)?(?:\/[\w-]+)?/i

/** Somebody else's line as plain text for Markdown. */
export function safeText(text) {
  const plain = s => s.replace(/[\\*_[\]~|$!]/g, '\\$&').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  // Two pieces of code side by side would become one, with everything around them turned inside out.
  const join = parts => parts.reduce((all, part) => all + (all.endsWith('`') && part.startsWith('`') ? ' ' : '') + part, '')
  const quiet = s => {
    const parts = []
    // The rest is looked at anew each time: behind a piece of code an @ stands alone again.
    for (let m; (m = LIVE.exec(s)); s = s.slice(m.index + m[0].length)) parts.push(plain(s.slice(0, m.index)), `\`${m[0]}\``)
    return join([...parts, plain(s)])
  }
  // Words T3 Code already wrote as code stay code, unless a backtick has no partner.
  const code = /((?<![^\s("'[])`[^`]+`(?![^\s.,:;!?)"'\]]))/
  let line = text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim()
  if (line.split(code).some((part, i) => i % 2 === 0 && part.includes('`'))) line = line.replaceAll('`', "'")
  return join(line.split(code).map((part, i) => i % 2 ? part : quiet(part)))
}

// ---- One commit

// Pre-sorting by keywords in the commit title, not an assessment: the agent on the PC reads the code.
export const MARKS = [
  { key: 'security', title: 'Sicherheit',
    // "escape" in the sense of escaping input, not the Escape key or a Markdown escape; "secret" not T3's secret
    // request card.
    re: /\b(security|vulnerab\w*|cve(-\d+-\d+)?|xss|injections?|sanitiz\w*|sanitis\w*|unescaped|escap\w* (html|output|shell|user input|input|arguments?|paths?)|auth|authenticat\w*|authoriz\w*|token leaks?|leak\w* (an? |the |its )?(tokens?|secrets?|keys?|credentials?)|secrets?(?! (requests?|references?)\b)|sandbox\w*|permissions?)\b/i },
  { key: 'windows', title: 'Windows',
    // Path separators by name only: a bare backslash in a title is mostly a Markdown escape.
    re: /\b(windows|win32|powershell|cmd\.exe|wsl\d?|installers?|nsis|drive letters?|unc paths?)\b|\.exe\b|\bpath separators?\b/i },
  { key: 'claude', title: 'Claude', re: /\b(claude|anthropic)\b/i },
  { key: 'codex', title: 'Codex', re: /\b(codex|openai|gpt[\w.-]*)\b/i },
  { key: 'gemini', title: 'Gemini/Antigravity', re: /\b(gemini|antigravity|google)\b/i },
]
const PHONE = new Set(['mobile', 'mobile-nitro', 'ios', 'android'])
const IPHONE = /\b(ios|iphones?|ipads?|ipados|live activit(?:y|ies)|dynamic island|xcode|testflight|voiceover|siri|app store|swiftlint)\b/i
const MAC = /\b(macos|macs?|darwin|homebrew|touch bar|apple silicon)\b/i
const ELSEWHERE = /\b(windows|linux|wsl|android|wayland|x11)\b/i
// Types without anything for the app in them, unless they name security.
const NO_APP = new Set(['test', 'docs', 'ci', 'chore', 'style', 'build'])

// "feat(web,mobile)!: text (#123)" → type, scopes, breaking, text. Titles without a type keep type null.
export function parseSubject(subject) {
  const m = /^([a-z]+)(?:\(([^)]*)\))?(!)?:\s*(.*)$/i.exec(subject.trim())
  if (!m) return { type: null, scopes: [], breaking: false, text: subject.trim() }
  const scopes = (m[2] ?? '').split(/[,\s/]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
  return { type: m[1].toLowerCase(), scopes, breaking: Boolean(m[3]), text: m[4] }
}

/**
 * Which app a commit changes: 'pc', 'phone', 'both', or null. Both apps are built from packages/, so a change there
 * counts for the ones that import the file (`reached`: { pc, phone }, sets of files). The contracts are imported by
 * everything and mostly only say what the server and one app agreed on, so they decide only when nothing else does.
 */
export function sideOf({ files, scopes }, reached) {
  const code = files.filter(f => kindOf(f) === 'code')
  const shared = code.filter(f => f.startsWith('packages/') && !f.startsWith('packages/contracts/'))
  const own = code.filter(f => !f.startsWith('packages/'))
  const known = f => reached.pc.has(f) || reached.phone.has(f)
  // A file our version does not have yet: the title says whom it is for.
  const forPhone = f => known(f) ? reached.phone.has(f) : scopes.some(s => PHONE.has(s) || s === 'clients')
  const onlyContracts = code.length > 0 && !own.length && !shared.length
  const phone = files.some(f => kindOf(f) === 'phone' && phoneKind(f) === 'code') || shared.some(forPhone) || onlyContracts
  const pc = own.length > 0 || shared.some(f => !known(f) || reached.pc.has(f)) || onlyContracts
  return pc ? phone ? 'both' : 'pc' : phone ? 'phone' : null
}

/** The whole commit: its part for the PC and its part in the phone app belong together. */
export function fitOf({ result, phone }) {
  const parts = [...new Set([result, phone].filter(r => r !== 'none'))]
  if (parts.length < 2) return parts[0] ?? 'none'
  return parts.some(r => r === 'fits' || r === 'adapt') ? 'adapt' : 'unclear'
}

/**
 * A judged commit ({ sha, subject, result, phone, tests, files }) with everything the issue says about it. `skip` is why
 * it is not in the issue: 'taken', 'none' (no code), 'iphone', 'nitro' (T3 Code's second phone app), 'mac', 'type',
 * 'foreign', 'unclear'.
 */
export function classify(commit, { reached = { pc: new Set(), phone: new Set() }, ours = new Set(), taken = new Map() } = {}) {
  const parsed = parseSubject(commit.subject), { subject, files } = commit
  const marks = MARKS.filter(m => m.re.test(subject)).map(m => m.key)
  const side = sideOf({ files, scopes: parsed.scopes }, reached), fit = fitOf(commit)
  const phoneTitle = parsed.scopes.length > 0 && parsed.scopes.every(s => PHONE.has(s))
  const inPhone = files.some(f => kindOf(f) === 'phone')
  const iphone = (side === null && files.some(f => kindOf(f) === 'phone' && phoneKind(f) === 'ios'))
    || (IPHONE.test(subject) && !ELSEWHERE.test(subject) && (side === 'phone' || (side === 'both' && phoneTitle)))
  const security = marks.includes('security')
  const skip = taken.has(commit.sha) ? 'taken' : iphone ? 'iphone' : fit === 'none' ? 'none'
    : phoneTitle && !inPhone && parsed.scopes.includes('mobile-nitro') ? 'nitro'
    : security ? fit === 'foreign' ? 'foreign' : null
    : MAC.test(subject) && !ELSEWHERE.test(subject) ? 'mac' : NO_APP.has(parsed.type) ? 'type'
    : fit === 'foreign' || fit === 'unclear' ? fit : null
  const section = skip ? null : security ? 'security' : side === 'phone' ? 'phone' : marks[0] ?? (parsed.type === 'feat' ? 'feat' : 'rest')
  const brings = [
    ...(files.some(f => /\/persistence\/Migrations\/\d+_/.test(f)) ? ['database'] : []),
    ...(files.some(f => /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$|^patches\//.test(f)) ? ['packages'] : []),
    ...(files.some(f => /\/i18n\/translations\//.test(f)) ? ['texts'] : []),
  ]
  return { ...commit, ...parsed, marks, side, fit, skip, section, brings, touchesOurs: files.some(f => ours.has(f)), ...(taken.has(commit.sha) ? { taken: taken.get(commit.sha) } : {}) }
}

const SIDES = { pc: 'PC', phone: 'Handy', both: 'beide' }
const FITS = { fits: 'Passt direkt', adapt: 'Mit Anpassung', unclear: 'Unklar', foreign: 'Eher nicht unser Code', none: 'Ohne Code' }

/** One commit as a list line. The pull request only as code, the link only to the commit. */
export function commitLine(c) {
  const subject = c.subject.trim().replace(/\s*\((#\d+)\)\s*$/, ' $1')
  // A fix is never taken over by half, so the line says when only one of the two parts makes work.
  const part = c.result !== 'none' && c.phone !== 'none' && c.result !== c.phone
    ? c.result === 'fits' ? ' (Handy-Teil passt nicht direkt)' : c.phone === 'fits' ? ' (PC-Teil passt nicht direkt)' : '' : ''
  return `- ${safeText(subject)} · [${c.sha.slice(0, 10)}](${T3}/commit/${c.sha.slice(0, 16)})${c.side ? ` · ${SIDES[c.side]}${part}` : ''}`
}

// ---- The issue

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

// The stable versions after `from` up to target, oldest first.
export function versionsBetween(tags, from, target) {
  return [...new Set(tags.map(t => t.trim()))]
    .filter(t => STABLE.test(t) && compareVersions(t, from) > 0 && compareVersions(t, target) <= 0)
    .sort(compareVersions)
}

const RANK = { fix: 0, feat: 1, revert: 2, perf: 4, refactor: 5 }
const rank = c => RANK[c.type] ?? 3
const count = (list, test) => de(list.filter(test).length)

// In the order of the issue. `keep`: which ones keep their lines longest when the room runs out; 0 is never cut.
const SECTIONS = [
  { key: 'security', title: 'Sicherheit', keep: 0 },
  { key: 'windows', title: 'Windows', keep: 1 },
  { key: 'claude', title: 'Claude', keep: 2 },
  { key: 'codex', title: 'Codex', keep: 3 },
  { key: 'gemini', title: 'Gemini/Antigravity', keep: 4 },
  { key: 'feat', title: 'Neue Funktionen', keep: 6 },
  { key: 'phone', title: 'Nur Handy-App', keep: 5 },
  { key: 'rest', title: 'Übrige Fehlerbehebungen', keep: 7, fold: true },
]
const HINT = 'vollständig in der Datei am Lauf'

/** The issue text: German headings and counts, English commit titles, no recommendation. */
export function buildBody({ commits, base, versions, date, points = [], run, limit = BODY_LIMIT }) {
  const target = versions[versions.length - 1]
  const open = commits.filter(c => c.skip !== 'taken' && c.skip !== 'iphone')
  const listed = commits.filter(c => c.section)
  const alarms = points.filter(p => p.alarm)
  const head = [
    '## Kurzfassung',
    `- Void Code bleibt auf T3 Code ${base}. Geprüft: ${versions.length > 1 ? `${versions[0]} bis ${target}` : target}${date ? ` (${date})` : ''}, ${de(commits.length)} ${commits.length === 1 ? 'Commit' : 'Commits'}`,
    `- ${['fits', 'adapt', 'foreign', 'unclear', 'none'].map(fit => `${FITS[fit]}: ${count(open, c => c.fit === fit)}`).join(' · ')}`,
    `- Nur iPhone: ${count(commits, c => c.skip === 'iphone')} · Schon übernommen: ${count(commits, c => c.skip === 'taken')}`,
    `- Vorschläge: ${de(listed.length)}, davon ${Object.entries(SIDES).map(([side, name]) => `${name} ${count(listed, c => c.side === side)}`).join(' · ')}`,
    `- Achtung-Punkte: ${alarms.length ? `${alarms.length} von ${points.length} ${alarms.length === 1 ? 'braucht' : 'brauchen'} einen Blick` : 'nichts Auffälliges'}`,
    '',
    '## Achtung-Punkte',
    ...(points.length ? points.map(p => `- ${p.alarm ? '**Achtung:** ' : ''}${p.text}`) : ['Nicht geprüft.']),
    '',
  ].join('\n')
  const tail = [
    '## So geht es weiter',
    `Der Agent auf dem PC prüft die Vorschläge am Code von ${base} und schreibt die Auswahl ins Vault. Eingebaut wird erst nach deinem OK, veröffentlicht erst nach einem zweiten.${run ? ` Vollständige Liste (Datei \`t3-auswertung\`): ${run}` : ''}`,
    '',
  ].join('\n')

  const sections = SECTIONS.map(s => ({ ...s, groups: ['fits', 'adapt', 'unclear'].map(fit => ({
    title: FITS[fit], lines: listed.filter(c => c.section === s.key && c.fit === fit).sort((a, b) => rank(a) - rank(b)).map(commitLine),
  })).filter(g => g.lines.length) }))
  // Every section's headings and its line about what was cut are paid for first; lines share the room that is left.
  let room = limit - head.length - tail.length - sections.reduce((n, s) => n + 200 + s.groups.length * 20, 0)
  for (const s of [...sections].sort((a, b) => a.keep - b.keep)) {
    s.left = 0
    // Security over the limit all by itself: GitHub would refuse the whole issue.
    let full = false
    for (const g of s.groups) g.lines = g.lines.filter(line => {
      full ||= line.length + 1 > room
      if (full) s.left++
      else room -= line.length + 1
      return !full
    })
  }
  const body = sections.map(s => {
    const all = s.groups.reduce((n, g) => n + g.lines.length, 0) + s.left
    const lines = [
      ...s.groups.filter(g => g.lines.length).flatMap(g => [`### ${g.title}`, ...g.lines, '']),
      ...(s.left ? [`… und ${de(s.left)} weitere, ${HINT}.`, ''] : []),
    ]
    if (!all) return `## ${s.title}\nNichts.\n`
    return [`## ${s.title}`, ...(s.fold && s.left < all ? ['<details>', `<summary>${de(all)}, auch Leistung und Umbauten</summary>`, '', ...lines, '</details>', ''] : lines)].join('\n')
  })
  return [head, ...body, tail].join('\n')
}

/** Every commit, for $GITHUB_STEP_SUMMARY. */
export function buildSummary({ commits, from, versions, limit = SUMMARY_LIMIT }) {
  const lines = [
    `# T3 Code ${from} → ${versions[versions.length - 1]}: alle ${de(commits.length)} Commits`, '',
    `Nur der Teil für den PC: ${Object.entries(FITS).map(([fit, name]) => `${name} ${count(commits, c => c.result === fit)}`).join(' · ')}`, '',
    `Nur der Teil in der Handy-App: ${Object.entries(FITS).map(([fit, name]) => `${name} ${count(commits, c => c.phone === fit)}`).join(' · ')}`, '',
  ]
  for (const [fit, name] of Object.entries(FITS)) {
    const list = commits.filter(c => c.fit === fit)
    lines.push(`## ${name} (${de(list.length)})`, '', ...list.map(c => `${commitLine(c)}${c.taken ? ` · übernommen als ${c.taken}` : ''}`), '')
  }
  const note = '\n\n… gekürzt (Grenze der Zusammenfassung).\n'
  const text = lines.join('\n')
  return text.length > limit ? text.slice(0, limit - note.length).replace(/\n[^\n]*$/, '') + note : text
}

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

/** The commits after `from` up to target, newest first. */
export function readCommits(repo, from, target) {
  // Without this a history T3 Code rewrote would count as thousands of new commits.
  const known = rev => { try { git(repo, ['merge-base', '--is-ancestor', from, rev]); return true } catch { return false } }
  if (!known(target)) throw new Error(`${from} is not in the history of ${target}. Did T3 Code rewrite it?`)
  return git(repo, ['log', '--no-color', '--format=%H%x1f%s%x1e', `${from}..${target}`]).split('\x1e').map(r => r.trim()).filter(Boolean).map(r => {
    const [sha, subject] = r.split('\x1f')
    return { sha, subject }
  })
}

export async function report(opts) {
  const { repo, dir, from, target } = opts
  if (!repo || !dir || !from || !target) throw new Error('report needs --repo, --dir, --from and --target')
  const { base, patches } = opts.backports ?? loadBackports()
  const read = file => file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
  const versions = versionsBetween(git(repo, ['tag', '-l', 'v*']).split('\n'), from, target)
  if (!versions.includes(target)) versions.push(target)
  const found = readCommits(repo, from, target)
  const judged = await judgeAll(repo, dir, found.map(c => c.sha), os.availableParallelism(), movedFiles(repo, base.commit, target))
  const pc = new Set(['apps/web', 'apps/desktop', 'apps/server'].filter(app => fs.existsSync(`${dir}/${app}`)).flatMap(app => [...reach(dir, app)]))
  const phone = fs.existsSync(`${dir}/apps/mobile`) ? reach(dir, 'apps/mobile') : new Set()
  const about = { reached: { pc, phone }, ours: new Set(read(opts.probe)?.files ?? []), taken: new Map(patches.filter(p => p.commit).map(p => [p.commit, p.id])) }
  const commits = found.map((c, i) => { const { hash, ...result } = judged[i]; return classify({ ...c, ...result }, about) })
  const date = deDate(opts.date || git(repo, ['log', '-1', '--format=%cI', target]).trim())
  const points = read(opts.watch)?.points ?? []
  const body = buildBody({ commits, base: base.tag, versions, date, points, run: opts.run })
  const title = issueTitle(versions)
  if (opts.out) fs.writeFileSync(opts.out, body)
  if (opts['title-out']) fs.writeFileSync(opts['title-out'], `${title}\n`)
  if (opts.json) fs.writeFileSync(opts.json, `${JSON.stringify({ title, base: base.tag, from, target, versions, date, patches: patches.length, points, commits }, null, 1)}\n`)
  if (opts.summary) fs.appendFileSync(opts.summary, buildSummary({ commits, from, versions }))
  return { title, body, commits }
}

// ---- GitHub: the issue, the reminder, settling after a release. `gh` is a function (args → stdout), so the tests
// can stand in for the real CLI.

export function realGh(args) {
  const repo = process.env.GH_REPO || process.env.GITHUB_REPOSITORY
  return execFileSync('gh', [...args, ...(repo && args[0] !== 'api' ? ['-R', repo] : [])], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

// By the label, which only the owner and the workflows can set: anybody can give an issue a title like ours.
const listIssues = (gh, state) => JSON.parse(gh(['issue', 'list', '--state', state, '--limit', '1000', '--label', LABEL, '--json', 'number,title,state,createdAt,labels']) || '[]')
export const listEvaluations = (gh, state = 'all') => listIssues(gh, state).filter(i => evaluatedUpTo(i.title))

/** A new issue that calls the PC. The call comes last, when everything the task looks for is there. */
function callPc(gh, title, ...body) {
  gh(['label', 'create', LABEL, '--force', '--color', 'e0a74e', '--description', 'Neue T3-Code-Version, vorsortiert zur Auswertung'])
  gh(['label', 'create', WAKE, '--force', '--color', 'c5c5cc', '--description', 'Wartet darauf, dass der PC die Auswertung schreibt'])
  const url = gh(['issue', 'create', '--title', title, ...body, '--label', LABEL]).trim()
  const number = Number(/\/issues\/(\d+)/.exec(url)?.[1])
  if (!number) throw new Error(`no issue number in: ${url}`)
  gh(['issue', 'edit', String(number), '--add-label', WAKE])
  return number
}

/** Each evaluation starts where the last one ended, so an older open one stays open. */
export const openEvaluation = (gh, title, bodyFile) => callPc(gh, title, '--body-file', bodyFile)

// Only a label that is set anew makes GitHub report it.
export function wake(gh) {
  const waiting = listIssues(gh, 'open').filter(i => (evaluatedUpTo(i.title) || warnedOf(i.title)) && (i.labels ?? []).some(l => l.name === WAKE)).map(i => i.number)
  for (const n of waiting) for (const change of ['--remove-label', '--add-label']) gh(['issue', 'edit', String(n), change, WAKE])
  return waiting
}

export function remind(gh, { now = Date.now(), days = 14 } = {}) {
  const reminded = []
  for (const i of listEvaluations(gh, 'open')) {
    if (now - Date.parse(i.createdAt) < days * DAY) continue
    const comments = JSON.parse(gh(['issue', 'view', String(i.number), '--json', 'comments']) || '{}').comments ?? []
    if (comments.some(c => (c.body ?? '').startsWith('Erinnerung:'))) continue
    gh(['issue', 'comment', String(i.number), '--body', REMINDER])
    reminded.push(i.number)
  }
  return reminded
}

/** After a release: the evaluations the owner has decided on ("decidedUpTo" in backports.json) are done. */
export function settle(gh, { decidedUpTo, version }) {
  if (!STABLE.test(decidedUpTo ?? '')) return []
  const done = listEvaluations(gh, 'open').filter(i => compareVersions(evaluatedUpTo(i.title), decidedUpTo) <= 0)
  for (const i of done) gh(['issue', 'close', String(i.number), '--comment', `Entschieden. Was wir übernommen haben, steht in den Neuigkeiten von ${version}.`])
  return done.map(i => i.number)
}

// ---- The watch: where our version can grow old.

const SIGN_IN = '.env.example'
const REDIRECTS = 'docs/operations/02_connect-setup.md'
const PHONE_APP = 'apps/mobile/package.json'
export const MINT_KEYS = 'https://relay.t3.codes/v1/cloud-mint-keys'
export const KEYS_CHANGE = 'Schlüsseltausch bei T3 Connect hat begonnen'
/** T3 Code's fixes that follow a change of the relay's keys, also to its new kind of key. */
const KEYS_FOLLOWED = [58464, 63006, 62996, 63019]
const NAMES = { protocol: 'Protokoll der Handy-App', manifest: 'Format der Modell-Liste', electron: 'Electron', node: 'Node', previewBrowser: 'Vorschau-Browser' }

/** What T3 Code's sign-in is built from, by name. */
const signInOf = text => text === null ? null : Object.fromEntries([...text.matchAll(/^(T3CODE_(?:CLERK_PUBLISHABLE_KEY|CLERK_JWT_TEMPLATE|CLERK_CLI_OAUTH_CLIENT_ID|RELAY_URL))=(.*)$/gm)].map(m => [m[1], m[2].trim()]))
/** The addresses T3 Code's sign-in may lead back to. */
const redirectsOf = text => text === null ? null : [...new Set([...text.matchAll(/\b(?:clerk:\/\/[\w.-]+|[\w-]+:\/\/app\b)/g)].map(m => m[0]))].sort()
const mark = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 8)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// A version from T3 Code's files, short and without anything Markdown or GitHub reads.
const value = v => v === null || v === undefined ? 'nicht gefunden' : String(v).replace(/[^\w.+^~: -]/g, '').slice(0, 40)

/** The list of the relay's new keys: 'none', 'some', or null when the answer says nothing. Never an error. */
export async function readMintKeys(get = fetch) {
  try {
    const response = await get(MINT_KEYS, { headers: { 'user-agent': 'http-client', accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) })
    if (response.status !== 200) return null
    const { manifests } = await response.json()
    return Array.isArray(manifests) ? manifests.length ? 'some' : 'none' : null
  } catch {
    return null
  }
}

async function patiently(what, run, pause = 5000) {
  for (let left = 2; ; left--) {
    try { return await run() } catch (e) {
      if (!left) throw new Error(`${what}: ${String(e.stderr || e.message).trim().split('\n').pop()}`)
      await new Promise(resolve => setTimeout(resolve, pause))
    }
  }
}

/** Everything the watch looks at. T3 Code's main through `gh`, Electron's versions from npm, the relay's keys. */
export async function readWatched(gh, { base, watch }, { get = fetch, pause } = {}) {
  const repo = T3.slice('https://github.com/'.length)
  const file = (name, ref = 'main') => patiently(name, () => {
    try {
      return gh(['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/${name}?ref=${ref}`])
    } catch (e) {
      if (/HTTP 404/.test(`${e.stderr ?? ''}${e.message}`)) return null
      throw e
    }
  }, pause)
  const texts = {}
  for (const name of new Set([...Object.values(WATCHED).map(([f]) => f), SIGN_IN, REDIRECTS, PHONE_APP])) texts[name] = await file(name)
  const before = { [SIGN_IN]: await file(SIGN_IN, base.tag), [REDIRECTS]: await file(REDIRECTS, base.tag) }
  const latest = (await patiently('latest release', () => gh(['api', `repos/${repo}/releases/latest`, '--jq', '.tag_name']), pause)).trim()
  if (!STABLE.test(latest)) throw new Error(`not a stable version of T3 Code: ${latest}`)
  const major = watch.electron.split('.')[0]
  const { time } = await patiently('npm', async () => {
    const response = await get('https://registry.npmjs.org/electron', { headers: { 'user-agent': 'http-client' }, signal: AbortSignal.timeout(60000) })
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`)
    return response.json()
  }, pause)
  return {
    latest,
    theirs: watchedValues(name => texts[name]),
    electron: Object.entries(time).filter(([v]) => new RegExp(`^${major}\\.\\d+\\.\\d+$`).test(v)).map(([version, date]) => ({ version, date })).sort((a, b) => compareVersions(a.version, b.version)),
    signIn: [signInOf(before[SIGN_IN]), signInOf(texts[SIGN_IN])],
    redirects: [redirectsOf(before[REDIRECTS]), redirectsOf(texts[REDIRECTS])],
    phoneApp: texts[PHONE_APP] === null ? null : (await patiently('phone app', () => gh(['api', `repos/${repo}/commits?path=apps/mobile&per_page=1`, '--jq', '.[0].commit.committer.date']), pause)).trim(),
    keys: await readMintKeys(get),
  }
}

/**
 * The points as { text, alarm, help }. `alarm` is set when a point needs an issue of its own: its short name with the new
 * value in it, so that each value is reported once. `unsure` names an alarm that could not be looked at this time.
 */
export function watchPoints(seen, { base, watch, patches = [] }, now = Date.now()) {
  const { theirs } = seen, points = []
  const add = (text, alarm = null, help = '', more = {}) => points.push({ text, alarm, help, ...more })
  // null: gone, or written in another way; either way nobody watches it any more.
  const gone = Object.entries(theirs).filter(([, v]) => v === null).map(([key]) => key)

  const differs = key => theirs[key] !== null && theirs[key] !== watch[key]
  add(`${NAMES.protocol}: wir ${watch.protocol}, T3 ${value(theirs.protocol)}`, differs('protocol') ? `Protokoll ${value(theirs.protocol)}` : null,
    'T3s Handy-App verbindet sich nach ihrem nächsten Update nicht mehr mit Void Code. Unsere eigene Handy-App und die Seite des PCs im Handy-Browser gehen weiter, sie kommen von uns.')
  add(`${NAMES.manifest}: wir ${watch.manifest}, T3 ${value(theirs.manifest)}`, differs('manifest') ? `Modell-Liste Format ${value(theirs.manifest)}` : null,
    'Void Code kann T3s Modell-Liste nicht mehr lesen und bleibt bei der letzten. Neue Modelle haben dann keine passenden Einstellungen. Weg: eine eigene Liste im Repo und die Adresse in `ModelManifest.ts` umstellen.')

  const [major] = watch.electron.split('.')
  const later = seen.electron.filter(e => compareVersions(e.version, watch.electron) > 0)
  const newest = later.at(-1)?.version ?? watch.electron
  const overdue = later.length > 0 && now - Date.parse(later[0].date) > 30 * DAY
  const end = watch.electronEnd ? Date.parse(watch.electronEnd) : NaN
  add(`${NAMES.electron}: wir ${watch.electron}, neueste ${major}er ${newest}, T3 ${value(theirs.electron)}`, overdue ? `Electron ${later[0].version}` : null,
    `Electron ${later[0]?.version} ist seit über 30 Tagen draußen und fehlt uns. Lücken in Chromium und Node bleiben so lange offen. Weg: die neueste ${major}er als eigenen Patch.`)
  if (!Number.isNaN(end)) add(`Electron ${major} wird voraussichtlich bis ${deDate(watch.electronEnd)} unterstützt`, end - now < 60 * DAY ? `Electron ${major} endet am ${deDate(watch.electronEnd)}` : null,
    'Danach gibt es für diese Reihe keine Sicherheitsupdates mehr. Weg: auf die Hauptversion gehen, die T3 dann nutzt, mit T3s Änderungen dazu. Das ist ein großer Schritt.')
  add(`${NAMES.node}: wir ${watch.node}, T3 ${value(theirs.node)} · ${NAMES.previewBrowser}: wir ${watch.previewBrowser}, T3 ${value(theirs.previewBrowser)}`)
  for (const key of gone) add(`${NAMES[key]}: bei T3 nicht mehr zu finden (\`${WATCHED[key][0]}\`)`, `${NAMES[key]} nicht gefunden`,
    'Die Datei fehlt bei T3 oder ist anders aufgebaut. Der Wächter sieht hier nichts mehr, bis `tools/lib/t3-patch.mjs` die neue Stelle kennt.')

  // T3 Code has a second phone app in the works. This one may just stop changing one day, long before it is deleted.
  const idle = seen.phoneApp !== null && now - Date.parse(seen.phoneApp) > 45 * DAY
  add(`T3s Handy-App \`apps/mobile\`: ${seen.phoneApp === null ? 'gibt es bei T3 nicht mehr' : `zuletzt geändert am ${deDate(seen.phoneApp)}`}`,
    seen.phoneApp === null ? 'T3 gibt die Handy-App auf' : idle ? `Handy-App ruht bei T3 seit ${deDate(seen.phoneApp)}` : null,
    'Unsere Handy-App baut darauf auf. Sie läuft weiter, aber von T3 kommen keine Fixes mehr dafür.')
  const compared = (name, [before, after], alarm, help, tell) => {
    // Nothing to compare with: our own version never had it.
    if (!before || !Object.keys(before).length) return add(`${name}: nicht vergleichbar`)
    const empty = !after || !Object.keys(after).length
    add(`${name}: ${same(before, after) ? 'wie in unserer Version' : empty ? 'bei T3 nicht mehr zu finden' : tell(before, after)}`, same(before, after) ? null : `${alarm}, ${empty ? 'nicht gefunden' : mark(after)}`, help)
  }
  compared('Anmeldung bei T3 Connect', seen.signIn, 'Anmeldung bei T3 Connect geändert', 'PC und Handy melden sich mit festen Kennungen aus v0.1.16 an. Hat T3 sie getauscht, geht eine neue Anmeldung vielleicht nicht mehr. Weg: die neuen Kennungen als kleinen Patch.',
    (a, b) => `geändert (${[...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => a[k] !== b[k]).map(k => `\`${k}\``).join(', ')})`)
  compared('Freigabeliste der Anmeldung', seen.redirects, 'Freigabeliste der Anmeldung geändert', 'T3 führt auf, zu welchen Apps die Anmeldung zurückspringen darf. Prüf, ob unsere Handy-App jetzt dabei ist oder etwas wegfällt, das wir brauchen.',
    (a, b) => `geändert (${b.filter(x => !a.includes(x)).length} neu, ${a.filter(x => !b.includes(x)).length} weg)`)

  const follows = KEYS_FOLLOWED.every(pr => patches.some(p => p.pr === pr))
  const ready = follows ? 'Unsere Version folgt dem Tausch' : 'Unsere Version folgt dem Tausch noch nicht'
  add(`Schlüsseltausch bei T3 Connect: ${seen.keys === 'some' ? 'hat begonnen' : seen.keys === 'none' ? 'noch nicht begonnen' : 'heute nicht zu erfahren'}. ${ready}`, seen.keys === 'some' ? KEYS_CHANGE : null,
    `T3s Vermittlung nennt neue Schlüssel. ${follows ? 'Void Code kann ihnen folgen. Prüf, ob die installierte Version das schon enthält und ob Handy und Webhooks über T3 Connect noch gehen.' : 'Void Code lehnt danach alles ab, was über T3 Connect kommt. Weg: T3s Fixes dazu übernehmen.'} WLAN und Tailscale sind nicht betroffen.`,
    seen.keys === null ? { unsure: KEYS_CHANGE } : {})
  return points
}

// "T3 Code v0.1.18: Achtung (Protokoll 3)" → "Protokoll 3", other titles → null.
export const warnedOf = title => /^T3 Code v\d+\.\d+\.\d+: Achtung \((.+)\)$/.exec(title ?? '')?.[1] ?? null

/** An issue for every alarm that never had one, and the end of those that are over. */
export function warn(gh, points, latest) {
  const issues = listIssues(gh, 'all').filter(i => warnedOf(i.title))
  const known = new Set(issues.map(i => warnedOf(i.title)))
  const opened = points.filter(p => p.alarm && !known.has(p.alarm)).map(p => callPc(gh, `T3 Code ${latest}: Achtung (${p.alarm})`, '--body',
    `${p.text}\n\n${p.help}\n\nDer tägliche Lauf hat das bei T3 gefunden. Der Agent auf dem PC prüft es am Code und schreibt dir, was zu tun ist. Ist der Punkt erledigt, schließt sich dieses Issue von selbst.\n`))
  const still = new Set(points.flatMap(p => [p.alarm, p.unsure]).filter(Boolean))
  const closed = issues.filter(i => i.state === 'OPEN' && !still.has(warnedOf(i.title))).map(i => i.number)
  for (const n of closed) gh(['issue', 'close', String(n), '--comment', 'Erledigt: Der tägliche Lauf findet diesen Punkt nicht mehr.'])
  return { opened, closed }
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
  const command = opts._[0]
  const numbers = list => list.map(n => `#${n}`).join(', ')
  try {
    if (command === 'report') {
      const { title, body, commits } = await report(opts)
      if (!opts.out) process.stdout.write(body)
      console.error(`${title}: ${commits.length} commits, ${commits.filter(c => c.section).length} listed, ${body.length} characters`)
    } else if (command === 'open') {
      console.log(`#${openEvaluation(realGh, opts.title, opts.body)}`)
    } else if (command === 'watch') {
      const backports = loadBackports()
      const seen = await readWatched(realGh, backports)
      const points = watchPoints(seen, backports)
      for (const p of points) console.log(`${p.alarm ? '! ' : '  '}${p.text}`)
      if (opts.out) fs.writeFileSync(opts.out, `${JSON.stringify({ latest: seen.latest, points }, null, 2)}\n`)
      if (opts.issues) {
        const { opened, closed } = warn(realGh, points, seen.latest)
        console.log(`opened: ${numbers(opened) || 'nothing'}, closed: ${numbers(closed) || 'nothing'}`)
      }
    } else if (command === 'remind') {
      const reminded = remind(realGh, { days: Number(opts.days ?? 14) })
      console.log(reminded.length ? `reminded ${numbers(reminded)}` : 'nothing to remind')
      const woken = wake(realGh)
      console.log(woken.length ? `called the PC again for ${numbers(woken)}` : 'nothing waits for the PC')
    } else if (command === 'settle') {
      const { decidedUpTo } = loadBackports()
      const closed = settle(realGh, { decidedUpTo, version: opts.version })
      console.log(closed.length ? `closed ${numbers(closed)}` : 'nothing to settle')
    } else {
      throw new Error(`unknown command: ${command}`)
    }
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}
