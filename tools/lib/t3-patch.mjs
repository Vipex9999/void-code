// Reading a commit of T3 Code: which of its files matter to Void Code, does it fit on our version, and if not, is the
// code it repairs in our version at all? The one place that decides this, for taking a fix over
// (tools/t3-backport.mjs) and for sorting a new T3 Code version. No packages.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { git } from '../../void/apply-backports.mjs'

// T3 Code's second phone app, its servers and web pages, its papers, its measurements of agents, and the source of
// libraries it keeps for reading. Nothing of it goes into Void Code.
const NEVER = [
  /^(?:apps\/mobile-|packages\/mobile)/, /^apps\/(?:marketing|docs)\//, /^(?:infra|docs|evals|\.github|\.repos)\//,
  /\.(?:md|snap)$/, /(?:^|\/)_gt\//,
]
export const CATALOG = /^(apps\/(?:web|desktop))\/src\/i18n\/translations\/([\w-]+)\.json$/

/**
 * What a file of T3 Code is for Void Code: 'code', 'test', 'text' (a catalog), 'phone' (all of the phone app, see
 * phoneKind), or 'never'.
 */
export function kindOf(file) {
  if (NEVER.some(re => re.test(file))) return 'never'
  if (file.startsWith('apps/mobile/')) return 'phone'
  if (CATALOG.test(file)) return 'text'
  if (/\/i18n\/translations\//.test(file)) return 'never'
  return /\.(?:test|story)\.[^/]*$/.test(file) ? 'test' : 'code'
}

/** A file of the phone app: 'code', 'test', 'text', or 'ios' (only in the iPhone's app, which Void Code does not build). */
export function phoneKind(file) {
  if (/\/i18n\/translations\//.test(file)) return 'text'
  if (/\.(?:test|story)\.[^/]*$/.test(file)) return 'test'
  return /\/ios\/|\.ios\.[^/]*$|\.swift$/.test(file) ? 'ios' : 'code'
}

/** T3 Code's tests that `vp test` can run here (its .story.ts files are tests of whole turns). */
export const runnable = file => /\.(?:test|story)\.[cm]?[jt]sx?$/.test(file)

// "a/x b/x", or each in quotes with escapes for unusual names. Without renames both sides name the same file.
function headerPath(line) {
  const both = line.slice('diff --git '.length)
  let one = both.slice(0, (both.length - 1) / 2)
  if (one.startsWith('"')) {
    one = one.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, c) => c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : { t: '\t', n: '\n', r: '\r' }[c] ?? c)
  }
  return Buffer.from(one.slice(2), 'latin1').toString('utf8')
}

/** A patch (latin1, so that every byte survives) as one part per file: { file, kind, text, added, deleted }. */
export function splitPatch(patch) {
  return patch.split(/^(?=diff --git )/m).filter(text => text.startsWith('diff --git ')).map(text => {
    const file = headerPath(text.slice(0, text.indexOf('\n')))
    const head = text.slice(0, /^(?:@@|GIT binary patch)/m.exec(text)?.index ?? text.length)
    return { file, kind: kindOf(file), text, added: /^new file mode/m.test(head), deleted: /^deleted file mode/m.test(head) }
  })
}
export const joinParts = parts => parts.map(p => p.text).join('')

const DIFF = ['-p', '--binary', '--full-index', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv']
const RAW = ['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false']

/** The parts of a commit. */
export const commitParts = (repo, hash) => splitPatch(git(repo, [...RAW, 'diff-tree', ...DIFF, '-r', '--no-commit-id', hash], { encoding: 'latin1' }).stdout)
/** The parts between two commits or trees. */
export const treeParts = (repo, from, to) => splitPatch(git(repo, [...RAW, 'diff-tree', ...DIFF, '-r', from, to], { encoding: 'latin1' }).stdout)

/** The lines a part adds or removes, without its header. */
export function changed(part, sign) {
  const start = part.text.search(/^@@/m)
  return start < 0 ? [] : part.text.slice(start).split('\n').filter(l => l[0] === sign).map(l => Buffer.from(l.slice(1), 'latin1').toString('utf8'))
}

const trivial = line => line.length < 6 || line.startsWith('import ') || /^\} from /.test(line)

