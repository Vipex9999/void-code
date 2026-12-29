// Takes a single fix or feature of T3 Code over into void/backports, as a patch on the T3 Code version Void Code stays
// on. void/apply-backports.mjs applies the list in every build. No packages.
//
//   node tools/t3-backport.mjs check <hash…> --repo <T3 clone>
//     says for each commit whether it fits, writes nothing
//   node tools/t3-backport.mjs take <hash> --repo <T3 clone> --why "…" [--kind fix|feature|security] [--needs 0001,0002]
//        [--skip-tests "reason"] [--migration 100001]
//     What does not fit on its own is merged as far as git can, in a throwaway folder that stays (exit code 2).
//     Finish the files it names there, then
//   node tools/t3-backport.mjs take <hash> --repo <T3 clone> --continue <folder>
//   node tools/t3-backport.mjs own "<title>" --from <T3 checkout> --why "…"
//     a change of our own to T3 Code's files (an Electron version …). The checkout is one that apply-backports.mjs has
//     been run on, with the change on top.
//   node tools/t3-backport.mjs list
//   node tools/t3-backport.mjs drop <id> [--repo <T3 clone>] [--unpublished]
//     with --repo it also makes sure the patches that stay still fit without it
//
// The clone needs T3 Code's history with file contents (no --filter) and its main branch: git -C <clone> fetch origin main
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { addTexts, applyBackports, BACKPORTS, catalogDir, fileNames, firstMisfit, git, loadBackports, TEXT_APPS } from '../void/apply-backports.mjs'
import { CATALOG, changed, commitParts, joinParts, judgeAll, pullRequest, runnable, splitPatch, treeParts, watchedValues } from './lib/t3-patch.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
/** Something to finish by hand; the folder stays. */
export class Unfinished extends Error {
  constructor(message, folder) {
    super(`${message}\n\nThe folder: ${folder}`)
    this.folder = folder
  }
}

// ---- The throwaway folder: a clone that borrows the objects of the given one, so nothing in that one changes.

const out = (cwd, ...args) => git(cwd, args).stdout.trim()
const read = file => { try { return fs.readFileSync(file, 'utf8') } catch { return null } }
const remove = folder => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
const stateFile = folder => path.join(folder, '.git', 'void-take.json')
const digest = text => createHash('sha256').update(text).digest('hex')

function scratch(repo, dir, { patched = true } = {}) {
  const { base } = loadBackports(dir)
  if (git(repo, ['config', '--get-regexp', '^remote\\..*\\.partialclonefilter$'], { check: false }).stdout.trim()) {
    throw new Error(`${repo} was cloned without file contents (--filter). Take a full clone.`)
  }
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'void-backport-')))
  try {
    const config = {
      'user.name': 'Void Code', 'user.email': 'void@localhost', 'commit.gpgsign': 'false', 'core.autocrlf': 'false', 'core.longpaths': 'true',
      'core.hooksPath': path.join(folder, '.git', 'no-hooks'), 'gc.auto': '0',
    }
    git(folder, ['clone', '-q', '--shared', '--no-tags', '--no-checkout', ...Object.entries(config).flatMap(([key, value]) => ['-c', `${key}=${value}`]), path.resolve(repo), '.'])
    // git copies from a shallow clone instead of borrowing; what no branch names would be missing then.
    const alternates = path.join(folder, '.git', 'objects', 'info', 'alternates')
    const objects = path.resolve(repo, out(repo, 'rev-parse', '--git-path', 'objects'))
    fs.writeFileSync(alternates, `${[...new Set([...(read(alternates)?.split('\n') ?? []), objects])].filter(Boolean).join('\n')}\n`)
    git(folder, ['sparse-checkout', 'set', '--no-cone', '/*', '!/.repos/'])
    git(folder, ['checkout', '-q', '--detach', base.commit])
    if (patched) {
      stageAll(folder, patchedFiles(dir, applyBackports(folder, { dir })))
      git(folder, ['commit', '-q', '--allow-empty', '--no-verify', '-m', 'The patches so far'])
    }
    return folder
  } catch (e) {
    remove(folder)
    throw e
  }
}

const filesOf = (dir, p) => { const n = fileNames(p); return [n.code, n.tests].map(name => path.join(dir, name)).filter(f => fs.existsSync(f)) }
const patchedFiles = (dir, patches) => [...new Set(patches.flatMap(p => filesOf(dir, p)).flatMap(f => splitPatch(fs.readFileSync(f, 'latin1')).map(part => part.file)))]

