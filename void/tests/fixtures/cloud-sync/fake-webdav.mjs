// In-process WebDAV server for the tests of Cloud Sync, with the few pages of a Nextcloud that signing in needs. A real
// server on 127.0.0.1:<ephemeral port>, so the code under test runs its real requests; everything it holds is in memory.
//
// Servers differ, and so does this one (options):
//   ignoreIfNoneMatch   writes over a file although If-None-Match: * was sent (ownCloud Infinite Scale, nginx, Go)
//   ignoreRange         sends the whole file, with 200
//   keepPartial         keeps what has arrived of an upload that broke off (Go)
//   xml                 'sabre' (d:, paths) | 'apache' (D: and lp1:, a propstat with 404) | 'plain' (no prefix, whole
//                       addresses) | 'proxy' (paths that begin otherwise than the ones asked for)
//   prefix              path of the WebDAV folder, default "/remote.php/dav/files/ada/"
//   tls                 https with a certificate made for this run; `fake.ca` is what to trust
//   user, password      what Basic has to say
// And it misbehaves on purpose: `inject(match, how)`, once by default:
//   { status, headers, body }   that answer, without doing anything
//   { hang: true }              no answer
//   { cutAfter: n }             does what was asked and closes the connection after n bytes of the answer's body
//   { cutUpload: n }            closes it after n bytes of the upload
//   { lose: true }              does what was asked and closes it without an answer
//   { before: fn }              runs fn first
// `match` is a method or (request) => boolean; `times` how often. Every request is in `fake.calls`.
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'

/** A certificate for localhost and 127.0.0.1, signed by itself, built by hand because Node has no function for it. */
export function selfSigned() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const der = (tag, ...parts) => {
    const body = Buffer.concat(parts.map(part => Buffer.from(part)))
    const length = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 255]
    return Buffer.concat([Buffer.from([tag, ...length]), body])
  }
  const SEQ = 0x30, OID = 6
  const algorithm = der(SEQ, der(OID, Buffer.from('2a8648ce3d040302', 'hex')))
  const name = der(SEQ, der(0x31, der(SEQ, der(OID, [0x55, 4, 3]), der(12, 'localhost'))))
  const time = days => der(0x18, new Date(Date.now() + days * 86_400_000).toISOString().replace(/[-:T]|\.\d+/g, ''))
  const altNames = der(SEQ, der(OID, [0x55, 0x1d, 0x11]), der(4, der(SEQ, der(0x82, 'localhost'), der(0x87, [127, 0, 0, 1]))))
  const body = der(SEQ, der(0xa0, der(2, [2])), der(2, [1, ...crypto.randomBytes(8)]), algorithm, name, der(SEQ, time(-1), time(30)), name,
    publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, der(SEQ, altNames)))
  const certificate = der(SEQ, body, algorithm, der(3, [0], crypto.sign('sha256', body, privateKey)))
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END CERTIFICATE-----\n` }
}

const escaped = text => text.replace(/[&<>]/g, c => `&#${c.charCodeAt(0)};`)

