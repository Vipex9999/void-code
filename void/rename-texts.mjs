// Step 1b, after apply-source and `vp install`: renames the app in every text users read, English included.
//   node void/rename-texts.mjs <checkout>
// Translations are keyed by a hash of the English text, so renaming the English moves every translation to
// its new key. `gt generate` (offline) computes the new keys; the checks at the end prove nothing got lost.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { leftoverServerNames, renameTests } from './names-source.mjs'
import {
  leftoverCommand, leftoverFormal, leftoverT3, leftoverWay, mapTranslated, phraseRules, renameCommandInProse, renameCommandsInSource,
  renameFormalGerman, renameLinkedPage, renameOwnText, renameRestOfT3, renameSourceLine, renameText, renameTranslation, renameWays, renameWaysInSource,
} from './text-rules.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(process.argv[2] ?? '')
const { name, updateRepository } = JSON.parse(fs.readFileSync(path.join(HERE, 'brand.json'), 'utf8'))
// "T3 Code", a fixed list of phrases such as "T3 thread" or "T3-Server", and the `t3` command (void/text-rules.mjs).
const used = new Set()
const rename = s => renameText(s, name, used)
const deep = (v, fn, node = n => n) => typeof v === 'string' ? fn(v) : Array.isArray(v) ? v.map(x => deep(x, fn, node)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(node(v)).map(([k, x]) => [k, deep(x, fn, node)])) : v
// A catalog entry in any language; its English says what `t3` means in it.
const translated = (v, english, rest = false) => {
  const en = JSON.stringify(english)
  return deep(v, s => { const t = renameTranslation(s, en, name, used); return rest ? renameRestOfT3(t, en, name) : renameWays(t) }, rest ? undefined : renameLinkedPage)
}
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
const sources = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? sources(path.join(dir, e.name))
  : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : [])