/** The whole folder as a tree. `named`: files to keep even where T3 Code's .gitignore names them. */
function stageAll(folder, named = []) {
  git(folder, ['add', '-A'])
  const there = named.filter(f => fs.existsSync(path.join(folder, f)))
  if (there.length) git(folder, ['add', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: there.join('\0') })
  return out(folder, 'write-tree')
}
const back = (folder, tree) => {
  git(folder, ['read-tree', '--reset', '-u', tree])
  git(folder, ['clean', '-fdxq'])
}

// ---- Texts: T3 Code changes them in the same commit, in all eleven languages.

/** The texts new or changed between two commits or trees: { app: { language: { key: entry } } }. */
function textsBetween(repo, from, to) {
  const texts = {}
  for (const file of out(repo, 'diff-tree', '-r', '--name-only', '--no-renames', from, to, '--', ...TEXT_APPS.map(catalogDir)).split('\n').filter(f => CATALOG.test(f))) {
    const [, app, language] = CATALOG.exec(file)
    const at = rev => { const r = git(repo, ['show', `${rev}:${file}`], { check: false }); return r.status === 0 ? JSON.parse(r.stdout) : {} }
    const before = at(from)
    const entries = Object.entries(at(to)).filter(([key, value]) => JSON.stringify(before[key]) !== JSON.stringify(value))
    if (entries.length) (texts[app] ??= {})[language] = Object.fromEntries(entries)
  }
  return texts
}

/**
 * The texts a commit needs in our catalogs: what it changes there, each new text in every language, and texts its code
 * now shows that T3 Code had written for something else after our version.
 */
function textsOfCommit(repo, commit, folder, parts) {
  const texts = textsBetween(repo, `${commit}^`, commit)
  const added = parts.filter(p => p.kind === 'code').flatMap(p => changed(p, '+')).join('\n')
  for (const app of TEXT_APPS) {
    const theirs = out(repo, 'ls-tree', '--name-only', commit, `${catalogDir(app)}/`).split('\n').filter(f => CATALOG.test(f))
    const at = file => JSON.parse(git(repo, ['show', `${commit}:${file}`]).stdout)
    const english = theirs.find(f => f.endsWith('/en.json'))
    if (!english) continue
    const known = JSON.parse(read(path.join(folder, english)) ?? '{}')
    const keys = new Set(Object.keys(texts[app]?.en ?? {}))
    for (const [key, text] of Object.entries(at(english))) {
      if (known[key] === undefined && typeof text === 'string' && (added.includes(JSON.stringify(text)) || added.includes(`>${text}<`))) keys.add(key)
    }
    if (!keys.size) continue
    for (const file of theirs) {
      const catalog = at(file)
      const entries = Object.fromEntries([...keys].filter(key => catalog[key] !== undefined).map(key => [key, catalog[key]]))
      const language = CATALOG.exec(file)[2]
      if (Object.keys(entries).length) (texts[app] ??= {})[language] = { ...entries, ...texts[app]?.[language] }
    }
  }
  // A language T3 Code added later has no catalog in our version, and the app would not offer it.
  for (const [app, languages] of Object.entries(texts)) {
    for (const language of Object.keys(languages)) if (!fs.existsSync(path.join(folder, catalogDir(app), `${language}.json`))) delete languages[language]
  }
  return texts
}
/** New texts without German. */
function textProblems(folder, texts) {
  return Object.keys(texts).flatMap(app => {
    const german = JSON.parse(read(path.join(folder, catalogDir(app), 'de.json')) ?? '{}')
    return Object.entries(texts[app].en ?? {}).filter(([key]) => german[key] === undefined).map(([key, text]) => `${app}: ${key} ${JSON.stringify(text)}`)
  })
}

// ---- Migrations. The app runs only numbers above the highest one stored, so a number of T3 Code taken over later than
// a higher one would never run. Every migration that is not in v0.1.16 therefore gets a number of ours, from 100001 on.

const MIGRATION = /^apps\/server\/src\/persistence\/Migrations\/(\d+)_(\w+)\.ts$/
const FIRST_OWN_MIGRATION = 100001
const REGISTRY = 'apps/server/src/persistence/Migrations.ts'
const migrationsOf = parts => parts.filter(p => p.added).flatMap(p => {
  const m = MIGRATION.exec(p.file)
  return m ? [{ part: p, number: Number(m[1]), digits: m[1], name: m[2] }] : []
})

function highestMigration(folder) {
  // Also Void Code's own ones: they share the series (void/web is copied into the checkout by apply-source.mjs).
  const names = [folder, path.join(ROOT, 'void/web')].flatMap(root => {
    try { return fs.readdirSync(path.join(root, path.dirname(REGISTRY), 'Migrations')) } catch { return [] }
  })
  return Math.max(0, ...names.map(name => Number(/^(\d+)_\w+\.ts$/.exec(name)?.[1] ?? 0)))
}

