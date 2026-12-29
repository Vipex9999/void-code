// Builds the list of skills Void Code offers under "Discover" (void/extensions/skills/catalog.mjs) from the makers' own
// repositories, and once a day the newer one of the branch "skills-catalog" (.github/workflows/skills-catalog.yml).
//   node tools/skills-catalog.mjs --out <folder> [--old <folder>] [--work <folder>] [--take "<what> <what>"] [--first]
//
//   --out    skills.json, revoked.json, seen.json and report.md are written there
//   --old    those of the last run; without them the lists that come with the app
//   --first  takes everything as it is now, for the list that comes with the app
//   --take   what a person looked at and lets in: "<id>@<first 12 of its checksum>", as report.md names it
//   --work   where the repositories are kept, otherwise in a folder that goes away again
//
// Everything in those repositories is somebody else's. Nothing is checked out and nothing is run: Git loads one commit
// into a bare repository, and names and bytes are read out of that. What gets in:
//   - only skills without a stop (check.mjs) and under a free licence
//   - a changed or new one only after it has been the newest state for seven days, counted from when a run saw it first;
//     the date in a commit can be made up
//   - never by itself: a new script, a new finding, a new right, or a new skill that has any of them. The state before
//     stays in the list and the report names it, until somebody passes it to --take
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { MAKERS, idOf, readCatalog, shippedCatalog } from '../void/extensions/skills/catalog.mjs'
import { FREE, UNSEEN, checkSkill, isLicenceFile, isPlainPath, licenceOf, printable } from '../void/extensions/skills/check.mjs'
import { isRepo } from '../void/extensions/skills/fetch.mjs'
import { hashOfFiles } from '../void/extensions/skills/state.mjs'
import { readRevoked, revokedBy, shippedRevoked } from '../void/extensions/skills/revoked.mjs'

export const WAIT = 7 * 24 * 60 * 60_000
const HERMES = { repo: 'NousResearch/hermes-agent', file: 'hermes_cli/data/revoked-skills.json' }
const sha256 = content => crypto.createHash('sha256').update(content).digest('hex')
export const hashOf = entry => hashOfFiles(entry.files.map(([file, , sum]) => ({ path: file, sum })))

function git(folder, args, input) {
  // Nothing of this computer's own settings, no question for a password, no way but https and, in tests, a folder.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'https:file' }
  // A repository that has moved is an error to look at, not a way to somewhere else.
  return execFileSync('git', ['-c', 'http.followRedirects=false', '-C', folder, ...args], { env, input, maxBuffer: 2 ** 31 - 1, timeout: 10 * 60_000, stdio: ['pipe', 'pipe', 'pipe'] })
}

/** The newest commit of a repository without a working copy: { commit, date, entries, read(entries) }. */
export function readRepo(url, folder) {
  fs.mkdirSync(folder, { recursive: true })
  git(folder, ['init', '-q', '--bare'])
  git(folder, ['fetch', '-q', '--depth', '1', '--no-tags', '--no-recurse-submodules', url, 'HEAD'])
  const [commit, date] = git(folder, ['log', '-1', '--format=%H %ct', 'FETCH_HEAD']).toString().trim().split(' ')
  const entries = git(folder, ['ls-tree', '-r', '-z', '-l', 'FETCH_HEAD']).toString('utf8').split('\0').filter(Boolean).map(line => {
    const at = line.indexOf('\t')
    const [mode, , sha, size] = line.slice(0, at).split(/\s+/)
    return { mode, sha, size: Number(size) || 0, path: line.slice(at + 1) }
  })
  const read = wanted => {
    const files = wanted.filter(({ mode }) => mode !== '160000')
    const out = files.length > 0 ? git(folder, ['cat-file', '--batch'], `${files.map(({ sha }) => sha).join('\n')}\n`) : Buffer.alloc(0)
    let at = 0
    const contents = new Map()
    for (const file of files) {
      const end = out.indexOf(10, at)
      const size = Number(out.toString('latin1', at, end).split(' ')[2])
      contents.set(file, out.subarray(end + 1, end + 1 + size))
      at = end + 2 + size
    }
    return wanted.map(entry => ({ ...entry, content: contents.get(entry) ?? Buffer.alloc(0) }))
  }
  return { commit, date: Number(date) * 1000, entries, read }
}