const files = dir => sources(dir).filter(f => !/\.test\.tsx?$/.test(f))
let touched = 0
for (const [dir, whole] of [['apps/web/src', true], ['apps/desktop/src', false], ['packages/client-runtime/src', false], ['packages/shared/src', false]]) {
  for (const f of files(path.join(ROOT, dir))) {
    const text = fs.readFileSync(f, 'utf8')
    if (!/t3/i.test(text)) continue
    // A translator's context describes a text and is not shown: there only "T3 Code" changes, as before.
    const next = renameCommandsInSource(whole
      ? text.split('\n').map(l => renameSourceLine(l, name, used)).join('\n')
      : mapTranslated(text, rename))
    if (next !== text) { fs.writeFileSync(f, next); touched++ }
  }
}
// The server's, the desktop app's and the packages' own texts: notices and errors in a thread, pages in the browser, the
// CLI, and what agents are told about the app they run in. Never in a comment. Names other programs check stay T3 Code's:
// the GitHub App, Git's author of internal commits, MCP and ACP client names, the peer link label, managed policies, old
// profile folders. packages/ssh runs T3 Code's own CLI on the other computer, and the tool sentences are looked up by
// their English words (their texts are translated, so rename-texts already changed what is shown).
const SERVER_KEEP_FILES = new Set([
  'apps/server/src/policy/policyTemplates.ts',
  'packages/shared/src/managedPolicyFile.ts',
  'apps/server/src/peer/handoff/HandoffGit.ts',
  'apps/server/src/vcs/GitVcsDriver.ts',
  'packages/source-control-github/src/server/githubStackRebase.ts',
  'packages/source-control-github/src/shared/definition.ts',
  'packages/provider-testing/src/replayWorkspace.ts',
  'packages/client-runtime/src/state/peerPairingCode.ts',
  'packages/contracts/src/relay.ts',
  // t3.json is one format for both apps.
  'packages/contracts/src/t3ProjectFile.ts',
  'packages/shared/src/t3McpToolPresentation.ts',
  'packages/shared/src/t3McpToolPresentationCopy.ts',
  'packages/client-runtime/src/work-log/t3ToolSentences.ts',
  'packages/client-runtime/src/errors/transport.ts',
  'packages/client-runtime/src/threadRowPreviewThreads.ts',
  // What `t3 --version` prints is compared by T3 Code when it reaches this computer over SSH.
  'apps/server/src/cliVersion.ts',
  // Tells how to install T3 Code's own package over an old service.
  'apps/server/src/cloud/servicePreflight.ts',
  'apps/desktop/src/app/DesktopUserData.ts',
  'apps/desktop/src/app/DesktopLegacyLocalStorage.ts',
])
const SERVER_KEEP_DIR = /^packages\/(?:ssh|provider-testing)\/|^apps\/server\/src\/triage\//
// Files whose sentences name the command without backticks.
const COMMAND_FILES = /^apps\/server\/src\/cli\/|^apps\/server\/src\/(?:serverOwnership|persistence\/DatabaseMaintenance|cloud\/serviceLauncherClient)\.ts$|^apps\/desktop\/src\/app\//
// The service installs this app's own build, not T3 Code's package.
const OWN_VERSION_FILES = /^apps\/server\/src\/cli\/(?:service|up)\.ts$/
const SERVER_KEEP_LINE = /CLIENT_NAME|clientInfo|agent_name_hint|GIT_(?:AUTHOR|COMMITTER)_NAME|GIT_CONFIG_VALUE|LINK_CLIENT_NAME_PREFIX|Written by T3 Code|\(upstream\)|^\s*name: "T3 Code",?\s*$/
// The note an agent's message carries names the app's thread: "[T3 Code: the agent in T3 thread …".
const AGENT_NOTE = /(\[)T3 Code(: .*\bin )T3 thread/g
const ownLine = (l, rel) => {
  if (/^\s*(\/\/|\*|\/\*)/.test(l) || SERVER_KEEP_LINE.test(l)) return l
  let s = renameOwnText(l.replace(AGENT_NOTE, `$1${name}$2${name} thread`), name, used)
  if (COMMAND_FILES.test(rel)) s = renameCommandInProse(s).replace('["t3", "update"]', '["void", "update"]')
  return OWN_VERSION_FILES.test(rel) ? s.replace(/\bt3@(?=\$\{)/g, `${name} `) : s
}
let serverTouched = 0
const serverDirs = ['apps/server/src', 'apps/desktop/src', ...fs.readdirSync(path.join(ROOT, 'packages')).map(p => `packages/${p}/src`)]
for (const dir of serverDirs.filter(d => fs.existsSync(path.join(ROOT, d)))) {
  for (const f of files(path.join(ROOT, dir))) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/')
    if (SERVER_KEEP_FILES.has(rel) || SERVER_KEEP_DIR.test(rel) || /(?:^|\/)(?:test|testkit|fixtures?|story)\//.test(rel) || /(?:\.(?:testkit|fixture)|TestHarness)\.ts$/.test(rel)) continue
    const text = fs.readFileSync(f, 'utf8')
    if (!/t3/i.test(text)) continue
    const next = text.split('\n').map(l => ownLine(l, rel)).join('\n')
      // A page the server writes links the app's own home.
      .replaceAll(`[${name}](https://t3.codes)`, `[${name}](https://github.com/${updateRepository})`)
    if (next !== text) { fs.writeFileSync(f, next); serverTouched++ }
  }
}
const problems = []
// Hints that lead into the settings: in every source file and in the tests that expect them (void/text-rules.mjs).
let ways = 0
for (const f of [...serverDirs, 'apps/web/src'].map(d => path.join(ROOT, d)).filter(d => fs.existsSync(d)).flatMap(sources)) {
  const text = fs.readFileSync(f, 'utf8')
  const next = renameWaysInSource(text)
  if (next !== text) { fs.writeFileSync(f, next); ways++ }
  if (/\.test\.tsx?$/.test(f)) continue
  // Whole, because a hint can run over two lines; the first one found is enough.
  const way = leftoverWay(next.split('\n').filter(line => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join('\n'))
  if (way) problems.push(`${path.relative(ROOT, f)}: a way through T3 Code's settings, not ours: ${way}`)
}
// T3 Code's own test of the agent note expects the note as the server now writes it.
{
  const p = path.join(ROOT, 'packages/contracts/src/orchestrationV2.test.ts')
  const text = fs.readFileSync(p, 'utf8')
  fs.writeFileSync(p, text.split('\n').map(l => l.includes('[T3 Code: ') ? renameText(l.replace(AGENT_NOTE, `$1${name}$2${name} thread`), name, used, { phrases: false }) : l).join('\n'))
}
for (const missing of renameTests(ROOT)) console.log(`T3 Code's test no longer has ${missing}`)
for (const f of ['apps/web/index.html', 'apps/web/public/manifest.webmanifest']) {
  const p = path.join(ROOT, f)
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll('T3 Code (Beta)', name).replaceAll('T3 Code', name))
}

let moved = 0
for (const app of Object.keys(APPS)) {
  const old = before[app]
  const now = generate(app)
  // Same text can exist several times with a different context; source order keeps the pairs together.
  const group = (cat, fn) => Object.entries(cat).reduce((m, [k, v]) => { const t = JSON.stringify(fn(v)); (m[t] ??= []).push(k); return m }, {})
  const from = group(old, v => translated(v, v)), to = group(now, v => v)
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
  for (const [k, v] of Object.entries(now)) if (leftoverT3(JSON.stringify(v)) || leftoverCommand(JSON.stringify(v))) problems.push(`${app}: still T3: ${k} ${JSON.stringify(v).slice(0, 120)}`)
  const dir = path.join(ROOT, app, 'src/i18n/translations')
  for (const file of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const cat = json(path.join(dir, file))
    const german = file === 'de.json' ? v => deep(v, renameFormalGerman) : v => v
    const next = file === 'en.json' ? now : Object.fromEntries(Object.keys(now).filter(k => map[k] && cat[map[k]] !== undefined).map(k => [k, german(translated(cat[map[k]], old[map[k]], file !== 'de.json'))]))
    // Only texts the source still had count: an anchor that replaces one of T3 Code's texts (apply-source) drops its
    // translation before renaming starts, and that is no loss.
    const had = Object.keys(cat).filter(k => old[k] !== undefined).length
    if (file !== 'en.json' && Object.keys(next).length !== had) problems.push(`${app}/${file}: ${had} translations before, ${Object.keys(next).length} now`)
    fs.writeFileSync(path.join(dir, file), JSON.stringify(next, null, 2) + '\n')
    if (file === 'en.json' || file === 'de.json') deep(Object.values(next), s => {
      const way = leftoverWay(s)
      if (way) problems.push(`${app}/${file}: a way through T3 Code's settings, not ours: ${way}`)
      // No reason to stop a build: a new rule in void/text-rules.mjs puts it right.
      if (file === 'de.json' && leftoverFormal(s)) console.log(`${app}/${file} says Sie instead of du: ${s}`)
      return s
    })
  }
}
// A new T3 Code version may register its MCP server in one more place than void/names-source.mjs knows.
for (const line of leftoverServerNames(ROOT)) problems.push(`our MCP server still has T3 Code's name: ${line}`)
// A phrase T3 Code no longer uses costs nothing; say so, so the list can shrink.
for (const [pattern] of phraseRules(name)) if (!used.has(pattern.source)) console.log(`Rename rule /${pattern.source}/ matched nothing; T3 Code may have reworded it.`)
if (problems.length) { console.error(problems.slice(0, 40).join('\n')); throw new Error(`${problems.length} problems renaming texts`) }
console.log(`Void Code: ${touched} source files renamed, ${moved} texts moved to their new keys, nothing lost; ${serverTouched} server and package files renamed; ${ways} files with ways through the settings.`)
