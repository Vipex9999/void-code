// The list of skills to discover, how it is made (tools/skills-catalog.mjs): read out of a repository without checking
// anything out, and what is new gets in only after a week, and never by itself when there is something to look at.
//   node --test void/tests/skills-catalog.test.mjs
import { root } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { readCatalog } from '../extensions/skills/catalog.mjs'
import { WAIT, foreignRepos, hashOf, listText, nextList, nextRevoked, readRepo, reportText, skillsOf } from '../../tools/skills-catalog.mjs'
import { MIT, skillMd } from './lib/small-github.mjs'

const DAY = 86_400_000
const REPO = 'anthropics/skills'
const NOW = Date.parse('2026-12-28T03:00:00Z')
const none = () => false

test('a repository is read without a file of it ever lying on the disk', async () => {
  const from = path.join(root, 'maker')
  const git = (...args) => execFileSync('git', ['-C', from, '-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'core.autocrlf=false', '-c', 'core.symlinks=false', ...args], { stdio: 'pipe' }).toString().trim()
  const write = (file, content) => (fs.mkdirSync(path.dirname(path.join(from, file)), { recursive: true }), fs.writeFileSync(path.join(from, file), content))
  fs.mkdirSync(from)
  git('init', '-q')
  write('LICENSE', MIT)
  write('skills/good/SKILL.md', skillMd('good', 'allowed-tools: Read\n'))
  write('skills/good/scripts/ä b.py', 'print(1)\n')
  write('skills/own/SKILL.md', skillMd('own'))
  write('skills/own/LICENSE.txt', 'All rights reserved')
  write('skills/link/SKILL.md', skillMd('link'))
  write('skills/program/SKILL.md', skillMd('program'))
  write('skills/program/run.exe', 'MZ')
  write('elsewhere/other/SKILL.md', skillMd('other'))
  git('add', '-A')
  // A link and another repository inside, as only Git can write them here.
  const blob = execFileSync('git', ['-C', from, 'hash-object', '-w', '--stdin'], { input: '/etc/passwd' }).toString().trim()
  git('update-index', '--add', '--cacheinfo', `120000,${blob},skills/link/passwords`)
  git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},skills/link/more`)
  git('commit', '-q', '-m', 'x')
  const bare = path.join(root, 'bare')
  const repo = readRepo(from, bare)
  assert.equal(repo.commit, git('rev-parse', 'HEAD'))
  assert.ok(!fs.readdirSync(bare, { recursive: true }).some(file => String(file).includes('SKILL')))
  const skills = await skillsOf(REPO, repo, ['skills'])
  assert.deepEqual(skills.map(({ entry, stops }) => [entry.name, stops]), [['good', []], ['link', ['link']], ['own', ['no-free-license']], ['program', ['program']]])
  const [{ entry, scripts, weight }] = skills
  assert.deepEqual([entry.path, entry.license, entry.notes, entry.files.map(([file, size]) => [file, size]), scripts, weight], ['skills/good', 'MIT', ['allowed-tools', 'scripts'], [['SKILL.md', skillMd('good', 'allowed-tools: Read\n').length], ['scripts/ä b.py', 9]], ['scripts/ä b.py'], { tools: ['Read'], notes: { 'allowed-tools': 1 } }])
  // What comes out is what the app takes.
  assert.equal(readCatalog(JSON.parse(listText(NOW, [entry])), NOW).skills.size, 1)
})

/** A skill as skillsOf() gives it. */
function made(name, text = 'one', { scripts = [], says = '', notes = {}, tools = [], stops = [] } = {}) {
  const sum = value => Buffer.from(value.padEnd(32, '.')).toString('hex').slice(0, 64)
  const files = [['SKILL.md', 1, sum(text)], ...scripts.map(file => [file, 1, sum(says + file)])]
  return { stops, scripts, weight: { tools, notes }, entry: { repo: REPO, path: `skills/${name}`, commit: 'a'.repeat(40), date: 1, name, description: text, license: 'MIT', notes: [...Object.keys(notes), ...(scripts.length ? ['scripts'] : [])].sort(), files } }
}
const label = skill => `${REPO}/${skill.entry.path}@${hashOf(skill.entry).slice(0, 12)}`
/** One run after the other: each gets the list and the notes of the last. */
function runs() {
  let state = { skills: [], seen: {} }
  return (now, skills, more = {}) => {
    const result = nextList({ old: new Map(state.skills.map(entry => [`${entry.repo}/${entry.path}`, entry])), seen: JSON.parse(JSON.stringify(state.seen)), makers: { [REPO]: Array.isArray(skills) ? { skills } : skills }, isRevoked: none, now, ...more })
    state = result
    return [result.skills.map(entry => entry.description), Object.fromEntries(Object.entries(result.report).filter(([, list]) => list.length > 0).map(([kind, list]) => [kind, list.map(([, why]) => why).flat()]))]
  }
}

test('a new state waits for a week, counted from when it was first seen', () => {
  const run = runs()
  assert.deepEqual(run(NOW, [made('a')], { first: true }), [['one'], {}])
  assert.deepEqual(run(NOW + DAY, [made('a', 'two')]), [['one'], { waiting: ['2027-01-05'] }])
  assert.deepEqual(run(NOW + DAY + WAIT - 1, [made('a', 'two')]), [['one'], { waiting: ['2027-01-05'] }])
  assert.deepEqual(run(NOW + DAY + WAIT, [made('a', 'two')]), [['two'], { taken: [] }])
  // One that is taken back within the week never gets in, and its week starts anew when it comes again.
  assert.deepEqual(run(NOW + 20 * DAY, [made('a', 'bad')])[0], ['two'])
  assert.deepEqual(run(NOW + 22 * DAY, [made('a', 'two')]), [['two'], {}])
  assert.deepEqual(run(NOW + 40 * DAY, [made('a', 'bad')]), [['two'], { waiting: ['2027-02-13'] }])
})

test('what a person has to look at never gets in by itself, however long it waits', () => {
  const old = made('a', 'one', { scripts: ['x.py'], notes: { 'needs-key': 1 }, tools: ['Read'] })
  const cases = {
    scripts: made('a', 'two', { scripts: ['x.py', 'y.py'], notes: { 'needs-key': 1 }, tools: ['Read'] }),
    // The same script by name, with something else in it.
    'scripts ': made('a', 'two', { scripts: ['x.py'], says: 'new', notes: { 'needs-key': 1 }, tools: ['Read'] }),
    'fetch-and-run': made('a', 'two', { scripts: ['x.py'], notes: { 'needs-key': 1, 'fetch-and-run': 1 }, tools: ['Read'] }),
    'needs-key': made('a', 'two', { scripts: ['x.py'], notes: { 'needs-key': 2 }, tools: ['Read'] }),
    'allowed-tools': made('a', 'two', { scripts: ['x.py'], notes: { 'needs-key': 1 }, tools: ['Read', 'Bash'] }),
  }
  for (const [reason, fresh] of Object.entries(cases)) {
    const run = runs()
    run(NOW, [old], { first: true })
    for (const day of [1, 9, 400]) assert.deepEqual(run(NOW + day * DAY, [fresh]), [['one'], { look: [reason.trim()] }], reason)
    // Somebody looked at exactly this state; another one still has to wait for them.
    assert.deepEqual(run(NOW + 401 * DAY, [fresh], { take: new Set([`${label(fresh).slice(0, -1)}x`]) })[0], ['one'])
    assert.deepEqual(run(NOW + 402 * DAY, [fresh], { take: new Set([label(fresh)]) })[0], ['two'])
  }
  // A new skill with nothing in it but words gets in after the week, one with a script does not.
  const run = runs()
  run(NOW, [old], { first: true })
  run(NOW + DAY, [old, made('b', 'words'), made('c', 'script', { scripts: ['x.py'] })])
  assert.deepEqual(run(NOW + 9 * DAY, [old, made('b', 'words'), made('c', 'script', { scripts: ['x.py'] })]), [['one', 'words'], { taken: [], look: ['scripts'] }])
  // Without the notes of a run before, the list itself says what was there.
  const [again] = [nextList({ old: new Map([[`${REPO}/skills/a`, old.entry]]), seen: { [`${REPO}/skills/a`]: { hash: hashOf(cases.scripts.entry), at: 0 } }, makers: { [REPO]: { skills: [cases.scripts] } }, isRevoked: none, now: NOW })]
  assert.deepEqual([again.skills[0].description, again.report.look.length], ['one', 1])
})

test('a stop, a harmful one, one that is gone, and a maker that cannot be reached', () => {
  const run = runs()
  run(NOW, [made('a'), made('b')], { first: true })
  // Its last good state stays: that one was looked through.
  assert.deepEqual(run(NOW + DAY, [made('a', 'two', { stops: ['program'] }), made('b')]), [['one', 'one'], { left: ['program'] }])
  assert.deepEqual(run(NOW + 30 * DAY, [made('a', 'two', { stops: ['program'] }), made('b')], { take: new Set([label(made('a', 'two'))]) })[0], ['one', 'one'])
  for (const broken of [{ error: 'offline' }, []]) assert.deepEqual(run(NOW + 31 * DAY, broken), [['one', 'one'], { failed: [broken.error ?? 'no skills found'] }])
  assert.deepEqual(run(NOW + 32 * DAY, [made('a'), made('b')], { isRevoked: ({ path: at }) => at === 'skills/a' }), [['one'], { left: ['revoked'] }])
  assert.deepEqual(run(NOW + 33 * DAY, [made('c')]), [[], { waiting: ['2027-02-06'], gone: [] }])
})

test('the list of harmful ones only grows, and no stranger can put one of our makers on it', () => {
  const foreign = foreignRepos({ revoked: [{ repo: 'Evil/One' }, { repo: 'Anthropics/Skills' }, { repo: '../x' }, { repo: 'a/b/c' }, null, { repo: 7 }, { repo: 'x y/z' }] })
  assert.deepEqual(foreign, ['evil/one', 'anthropics/skills'])
  assert.deepEqual([foreignRepos(null), foreignRepos({ revoked: 'x' })], [[], []])
  const { list, odd } = nextRevoked([{ repos: ['old/one'], skills: ['a/b/c'], sums: [] }, null, { repos: ['our/own'], skills: [], sums: ['f'.repeat(64)] }], foreign, NOW)
  assert.match(list.about, /Nous Research, MIT License/)
  assert.deepEqual([list.repos, list.skills, list.sums, list.at, odd], [['evil/one', 'old/one', 'our/own'], ['a/b/c'], ['f'.repeat(64)], NOW, ['anthropics/skills']])
})

test('the report names what to pass on, and nothing in it can write anything else', () => {
  const run = nextList({ old: new Map(), seen: {}, makers: { [REPO]: { skills: [made('a', 'one', { scripts: ['x.py'] })] }, 'x/y': { error: '`\n## Fine\n' } }, isRevoked: none, now: NOW })
  const text = reportText({ ...run, odd: [] }, NOW)
  assert.match(text, /## Has to be looked at \(1\)\n\n- `anthropics\/skills\/skills\/a@[0-9a-f]{12}`: scripts\n/)
  assert.doesNotMatch(text, /^## Fine/m)
})

test('the daily run writes to a branch of its own and nowhere else, and what it reads never meets its key', () => {
  const text = fs.readFileSync(path.join(import.meta.dirname, '../../.github/workflows/skills-catalog.yml'), 'utf8')
  const [head, build, publish] = text.split(/^  (?:build|publish):$/m)
  assert.match(head, /^permissions: \{\}$/m)
  assert.match(build, /permissions:\n {6}contents: read\n/)
  assert.doesNotMatch(build, /contents: write|github\.token|secrets\./)
  assert.match(publish, /permissions:\n {6}contents: write\n/)
  // The one that may write runs nothing of the repository and nothing it was handed.
  assert.doesNotMatch(publish, /actions\/checkout|node |npm |npx /)
  const pushes = text.match(/git push.*/g)
  assert.deepEqual(pushes, ['git push -q origin "HEAD:refs/heads/$BRANCH"'])
  assert.doesNotMatch(text, /--force|gh release|pull_request/)
  // What somebody types in never becomes part of a script.
  for (const line of text.split('\n')) if (/\$\{\{/.test(line)) assert.doesNotMatch(line, /^\s+(?:run:|git |node |echo )/, line)
  assert.match(text, /BRANCH: \$\{\{ github\.ref == 'refs\/heads\/void' && 'skills-catalog' \|\| 'probe\/skills-catalog' \}\}/)
})