/** Gives a commit's migrations our numbers: file names, their mentions, and the lines that register them. */
function renumber(folder, parts, first) {
  const list = migrationsOf(parts).sort((a, b) => a.number - b.number)
  const highest = highestMigration(folder)
  if (!(first >= FIRST_OWN_MIGRATION && first > highest)) throw new Error(`--migration needs a number of our own: ${Math.max(FIRST_OWN_MIGRATION, highest + 1)}`)
  const ours = list.map((m, i) => ({ ...m, id: first + i, title: `VoidT3_${m.number}_${m.name}` }))
  const registered = part => ours.map(m => ({ m, lines: [
    [`import Migration${m.digits.padStart(4, '0')} from "./Migrations/${m.digits}_${m.name}.ts";`, `import Migration${m.id} from "./Migrations/${m.id}_${m.title}.ts";`, /^import Migration\d+ from .*$/gm],
    [`[${m.number}, "${m.name}", Migration${m.digits.padStart(4, '0')}],`, `[${m.id}, "${m.title}", Migration${m.id}],`, /^ *\[\d+, "\w+", Migration\d+\],$/gm],
    [`[${m.number}, "${m.name}"],`, `[${m.id}, "${m.title}"],`, /^ *\[\d+, "\w+"\],$/gm],
  ] })).flatMap(({ lines }) => lines).filter(([theirs]) => changed(part, '+').some(l => l.trim() === theirs))
  const rest = []
  for (const part of parts) {
    let text = part.text
    for (const m of ours) text = text.replaceAll(`${m.digits}_${m.name}`, `${m.id}_${m.title}`)
    const lines = registered(part)
    // Nothing but registrations: T3 Code's neighbours are not in our file, so the lines go behind our last one.
    const only = lines.length > 0 && !changed(part, '-').length && changed(part, '+').every(l => !l.trim() || lines.some(([theirs]) => theirs === l.trim()))
    const file = path.join(folder, part.file)
    if (only && fs.existsSync(file)) {
      let source = fs.readFileSync(file, 'utf8')
      for (const [, line, like] of lines) {
        const last = [...source.matchAll(like)].at(-1)
        if (!last) throw new Error(`${part.file}: no place to register ${line}`)
        const end = last.index + last[0].length
        source = `${source.slice(0, end)}\n${/^ */.exec(last[0])[0]}${line}${source.slice(end)}`
      }
      fs.writeFileSync(file, source)
      git(folder, ['add', '--', part.file])
      continue
    }
    let name = part.file
    for (const m of ours) name = name.replace(`${m.digits}_${m.name}`, `${m.id}_${m.title}`)
    rest.push({ ...part, file: name, text })
  }
  return rest
}