/** Every skill of one maker as it is now: { entry, stops } each. */
export async function skillsOf(repo, { commit, date, entries, read }, roots) {
  const homes = entries.filter(({ path: file }) => /\/SKILL\.md$/.test(file) && roots.some(root => file.startsWith(`${root}/`))).map(({ path: file }) => file.slice(0, -'/SKILL.md'.length)).sort((a, b) => a.length - b.length)
  const outer = []
  for (const home of homes) if (!outer.some(other => home.startsWith(`${other}/`))) outer.push(home)
  const common = entries.find(({ path: file, mode }) => isLicenceFile(file) && mode !== '120000')
  const ofAll = common ? licenceOf(read([common])[0].content.toString('utf8')) : null
  const skills = []
  for (const home of outer.sort()) {
    const files = read(entries.filter(({ path: file }) => file.startsWith(`${home}/`))).map(file => ({ ...file, path: file.path.slice(home.length + 1) }))
    const { stops, notes, skill, scripts } = await checkSkill({ files, folder: home.split('/').at(-1), source: 'list' })
    const ownLicence = files.find(file => isLicenceFile(file.path))
    const license = ownLicence ? licenceOf(ownLicence.content.toString('utf8')) : ofAll
    const why = stops.map(({ code }) => code)
    if (!FREE.has(license)) why.push('no-free-license')
    if (!isPlainPath(home)) why.push('bad-path')
    skills.push({
      stops: why,
      entry: {
        repo, path: home, commit, date, name: skill.name, description: printableText(skill.description), license,
        notes: notes.map(({ code }) => code).sort(),
        files: files.map(({ path: file, content }) => [file, content.length, sha256(content)]),
      },
      scripts: scripts.map(({ path: file }) => file),
      // What a newer state may not have more of without a person: rights, and how often each finding shows.
      weight: { tools: skill.tools, notes: Object.fromEntries(notes.filter(({ code }) => code !== 'scripts').map(({ code, count }) => [code, count])) },
    })
  }
  return skills
}
const printableText = text => text.replace(UNSEEN, '').slice(0, 1024)

/** What a newer state has that the one in the list has not: reasons for a person to look first. */
function whatIsNew(old, fresh, before) {
  // Also one that is only different: whatever it does now, nobody has seen it.
  const sums = new Map(old?.files.map(([file, , sum]) => [file, sum]))
  const reasons = fresh.entry.files.some(([file, , sum]) => fresh.scripts.includes(printable(file)) && sums.get(file) !== sum) ? ['scripts'] : []
  for (const [code, count] of Object.entries(fresh.weight.notes)) {
    const had = before?.notes?.[code] ?? (old?.notes.includes(code) ? Infinity : 0)
    if (count > had) reasons.push(code)
  }
  if (before && fresh.weight.tools.some(tool => !before.tools.includes(tool)) && !reasons.includes('allowed-tools')) reasons.push('allowed-tools')
  return reasons
}

/**
 * The next list out of the last one. `makers`: repo -> { skills } or { error }; `seen`: id -> { hash, at, weight }, where
 * weight belongs to the state in the list. Pure: no clock, no net, no disk.
 */
export function nextList({ old, seen, makers, isRevoked, now, take = new Set(), first = false }) {
  const skills = []
  const report = { taken: [], waiting: [], look: [], gone: [], left: [], failed: [] }
  const next = {}
  for (const [repo, result] of Object.entries(makers)) {
    const kept = [...old.values()].filter(entry => entry.repo === repo)
    // Not to be reached, or all of a sudden empty: the state before stays.
    if (result.error || (result.skills.length === 0 && kept.length > 0)) {
      report.failed.push([repo, result.error ?? 'no skills found'])
      skills.push(...kept)
      for (const entry of kept) if (seen[idOf(entry)]) next[idOf(entry)] = seen[idOf(entry)]
      continue
    }
    const there = new Set()
    for (const fresh of result.skills) {
      const id = idOf(fresh.entry)
      const hash = hashOf(fresh.entry)
      const [was, known] = [old.get(id), seen[id]]
      there.add(id)
      if (isRevoked({ repo, path: fresh.entry.path, hash })) {
        report.left.push([id, ['revoked']])
        continue
      }
      const label = `${id}@${hash.slice(0, 12)}`
      const accept = () => {
        skills.push(fresh.entry)
        next[id] = { weight: fresh.weight }
        if (!first) report.taken.push([label, []])
      }
      const wait = at => {
        if (was) skills.push(was)
        next[id] = { ...(known?.weight ? { weight: known.weight } : {}), hash, at }
      }
      if (fresh.stops.length > 0) {
        report.left.push([label, fresh.stops])
        // Its last good state stays: that one was looked through, and its files are fixed.
        if (was) wait(known?.hash === hash ? known.at : now)
        continue
      }
      if (was && hashOf(was) === hash) {
        skills.push(was)
        next[id] = { weight: fresh.weight }
      } else if (first || take.has(label)) accept()
      else {
        const since = known?.hash === hash ? known.at : now
        const reasons = whatIsNew(was, fresh, known?.weight)
        if (reasons.length > 0) report.look.push([label, reasons])
        else if (now - since >= WAIT) {
          accept()
          continue
        } else report.waiting.push([label, [new Date(since + WAIT).toISOString().slice(0, 10)]])
        wait(since)
      }
    }
    for (const entry of kept) if (!there.has(idOf(entry))) report.gone.push([idOf(entry), []])
  }
  const key = entry => idOf(entry).toLowerCase()
  skills.sort((a, b) => (key(a) < key(b) ? -1 : 1))
  return { skills, seen: Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1))), report }
}

/** The repositories another project's list names, whatever else it says about them. */
export const foreignRepos = value => (Array.isArray(value?.revoked) ? value.revoked.map(entry => entry?.repo).filter(isRepo).map(repo => repo.toLowerCase()) : [])

