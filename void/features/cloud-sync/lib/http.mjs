// Cloud Sync: requests to the user's own cloud server, for WebDAV and the login of Nextcloud.
//
// Node's own http and https instead of fetch: they never follow a redirect by themselves, they notice when nothing moves
// in either direction, and they let us look at the address a name stands for before anything is sent.
//
// The password stays in here. It goes to the one server it is for, only over https (or, after asking, inside the user's
// own network), and never into an error: messages are made from codes, not from what Node or the server says.
import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { CloudSyncError, fail } from './crypto.mjs'
import { cloudError, pausing } from './remote.mjs'

const PRIVATE = new net.BlockList()
for (const [address, prefix] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10] /* Tailscale */]) PRIVATE.addSubnet(address, prefix)
for (const [address, prefix] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]]) PRIVATE.addSubnet(address, prefix, 'ipv6')
const isPrivate = address => {
  // "fe80::1%12" says which network card too.
  const [ip] = address.split('%')
  return net.isIP(ip) !== 0 && PRIVATE.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4')
}
const LOCAL_NAME = /^[^.]+$|(?:^|\.)(local|lan|home|internal|localdomain|home\.arpa|fritz\.box)$/i

const MOVED = new Set([301, 302, 303, 307, 308])
/** 425: ownCloud Infinite Scale is still busy with a file that was just uploaded. */
const PASSES = new Set([423, 425, 429, 500, 502, 503, 504])
const AT_ONCE = 4
/** The longest pause taken in here; a longer one is for the caller. */
const PATIENCE_MS = 10_000

/**
 * What the user typed as a URL that ends with "/". https is added when it is missing; http only in the own network.
 * @param {string} text @param {{ localHttp?: boolean }} [opts]  localHttp: the user has said yes to http
 */