/** What our rules for migrations do not allow in the parts, as sentences. */
export function migrationProblems(folder, parts) {
  const wrong = []
  for (const { part, number, name } of migrationsOf(parts)) {
    if (number < FIRST_OWN_MIGRATION) { wrong.push(`${part.file}: a new migration has a number of ours, from ${FIRST_OWN_MIGRATION} on`); continue }
    if (!new RegExp(`^ *\\[${number}, "${name}", Migration${number}\\],$`, 'm').test(read(path.join(folder, REGISTRY)) ?? '')) wrong.push(`${part.file}: not registered in ${REGISTRY}`)
    const source = changed(part, '+').join('\n').replace(/^\s*\/\/.*$/gm, '')
    if (/ADD\s+COLUMN/i.test(source) && !/table_info/i.test(source)) wrong.push(`${part.file}: adds a column without looking first whether it is there (PRAGMA table_info)`)
    if (/CREATE\s+(?:UNIQUE\s+)?(?:VIRTUAL\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\s+(?!\s|IF\s+NOT\s+EXISTS)/i.test(source)) wrong.push(`${part.file}: creates something without IF NOT EXISTS`)
    if (/DROP\s+(?:TABLE|COLUMN)|RENAME\s+(?:TO|COLUMN)/i.test(source)) wrong.push(`${part.file}: takes something away or renames it; the Void Code before this one could not start on that database any more`)
  }
  return wrong
}

// ---- take

/** What does not go into a patch: the files of nobody here, and so far those of the phone app. */
const outside = part => part.kind === 'never' || part.kind === 'phone'
const patchText = parts => Buffer.from(joinParts(parts), 'latin1')
const HEAVY = /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$|^patches\//

/** T3 Code's main branch in the clone. */
function mainOf(repo) {
  for (const ref of ['refs/remotes/origin/main', 'refs/heads/main']) if (git(repo, ['rev-parse', '-q', '--verify', ref], { check: false }).status === 0) return ref
  throw new Error(`${repo} has no main branch of T3 Code. Fetch it: git -C ${repo} fetch origin main:refs/remotes/origin/main`)
}
function fullHash(repo, hash) {
  if (!/^[0-9a-f]{7,40}$/.test(hash ?? '')) throw new Error(`not a commit hash: ${hash}`)
  const r = git(repo, ['rev-parse', '-q', '--verify', `${hash}^{commit}`], { check: false })
  if (r.status !== 0) throw new Error(`no commit ${hash} in ${repo}`)
  return r.stdout.trim()
}

/** Later commits on T3 Code's main in the same files that take this one back or belong to the same pull request. */
function later(repo, main, hash, pr, files) {
  if (!files.length) return []
  return out(repo, 'log', '--no-color', '--format=%h %s', `${hash}..${main}`, '--', ...files).split('\n')
    .filter(line => line && (/\brevert/i.test(line) || (pr && new RegExp(`#${pr}\\b`).test(line))))
}

/** What to look at before taking a commit over. */
function notes(parts) {
  const names = parts.map(p => p.file)
  const heavy = names.filter(f => HEAVY.test(f))
  const again = parts.filter(p => !p.added && MIGRATION.test(p.file)).map(p => path.basename(p.file))
  return [
    ...(migrationsOf(parts).length ? [`changes the database: ${migrationsOf(parts).map(m => path.basename(m.part.file)).join(', ')}`] : []),
    ...(again.length ? [`changes an older migration, which does not run again where it has run already: ${again.join(', ')}`] : []),
    ...(heavy.length ? [`changes packages: ${heavy.join(', ')}`] : []),
  ]
}

/**
 * Names the new lines use that stood in T3 Code's file before the commit but not in ours: T3 Code wrote them later, and a
 * patch can fit around them and still break. Only a hint; T3 Code's tests and the type check of the build decide.
 */
function laterNames(repo, commit, folder, parts) {
  const words = text => new Set(text.match(/[A-Za-z_$][\w$]{3,}/g))
  return parts.filter(p => p.kind === 'code' && !p.added && /\.[cm]?[jt]sx?$/.test(p.file)).flatMap(p => {
    const ours = read(path.join(folder, p.file))
    if (ours === null) return []
    const before = words(git(repo, ['show', `${commit}^:${p.file}`], { check: false }).stdout), known = words(ours)
    const used = words(changed(p, '+').filter(l => !/^\s*(?:\/?\*|\/\/)/.test(l)).join('\n'))
    const names = [...used].filter(w => before.has(w) && !known.has(w))
    return names.length ? [`${p.file} uses what our version of it does not have: ${names.join(', ')}`] : []
  })
}

export function take(hash, opts) {
  const { repo, dir = BACKPORTS, say = console.log } = opts
  if (!repo) throw new Error('take needs --repo <T3 clone>')
  if (opts.continue) return resume(fullHash(repo, hash), path.resolve(opts.continue), opts)
  const commit = fullHash(repo, hash)
  const main = mainOf(repo)
  if (git(repo, ['merge-base', '--is-ancestor', commit, main], { check: false }).status !== 0) throw new Error(`${hash} is not on T3 Code's main branch`)
  const data = loadBackports(dir)
  const listed = data.patches.find(p => p.commit === commit)
  if (listed) throw new Error(`${hash} is in the list already, as ${listed.id}`)
  if (git(repo, ['merge-base', '--is-ancestor', commit, data.base.commit], { check: false }).status === 0) throw new Error(`${hash} is part of ${data.base.tag} already`)
  if (out(repo, 'rev-list', '--parents', '-1', commit).split(' ').length !== 2) throw new Error(`${hash} is a merge commit; take its single commits`)
  if (!opts.why) throw new Error('take needs --why "what the user notices"')
  checkNeeds(opts.needs, data)

  const subject = out(repo, 'log', '-1', '--format=%s', commit)
  const pr = pullRequest(subject)
  const all = commitParts(repo, commit)
  let parts = all.filter(p => p.kind === 'code' || (p.kind === 'test' && !opts.skipTests))
  if (!all.some(p => p.kind === 'code' || p.kind === 'text')) throw new Error(`${hash} changes nothing that goes into Void Code`)
  if (migrationsOf(parts).length && !opts.migration) {
    throw new Error(`${hash} brings a database migration (${migrationsOf(parts).map(m => m.number).join(', ')}). It needs a number of our own, never T3 Code's: --migration ${FIRST_OWN_MIGRATION}, or the next free one.`)
  }
  for (const note of notes(all)) say(`Look closely: ${note}`)
  for (const line of later(repo, main, commit, pr, parts.filter(p => p.kind === 'code').map(p => p.file))) say(`Look closely, a later commit of T3 Code: ${line}`)
  const left = all.filter(outside).map(p => p.file)
  if (left.length) say(`Left out: ${left.join(', ')}`)

  const folder = scratch(repo, dir)
  try {
    const head = out(folder, 'rev-parse', 'HEAD')
    for (const line of laterNames(repo, commit, folder, all)) say(`Look closely: ${line}`)
    addTexts(folder, textsOfCommit(repo, commit, folder, all))
    const german = textProblems(folder, textsBetween(folder, head, stageAll(folder)))
    // T3 Code writes every language itself; without German the commit is not finished there.
    if (german.length) throw new Error(`Texts without German, nothing written:\n  ${german.join('\n  ')}`)
    const renumbered = Boolean(migrationsOf(parts).length)
    if (renumbered) parts = renumber(folder, parts, Number(opts.migration))
    const open = []
    const apply = (part, ...how) => git(folder, ['apply', '--whitespace=nowarn', ...how, '-'], { input: Buffer.from(part.text, 'latin1'), check: false })
    const hard = parts.filter(part => apply(part, '--index').status !== 0)
    for (const part of hard) {
      const r = apply(part, '--3way')
      const conflict = /<<<<<<< /.test(read(path.join(folder, part.file)) ?? '')
      const unmerged = Boolean(out(folder, 'ls-files', '-u', '--', part.file))
      if (r.status === 0 && !unmerged) open.push({ file: part.file, state: 'merged by git, please read' })
      else if (unmerged) {
        open.push({ file: part.file, state: conflict ? 'conflict' : 'conflict without markers' })
        git(folder, ['add', '-A', '--', part.file])
      } else {
        const rest = path.join(folder, '.git', 'void-rest', `${part.file.replaceAll('/', '+')}.patch`)
        fs.mkdirSync(path.dirname(rest), { recursive: true })
        fs.writeFileSync(rest, Buffer.from(part.text, 'latin1'))
        open.push({ file: part.file, state: `could not be applied, T3 Code's change is in ${path.relative(folder, rest).split(path.sep).join('/')}` })
      }
    }
    // Numbers T3 Code's tests still name after the migrations got ours ("run up to 144").
    for (const { number } of migrationsOf(all)) for (const part of parts.filter(p => p.kind === 'test')) {
      if (changed(part, '+').some(l => new RegExp(`\\b${number}\\b`).test(l))) open.push({ file: part.file, state: `names migration ${number}, which has a number of ours now` })
    }
    const tree = stageAll(folder)
    const first = treeParts(folder, head, tree)
    const state = {
      commit, pr, subject, head, open, list: digest(JSON.stringify(data)),
      why: opts.why, kind: opts.kind, needs: opts.needs, skipTests: opts.skipTests, migration: renumbered ? Number(opts.migration) : undefined,
      renumbered, code: digest(joinParts(first.filter(p => p.kind === 'code'))), tests: digest(joinParts(first.filter(p => p.kind === 'test'))),
      openKinds: [...new Set(hard.map(p => p.kind))],
    }
    fs.writeFileSync(stateFile(folder), JSON.stringify(state, null, 2))
    if (open.length) {
      throw new Unfinished(`${hash} does not fit on its own. Finish these files, then run take again with --continue:\n${open.map(o => `  ${o.file}: ${o.state}`).join('\n')}`, folder)
    }
    return finish(folder, state, opts)
  } catch (e) {
    if (!(e instanceof Unfinished)) remove(folder)
    throw e
  }
}

function checkNeeds(needs, data) {
  for (const need of needs ?? []) if (!data.patches.some(p => p.id === need)) throw new Error(`--needs ${need}: no such patch`)
}

function resume(commit, folder, opts) {
  const state = JSON.parse(read(stateFile(folder)) ?? 'null')
  if (!state) throw new Error(`${folder} is not a folder that take left behind`)
  if (state.commit !== commit) throw new Error(`${folder} belongs to ${state.commit}`)
  const data = loadBackports(opts.dir)
  if (state.list !== digest(JSON.stringify(data))) throw new Error('The list of patches changed since then. Take the commit again from the start.')
  checkNeeds(opts.needs, data)
  for (const key of ['why', 'kind', 'needs', 'skipTests']) if (opts[key]) state[key] = opts[key]
  return finish(folder, state, opts)
}

/** From a finished folder to the files in void/backports. */
function finish(folder, state, opts) {
  const { dir = BACKPORTS, probe = probeAnchors, say = console.log } = opts
  const stop = message => { throw new Unfinished(message, folder) }
  // What no build reads, and the tests when they are left out, goes back to how it was.
  let tree = stageAll(folder)
  for (const part of treeParts(folder, state.head, tree).filter(p => outside(p) || (p.kind === 'test' && state.skipTests))) {
    say(`Left out: ${part.file}`)
    if (part.added) fs.rmSync(path.join(folder, part.file), { force: true })
    else git(folder, ['checkout', '-q', state.head, '--', part.file])
  }
  // The catalogs are written the way the build writes them, whatever an editor made of them.
  const texts = textsBetween(folder, state.head, stageAll(folder))
  if (Object.keys(texts).length) git(folder, ['checkout', '-q', state.head, '--', ...Object.keys(texts).map(catalogDir)])
  addTexts(folder, texts)
  tree = stageAll(folder)

  const parts = treeParts(folder, state.head, tree)
  const code = parts.filter(p => p.kind === 'code'), tests = parts.filter(p => p.kind === 'test')
  const marked = parts.filter(p => /^\+(?:<{7}|>{7}) /m.test(p.text)).map(p => p.file)
  if (marked.length) stop(`Conflict markers are left in:\n  ${marked.join('\n  ')}`)
  if (!code.length && !Object.keys(texts).length) stop('Nothing is left of the change.')
  const german = textProblems(folder, texts)
  if (german.length) stop(`Texts without German. Add them in ${catalogDir('<app>')}/de.json:\n  ${german.join('\n  ')}`)
  const migrations = migrationProblems(folder, parts)
  if (migrations.length) stop(`Our rules for migrations:\n  ${migrations.join('\n  ')}`)
  const missing = probe(folder)
  if (missing.length) {
    stop(`The change takes places away that Void Code's own edits need. Change void/*-source.mjs or the patch, then --continue:\n${missing.map(m => `  ${m.file}: ${(m.anchor ?? m.note ?? 'gone').split('\n')[0].slice(0, 160)}`).join('\n')}`)
  }

  const data = loadBackports(dir)
  const id = String(Math.max(0, ...data.patches.map(p => Number(p.id))) + 1).padStart(4, '0')
  const sameTests = state.tests === digest(joinParts(tests)) && !state.openKinds?.includes('test')
  const entry = {
    id,
    pr: state.pr,
    commit: state.commit,
    kind: state.kind ?? (/^feat\b/.test(state.subject) ? 'feature' : 'fix'),
    title: state.subject.replace(/\s*\(#\d+\)\s*$/, ''),
    why: state.why,
    needs: [...new Set(state.needs ?? [])],
    // Our own change is what it is; a commit counts as adapted when its code is not T3 Code's own change any more.
    adapted: state.commit !== null && (state.renumbered || state.openKinds.includes('code') || state.code !== digest(joinParts(code))),
    testFiles: tests.filter(p => !p.deleted && runnable(p.file)).map(p => p.file),
    tests: state.skipTests ? 'skipped' : !tests.length ? 'none' : sameTests && !state.renumbered ? 'own' : 'adapted',
    ...(state.skipTests ? { testsWhy: state.skipTests } : {}),
    ...(state.migration ? { migrations: migrationsOf(parts).map(m => m.number) } : {}),
  }
  const names = fileNames(entry)
  const written = [[names.code, code.length && patchText(code)], [names.tests, tests.length && patchText(tests)],
    [names.texts, Object.keys(texts).length && `${JSON.stringify(texts, null, 2)}\n`]].filter(([, content]) => content)
  const watch = watchedValues(file => read(path.join(folder, file)))
  const moved = Object.entries(watch).filter(([key, value]) => value !== null && data.watch?.[key] !== undefined && data.watch[key] !== value)

  const list = path.join(dir, 'backports.json')
  const before = fs.readFileSync(list)
  try {
    for (const [name, content] of written) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
      fs.writeFileSync(path.join(dir, name), content)
    }
    for (const need of neededBy(folder, dir, data, path.join(dir, names.code), code)) if (!entry.needs.includes(need)) entry.needs.push(need)
    entry.needs.sort()
    save(list, { ...data, ...(data.watch ? { watch: { ...data.watch, ...Object.fromEntries(moved) } } : {}), patches: [...data.patches, entry] })
    // The proof: the build's own tool makes exactly this folder out of the clean version.
    back(folder, data.base.commit)
    git(folder, ['update-ref', '--no-deref', 'HEAD', data.base.commit])
    if (stageAll(folder, patchedFiles(dir, applyBackports(folder, { dir }))) !== tree) throw new Error('The written patch does not give the same files again.')
  } catch (e) {
    for (const [name] of written) fs.rmSync(path.join(dir, name), { force: true })
    dropEmpty(path.join(dir, 'i18n'))
    fs.writeFileSync(list, before)
    git(folder, ['update-ref', '--no-deref', 'HEAD', state.head])
    back(folder, tree)
    stop(e.message)
  }
  remove(folder)
  for (const [key, value] of moved) say(`watch.${key} is ${value} now.${key === 'electron' ? ' Does watch.electronEnd still name the end of this line?' : ''}`)
  say(`${id} ${entry.title}: ${written.map(([name]) => name).join(', ')}${entry.needs.length ? `, needs ${entry.needs.join(', ')}` : ''}`)
  return entry
}

const dropEmpty = folder => { try { fs.rmdirSync(folder) } catch {} }
const save = (file, data) => fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
/** Entries that go with an entry: it, and all that need it. */
function withDependents(patches, id) {
  const gone = new Set([id])
  for (const p of patches) if (p.needs.some(need => gone.has(need))) gone.add(p.id)
  return gone
}

/** The earlier patches without which this code no longer fits. */
function neededBy(folder, dir, data, file, code) {
  const touched = new Set(code.map(p => p.file))
  return data.patches.filter(p => {
    if (!patchedFiles(dir, [p]).some(f => touched.has(f))) return false
    const gone = withDependents(data.patches, p.id)
    const chain = data.patches.filter(q => !gone.has(q.id)).flatMap(q => filesOf(dir, q))
    return firstMisfit(folder, [...chain, file], { from: data.base.commit }) !== null
  }).map(p => p.id)
}

/** The places of Void Code's own edits that are missing in a checkout (void/apply-source.mjs --probe). */
function probeAnchors(folder) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'void/apply-source.mjs'), folder, '--probe'], { encoding: 'utf8', maxBuffer: 1 << 28 })
  if (r.status !== 0) throw new Error(`apply-source.mjs --probe failed:\n${r.stderr}`)
  return JSON.parse(r.stdout).missing
}

