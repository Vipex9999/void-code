// "Discover skills", what comes in from the net (void/extensions/skills/fetch.mjs): only from GitHub, only what was
// named, byte for byte, and never more than there may be. GitHub is one on this computer (lib/small-github.mjs).
//   node --test void/tests/skills-discover-fetch.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { createFetcher, readLink } from '../extensions/skills/fetch.mjs'
import { MIT, skillMd, smallGithub } from './lib/small-github.mjs'

const repo = (files, more = {}) => ({ files: { LICENSE: MIT, 'README.md': 'x', ...files }, ...more })
const pdf = { 'skills/pdf/SKILL.md': skillMd('pdf'), 'skills/pdf/scripts/a b#1.py': 'print("ä")\n' }
const fails = (work, code) => assert.rejects(work, { code })

test('a skill of the list: every file by its checksum, and GitHub learns nothing but which file', async () => {
  const github = await smallGithub({ 'maker/tools': repo(pdf) })
  const entry = github.entry('maker/tools', 'skills/pdf')
  const { files } = await github.fetcher().listed(entry)
  assert.deepEqual(files.map(file => [file.path, file.content.toString()]), [['SKILL.md', pdf['skills/pdf/SKILL.md']], ['scripts/a b#1.py', 'print("ä")\n']])
  assert.deepEqual(github.asked.sort(), [`/maker/tools/${entry.commit}/skills/pdf/SKILL.md`, `/maker/tools/${entry.commit}/skills/pdf/scripts/a b#1.py`])
  // No cookie, no sign-in, no name of this app or its user.
  for (const headers of github.headers) assert.deepEqual(Object.keys(headers).filter(name => !['host', 'connection', 'accept', 'accept-language', 'accept-encoding', 'sec-fetch-mode', 'user-agent'].includes(name)), [])
  assert.deepEqual([...new Set(github.headers.map(headers => headers['user-agent']))], ['node'])
})

test('tiny and empty files come through, though they are larger packed than plain', async () => {
  const files = { 'skills/pdf/SKILL.md': skillMd('pdf'), 'skills/pdf/scripts/__init__.py': '', 'skills/pdf/scripts/one.py': '1' }
  const github = await smallGithub({ 'maker/tools': repo(files) })
  const listed = await github.fetcher().listed(github.entry('maker/tools', 'skills/pdf'))
  assert.deepEqual(listed.files.map(file => file.content.length), [skillMd('pdf').length, 0, 1])
  assert.equal((await github.fetcher().linked({ repo: 'maker/tools', rest: ['main', 'skills', 'pdf'] })).files.length, 3)
})

test('anything but the very file that was looked at is refused', async () => {
  const github = await smallGithub({ 'maker/tools': repo(pdf) })
  const entry = github.entry('maker/tools', 'skills/pdf')
  const answers = (code, work, patience) => {
    github.answer = (url, res) => url.endsWith('SKILL.md') && (work(res), true)
    return fails(github.fetcher(patience && { patience }).listed(entry), code)
  }
  const right = Buffer.from(pdf['skills/pdf/SKILL.md'])
  const other = Buffer.from(right)
  other[40] ^= 1
  await answers('sum-mismatch', res => res.end(other))
  await answers('sum-mismatch', res => res.end(right.subarray(1)))
  await answers('sum-mismatch', res => res.end())
  // More than was said: stopped by what it says about itself, by what really comes, and by what it unpacks to.
  await answers('too-big-to-load', res => res.end(Buffer.concat([right, right])))
  await answers('too-big-to-load', res => { res.on('error', () => {}); const pour = () => { while (!res.destroyed && res.write(Buffer.alloc(65536))); if (!res.destroyed) res.once('drain', pour) }; pour() })
  await answers('too-big-to-load', res => res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(zlib.gzipSync(Buffer.alloc(30_000_000))))
  // Never followed, wherever it leads: to another computer, into the own network, or to another repository.
  for (const Location of ['https://example.com/x', 'http://169.254.169.254/latest', `${github.base}/maker/tools/${entry.commit}/README.md`, 'file:///etc/passwd']) {
    const before = github.asked.length
    await answers('moved', res => res.writeHead(302, { Location }).end())
    assert.ok(!github.asked.slice(before).some(url => url.endsWith('README.md')))
  }
  await answers('not-on-github', res => res.writeHead(404).end())
  await answers('github-limit', res => res.writeHead(429).end())
  await answers('github-limit', res => res.writeHead(403, { 'X-RateLimit-Remaining': '0' }).end())
  await answers('github-failed', res => res.writeHead(403).end())
  await answers('github-failed', res => res.writeHead(500).end())
  await answers('github-failed', res => res.writeHead(206).end(right))
  // A line that is cut, an answer that never comes, one that never ends.
  await answers('offline', res => { res.writeHead(200, { 'Content-Length': right.length }).write(right.subarray(0, 9)); setTimeout(() => res.destroy(), 20) })
  const short = { one: 300, all: 2000 }
  await answers('offline', () => {}, short)
  await answers('offline', res => res.writeHead(200).write('-'), short)
})

