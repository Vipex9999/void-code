// Skills & Plugins: the only way anything comes in from the net. It asks two addresses of GitHub and no other, follows
// no redirect away from them, says nothing about the user or their skills, and stops at a size and a time. What comes
// back is bytes with a checksum that has to match; nothing is written here and nothing is run.
import crypto from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { LIMITS, checkNames, isLicenceFile, isPlainPath, licenceOf } from './check.mjs'
import { SkillsError } from './state.mjs'

const RAW = 'https://raw.githubusercontent.com'
const API = 'https://api.github.com'
const AT_ONCE = 8
const JSON_LIMIT = 24 * 1024 * 1024
/** For one answer, and for a whole skill; `again`: the pauses before asking once more when GitHub only stumbled. */
const PATIENCE = { one: 20_000, all: 90_000, again: [400, 1500] }
/** An error of GitHub's own or a line cut off: one of a hundred files must not end the other ninety-nine. */
const stumbled = error => (error.code === 'github-failed' && /\b5\d\d$/.test(error.message)) || (error.code === 'offline' && /(?:ECONNRESET|UND_ERR_SOCKET)$/.test(error.message))

export const isCommit = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
const OWNER = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})'
const REPO = '[A-Za-z0-9_.-]{1,100}'
export const isRepo = value => typeof value === 'string' && new RegExp(`^${OWNER}/${REPO}$`).test(value) && !/\/\.{1,2}$/.test(value)
const encodePath = file => file.split('/').map(encodeURIComponent).join('/')
const sha256 = content => crypto.createHash('sha256').update(content).digest('hex')
/** The name Git itself gives a file's content. */
const gitName = content => crypto.createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')

/**
 * What a pasted link names: { repo, ref, path }, null when it is no link to GitHub. `rest` is what follows /tree/ or
 * /blob/: a branch may hold a slash itself, so where it ends is only known once GitHub was asked.
 */