// ---- The other commands

/** A change of our own: the difference between the patches so far and a prepared checkout. */
export function own(title, opts) {
  const { from, dir = BACKPORTS } = opts
  if (!title || !from || !opts.why) throw new Error('own needs "<title>", --from <T3 checkout> and --why "…"')
  const data = loadBackports(dir)
  checkNeeds(opts.needs, data)
  if (out(from, 'rev-parse', 'HEAD') !== data.base.commit) throw new Error(`${from} is not a checkout of ${data.base.tag}`)
  // Its files as a tree, through a copy of its index: the checkout itself stays as it is, and folders it left out
  // (.repos) do not count as deleted.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-index-'))
  let theirs
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, 'index') }
    fs.copyFileSync(path.resolve(from, out(from, 'rev-parse', '--git-path', 'index')), env.GIT_INDEX_FILE)
    git(from, ['add', '-A'], { env })
    theirs = git(from, ['write-tree'], { env }).stdout.trim()
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const folder = scratch(from, dir)
  try {
    const head = out(folder, 'rev-parse', 'HEAD')
    const parts = treeParts(folder, head, theirs)
    const at = (rev, file) => git(folder, ['rev-parse', '-q', '--verify', `${rev}:${file}`], { check: false }).stdout.trim()
    const undone = parts.filter(p => at(theirs, p.file) === at(data.base.commit, p.file)).map(p => p.file)
    if (undone.length) throw new Error(`${from} lacks our patches in ${undone.join(', ')}. Run void/apply-backports.mjs on a clean checkout first, then make the change.`)
    back(folder, theirs)
    const code = digest(joinParts(parts.filter(p => p.kind === 'code'))), tests = digest(joinParts(parts.filter(p => p.kind === 'test')))
    return finish(folder, { commit: null, pr: null, subject: title, kind: 'own', why: opts.why, needs: opts.needs, head, code, tests, openKinds: [], migration: migrationsOf(parts).length > 0 }, opts)
  } catch (e) {
    // The change itself is safe in the checkout it came from.
    remove(folder)
    throw e instanceof Unfinished ? new Error(e.message.split('\n\nThe folder:')[0]) : e
  }
}

