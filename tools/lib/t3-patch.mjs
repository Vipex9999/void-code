// Reading a commit of T3 Code: which of its files matter to Void Code, does it fit on our version, and if not, is the
// code it repairs in our version at all? The one place that decides this, for taking a fix over
// (tools/t3-backport.mjs) and for sorting a new T3 Code version. No packages.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { git } from '../../void/apply-backports.mjs'

// T3 Code's phone app, its servers and web pages, its papers, its measurements of agents, and the source of libraries
// it keeps for reading. Nothing of it goes into Void Code.
const NEVER = [
  /^(?:apps|packages)\/mobile/, /^apps\/(?:marketing|docs)\//, /^(?:infra|docs|evals|\.github|\.repos)\//,
  /\.(?:md|snap)$/, /(?:^|\/)_gt\//,
]
export const CATALOG = /^(apps\/(?:web|desktop))\/src\/i18n\/translations\/([\w-]+)\.json$/

/** What a file of T3 Code is for Void Code: 'code', 'test', 'text' (a catalog), or 'never'. */
export function kindOf(file) {
  if (NEVER.some(re => re.test(file))) return 'never'
  if (CATALOG.test(file)) return 'text'
  if (/\/i18n\/translations\//.test(file)) return 'never'
  return /\.(?:test|story)\.[^/]*$/.test(file) ? 'test' : 'code'
}

/** T3 Code's tests that `vp test` can run here (its .story.ts files are tests of whole turns): those in a real browser need one, and the web app's unit run skips them. */
export const runnable = file => /\.(?:test|story)\.[cm]?[jt]sx?$/.test(file) && !/\.browser\.test\./.test(file)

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
 */
export async function judge(repo, dir, hash) {
  const { status, out } = await run(repo, [...RAW, 'diff-tree', ...DIFF, '-r', '--no-commit-id', hash])
  if (status !== 0) throw new Error(`no commit ${hash} in ${repo}`)
  const parts = splitPatch(out)
  const code = parts.filter(p => p.kind === 'code'), tests = parts.filter(p => p.kind === 'test')
  const common = { hash, parts, tests: tests.length ? await fits(dir, tests) ? 'fits' : 'adapt' : 'none' }
  if (!code.length) return { ...common, result: 'none' }
  if (await fits(dir, code)) return { ...common, result: 'fits' }
  const { ours, all } = ourLines(code, file => {
    try { return fs.readFileSync(path.join(dir, file), 'utf8') } catch { return null }
  })
  return { ...common, result: all === 0 ? 'unclear' : ours / all >= 0.5 ? 'adapt' : 'foreign', ours, all }
}

/** Judges many commits, `jobs` at a time, in their order. */
export async function judgeAll(repo, dir, hashes, jobs) {
  const results = []
  let next = 0
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (next < hashes.length) {
      const at = next++
      const { parts, ...rest } = await judge(repo, dir, hashes[at])
      results[at] = rest
    }
  }))
  return results
}

/** The pull request a commit came from: the last (#123) of its title. */
export const pullRequest = subject => Number(/\(#(\d+)\)\s*$/.exec(subject)?.[1]) || null

/**
 * The versions that can grow old on T3 Code v0.1.16, read from its files ("watch" in backports.json without the end of
 * the Electron line, which no file names). `read` returns a file's text; a value it cannot find is null.
 */
export function watchedValues(read) {
  const find = (file, re) => { try { return re.exec(read(file) ?? '')?.[1] ?? null } catch { return null } }
  const number = v => v === null ? null : Number(v)
  return {
    protocol: number(find('packages/contracts/src/environment.ts', /ORCHESTRATION_PROTOCOL_VERSION = (\d+)/)),
    manifest: number(find('apps/server/src/provider/model-manifest.json', /"version": (\d+)/)),
    electron: find('apps/desktop/package.json', /"electron": "([^"]+)"/),
    node: find('package.json', /"node": "([^"]+)"/),
    previewBrowser: find('apps/server/src/preview/PreviewBrowser.ts', /\bVERSION = "([^"]+)"/),
  }
}
