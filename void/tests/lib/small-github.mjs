// For the tests of "Discover skills": a GitHub on this computer with made-up repositories, as far as Void Code asks it,
// and everything it can do wrong. Import ./isolate.mjs before this.
import crypto from 'node:crypto'
import http from 'node:http'
import zlib from 'node:zlib'
import { after } from 'node:test'
import { createFetcher } from '../../extensions/skills/fetch.mjs'

const sha256 = content => crypto.createHash('sha256').update(content).digest('hex')
const gitName = content => crypto.createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')
export const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\n'
export const skillMd = (name, more = '', text = '# Hello\n') => `---\nname: ${name}\ndescription: Does things with ${name}.\n${more}---\n\n${text}`

/**
 * `repos`: { "owner/name": { files: { path: text | Buffer | { mode, content, size } }, branches?, tags?, copies?, date?, commit? } }.
 * `tags`: name -> "commit" or "tag", as Git knows two kinds; `copies`: commits only a fork has, served under this name too.
 * `answer(url, res, req)` may answer a request itself and says so with true.
 */
export async function smallGithub(repos = {}) {
  const github = { repos, asked: [], headers: [], answer: null }
  const contentOf = file => Buffer.from(typeof file === 'object' && !Buffer.isBuffer(file) ? (file.content ?? '') : file)
  const commitOf = repo => github.repos[repo]?.commit ?? crypto.createHash('sha1').update(repo).digest('hex')
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url)
    github.asked.push(url)
    github.headers.push(req.headers)
    if (github.answer?.(url, res, req)) return
    const send = (status, body, headers = {}) => res.writeHead(status, headers).end(body)
    const json = value => send(200, JSON.stringify(value), { 'Content-Type': 'application/json' })
    const api = /^\/repos\/([^/]+\/[^/]+)\/(commits|compare|git\/trees|git\/tags|git\/ref)\/([^?]+)/.exec(url)
    if (api) {
      const repo = github.repos[api[1]]
      const own = commitOf(api[1])
      if (!repo) return send(404, '{}')
      const branches = repo.branches ?? ['main']
      if (api[2] === 'compare') {
        const [, sha] = /^HEAD\.\.\.(.+)$/.exec(api[3])
        return repo.copies?.includes(sha) || sha !== own || repo.aside ? json({ status: 'diverged' }) : json({ status: 'identical' })
      }
      if (api[2] === 'git/ref') {
        const [, kind, name] = /^(heads|tags)\/(.+)$/.exec(api[3])
        if (kind === 'heads') return branches.includes(name) ? json({ object: { type: 'commit', sha: own } }) : send(404, '{}')
        const type = repo.tags?.[name]
        return type ? json({ object: { type, sha: type === 'tag' ? 'e'.repeat(40) : own } }) : send(404, '{}')
      }
      if (api[2] === 'git/tags') return json({ object: { type: 'commit', sha: own } })
      const commit = repo.copies?.find(copy => api[3] === copy || (api[3].length >= 7 && copy.startsWith(api[3]))) ?? own
      if (api[2] === 'commits') return ['HEAD', commit, commit.slice(0, 7), ...branches, ...Object.keys(repo.tags ?? {})].includes(api[3]) ? json({ sha: commit, commit: { committer: { date: repo.date ?? '2026-11-14T10:00:00Z' } } }) : send(422, '{}')
      if (api[3] !== commit) return send(404, '{}')
      return json({ sha: commit, truncated: repo.truncated === true, tree: Object.entries(repo.files).map(([path, file]) => ({ path, mode: file.mode ?? '100644', type: file.mode === '160000' ? 'commit' : 'blob', sha: gitName(contentOf(file)), size: file.size ?? contentOf(file).length })) })
    }
    const raw = /^\/([^/]+\/[^/]+)\/([0-9a-f]{40})\/(.+)$/.exec(url)
    const file = raw && (commitOf(raw[1]) === raw[2] || github.repos[raw[1]]?.copies?.includes(raw[2])) ? github.repos[raw[1]]?.files[raw[3]] : undefined
    if (file === undefined) return send(404, 'gone')
    // Packed, as GitHub does it, also where that makes a small file larger.
    const packed = zlib.gzipSync(contentOf(file))
    return send(200, packed, { 'Content-Encoding': 'gzip', 'Content-Length': packed.length })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  if (!process.env.VOID_TEST_CUT) after(() => (server.closeAllConnections(), server.close()))
  const base = `http://127.0.0.1:${server.address().port}`
  return Object.assign(github, {
    base,
    commitOf,
    fetcher: more => createFetcher({ raw: base, api: base, ...more }),
    /** The entry of our own list for a skill in there. */
    entry(repo, path, more = {}) {
      const files = Object.entries(github.repos[repo].files).filter(([file]) => file.startsWith(`${path}/`)).map(([file, content]) => [file.slice(path.length + 1), contentOf(content).length, sha256(contentOf(content))])
      return { id: `${repo}/${path}`, repo, path, commit: commitOf(repo), date: Date.parse('2026-11-14'), license: 'MIT', files, ...more }
    },
  })
}
