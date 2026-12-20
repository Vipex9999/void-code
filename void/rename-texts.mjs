// Step 1b, after apply-source and `vp install`: renames the app in every text users read, English included.
//   node void/rename-texts.mjs <checkout>
// Translations are keyed by a hash of the English text, so renaming the English moves every translation to
// its new key. `gt generate` (offline) computes the new keys; the checks at the end prove nothing got lost.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { leftoverT3, phraseRules, renameSourceLine, renameText } from './text-rules.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(process.argv[2] ?? '')
const { name, updateRepository } = JSON.parse(fs.readFileSync(path.join(HERE, 'brand.json'), 'utf8'))
// "T3 Code" and a fixed list of phrases such as "T3 thread" or "T3-Server" (void/text-rules.mjs).
const used = new Set()
const rename = s => renameText(s, name, used)
const deep = v => typeof v === 'string' ? rename(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v
const json = f => JSON.parse(fs.readFileSync(f, 'utf8'))
const APPS = {
  'apps/web': ['node_modules/gt/bin/main.js', 'generate'],
  // Up to T3 Code 0.1.13 the desktop app wrapped gt in its own script; since 0.1.14 it calls gt like the web app.
  'apps/desktop': fs.existsSync(path.join(ROOT, 'apps/desktop/scripts/i18n-generate.mjs'))
    ? ['scripts/i18n-generate.mjs']
    : ['node_modules/gt/bin/main.js', 'generate'],
}

// English catalogs as the source has them now, before any text changes.
const generate = app => {
  const dir = path.join(ROOT, app)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-i18n-'))
  const config = json(path.join(dir, 'gt.config.json'))
  fs.writeFileSync(path.join(tmp, 'gt.config.json'), JSON.stringify({ ...config, locales: [], files: { gt: { output: `${tmp}/[locale].json` } } }))
  const r = spawnSync(process.execPath, [...APPS[app], '--config', path.join(tmp, 'gt.config.json')], { cwd: dir, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${app}: gt generate failed\n${r.stdout}${r.stderr}`)
  const out = json(path.join(tmp, 'en.json'))
  fs.rmSync(tmp, { recursive: true, force: true })
  return out
}
const before = Object.fromEntries(Object.keys(APPS).map(a => [a, generate(a)]))

// The renderer's own files: everything but comments. Elsewhere only text inside msg()/gt(), because the rest
// are markers, legacy folder names and agent prompts that must keep working.
const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name))
  : /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : [])
let touched = 0
for (const [dir, whole] of [['apps/web/src', true], ['apps/desktop/src', false], ['packages/client-runtime/src', false], ['packages/shared/src', false]]) {
  for (const f of files(path.join(ROOT, dir))) {
    const text = fs.readFileSync(f, 'utf8')
    if (!text.includes('T3')) continue
    // A translator's context describes a text and is not shown: there only "T3 Code" changes, as before.
    const next = whole
      ? text.split('\n').map(l => renameSourceLine(l, name, used)).join('\n')
      // msg("…") and, since T3 Code 0.1.14, also the tagged form msg`… ${{ host }} …`.
      : text.replace(/\b(?:msg|gt|m)(?:\(\s*(?:"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*')|`(?:[^`\\]|\\.)*`)/g, rename)
    if (next !== text) { fs.writeFileSync(f, next); touched++ }
  }
}
// The server's and the packages' own texts: notices and errors in a thread, pages in the browser, the CLI, and what
// agents are told about the app they run in. Only "T3 Code" changes, and never in a comment. Names other programs check
// stay T3 Code's: the GitHub App, Git's author of internal commits, MCP and ACP client names, the peer link label,
// managed policies and the background service's unit.
const SERVER_KEEP_FILES = new Set([
  'apps/server/src/policy/policyTemplates.ts',
  'packages/shared/src/managedPolicyFile.ts',
  'apps/server/src/cloud/bootService.ts',
  'apps/server/src/peer/handoff/HandoffGit.ts',
  'apps/server/src/vcs/GitVcsDriver.ts',
  'packages/source-control-github/src/server/githubStackRebase.ts',
  'packages/source-control-github/src/shared/definition.ts',
  'packages/provider-testing/src/replayWorkspace.ts',
  'packages/client-runtime/src/state/peerPairingCode.ts',
  'packages/contracts/src/relay.ts',
  'packages/ssh/src/auth.ts',
])
const SERVER_KEEP_LINE = /CLIENT_NAME|clientInfo|agent_name_hint|GIT_(?:AUTHOR|COMMITTER)_NAME|GIT_CONFIG_VALUE|LINK_CLIENT_NAME_PREFIX|\(upstream\)|^\s*name: "T3 Code",?\s*$/
const T3_PLAIN = /T3 Code/g
// The note an agent's message carries names the app's thread: "[T3 Code: the agent in T3 thread …".
const T3_THREAD = /(\[T3 Code: .*\bin )T3 thread/g
let serverTouched = 0
const serverDirs = ['apps/server/src', ...fs.readdirSync(path.join(ROOT, 'packages')).map(p => `packages/${p}/src`)]
for (const dir of serverDirs.filter(d => fs.existsSync(path.join(ROOT, d)))) {
  for (const f of files(path.join(ROOT, dir))) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/')
    if (SERVER_KEEP_FILES.has(rel) || /(?:^|\/)(?:test|testkit|fixtures?)\//.test(rel) || /\.(?:testkit|fixture)\.ts$/.test(rel)) continue
    const text = fs.readFileSync(f, 'utf8')
    if (!text.includes('T3 Code')) continue
    const next = text.split('\n').map(l => /^\s*(\/\/|\*|\/\*)/.test(l) || SERVER_KEEP_LINE.test(l) ? l : l.replace(T3_THREAD, `$1${name} thread`).replace(T3_PLAIN, name)).join('\n')
      // A page the server writes links the app's own home.
      .replaceAll(`[${name}](https://t3.codes)`, `[${name}](https://github.com/${updateRepository})`)
    if (next !== text) { fs.writeFileSync(f, next); serverTouched++ }
  }
}
// T3 Code's own test of the agent note expects the note as the server now writes it.
{
  const p = path.join(ROOT, 'packages/contracts/src/orchestrationV2.test.ts')
  const text = fs.readFileSync(p, 'utf8')
  fs.writeFileSync(p, text.split('\n').map(l => l.includes('[T3 Code: ') ? l.replace(T3_THREAD, `$1${name} thread`).replace(T3_PLAIN, name) : l).join('\n'))
}
for (const f of ['apps/web/index.html', 'apps/web/public/manifest.webmanifest']) {
  const p = path.join(ROOT, f)
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll('T3 Code (Beta)', name).replaceAll('T3 Code', name))
}

const problems = []
let moved = 0
for (const app of Object.keys(APPS)) {
  const old = before[app]
  const now = generate(app)
  // Same text can exist several times with a different context; source order keeps the pairs together.
  const group = (cat, fn) => Object.entries(cat).reduce((m, [k, v]) => { const t = JSON.stringify(fn(v)); (m[t] ??= []).push(k); return m }, {})
  const from = group(old, deep), to = group(now, v => v)
  const map = {}
  for (const [text, keys] of Object.entries(to)) {
    const sources = from[text]
    if (sources?.length !== keys.length) { problems.push(`${app}: ${text} has ${keys.length} keys now, ${sources?.length ?? 0} before`); continue }
    const kept = keys.filter(k => sources.includes(k))
    const newKeys = keys.filter(k => !kept.includes(k)), gone = sources.filter(k => !kept.includes(k))
    kept.forEach(k => { map[k] = k })
    newKeys.forEach((k, i) => { map[k] = gone[i]; moved++ })
  }
  if (Object.keys(now).length !== Object.keys(old).length) problems.push(`${app}: ${Object.keys(old).length} texts before, ${Object.keys(now).length} now`)
  for (const [k, v] of Object.entries(now)) if (leftoverT3(JSON.stringify(v))) problems.push(`${app}: still T3: ${k} ${JSON.stringify(v).slice(0, 120)}`)
  const dir = path.join(ROOT, app, 'src/i18n/translations')
  for (const file of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const cat = json(path.join(dir, file))
    const next = file === 'en.json' ? now : Object.fromEntries(Object.keys(now).filter(k => map[k] && cat[map[k]] !== undefined).map(k => [k, deep(cat[map[k]])]))
    // Only texts the source still had count: an anchor that replaces one of T3 Code's texts (apply-source) drops its
    // translation before renaming starts, and that is no loss.
    const had = Object.keys(cat).filter(k => old[k] !== undefined).length
    if (file !== 'en.json' && Object.keys(next).length !== had) problems.push(`${app}/${file}: ${had} translations before, ${Object.keys(next).length} now`)
    fs.writeFileSync(path.join(dir, file), JSON.stringify(next, null, 2) + '\n')
  }
}
// A phrase T3 Code no longer uses costs nothing; say so, so the list can shrink.
for (const [pattern] of phraseRules(name)) if (!used.has(pattern.source)) console.log(`Rename rule /${pattern.source}/ matched nothing; T3 Code may have reworded it.`)
if (problems.length) { console.error(problems.slice(0, 40).join('\n')); throw new Error(`${problems.length} problems renaming texts`) }
console.log(`Void Code: ${touched} source files renamed, ${moved} texts moved to their new keys, nothing lost; ${serverTouched} server and package files renamed.`)
