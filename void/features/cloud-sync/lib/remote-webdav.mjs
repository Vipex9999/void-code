// Cloud Sync: a folder on a WebDAV server (Nextcloud, ownCloud, NAS, hosters). The interface and its errors are
// described in remote.mjs.
//
// Servers differ more than the standard says. What this relies on, and what not:
//   - If-None-Match: * on PUT is answered with 412 by Nextcloud, ownCloud 10 and Apache; ownCloud Infinite Scale, nginx
//     and everything made with Go's webdav package (rclone, for one) pass over it and write. So create() looks first,
//     and placeVault() looks again afterwards.
//   - An upload that breaks off is thrown away by some and kept by others: isWhole() before one is skipped.
//   - PROPFIND only with Depth 0 and 1. Paths in its answer may be whole addresses or, behind a proxy, begin otherwise.
//   - Range may be ignored; then we stop reading.
import { fail } from './crypto.mjs'
import { checkedFolder, checkedPath, isOurFolder, mostBytes, ROOT_FOLDER } from './remote.mjs'
import { checkedAddress, createHttp } from './http.mjs'

const PROPFIND = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>'
/** Room for some 100,000 files in one folder. */
const MOST_XML = 64 * 1024 * 1024

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const plainText = text => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w{1,8}));/gi, (all, hex, decimal, name) => {
  const code = hex ? parseInt(hex, 16) : Number(decimal)
  return name ? ENTITIES[name] ?? all : code <= 0x10ffff ? String.fromCodePoint(code) : all
})

/**
 * The entries of a PROPFIND answer. Prefixes mean nothing (d:, D:, lp1: or none), only the names behind them; nothing
 * outside the text is ever loaded or expanded. Null when it is no such answer, or not all of it: a list that is cut off
 * must not look like a cloud with fewer files.
 * @param {string} xml @returns {{ href: string, folder: boolean, size: number|null }[]|null}
 */
export function readMultistatus(xml) {
  const entries = [], open = []
  let entry, props, text = ''
  for (let at = 0; ;) {
    const start = xml.indexOf('<', at)
    if (start < 0) return null
    text += plainText(xml.slice(at, start))
    const [until, skip] = xml.startsWith('<![CDATA[', start) ? [']]>', 9] : xml.startsWith('<!--', start) ? ['-->', 4] : ['>', 1]
    const end = xml.indexOf(until, start + skip)
    if (end < 0) return null
    at = end + until.length
    if (skip === 9) text += xml.slice(start + skip, end)
    if (skip > 1 || xml[start + 1] === '?' || xml[start + 1] === '!') continue
    const closing = xml[start + 1] === '/'
    const name = /^(?:[^\s:/>]*:)?([^\s/>]*)/.exec(xml.slice(start + (closing ? 2 : 1), Math.min(end, start + 200)))[1].toLowerCase()
    const parent = open.at(closing ? -2 : -1)
    if (!closing) {
      if (open.length === 0 && name !== 'multistatus') return null
      open.push(name)
      text = ''
      if (name === 'response') entry = { href: '', folder: false, size: null }
      if (name === 'propstat') props = { ok: true }
      if (name === 'collection' && parent === 'resourcetype' && props) props.folder = true
      if (xml[end - 1] === '/') open.pop()
      continue
    }
    if (open.pop() !== name) return null
    if (name === 'href' && parent === 'response') entry.href = text.trim()
    if (name === 'getcontentlength' && props && /^\s*\d+\s*$/.test(text)) props.size = Number(text)
    if (name === 'status' && parent === 'propstat') props.ok = /\s200(\s|$)/.test(text)
    if (name === 'propstat' && entry && props) {
      const { ok, ...found } = props
      if (ok) Object.assign(entry, found)
      props = undefined
    }
    if (name === 'response' && entry) entries.push(entry)
    if (name === 'multistatus') return entries
    text = ''
  }
}

/** Names and kinds of what lies directly in the folder that was asked for; `asked` is its path as we sent it. */
function childrenOf(entries, asked) {
  const pathOf = href => {
    try {
      // Not decoded before it is cut: a name may hold an encoded "/".
      return new URL(href, asked).pathname.replace(/\/+$/, '').split('/').map(decodeURIComponent)
    } catch {
      return null
    }
  }
  const listed = entries.map(entry => ({ ...entry, parts: pathOf(entry.href) })).filter(entry => entry.parts)
  const same = (a, b) => a.length === b.length && a.every((part, i) => part === b[i])
  const own = pathOf(asked.href)
  const isIn = ({ parts }, folder) => same(parts.slice(0, -1), folder)
  let self = own
  if (!listed.some(entry => same(entry.parts, own) || isIn(entry, own))) {
    // Behind a proxy the server may know the folder by another path. It is still a folder of that name, the one all
    // others lie in; without it nobody can tell what is listed here, and that must not look like nothing.
    const top = listed.sort((a, b) => a.parts.length - b.parts.length)[0]
    if (!top?.folder || top.parts.at(-1).toLowerCase() !== own.at(-1).toLowerCase()) fail('unexpected', 'the server lists another folder than we asked for')
    self = top.parts
  }
  return listed.filter(entry => isIn(entry, self))
    .map(({ parts, folder, size }) => ({ name: parts.at(-1), folder, size }))
    .filter(({ name }) => name !== '' && name !== '.' && name !== '..' && !/[/\\\0]/.test(name))
}