test('GitHub stumbling over a file does not end the skill, and nothing else is asked again', async () => {
  const github = await smallGithub({ 'maker/tools': repo(pdf) })
  const entry = github.entry('maker/tools', 'skills/pdf')
  const right = pdf['skills/pdf/SKILL.md']
  const patience = { one: 20_000, all: 90_000, again: [1, 1] }
  /** The first answers for SKILL.md are these; how often it was asked for. */
  const asked = async (works, ...answers) => {
    let times = 0
    github.answer = (url, res) => url.endsWith('SKILL.md') && (times++, answers.length > 0 && (answers.shift()(res), true))
    const load = github.fetcher({ patience }).listed(entry)
    if (works === true) assert.equal((await load).files.find(file => file.path === 'SKILL.md').content.toString('utf8'), String(right))
    else await fails(load, works)
    return times
  }
  const failed = res => res.writeHead(503).end()
  const cut = res => { res.writeHead(200, { 'Content-Length': 9 }).write('-'); setTimeout(() => res.destroy(), 20) }
  assert.equal(await asked(true, failed), 2)
  assert.equal(await asked(true, cut, failed), 3)
  assert.equal(await asked('github-failed', failed, failed, failed), 3)
  // What comes the second time is held against the checksum like the first.
  assert.equal(await asked('sum-mismatch', failed, res => res.end('something else')), 2)
  assert.equal(await asked('sum-mismatch', res => res.end('something else')), 1)
  assert.equal(await asked('not-on-github', res => res.writeHead(404).end()), 1)
  assert.equal(await asked('github-limit', res => res.writeHead(429).end()), 1)
  assert.equal(await asked('moved', res => res.writeHead(302, { Location: 'https://example.com/' }).end()), 1)
})

test('no connection at all is told apart from everything else', async () => {
  const entry = { repo: 'a/b', commit: 'a'.repeat(40), path: 'x', files: [['SKILL.md', 1, 'b'.repeat(64)]] }
  await fails(createFetcher({ raw: 'http://127.0.0.1:9', api: 'http://127.0.0.1:9' }).listed(entry), 'offline')
  // Whatever comes in, no other address is ever asked.
  const asked = []
  const spy = createFetcher({ fetch: async address => (asked.push(new URL(address).host), new Response('{}', { status: 404 })) })
  for (const odd of [{ ...entry, repo: '../../evil.example' }, { ...entry, path: '../../../x' }, { ...entry, repo: '@evil.example/x' }]) await fails(spy.listed(odd), 'not-on-github')
  await fails(spy.linked({ repo: 'a/b', rest: ['..'] }), 'not-on-github')
  assert.deepEqual([...new Set(asked)].sort(), ['api.github.com', 'raw.githubusercontent.com'])
})

test('names that are not allowed: not a single file is loaded', async () => {
  const github = await smallGithub({})
  const { files, names } = await github.fetcher().listed({ repo: 'a/b', commit: 'a'.repeat(40), path: 'x', files: [['../../.bashrc', 1, 'b'.repeat(64)], ['a.exe', 1, 'b'.repeat(64)]] })
  assert.deepEqual([files, names.stops.map(({ code }) => code), github.asked], [null, ['bad-path'], []])
  for (const [bad, code] of [[{ 'skills/x/link': { mode: '120000', content: '/etc/passwd' } }, 'link'], [{ 'skills/x/other': { mode: '160000' } }, 'link'], [{ 'skills/x/../../out': 'x' }, 'bad-path'], [{ 'skills/x/CON': 'x' }, 'bad-path'], [{ 'skills/x/skill.md': 'x' }, 'bad-path'], [{ 'skills/x/big.md': { content: '', size: 11 * 1024 * 1024 } }, 'too-big'], [Object.fromEntries(Array.from({ length: 401 }, (_, n) => [`skills/x/${n}`, 'x'])), 'too-many-files']]) {
    github.repos['a/b'] = repo({ 'skills/x/SKILL.md': skillMd('x'), ...bad })
    github.asked.length = 0
    const found = await github.fetcher().linked(readLink('a/b'))
    assert.deepEqual([found.files, found.license, found.names.stops.map(stop => stop.code)], [null, null, [code]], code)
    assert.ok(github.asked.every(url => url.startsWith('/repos/')), code)
  }
})