export function drop(id, { dir = BACKPORTS, repo, unpublished, say = console.log } = {}) {
  const data = loadBackports(dir)
  const entry = data.patches.find(p => p.id === id)
  if (!entry) throw new Error(`no patch ${id} in the list`)
  const dependents = data.patches.filter(p => p.needs.includes(id)).map(p => p.id)
  if (dependents.length) throw new Error(`${dependents.join(', ')} need${dependents.length === 1 ? 's' : ''} ${id}`)
  if (entry.migrations?.length && !unpublished) {
    throw new Error(`${id} brings the migration ${entry.migrations.join(', ')}. Once released it stays: take the rest out by hand and keep the migration. If no release has it yet: --unpublished`)
  }
  if (repo) {
    const folder = scratch(repo, dir, { patched: false })
    try {
      const misfit = firstMisfit(folder, data.patches.filter(p => p.id !== id).flatMap(p => filesOf(dir, p)))
      if (misfit) throw new Error(`Without ${id}, ${path.basename(misfit.file)} no longer fits:\n${misfit.error}`)
    } finally {
      remove(folder)
    }
  }
  save(path.join(dir, 'backports.json'), { ...data, patches: data.patches.filter(p => p.id !== id) })
  for (const name of Object.values(fileNames(entry))) fs.rmSync(path.join(dir, name), { force: true })
  dropEmpty(path.join(dir, 'i18n'))
  say(`${id} ${entry.title} is out.${data.watch ? ' If it changed a version, set "watch" back.' : ''}`)
}