export async function startFakeWebdav({ prefix = '/remote.php/dav/files/ada/', user = 'ada', password = 'app-password-1', xml = 'sabre', tls = false, ...how } = {}) {
  /** @type {Map<string, Buffer|null>} path below prefix → bytes, null: a folder */
  const tree = new Map([['', null]])
  const calls = [], injected = [], sockets = new Set()
  // The login in the browser: `grant` is what the user has agreed to, `polls` counts how often somebody asked.
  const login = { token: crypto.randomBytes(24).toString('hex'), grant: null, polls: 0, revoked: false, userId: 'ada', installed: true, maintenance: false }
  const parentOf = path => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''

  function multistatus(paths, request) {
    const own = new URL(request.url, fake.url)
    const from = { sabre: prefix, apache: prefix, plain: new URL(prefix, own).href, proxy: '/behind/the proxy/'.replaceAll(' ', '%20') }[xml]
    const href = path => escaped(from + path.split('/').map(encodeURIComponent).join('/') + (tree.get(path) === null && path !== '' ? '/' : ''))
    const entry = path => {
      const bytes = tree.get(path)
      if (xml === 'apache') {
        return `<D:response xmlns:lp1="DAV:">\n<D:href>${href(path)}</D:href>\n<D:propstat>\n<D:prop>\n<lp1:resourcetype>${bytes ? '' : '<D:collection/>'}</lp1:resourcetype>\n` +
          `${bytes ? `<lp1:getcontentlength>${bytes.length}</lp1:getcontentlength>\n` : ''}</D:prop>\n<D:status>HTTP/1.1 200 OK</D:status>\n</D:propstat>\n` +
          `${bytes ? '' : '<D:propstat><D:prop><D:getcontentlength>999</D:getcontentlength></D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>'}</D:response>\n`
      }
      const p = xml === 'plain' ? '' : 'd:'
      return `<${p}response><${p}href>${xml === 'plain' ? `<![CDATA[${href(path)}]]>` : href(path)}</${p}href><${p}propstat><${p}prop>` +
        `${bytes ? `<${p}resourcetype/><${p}getcontentlength>${bytes.length}</${p}getcontentlength>` : `<${p}resourcetype><${p}collection/></${p}resourcetype>`}` +
        `</${p}prop><${p}status>HTTP/1.1 200 OK</${p}status></${p}propstat></${p}response>`
    }
    const p = { sabre: 'd:', proxy: 'd:', apache: 'D:', plain: '' }[xml]
    return `<?xml version="1.0"?>\n<!-- a > b --><${p}multistatus xmlns${p && ':'}${p.slice(0, -1)}="DAV:">${paths.map(entry).join('')}</${p}multistatus>`
  }

  /** @returns {{ status: number, headers?: object, body?: string|Buffer }} */
  function answer(request, body, whole) {
    const { pathname } = new URL(request.url, fake.url)
    const isJson = data => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    if (pathname === '/status.php') return isJson({ installed: login.installed, maintenance: login.maintenance, version: '33.0.0.1', productname: 'Nextcloud' })
    if (pathname === '/index.php/login/v2' && request.method === 'POST') {
      login.agent = request.headers['user-agent']
      const at = login.calls ?? fake.url.slice(0, -1)
      return isJson({ poll: { token: login.token, endpoint: `${at}/login/v2/poll` }, login: `${at}/login/v2/flow/${'f'.repeat(32)}` })
    }
    if (pathname === '/login/v2/poll' && request.method === 'POST') {
      login.polls++
      if (new URLSearchParams(String(body)).get('token') !== login.token || !login.grant) return { status: 404, body: '[]' }
      const { grant } = login
      login.grant = null
      return isJson({ server: login.calls ?? fake.url.slice(0, -1), loginName: user, appPassword: password, ...grant })
    }

    const said = Buffer.from(/^Basic (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '', 'base64').toString('utf8')
    if (said !== `${user}:${password}` || login.revoked) return { status: 401, headers: { 'www-authenticate': 'Basic realm="fake"' }, body: 'no' }
    if (pathname === '/ocs/v2.php/cloud/user') return request.headers['ocs-apirequest'] ? isJson({ ocs: { meta: { statuscode: 200 }, data: { id: login.userId, 'display-name': 'Ada' } } }) : { status: 412 }
    if (pathname === '/ocs/v2.php/core/apppassword' && request.method === 'DELETE') {
      if (!request.headers['ocs-apirequest']) return { status: 412 }
      if (login.notApp) return { status: 403 }
      login.revoked = true
      return isJson({ ocs: { meta: { statuscode: 200 }, data: [] } })
    }

    if (!pathname.startsWith(prefix)) return { status: 404 }
    const path = decodeURIComponent(pathname.slice(prefix.length)).replace(/\/$/, '')
    const bytes = tree.get(path)
    switch (request.method) {
      case 'PROPFIND': {
        if (!tree.has(path)) return { status: 404, body: '<d:error xmlns:d="DAV:"/>' }
        const below = [...tree.keys()].filter(other => other !== path && parentOf(other) === path)
        return { status: 207, headers: { 'content-type': 'application/xml; charset=utf-8' }, body: multistatus([path, ...(request.headers.depth === '0' ? [] : below)], request) }
      }
      case 'MKCOL':
        if (tree.has(path)) return { status: 405 }
        if (tree.get(parentOf(path)) !== null) return { status: 409 }
        tree.set(path, null)
        return { status: 201 }
      case 'PUT':
        if (tree.get(parentOf(path)) !== null || bytes === null) return { status: 409 }
        if (!whole) {
          if (how.keepPartial) tree.set(path, body)
          return { status: 400 }
        }
        if (request.headers['if-none-match'] === '*' && bytes && !how.ignoreIfNoneMatch) return { status: 412 }
        tree.set(path, body)
        return { status: bytes ? 204 : 201 }
      case 'GET': {
        if (!bytes) return { status: bytes === null ? 405 : 404 }
        const range = !how.ignoreRange && /^bytes=0-(\d+)$/.exec(request.headers.range ?? '')
        if (!range) return { status: 200, body: bytes }
        if (bytes.length === 0) return { status: 416, body: '<html>nothing to give a part of</html>' }
        const part = bytes.subarray(0, Number(range[1]) + 1)
        return { status: 206, headers: { 'content-range': `bytes 0-${part.length - 1}/${bytes.length}` }, body: part }
      }
      case 'DELETE':
        if (!tree.has(path)) return { status: 404 }
        for (const other of [...tree.keys()]) if (other === path || other.startsWith(`${path}/`)) tree.delete(other)
        return { status: 204 }
      default:
        return { status: 405 }
    }
  }

  async function handle(request, response) {
    const call = { method: request.method, url: request.url, headers: request.headers, status: null }
    calls.push(call)
    const at = injected.findIndex(({ match }) => typeof match === 'string' ? match === request.method : match(request))
    const rule = at < 0 ? {} : injected[at].how
    if (at >= 0 && --injected[at].times === 0) injected.splice(at, 1)
    // A socket that is closed is no longer to be had from its request.
    const { socket } = request
    if (rule.hang) return request.resume()
    await rule.before?.()
    const chunks = []
    let size = 0, whole = true
    try {
      for await (const chunk of request) {
        chunks.push(chunk)
        size += chunk.length
        if (rule.cutUpload !== undefined && size >= rule.cutUpload) {
          whole = false
          break
        }
      }
    } catch {
      whole = false
    }
    const body = Buffer.concat(chunks).subarray(0, rule.cutUpload)
    const { status, headers = {}, body: said = '' } = rule.status ? rule : answer(request, body, whole)
    call.status = status
    if (!whole || rule.lose) return socket.destroy()
    response.writeHead(status, { 'content-length': Buffer.byteLength(said), ...headers })
    if (rule.cutAfter === undefined) return response.end(said)
    response.write(Buffer.from(said).subarray(0, rule.cutAfter), () => socket.destroy())
  }

  const listener = (request, response) => handle(request, response).catch(error => {
    fake.failure = error
    request.socket?.destroy()
  })
  const own = tls ? selfSigned() : null
  const server = own ? https.createServer(own, listener) : http.createServer(listener)
  server.on('connection', socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const fake = {
    url: `${tls ? 'https' : 'http'}://127.0.0.1:${server.address().port}/`,
    ca: own?.cert,
    prefix, user, password, tree, calls, login,
    failure: undefined,
    get address() { return new URL(prefix, fake.url).href },
    inject(match, rule, times = 1) { injected.push({ match, how: rule, times }) },
    /** Methods of the requests so far, for example ['MKCOL', 'PUT']. */
    methods: () => calls.map(call => call.method),
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise(resolve => server.close(resolve))
      if (fake.failure) throw fake.failure
    },
  }
  return fake
}