test('what a link is taken for', () => {
  const is = (text, repo, rest = []) => assert.deepEqual(readLink(text), { repo, rest }, text)
  is('https://github.com/anthropics/skills', 'anthropics/skills')
  is('  https://github.com/anthropics/skills/ ', 'anthropics/skills')
  is('github.com/a/b.git', 'a/b')
  is('https://www.github.com/a/b?tab=readme#x', 'a/b')
  is('a/b', 'a/b')
  is('https://github.com/a/b/tree/main', 'a/b', ['main'])
  is('https://github.com/a/b/tree/main/skills/pdf', 'a/b', ['main', 'skills', 'pdf'])
  is('https://github.com/a/b/blob/main/skills/pdf/SKILL.md', 'a/b', ['main', 'skills', 'pdf', 'SKILL.md'])
  is('https://raw.githubusercontent.com/a/b/main/x/SKILL.md', 'a/b', ['main', 'x', 'SKILL.md'])
  for (const none of [
    'http://github.com/a/b',
    '', null, undefined, 7, 'pdf', 'https://gitlab.com/a/b', 'https://github.com.evil.example/a/b', 'https://evil.example/github.com/a/b', 'https://github.com@evil.example/a/b', 'https://gist.github.com/a/b', 'https://api.github.com/repos/a/b', 'file:///C:/a/b', 'javascript:alert(1)', 'C:\\a\\b', '..\\b', '../b', 'a/..', './b', '/a/b',
    'https://github.com/a', 'https://github.com/a/b/issues/1', 'https://github.com/a/b/releases', 'https://github.com/a/b/tree/main/%2e%2e%2f%2e%2e', 'https://github.com/a/b/tree/main/x%2fy', 'https://github.com/a/b/tree/main/a%5cb', 'https://github.com/a/b/tree/%00', 'https://github.com/a/b/tree/%ff', '-a/b', 'a b/c', 'a/b c', `a/${'b'.repeat(600)}`,
  ]) assert.equal(readLink(none), null, String(none))
  // The address itself takes ".." away; what is left never leads above the repository.
  is('https://github.com/a/b/tree/main/x/../../../../../c/d', 'c/d')
})

test('behind a link: the one skill there, or a choice', async () => {
  const github = await smallGithub({ 'maker/tools': repo({ ...pdf, 'skills/docx/SKILL.md': skillMd('docx'), 'skills/docx/LICENSE.txt': 'GNU GENERAL PUBLIC LICENSE' }, { branches: ['main', 'feature/new/look'] }) })
  const at = link => github.fetcher().linked(readLink(link))
  const commit = github.commitOf('maker/tools')
  assert.deepEqual(await at('maker/tools'), { choices: ['skills/docx', 'skills/pdf'], commit, date: Date.parse('2026-11-14T10:00:00Z'), ref: null })
  const one = await at('https://github.com/maker/tools/tree/main/skills/pdf')
  assert.deepEqual([one.repo, one.commit, one.ref, one.path, one.folder, one.license, one.date, one.files.map(file => file.path)], ['maker/tools', commit, 'main', 'skills/pdf', 'pdf', 'MIT', Date.parse('2026-11-14T10:00:00Z'), ['SKILL.md', 'scripts/a b#1.py']])
  const docx = await at('https://github.com/maker/tools/blob/main/skills/docx/SKILL.md')
  assert.deepEqual([docx.path, docx.license], ['skills/docx', 'GPL'])
  assert.deepEqual([(await at('https://github.com/maker/tools/tree/feature/new/look/skills/pdf')).path, (await at('https://github.com/maker/tools/tree/feature/new/look')).ref], ['skills/pdf', 'feature/new/look'])
  await fails(at('https://github.com/maker/tools/tree/nope/skills/pdf'), 'github-failed')
  await fails(at('https://github.com/maker/tools/tree/main/skills/nope'), 'no-skill-there')
  await fails(at('https://github.com/maker/tools/tree/main/skills/pd'), 'no-skill-there')
  await fails(at('nobody/nothing'), 'not-on-github')
  // A repository that is one skill, with another one inside: that one belongs to it, and the check says no to it.
  github.repos['one/skill'] = repo({ 'SKILL.md': skillMd('whole'), 'inner/SKILL.md': skillMd('inner') })
  const whole = await at('one/skill')
  assert.deepEqual([whole.path, whole.folder, whole.names.stops.map(({ code }) => code)], ['', null, ['nested-skill']])
  // Without a licence it says so, whatever README says.
  github.repos['no/licence'] = { files: { 'x/SKILL.md': skillMd('x') } }
  assert.equal((await at('no/licence')).license, null)
})