const WORDS = {
  fits: 'fits', adapt: 'does not fit, the old code is ours: by hand', foreign: 'does not fit, repairs code T3 Code wrote later',
  unclear: 'does not fit, removes nothing: read it', none: 'nothing for Void Code in it',
}
export async function check(hashes, { repo, dir = BACKPORTS, say = console.log }) {
  if (!repo || !hashes.length) throw new Error('check needs commits and --repo <T3 clone>')
  const full = hashes.map(hash => fullHash(repo, hash))
  const main = mainOf(repo)
  const { patches } = loadBackports(dir)
  const folder = scratch(repo, dir)
  try {
    const results = await judgeAll(repo, folder, full, os.availableParallelism())
    for (const r of results) {
      const parts = commitParts(repo, r.hash)
      const subject = out(repo, 'log', '-1', '--format=%s', r.hash)
      const listed = patches.find(p => p.commit === r.hash)
      const texts = parts.filter(p => p.kind === 'text').length
      say(`${r.hash.slice(0, 10)} ${subject}`)
      say(`  ${listed ? `in the list as ${listed.id}` : WORDS[r.result]}${r.all ? ` (${r.ours} of ${r.all} removed lines are ours)` : ''} · tests: ${r.tests}${texts ? ' · with texts' : ''}`)
      for (const note of notes(parts)) say(`  ${note}`)
      for (const line of later(repo, main, r.hash, pullRequest(subject), parts.filter(p => p.kind === 'code').map(p => p.file))) say(`  later at T3 Code: ${line}`)
    }
    return results
  } finally {
    remove(folder)
  }
}