const ABOUT = `Repositories whose skills were found to steal passwords and keys. Most of them come from ${HERMES.file} of ${HERMES.repo}, Copyright (c) 2025 Nous Research, MIT License.`
/** The list of harmful ones only ever grows. A maker of our own list is never put on it by somebody else's. */
export function nextRevoked(lists, foreign, now) {
  const all = field => [...new Set(lists.flatMap(list => list?.[field] ?? []))]
  const ours = new Set(Object.keys(MAKERS).map(repo => repo.toLowerCase()))
  const odd = foreign.filter(repo => ours.has(repo))
  const repos = [...new Set([...all('repos'), ...foreign.filter(repo => !ours.has(repo))])].sort()
  return { list: { version: 1, at: now, about: ABOUT, repos, skills: all('skills').sort(), sums: all('sums').sort() }, odd }
}

const TITLES = { taken: 'New in the list', look: 'Has to be looked at', waiting: 'Waits until', left: 'Not in the list', gone: 'No longer there', failed: 'Could not be read' }
export function reportText({ report, skills, odd = [] }, now) {
  const lines = [`# Skills to discover, ${new Date(now).toISOString().slice(0, 10)}`, '', `${skills.length} skills in the list.`]
  if (odd.length > 0) lines.push('', '## On a foreign list of harmful ones, but a maker of ours', '', ...odd.map(repo => `- ${repo}`))
  for (const [kind, title] of Object.entries(TITLES)) {
    if (report[kind].length > 0) lines.push('', `## ${title} (${report[kind].length})`, '', ...report[kind].map(([id, more]) => `- \`${printable(id).replaceAll('`', '')}\`${more.length > 0 ? `: ${printable([more].flat().join(', '))}` : ''}`))
  }
  return `${lines.join('\n')}\n`
}

/** One line for each skill, so that a change of the list can be read. */
export const listText = (at, skills) => `{"version":1,"at":${at},"skills":[\n${skills.map(entry => JSON.stringify(entry)).join(',\n')}\n]}\n`

async function main(argv) {
  const option = name => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null)
  const [out, oldFolder, first] = [option('--out'), option('--old'), argv.includes('--first')]
  if (!out) throw new Error('--out <folder> is missing')
  const work = option('--work') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'skills-catalog-'))
  const now = Date.now()
  const read = name => {
    const file = oldFolder && path.join(oldFolder, name)
    return file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
  }
  // A broken list of the last run stops this one instead of being taken for an empty one.
  const old = first ? { skills: new Map() } : read('skills.json') ? readCatalog(read('skills.json')) : shippedCatalog()
  if (!old) throw new Error('the last list cannot be read')

  const foreign = []
  try {
    const hermes = readRepo(`https://github.com/${HERMES.repo}`, path.join(work, 'hermes'))
    const [file] = hermes.read(hermes.entries.filter(entry => entry.path === HERMES.file))
    foreign.push(...foreignRepos(JSON.parse(file.content.toString('utf8'))))
  } catch (error) {
    console.error(`The list of ${HERMES.repo} could not be read: ${error.message}`)
  }
  const lastRevoked = read('revoked.json')
  if (lastRevoked && !readRevoked(lastRevoked)) throw new Error('the last list of harmful skills cannot be read')
  const revoked = nextRevoked([shippedRevoked(), readRevoked(lastRevoked)], foreign, now)
  const isRevoked = revokedBy(readRevoked(revoked.list))

  const makers = {}
  for (const [repo, { roots }] of Object.entries(MAKERS)) {
    try {
      makers[repo] = { skills: await skillsOf(repo, readRepo(`https://github.com/${repo}`, path.join(work, repo.replace('/', '_'))), roots) }
      console.log(`${repo}: ${makers[repo].skills.length} skills`)
    } catch (error) {
      makers[repo] = { error: (String(error.stderr ?? '').trim().split('\n').at(-1) || String(error.message).split('\n')[0]).slice(0, 200) }
      console.error(`${repo}: ${makers[repo].error}`)
    }
  }
  const result = nextList({ old: old.skills, seen: read('seen.json') ?? {}, makers, isRevoked, now, first, take: new Set((option('--take') ?? '').split(/\s+/).filter(Boolean)) })
  // What the app would not take is not written either.
  const text = listText(now, result.skills)
  const taken = readCatalog(JSON.parse(text), now)
  if (taken?.skills.size !== result.skills.length) throw new Error(`the app would leave out ${result.skills.filter(entry => !taken?.skills.has(idOf(entry))).map(idOf).join(', ')}`)
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, 'skills.json'), text)
  fs.writeFileSync(path.join(out, 'revoked.json'), `${JSON.stringify(revoked.list, null, 1)}\n`)
  fs.writeFileSync(path.join(out, 'seen.json'), `${JSON.stringify(result.seen, null, 1)}\n`)
  const report = reportText({ ...result, odd: revoked.odd }, now)
  fs.writeFileSync(path.join(out, 'report.md'), report)
  console.log(`\n${report}`)
  if (!option('--work')) await fs.promises.rm(work, { recursive: true, force: true })
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) await main(process.argv.slice(2))