/**
 * How many of the lines a commit removes stand word for word in our version of the same file. Many: the code it repairs
 * is ours too. Few: it repairs something T3 Code wrote later. `read` returns a file of our version, or null.
 */
export function ourLines(parts, read) {
  let ours = 0, all = 0
  for (const part of parts) {
    if (part.added || part.file === 'pnpm-lock.yaml') continue
    const removed = changed(part, '-').map(l => l.trim()).filter(l => !trivial(l))
    if (!removed.length) continue
    const text = read(part.file)
    const lines = new Set(text?.split('\n').map(l => l.trim()))
    all += removed.length
    ours += removed.filter(l => lines.has(l)).length
  }
  return { ours, all }
}

const run = (cwd, args, input = '') => new Promise((resolve, reject) => {
  const child = spawn('git', args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] })
  const out = []
  child.on('error', reject).on('close', status => resolve({ status, out: Buffer.concat(out).toString('latin1') }))
  child.stdout.on('data', data => out.push(data))
  child.stdin.on('error', () => {}).end(Buffer.from(input, 'latin1'))
})
const fits = async (dir, parts) => (await run(dir, ['apply', '--check', '--whitespace=nowarn', '-'], joinParts(parts))).status === 0

/**
 * One commit against our version. `repo` holds the commit, `dir` is a checkout of our version (base plus patches).
 * result: 'fits' | 'adapt' (does not fit, but the old code is ours) | 'foreign' (it is not) | 'unclear' (does not fit
 * and removes nothing) | 'none' (nothing for Void Code in it); tests: 'fits' | 'adapt' | 'none'.
 * phone: the same for its part in the phone app, without what only the iPhone's app has.
 * `moved` (see movedFiles) finds the files T3 Code has renamed since; such a change never fits by itself.
 */
export async function judge(repo, dir, hash, moved = new Map()) {
  const { status, out } = await run(repo, [...RAW, 'diff-tree', ...DIFF, '-r', '--no-commit-id', hash])
  if (status !== 0) throw new Error(`no commit ${hash} in ${repo}`)
  const theirs = splitPatch(out), names = new Set(theirs.map(p => p.file))
  const parts = theirs.map(p => {
    const file = moved.get(p.file)
    // The commit that renames it, or gives the name to something new, is about both files.
    return !file || p.added || p.deleted || names.has(file) ? p : { ...p, file, moved: true, text: named(p.text, p.file, file) }
  })
  const tests = parts.filter(p => p.kind === 'test')
  return {
    hash, parts, tests: tests.length ? await fits(dir, tests) ? 'fits' : 'adapt' : 'none',
    phone: (await judgeParts(dir, parts.filter(p => p.kind === 'phone' && phoneKind(p.file) === 'code'))).result,
    ...await judgeParts(dir, parts.filter(p => p.kind === 'code')),
  }
}
const named = (text, from, to) => {
  const end = text.search(/^@@/m)
  return end < 0 ? text : text.slice(0, end).replaceAll(`a/${from}`, () => `a/${to}`).replaceAll(`b/${from}`, () => `b/${to}`) + text.slice(end)
}
async function judgeParts(dir, code) {
  if (!code.length) return { result: 'none' }
  if (await fits(dir, code)) return { result: code.some(p => p.moved) ? 'adapt' : 'fits' }
  const { ours, all } = ourLines(code, file => {
    try { return fs.readFileSync(path.join(dir, file), 'utf8') } catch { return null }
  })
  return { result: all === 0 ? 'unclear' : ours / all >= 0.5 ? 'adapt' : 'foreign', ours, all }
}