export function readLink(text) {
  const link = String(text ?? '').trim()
  if (link.length > 500) return null
  const short = new RegExp(`^(${OWNER})/(${REPO})$`).exec(link)
  if (short) return repoOf(short[1], short[2], [])
  let url
  try {
    url = new URL(/^(?:www\.)?github\.com\//i.test(link) ? `https://${link}` : link)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  let parts
  try {
    parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return null
  }
  if (parts.some(part => part.includes('/'))) return null
  const [owner, repo, kind, ...rest] = parts
  const host = url.hostname.toLowerCase()
  if (host === 'raw.githubusercontent.com') return repoOf(owner, repo, [kind, ...rest].filter(Boolean))
  if (host !== 'github.com' && host !== 'www.github.com') return null
  if (kind === undefined) return repoOf(owner, repo, [])
  return kind === 'tree' || kind === 'blob' ? repoOf(owner, repo, rest) : null
}
function repoOf(owner, name, rest) {
  const repo = `${owner}/${String(name ?? '').replace(/\.git$/, '')}`
  // The rest goes into an address and is compared with GitHub's own list of files, never used as a place on the disk.
  if (!isRepo(repo) || (rest.length > 0 && !isPlainPath(rest.join('/')))) return null
  return { repo, rest }
}

/** `raw`, `api`, `patience` and `fetch` only ever differ in tests. */
export function createFetcher({ raw = RAW, api = API, patience = PATIENCE, fetch = globalThis.fetch } = {}) {
  const origins = new Set([raw, api].map(address => new URL(address).origin))

  async function get(address, options = {}) {
    for (const wait of patience.again ?? []) {
      try {
        return await once(address, options)
      } catch (error) {
        if (!stumbled(error) || options.signal?.aborted) throw error
        await pause(wait, undefined, { signal: options.signal }).catch(() => { throw error })
      }
    }
    return once(address, options)
  }

  /** One answer: { status, headers, body }. `limit`: more bytes than that, unpacked, and it stops. */
  async function once(address, { limit, headers = {}, signal } = {}) {
    if (!origins.has(new URL(address).origin)) throw new SkillsError('failed', 'an address that is not GitHub')
    const time = AbortSignal.timeout(patience.one)
    let response
    try {
      // "manual": a redirect is answered with an error below instead of being followed.
      response = await fetch(address, { redirect: 'manual', credentials: 'omit', headers, signal: signal ? AbortSignal.any([time, signal]) : time })
      if (response.status === 304) return { status: 304, headers: response.headers, body: null }
      if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) throw new SkillsError('moved')
      if (response.status === 404 || response.status === 451) throw new SkillsError('not-on-github')
      if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) throw new SkillsError('github-limit')
      if (response.status !== 200) throw new SkillsError('github-failed', String(response.status))
      // Of a packed answer that is the packed size, which for a tiny file is more than what is in it.
      if (!response.headers.get('content-encoding') && Number(response.headers.get('content-length') ?? 0) > limit) throw new SkillsError('too-big-to-load')
      const parts = []
      let size = 0
      for await (const part of response.body) {
        size += part.length
        if (size > limit) throw new SkillsError('too-big-to-load')
        parts.push(part)
      }
      return { status: 200, headers: response.headers, body: Buffer.concat(parts) }
    } catch (error) {
      await response?.body?.cancel?.().catch(() => {})
      if (error instanceof SkillsError) throw error
      // Everything the network itself says no to: no connection, no name, a time that ran out, a cut line.
      throw new SkillsError('offline', error?.cause?.code ?? error?.name)
    }
  }

  async function getJson(route, signal) {
    const { body } = await get(`${api}${route}`, { limit: JSON_LIMIT, headers: { Accept: 'application/vnd.github+json' }, signal })
    try {
      return JSON.parse(body.toString('utf8'))
    } catch {
      throw new SkillsError('github-failed', 'no JSON')
    }
  }

  /** The files of a skill, a few at a time. `matches(file, content)`: whether it is the very file that was named. */
  async function load({ repo, commit, path: folder }, files, matches) {
    const names = checkNames(files)
    // Not loaded at all: the names alone already say no, and the window can say why.
    if (names.stops.length > 0) return { files: null, names }
    const stop = new AbortController()
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(patience.all)])
    const loaded = new Array(files.length)
    let next = 0
    const worker = async () => {
      while (next < files.length) {
        const at = next++
        const file = files[at]
        const { body } = await get(`${raw}/${repo}/${commit}/${encodePath(folder ? `${folder}/${file.path}` : file.path)}`, { limit: Math.min(file.size, LIMITS.total), signal })
        if (body.length !== file.size || !matches(file, body)) throw new SkillsError('sum-mismatch', file.path)
        loaded[at] = { path: file.path, content: body, mode: file.mode }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, files.length) }, worker))
    } catch (error) {
      stop.abort()
      throw error
    }
    return { files: loaded, names }
  }

  /** A skill of the list: `entry.files` is [[path, size, sha256]]. */
  const listed = entry => load(entry, entry.files.map(([path, size, sum]) => ({ path, size, sum, mode: '100644' })), (file, content) => sha256(content) === file.sum)

  /**
   * Whether a commit is the repository's own. GitHub shows and serves the commits of every copy of a repository ("fork")
   * under the original's name as well, so a link with a commit in it proves nothing: anybody can make one that reads
   * "anthropics/skills". Its own are those on the main branch, and what a branch or a tag of its names right now.
   */
  async function isOwn(repo, ref, commit, signal) {
    const answer = async route => {
      try {
        return await getJson(`/repos/${repo}/${route}`, signal)
      } catch (error) {
        // No such branch or tag, or nothing in common with the main branch.
        if (error.code === 'not-on-github' || (error.code === 'github-failed' && /4(?:09|22)$/.test(error.message))) return null
        throw error
      }
    }
    const inMain = async () => ['behind', 'identical'].includes((await answer(`compare/HEAD...${commit}?per_page=1`))?.status)
    const named = async () => {
      if ((await answer(`git/ref/heads/${encodePath(ref)}`))?.object?.sha === commit) return true
      const tag = (await answer(`git/ref/tags/${encodePath(ref)}`))?.object
      if (tag?.type !== 'tag') return tag?.sha === commit
      return isCommit(tag.sha) && (await answer(`git/tags/${tag.sha}`))?.object?.sha === commit
    }
    // The likelier one first: each question counts against the few GitHub answers in an hour.
    const ways = /^[0-9a-f]{4,40}$/i.test(ref) ? [inMain, named] : [named, inMain]
    return (await ways[0]()) || ways[1]()
  }

  /** Which commit a link means, and what of it is still part of the path. */
  async function commitOf({ repo, rest }, signal) {
    const read = async ref => {
      const answer = await getJson(`/repos/${repo}/commits/${encodeURIComponent(ref)}`, signal)
      if (!isCommit(answer?.sha)) throw new SkillsError('github-failed', 'no commit')
      const at = Date.parse(answer.commit?.committer?.date ?? '')
      return { commit: answer.sha, date: Number.isFinite(at) ? at : null }
    }
    if (rest.length === 0) return { ...(await read('HEAD')), ref: null, path: '' }
    // A branch can have a slash in it, so the first part alone may not be it; asked at most three times.
    for (let parts = 1; ; parts++) {
      try {
        const ref = rest.slice(0, parts).join('/')
        const found = await read(ref)
        if (ref !== 'HEAD' && !(await isOwn(repo, ref, found.commit, signal))) throw new SkillsError('foreign-commit')
        return { ...found, ref, path: rest.slice(parts).join('/') }
      } catch (error) {
        const unknown = error.code === 'not-on-github' || (error.code === 'github-failed' && error.message.endsWith('422'))
        if (!unknown || parts >= Math.min(3, rest.length)) throw error
      }
    }
  }

  /**
   * What lies behind a link: { choices: [path, …] } when it names several skills, otherwise the one skill,
   * { repo, commit, date, ref, path, folder, license, files }, with files null when their names already say no.
   * `link.at`: { commit, date, ref, path } instead of `rest`, for one of the choices, at the commit they were read from.
   */
  async function linked(link) {
    const signal = AbortSignal.timeout(patience.all)
    const { commit, date, ref, path: wanted } = link.at ?? (await commitOf(link, signal))
    const tree = await getJson(`/repos/${link.repo}/git/trees/${commit}?recursive=1`, signal)
    if (!Array.isArray(tree?.tree)) throw new SkillsError('github-failed', 'no tree')
    if (tree.truncated === true) throw new SkillsError('repo-too-big')
    const entries = tree.tree.filter(entry => typeof entry?.path === 'string' && typeof entry.sha === 'string' && entry.type !== 'tree').map(entry => ({ path: entry.path, size: Number.isSafeInteger(entry.size) ? entry.size : 0, mode: String(entry.mode), sha: entry.sha }))
    const base = wanted.replace(/(?:^|\/)SKILL\.md$/, '')
    const below = path => base === '' || path === base || path.startsWith(`${base}/`)
    const isSkill = path => path === 'SKILL.md' || path.endsWith('/SKILL.md')
    const homes = entries.filter(({ path }) => isSkill(path) && below(path)).map(({ path }) => path.replace(/\/?SKILL\.md$/, ''))
    // One inside another belongs to the outer one.
    const outer = homes.sort((a, b) => a.length - b.length).reduce((kept, home) => (kept.some(other => other === '' || home.startsWith(`${other}/`)) ? kept : [...kept, home]), [])
    if (outer.length === 0) throw new SkillsError('no-skill-there')
    if (outer.length > 1) return { choices: outer.sort().slice(0, 500), commit, date, ref }
    const [path] = outer
    const from = path === '' ? '' : `${path}/`
    const files = entries.filter(entry => entry.path.startsWith(from)).map(entry => ({ ...entry, path: entry.path.slice(from.length) }))
    const found = await load({ repo: link.repo, commit, path }, files, (file, content) => gitName(content) === file.sha)
    return { repo: link.repo, commit, date, ref, path, folder: path === '' ? null : path.split('/').at(-1), license: found.files ? await licence(link.repo, commit, found.files, entries) : null, ...found }
  }

  /** The licence beside the skill, or else the one of the whole repository. */
  async function licence(repo, commit, files, entries) {
    const own = files.find(({ path }) => isLicenceFile(path))
    if (own) return licenceOf(own.content.toString('utf8'))
    const common = entries.find(({ path, size, mode }) => isLicenceFile(path) && size < 200_000 && mode === '100644')
    if (!common) return null
    try {
      const { body } = await get(`${raw}/${repo}/${commit}/${encodePath(common.path)}`, { limit: common.size })
      return gitName(body) === common.sha ? licenceOf(body.toString('utf8')) : null
    } catch {
      return null
    }
  }

  /** A file of Void Code's own list: { status, etag, body }, 304 when it is still the one with that `etag`. Nobody waits for it, so it is asked for once. */
  async function own(address, { limit, etag = null }) {
    const { status, headers, body } = await once(`${raw}/${address}`, { limit, headers: etag ? { 'If-None-Match': etag } : {} })
    const mark = headers.get('etag')
    return { status, etag: mark && /^(?:W\/)?"[\x21\x23-\x7e]{1,200}"$/.test(mark) ? mark : null, body }
  }

  return { listed, linked, own }
}