export function checkedAddress(text, { localHttp = false } = {}) {
  const typed = String(text ?? '').trim()
  let url
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`)
  } catch {
    fail('invalid', 'that is not an address')
  }
  if (url.username || url.password) fail('invalid', 'the address must not contain a name or password')
  if (url.protocol !== 'https:') {
    if (url.protocol !== 'http:') fail('invalid', 'the address has to begin with https://')
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) ? !isPrivate(host) : !LOCAL_NAME.test(host)) fail('insecure', 'http:// would send the password readable through the internet')
    if (!localHttp) fail('insecure_local', 'http:// sends the password readable through the own network')
  }
  url.search = url.hash = ''
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

/** A name in the own network may stand for a server elsewhere, for example once the laptop is somewhere else. */
const privateLookup = (host, options, done) => dns.lookup(host, options, (error, found, family) => {
  if (!error && ![found].flat().every(entry => isPrivate(entry.address ?? entry))) error = Object.assign(new Error('not in the own network'), { code: 'VOID_NOT_LOCAL' })
  if (error) done(error)
  else done(null, found, family)
})

function broken(error) {
  if (error instanceof CloudSyncError) return error
  const code = String(error?.code ?? 'no code')
  if (code === 'VOID_NOT_LOCAL') return cloudError('insecure', 'the server is not in the own network, and http:// would send the password readable')
  if (/CERT|^UNABLE_TO_/.test(code)) return cloudError('certificate', `this PC does not trust the certificate of the server (${code})`)
  return cloudError('offline', `the server cannot be reached (${code})`)
}

/** Seconds or a date. */
function pauseOf(header) {
  const ms = /^\d+$/.test(header ?? '') ? Number(header) * 1000 : Date.parse(header ?? '') - Date.now()
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), 24 * 60 * 60_000) : undefined
}

function refused(status, headers, what) {
  const said = `the server answered ${status} to ${what}`
  if (status === 401) return cloudError('denied', 'the server does not accept name and password')
  if (status === 403) return cloudError('forbidden', said)
  if (status === 413) return cloudError('too_large', said)
  if (status === 507) return cloudError('full', `the cloud is full (${status})`)
  if (PASSES.has(status) && status !== 500) return cloudError('busy', said, { retryAfter: pauseOf(headers['retry-after']) })
  return cloudError('unexpected', said)
}

/**
 * @param {object} options
 * @param {URL} options.base          from checkedAddress(); nothing is ever sent to another origin
 * @param {{ name: string, password: string }} [options.login]
 * @param {string} [options.userAgent]
 * @param {AbortSignal} [options.signal]  ends everything
 * @param {number} [options.timeoutMs]    without a byte in either direction
 * @param {number[]} [options.pauses]     between the tries
 * @param {string|Buffer} [options.ca]    trust this certificate instead of the usual ones, for tests
 */
export function createHttp({ base, login, userAgent = 'Void Code', signal, timeoutMs = 120_000, pauses = [1000, 4000], ca, sleep = pausing(signal) }) {
  if (login && (typeof login.name !== 'string' || typeof login.password !== 'string' || login.name === '' || login.name.includes(':'))) fail('invalid', 'a name without ":" and a password are needed')
  const authorization = login && `Basic ${Buffer.from(`${login.name}:${login.password}`, 'utf8').toString('base64')}`
  const secure = base.protocol === 'https:'
  // rejectUnauthorized is written out because NODE_TLS_REJECT_UNAUTHORIZED could otherwise turn the check off.
  const agentFor = authorities => secure
    ? new https.Agent({ keepAlive: true, maxSockets: AT_ONCE, rejectUnauthorized: true, ca: authorities })
    : new http.Agent({ keepAlive: true, maxSockets: AT_ONCE, lookup: privateLookup })
  let agent = agentFor(ca)
  let system = false
  let denied = false

  // Taking turns is not left to the agent: it would go on sending all that waits, with a password just refused.
  let running = 0
  const queue = []
  async function inTurn(work) {
    if (running < AT_ONCE) running++
    else await new Promise(resolve => queue.push(resolve))
    try {
      signal?.throwIfAborted()
      // Nextcloud and others lock out who sends a wrong password again and again.
      if (denied) throw refused(401)
      return await work()
    } finally {
      // The place goes to the next one, or is free.
      if (queue.length > 0) queue.shift()()
      else running--
    }
  }

  const once = (url, { method, headers, body, length, most }) => new Promise((resolve, reject) => {
    const request = (secure ? https : http).request(url, {
      method, agent, signal,
      headers: {
        'User-Agent': userAgent, 'Accept-Encoding': 'identity', 'Cache-Control': 'no-cache',
        ...(authorization && { Authorization: authorization }), ...headers,
        ...(body !== undefined && { 'Content-Length': Buffer.byteLength(body) }),
      },
    })
    let answered = false
    request.setTimeout(timeoutMs, () => request.destroy(Object.assign(new Error('nothing moves'), { code: 'ETIMEDOUT' })))
    request.on('error', error => { if (!answered) reject(error) })
    request.on('response', response => {
      // From here on the answer counts: a server that refuses an upload early closes the connection under it.
      answered = true
      const chunks = []
      let size = 0
      const done = () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks, size).subarray(0, length) })
      response.on('data', chunk => {
        chunks.push(chunk)
        size += chunk.length
        const enough = length !== undefined && size >= length
        if (enough) done()
        else if (size > most) reject(cloudError('too_large', 'the server sends more than a file of Cloud Sync can hold'))
        if (enough || size > most) request.destroy()
      })
      response.on('end', () => response.complete ? done() : reject(Object.assign(new Error('cut off'), { code: 'ECONNRESET' })))
      response.on('error', reject)
      response.on('close', () => reject(Object.assign(new Error('cut off'), { code: 'ECONNRESET' })))
    })
    request.end(body)
  })

  /** One request with its redirects inside the same server. */
  async function follow(url, options) {
    for (let hops = 0; ; hops++) {
      const answer = await once(url, options)
      if (!MOVED.has(answer.status)) return { ...answer, url }
      const { location } = answer.headers
      const target = location ? URL.parse(location, url) : null
      if (!target || !/^https?:$/.test(target.protocol) || hops === 3) throw refused(answer.status, answer.headers, options.method)
      if (target.origin !== base.origin) throw cloudError('redirected', 'the server sends us to another address', { address: target.origin + target.pathname })
      url = target
    }
  }

  return {
    /**
     * Sends a request, again after a short pause when it fails for a reason that passes. All ours may be sent twice.
     * @param {string} method
     * @param {string|URL} place  below base
     * @param {object} options
     * @param {number[]} options.expect   answers the caller deals with; every other one is thrown
     * @param {number} [options.length]   stop after so many bytes
     * @param {number} [options.most]     more bytes than this are refused
     * @param {boolean} [options.again]   false: try once
     * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, body: Buffer, url: URL }>}  url: where it was, after redirects
     */
    async send(method, place, { expect, headers, body, length, most = 1024 * 1024, again = true }) {
      const url = new URL(place, base)
      if (url.origin !== base.origin) fail('invalid', 'a request to another server')
      for (let attempt = 0; ; attempt++) {
        let used, problem, passes = true
        try {
          const answer = await inTurn(async () => {
            used = agent
            const answer = await follow(url, { method, headers, body, length, most })
            if (answer.status === 401 && login) denied = true
            return answer
          })
          if (expect.includes(answer.status)) return answer
          problem = refused(answer.status, answer.headers, method)
          passes = PASSES.has(answer.status)
        } catch (error) {
          signal?.throwIfAborted()
          problem = broken(error)
          passes = problem.code === 'offline'
        }
        if (problem.code === 'certificate' && !ca) {
          // A server with a certificate of the user's own: the browser trusts it because Windows does.
          const trusted = system ? [] : systemCertificates()
          system = true
          if (trusted.length > 0) agent = agentFor([...tls.rootCertificates, ...trusted])
          // Also for the requests that were on the way with the old one.
          if (used !== agent) {
            used.destroy()
            continue
          }
        }
        const pause = Math.max(pauses[attempt] ?? 0, problem.retryAfter ?? 0)
        if (!passes || !again || attempt >= pauses.length || pause > PATIENCE_MS) throw problem
        await sleep(pause)
      }
    },
    close: () => agent.destroy(),
  }
}

function systemCertificates() {
  try {
    return tls.getCACertificates('system')
  } catch {
    return []
  }
}