/** The files T3 Code has renamed between two versions: its name in the later one → its name in ours. */
export function movedFiles(repo, from, to) {
  const fields = git(repo, ['-c', 'diff.renameLimit=20000', 'diff-tree', '-r', '-M', '--diff-filter=R', '--name-status', '-z', from, to, '--', 'apps', 'packages', 'native', 'scripts']).stdout.split('\0')
  const moved = new Map()
  for (let i = 0; i + 2 < fields.length; i += 3) if (['code', 'test', 'phone'].includes(kindOf(fields[i + 1]))) moved.set(fields[i + 2], fields[i + 1])
  return moved
}

/** Judges many commits, `jobs` at a time, in their order. Each with the names of its files in place of its parts. */
export async function judgeAll(repo, dir, hashes, jobs, moved) {
  const results = []
  let next = 0
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < hashes.length) {
      const at = next++
      const { parts, ...rest } = await judge(repo, dir, hashes[at], moved)
      results[at] = { ...rest, files: parts.map(p => p.file) }
    }
  }))
  return results
}

/**
 * The files of the packages that an app is made of: what its code (and theirs) imports, as paths from the top. A change
 * in one of them is in the app too, without a file of the app in it.
 */
export function reach(dir, app) {
  const read = file => { try { return fs.readFileSync(path.join(dir, file), 'utf8') } catch { return null } }
  const exported = new Map()
  const resolve = (from, name) => {
    if (name.startsWith('.')) return path.posix.join(path.posix.dirname(from), name)
    const [, pkg, sub] = /^@t3tools\/([\w-]+)(\/.*)?$/.exec(name) ?? []
    if (!pkg) return null
    if (!exported.has(pkg)) exported.set(pkg, JSON.parse(read(`packages/${pkg}/package.json`) ?? '{}').exports ?? {})
    const to = exported.get(pkg)[`.${sub ?? ''}`]
    const target = typeof to === 'string' ? to : to?.import ?? to?.default ?? to?.types
    return target ? path.posix.join('packages', pkg, target) : null
  }
  const imports = file => [...(read(file) ?? '').matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(m => resolve(file, m[1]))
    .filter(to => to?.startsWith('packages/'))
  const found = new Set()
  const open = fs.readdirSync(path.join(dir, app), { recursive: true }).map(f => `${app}/${f.split(path.sep).join('/')}`)
    .filter(f => /\.[cm]?[jt]sx?$/.test(f) && !f.includes('/node_modules/') && !/\.(?:test|story)\./.test(f)).flatMap(imports)
  while (open.length) {
    const file = open.pop()
    if (found.has(file)) continue
    found.add(file)
    open.push(...imports(file))
  }
  return found
}

/** The pull request a commit came from: the last (#123) of its title. */
export const pullRequest = subject => Number(/\(#(\d+)\)\s*$/.exec(subject)?.[1]) || null

/** Where T3 Code keeps the versions that can grow old on v0.1.16, by their name in "watch" of backports.json. */
export const WATCHED = {
  protocol: ['packages/contracts/src/environment.ts', /ORCHESTRATION_PROTOCOL_VERSION = (\d+)/, Number],
  manifest: ['apps/server/src/provider/model-manifest.json', /"version": (\d+)/, Number],
  electron: ['apps/desktop/package.json', /"electron": "([^"]+)"/, String],
  node: ['package.json', /"node": "([^"]+)"/, String],
  previewBrowser: ['apps/server/src/preview/PreviewBrowser.ts', /\bVERSION = "([^"]+)"/, String],
}

/**
 * These versions, read from T3 Code's files (without the end of the Electron line, which no file names). `read` returns
 * a file's text; a value it cannot find is null.
 */
export function watchedValues(read) {
  return Object.fromEntries(Object.entries(WATCHED).map(([key, [file, re, type]]) => {
    let value
    try { value = re.exec(read(file) ?? '')?.[1] } catch {}
    return [key, value === undefined ? null : type(value)]
  }))
}