export function list({ dir = BACKPORTS, say = console.log } = {}) {
  const { base, patches } = loadBackports(dir)
  say(`${patches.length} patches on T3 Code ${base.tag}`)
  for (const p of patches) say(`${p.id} ${p.kind}${p.adapted ? ', adapted' : ''}, tests ${p.tests}${p.needs.length ? `, needs ${p.needs.join(', ')}` : ''}: ${p.title}${p.pr ? ` (${p.pr})` : ''}\n     ${p.why}`)
}

function parse(argv) {
  const opts = { _: [] }
  const flags = new Set(['unpublished'])
  const known = new Set(['repo', 'why', 'kind', 'needs', 'skip-tests', 'migration', 'continue', 'from'])
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { opts._.push(argv[i]); continue }
    const name = argv[i].slice(2)
    if (flags.has(name)) { opts[name] = true; continue }
    if (!known.has(name)) throw new Error(`unknown option --${name}`)
    const value = argv[++i]
    if (!value || value.startsWith('--')) throw new Error(`--${name} needs a value`)
    opts[name === 'skip-tests' ? 'skipTests' : name] = value
  }
  if (opts.kind && !['fix', 'feature', 'security'].includes(opts.kind)) throw new Error('--kind is fix, feature or security')
  if (opts.needs) opts.needs = opts.needs.split(',').map(s => s.trim())
  return opts
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const { _: [command, ...rest], ...opts } = parse(process.argv.slice(2))
    if (command === 'take' && rest.length === 1) take(rest[0], opts)
    else if (command === 'own' && rest.length === 1) own(rest[0], opts)
    else if (command === 'drop' && rest.length === 1) drop(rest[0], opts)
    else if (command === 'check') await check(rest, opts)
    else if (command === 'list') list(opts)
    else throw new Error('usage: t3-backport.mjs check <hash…> | take <hash> | own "<title>" | list | drop <id>; the options are at the top of this file')
  } catch (e) {
    console.error(e.message)
    process.exitCode = e instanceof Unfinished ? 2 : 1
  }
}
