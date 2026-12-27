// Step 0, before `vp install` and before every anchor: the single fixes and features Void Code took over from newer
// T3 Code versions, as patches on the T3 Code version it stays on (void/backports, written by tools/t3-backport.mjs).
//   node void/apply-backports.mjs <T3 checkout> [--only <path>] [--upto <id>]
//     --only native/resource-monitor   applies nothing outside this folder (the job that checks out only that)
//     --upto 0003                      stops after this patch
//   node void/apply-backports.mjs <T3 checkout> --tests
//     runs T3 Code's own tests of these fixes. After `vp install` and before the anchors: there every text and path is
//     still named as in T3 Code.
// The whole chain is played through in an index of its own first. A patch that does not fit stops here with nothing
// written: better no release than half a fix. No packages, like the other tools.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const BACKPORTS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'backports')
/** The apps of T3 Code whose texts Void Code builds; the phone app has its own. */
export const TEXT_APPS = ['apps/web', 'apps/desktop']
export const catalogDir = app => `${app}/src/i18n/translations`

/** git in a folder. Only the folder decides, never a repository named by the environment (a git hook sets those). */
export function git(cwd, args, { input, env, check = true, encoding = 'utf8' } = {}) {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_OBJECT_DIRECTORY, GIT_PREFIX, ...rest } = process.env
  const r = spawnSync('git', args, { cwd, input, encoding, env: { ...rest, LC_ALL: 'C', ...env }, maxBuffer: 1 << 30 })
  if (r.error) throw r.error
  if (check && r.status !== 0) throw new Error(`git ${args.join(' ')}: ${String(r.stderr).trim() || `exit ${r.status}`}`)
  return r
}

/** The file names of an entry: 0001-54304.patch, 0001-54304.tests.patch and i18n/0001.json. */
export function fileNames({ id, pr, commit }) {
  const name = `${id}-${pr ?? commit?.slice(0, 10) ?? 'own'}`
  return { code: `${name}.patch`, tests: `${name}.tests.patch`, texts: `i18n/${id}.json` }
}

export function loadBackports(dir = BACKPORTS) {
  const data = JSON.parse(fs.readFileSync(path.join(dir, 'backports.json'), 'utf8'))
  const wrong = problems(data, dir)
  if (wrong.length) throw new Error(`backports.json does not hold together:\n  ${wrong.join('\n  ')}`)
  return data
}

/** What is wrong with the list and its files, as sentences. */
export function problems(data, dir) {
  const wrong = []
  if (!/^v\d+\.\d+\.\d+$/.test(data.base?.tag ?? '') || !/^[0-9a-f]{40}$/.test(data.base?.commit ?? '')) wrong.push('base needs a tag and its full commit')
  if (!Array.isArray(data.patches)) return [...wrong, 'patches is not a list']
  const files = new Set(['backports.json', 'LICENSE'])
  const seen = new Set()
  let last = ''
  for (const p of data.patches) {
    const at = `patch ${p.id}`
    if (!/^\d{4}$/.test(p.id ?? '')) { wrong.push(`${at}: the id has four digits`); continue }
    if (seen.has(p.id)) wrong.push(`${at}: listed twice`)
    else if (p.id < last) wrong.push(`${at}: comes after ${last}, the ids are the order`)
    for (const need of p.needs ?? []) if (!seen.has(need)) wrong.push(`${at}: needs ${need}, which is not listed before it`)
    seen.add(p.id)
    last = p.id
    if (!['fix', 'feature', 'security', 'own'].includes(p.kind)) wrong.push(`${at}: unknown kind ${p.kind}`)
    if (p.kind === 'own' ? p.pr !== null || p.commit !== null : !/^[0-9a-f]{40}$/.test(p.commit ?? '')) wrong.push(`${at}: names the full commit of T3 Code, or null for both when it is our own`)
    if (!p.title || !p.why) wrong.push(`${at}: title and why`)
    const names = fileNames(p)
    const has = name => fs.existsSync(path.join(dir, name))
    for (const name of Object.values(names)) if (has(name)) files.add(name)
    if (!has(names.code) && !has(names.texts)) wrong.push(`${at}: ${names.code} is missing`)
    if (!['own', 'adapted', 'none', 'skipped'].includes(p.tests)) wrong.push(`${at}: unknown value for tests: ${p.tests}`)
    if (p.tests === 'skipped' && !p.testsWhy) wrong.push(`${at}: testsWhy says why T3 Code's tests were left out`)
    if (['own', 'adapted'].includes(p.tests) !== has(names.tests)) wrong.push(`${at}: tests is "${p.tests}", but ${names.tests} is ${has(names.tests) ? 'there' : 'missing'}`)
    if (!Array.isArray(p.testFiles) || (p.testFiles.length && !has(names.tests))) wrong.push(`${at}: testFiles lists files of ${names.tests}`)
  }
  for (const name of fs.readdirSync(dir, { recursive: true }).map(f => f.split(path.sep).join('/'))) {
    if (name !== 'i18n' && !files.has(name)) wrong.push(`${name} belongs to no entry`)
  }
  return wrong
}