/** The address of a user's files on a Nextcloud. @param {URL} address @param {string} userId */
export const nextcloudFiles = (address, userId) => new URL(`remote.php/dav/files/${encodeURIComponent(userId)}/`, address).href

/**
 * @param {object} options
 * @param {string} options.address    the WebDAV folder; "Void Code" is made inside it
 * @param {string} options.name
 * @param {string} options.password
 * @param {boolean} [options.localHttp]  the user has agreed to http in the own network
 * @param {AbortSignal} [options.signal]
 * and what createHttp() takes
 * @returns {import('./remote.mjs')}
 */
export function createWebdavRemote({ address, name, password, localHttp, ...options }) {
  const base = checkedAddress(address, { localHttp })
  const own = `/${encodeURIComponent(ROOT_FOLDER)}/`
  if (base.pathname.endsWith(own)) base.pathname = base.pathname.slice(0, 1 - own.length)
  const http = createHttp({ ...options, base, login: { name, password } })
  const root = new URL(own.slice(1), base)
  const folderUrl = folder => folder === '' ? root : new URL(`${folder}/`, root)

  const propfind = (url, depth) => http.send('PROPFIND', url, {
    headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' }, body: PROPFIND, most: MOST_XML, expect: [200, 207, 404, 405, 501],
  })
  const noWebdav = () => fail('no_cloud', 'what answers there is no WebDAV folder')

  /** A folder that is missing is an empty one, but only as long as the cloud itself is there. */
  async function isThere() {
    const { status } = await propfind(base, 0)
    if (status !== 207) noWebdav()
  }

  /** @type {Map<string, Promise<void>>} folders that exist */
  const known = new Map()
  const exists = folder => known.set(folder, Promise.resolve())
  function ensure(folder) {
    if (!known.has(folder)) {
      const made = make(folder)
      known.set(folder, made)
      made.catch(() => known.get(folder) === made && known.delete(folder))
    }
    return known.get(folder)
  }
  async function make(folder) {
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : folder === '' ? null : ''
    for (let attempt = 0; ; attempt++) {
      // 405: it is there already.
      const { status } = await http.send('MKCOL', folderUrl(folder), { expect: [200, 201, 405, 404, 409] })
      if (status !== 404 && status !== 409) return
      if (parent === null) noWebdav()
      if (attempt > 0) fail('unexpected', `the server answered ${status} to MKCOL`)
      known.delete(parent)
      await ensure(parent)
    }
  }

  async function put(path, bytes, headers) {
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
    for (let attempt = 0; ; attempt++) {
      await ensure(folder)
      const { status } = await http.send('PUT', new URL(path, root), { headers: { 'Content-Type': 'application/octet-stream', ...headers }, body: bytes, expect: [200, 201, 204, 404, 409, ...(headers ? [412] : [])] })
      if (status !== 404 && status !== 409) return status
      if (attempt > 0) fail('unexpected', `the server answered ${status} to PUT`)
      // Someone removed the folder in the meantime.
      known.delete(folder)
    }
  }

  async function filesIn(folder, depth) {
    const url = folderUrl(folder)
    const { status, body } = await propfind(url, 1)
    if (status === 404) {
      known.delete(folder)
      if (depth === 1) await isThere()
      return []
    }
    const entries = status === 207 ? readMultistatus(body.toString('utf8')) : null
    if (!entries?.length) return noWebdav()
    exists(folder)
    const files = await Promise.all(childrenOf(entries, url).map(async child => {
      const inside = folder === '' ? child.name : `${folder}/${child.name}`
      if (!child.folder) return [{ path: inside, size: child.size }]
      return depth < 3 && isOurFolder(child.name) ? filesIn(inside, depth + 1) : []
    }))
    return files.flat()
  }

  async function read(path, { length } = {}) {
    const { status, headers, body } = await http.send('GET', new URL(checkedPath(path), root), {
      headers: length === undefined ? {} : { Range: `bytes=0-${length - 1}` }, length, most: mostBytes(path), expect: [200, 206, 404, 416],
    })
    if (status === 404) return null
    // Nothing to give a range of: the file is empty.
    if (status === 416) return Buffer.alloc(0)
    if (status === 206 && !(length !== undefined && /^bytes 0-/.test(headers['content-range'] ?? ''))) fail('unexpected', 'the server sent another part than we asked for')
    return body
  }

  return {
    list: async (folder = '') => filesIn(checkedFolder(folder), 1),
    read,
    write: async (path, bytes) => { await put(checkedPath(path), bytes) },
    async create(path, bytes) {
      const there = await read(path)
      if (there) return there.equals(bytes)
      if (await put(path, bytes, { 'If-None-Match': '*' }) !== 412) return true
      // Someone was faster, or it was us and the answer got lost.
      return (await read(path))?.equals(bytes) ?? false
    },
    remove: async path => { await http.send('DELETE', new URL(checkedPath(path), root), { expect: [200, 202, 204, 404] }) },
    close: () => http.close(),
  }
}