test('behind a link: a commit of somebody else\'s copy is not taken for the repository\'s own', async () => {
  const copy = 'f'.repeat(40)
  const github = await smallGithub({ 'maker/tools': repo(pdf, { branches: ['main', 'next'], tags: { v1: 'commit', v2: 'tag' }, copies: [copy] }) })
  const at = ref => github.fetcher().linked(readLink(`https://github.com/maker/tools/tree/${ref}/skills/pdf`))
  const own = github.commitOf('maker/tools')
  for (const ref of [copy, copy.slice(0, 7)]) {
    const before = github.asked.length
    await fails(at(ref), 'foreign-commit')
    assert.ok(github.asked.slice(before).every(url => url.startsWith('/repos/') && !url.includes('trees')), 'nothing of it is loaded')
  }
  for (const ref of [own, own.slice(0, 7), 'main', 'v1', 'v2', 'HEAD']) assert.equal((await at(ref)).commit, own, ref)
  // On a branch beside the main one: by the branch's or the tag's name yes, a bare commit of it no.
  github.repos['maker/tools'].aside = true
  for (const ref of ['next', 'v1', 'v2']) assert.equal((await at(ref)).commit, own, ref)
  await fails(at(own), 'foreign-commit')
  // A question GitHub does not answer is no yes.
  github.answer = (url, res) => /compare|git\/ref/.test(url) && (res.writeHead(403, { 'x-ratelimit-remaining': '0' }).end('{}'), true)
  await fails(at(own), 'github-limit')
  await fails(at('main'), 'github-limit')
})

test('behind a link: GitHub says one thing and sends another', async () => {
  const github = await smallGithub({ 'maker/tools': repo(pdf) })
  const link = readLink('maker/tools')
  const answers = (code, match, work) => {
    github.answer = (url, res) => match.test(url) && (work(res), true)
    return fails(github.fetcher().linked(link), code)
  }
  await answers('sum-mismatch', /SKILL\.md$/, res => res.end(skillMd('pdg')))
  await answers('github-failed', /commits/, res => res.end('<html>'))
  await answers('github-failed', /commits/, res => res.end('{"sha":"../../x"}'))
  await answers('github-failed', /commits/, res => res.end('null'))
  await answers('github-failed', /trees/, res => res.end('{"tree":{}}'))
  await answers('github-limit', /trees/, res => res.writeHead(403, { 'X-RateLimit-Remaining': '0' }).end('{}'))
  await answers('moved', /commits/, res => res.writeHead(301, { Location: '/repositories/1/commits/HEAD' }).end())
  await answers('no-skill-there', /trees/, res => res.end('{"tree":[{"path":7},null,{"path":"SKILL.md"}]}'))
  await answers('repo-too-big', /trees/, res => res.end('{"tree":[],"truncated":true}'))
})

test("Void Code's own list: only when there is a new one", async () => {
  const github = await smallGithub({})
  github.answer = (url, res, req) => (req.headers['if-none-match'] === '"abc"' ? res.writeHead(304).end() : res.writeHead(200, { ETag: '"abc"' }).end('{"at":1}'), true)
  const own = github.fetcher().own
  const first = await own('me/app/list/catalog.json', { limit: 100 })
  assert.deepEqual([first.status, first.etag, first.body.toString()], [200, '"abc"', '{"at":1}'])
  assert.deepEqual(await own('me/app/list/catalog.json', { limit: 100, etag: '"abc"' }), { status: 304, etag: null, body: null })
  await fails(own('me/app/list/catalog.json', { limit: 3 }), 'too-big-to-load')
  github.answer = (_, res) => (res.writeHead(200, { ETag: 'x\tsomething odd' }).end('{}'), true)
  assert.equal((await own('x', { limit: 100 })).etag, null)
})