/** Adds texts ({ app: { language: { key: entry } } }) to the catalogs of a checkout. */
export function addTexts(root, texts) {
  const next = []
  for (const [app, languages] of Object.entries(texts)) {
    if (!TEXT_APPS.includes(app)) throw new Error(`texts for ${app}: only ${TEXT_APPS.join(' and ')} have catalogs here`)
    for (const [language, entries] of Object.entries(languages)) {
      const file = path.join(root, catalogDir(app), `${language}.json`)
      if (!fs.existsSync(file)) throw new Error(`no catalog ${catalogDir(app)}/${language}.json for the new texts`)
      next.push([file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...entries }])
    }
  }
  for (const [file, catalog] of next) fs.writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`)
  return next.length
}

/** Plays patches (file paths) through in an index of its own on top of a commit; null, or the first that fails. */
export function firstMisfit(root, files, { from = 'HEAD', only } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-index-'))
  const env = { GIT_INDEX_FILE: path.join(tmp, 'index') }
  try {
    git(root, ['read-tree', from], { env })
    for (const file of files) {
      const r = git(root, ['apply', '--cached', '--whitespace=nowarn', ...include(only), file], { env, check: false })
      if (r.status !== 0) return { file, error: r.stderr.trim() }
    }
    return null
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}
const include = only => only ? [`--include=${only}/*`] : []

/** Applies the list to a clean checkout of the base. Returns the entries it applied. */
export function applyBackports(root, { dir = BACKPORTS, only, upto, say = () => {} } = {}) {
  const { base, patches } = loadBackports(dir)
  const folder = only?.replace(/\\/g, '/').replace(/\/+$/, '')
  const end = upto === undefined ? patches.length : patches.findIndex(p => p.id === upto) + 1
  if (upto !== undefined && end === 0) throw new Error(`no patch ${upto} in the list`)
  // From a folder inside, git skips every file outside it and still reports success.
  const inside = git(root, ['rev-parse', '--show-prefix']).stdout.trim()
  if (inside) throw new Error(`${inside} is a folder inside a checkout; the patches need the whole one.`)
  const head = git(root, ['rev-parse', 'HEAD']).stdout.trim()
  if (head !== base.commit) throw new Error(`The checkout is at ${head}, the patches are for ${base.tag} (${base.commit}).`)
  const dirty = git(root, ['status', '--porcelain']).stdout.trimEnd()
  if (dirty) throw new Error(`The checkout is not clean; the patches need ${base.tag} as it is:\n${dirty.split('\n').slice(0, 10).join('\n')}`)

  const list = patches.slice(0, end)
  const files = list.flatMap(p => {
    const { code, tests } = fileNames(p)
    return [code, tests].map(name => path.join(path.resolve(dir), name)).filter(file => fs.existsSync(file))
  })
  const misfit = firstMisfit(root, files, { only: folder })
  if (misfit) {
    const name = path.basename(misfit.file)
    const entry = list.find(p => name.startsWith(`${p.id}-`))
    throw new Error(`${name} (${entry.title}) does not fit, nothing written:\n${misfit.error}`)
  }
  // The texts first, in one go: a missing catalog is noticed before anything is written. No patch touches a catalog.
  const texts = {}
  for (const file of list.map(p => path.join(dir, fileNames(p).texts)).filter(f => fs.existsSync(f))) {
    for (const [app, languages] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
      if (folder && !`${app}/`.startsWith(`${folder}/`)) continue
      for (const [language, entries] of Object.entries(languages)) Object.assign((texts[app] ??= {})[language] ??= {}, entries)
    }
  }
  addTexts(root, texts)
  // T3 Code's .gitattributes decides about line ends, not the computer's settings; a checkout of one folder lacks it.
  for (const file of files) git(root, ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', ...include(folder), file])
  say(list.length ? `Void Code: ${list.length} patches on T3 Code ${base.tag} applied${folder ? ` in ${folder}` : ''}: ${list.map(p => p.id).join(', ')}.` : `Void Code: no patches on T3 Code ${base.tag} yet.`)
  return list
}

/** How T3 Code's test files are started: [folder, arguments of vp] per app and kind. */
export function testRuns(files) {
  const groups = new Map()
  for (const file of new Set(files)) {
    // The server's and the web app's settings only count in their own folder; every other file goes from the top.
    const app = /^apps\/(?:server|web)(?=\/)/.exec(file)?.[0] ?? '.'
    // The web app has two kinds: plain ones and those that show its parts in a real page. A page on a busy machine can
    // be late for once; a fix that is broken fails every time.
    const project = app !== 'apps/web' ? [] : IN_A_PAGE.test(file) ? ['--project', 'browser', '--retry=2'] : ['--project', 'unit']
    const key = [app, ...project].join(' ')
    if (!groups.has(key)) groups.set(key, [app, ['test', 'run', ...project]])
    groups.get(key)[1].push(app === '.' ? file : file.slice(app.length + 1))
  }
  return [...groups.values()]
}
const IN_A_PAGE = /\.browser\.test\.[jt]sx?$/

/**
 * Some of T3 Code's tests drive a real page in Playwright's headless browser. It is no package: `vp install` leaves it
 * out, so it is fetched before them, in the version this checkout's Playwright asks for: the web app has the package
 * playwright, the server playwright-core.
 */
export const browserInstall = folder => ['exec', fs.existsSync(path.join(folder, 'node_modules/playwright')) ? 'playwright' : 'playwright-core', 'install', 'chromium-headless-shell']
export const drivesBrowser = (folder, files) => files.some(file => IN_A_PAGE.test(file) || fs.statSync(path.join(folder, file), { throwIfNoEntry: false })?.isFile() && /\bchromium\s*\.launch\(/.test(fs.readFileSync(path.join(folder, file), 'utf8')))

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2)
  const value = name => {
    const at = args.indexOf(name)
    if (at < 0) return undefined
    const [, v] = args.splice(at, 2)
    if (!v || v.startsWith('--')) throw new Error(`${name} needs a value`)
    return v
  }
  try {
    const only = value('--only'), upto = value('--upto')
    const tests = args.includes('--tests')
    const [root, ...rest] = args.filter(a => a !== '--tests')
    if (!root || rest.length) throw new Error('usage: apply-backports.mjs <T3 checkout> [--only <path>] [--upto <id>] | <T3 checkout> --tests')
    if (tests) {
      const runs = testRuns(loadBackports().patches.flatMap(p => p.testFiles))
      if (!runs.length) console.log('Void Code: no tests of T3 Code to run for the patches.')
      let failed = 0
      // T3 Code's tests open hundreds of databases that wait for the disk with every write: many minutes there, seconds
      // in memory.
      const ram = runs.length && process.platform === 'linux' && fs.existsSync('/dev/shm') ? fs.mkdtempSync('/dev/shm/void-tests-') : undefined
      try {
        for (const [app, vp] of runs) {
          const cwd = path.join(root, app)
          const start = args => {
            console.log(`== ${app}: vp ${args.join(' ')}`)
            const r = spawnSync('vp', args, { cwd, stdio: 'inherit', env: { ...process.env, ...(ram && { TMPDIR: ram }) } })
            if (r.error) throw r.error
            return r.status === 0
          }
          if (drivesBrowser(cwd, vp) && !start(browserInstall(cwd))) throw new Error("The browser for T3 Code's tests could not be fetched.")
          if (!start(vp)) failed++
        }
      } finally {
        if (ram) fs.rmSync(ram, { recursive: true, force: true })
      }
      if (failed) throw new Error("T3 Code's own tests fail with the patches.")
    } else applyBackports(root, { only, upto, say: console.log })
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}
