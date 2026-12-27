// Cloud Sync: signing in to a Nextcloud in the browser (Login Flow v2). The user types only the address; what we get is
// a password for this app alone, which the user can take back in Nextcloud and which disconnect() takes back itself.
//
// Until the user has agreed there is only a token, and whoever has it gets the password. So it goes nowhere but to the
// server the user named, whatever address that server's answers hold.
import { CloudSyncError, fail } from './crypto.mjs'
import { cloudError, pausing } from './remote.mjs'
import { checkedAddress, createHttp } from './http.mjs'

const MINUTE = 60_000
/** So long Nextcloud keeps a login that was begun. */
const VALID_MS = 20 * MINUTE
const POLL_MS = 2000

const json = body => {
  try {
    return JSON.parse(body.toString('utf8')) ?? {}
  } catch {
    return {}
  }
}
const isText = value => typeof value === 'string' && value !== ''
const notNextcloud = () => fail('no_cloud', 'there is no Nextcloud at this address')

/** The address of a Nextcloud from anything copied out of the browser on one of its pages. */
function serverAddress(text, options) {
  const url = checkedAddress(text, options)
  url.pathname = url.pathname.replace(/\/(index\.php|apps|login|settings|remote\.php|status\.php)\/.*$/, '/')
  return url
}

/** Where the Nextcloud really is: many a server sends "example.com" on to "www." or into a folder. Nothing secret yet. */
async function findServer(text, options) {
  let address = serverAddress(text, options)
  for (let hops = 0; ; hops++) {
    const http = createHttp({ ...options, base: address })
    try {
      const { body, url } = await http.send('GET', 'status.php', { expect: [200] })
      const status = json(body)
      if (status.installed !== true) notNextcloud()
      if (status.maintenance === true) fail('busy', 'the Nextcloud is being maintained')
      return serverAddress(url.href, options)
    } catch (error) {
      if (error.code === 'unexpected') notNextcloud()
      if (error.code !== 'redirected' || hops === 3) throw error
      address = serverAddress(error.address, options)
    } finally {
      http.close()
    }
  }
}

/** The path of an address the server names, on the server we know: its own idea of http or https is often wrong. */
function onServer(address, named) {
  let url
  try {
    url = new URL(named)
  } catch {
    notNextcloud()
  }
  if (!/^https?:$/.test(url.protocol)) notNextcloud()
  if (url.hostname !== address.hostname) throw cloudError('redirected', 'the Nextcloud calls itself by another address', { address: url.origin })
  return new URL(url.pathname + url.search, address)
}

/** User-Agent is the name under which Nextcloud shows the login to the user. */
const agentName = device => `Void Code${isText(device) ? ` (${device.replace(/[^\x20-\x7e]/g, '?').slice(0, 60)})` : ''}`

const OCS = { 'OCS-APIRequest': 'true', Accept: 'application/json' }

/**
 * Begins a login. Open `url` in the browser and wait().
 * @param {string} address  as typed
 * @param {object} [options]
 * @param {string} [options.device]      name of this PC, shown in Nextcloud
 * @param {boolean} [options.localHttp]  the user has agreed to http in the own network
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ url: string, wait: () => Promise<{ address: string, name: string, userId: string, password: string }>, cancel: () => void }>}
 *   address and userId make the folder: nextcloudFiles() in remote-webdav.mjs
 */
export async function startLogin(address, { device, now = Date.now, sleep, ...options } = {}) {
  const cancelled = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, cancelled.signal]) : cancelled.signal
  const pause = sleep ?? pausing(signal)
  const all = { ...options, signal, sleep: pause, userAgent: agentName(device) }
  const base = await findServer(address, all)
  const http = createHttp({ ...all, base })
  try {
    const answer = json((await http.send('POST', 'index.php/login/v2', { body: '', expect: [200, 404, 405] })).body)
    if (!isText(answer.login) || !isText(answer.poll?.endpoint) || !isText(answer.poll?.token)) notNextcloud()
    const page = onServer(base, answer.login), endpoint = onServer(base, answer.poll.endpoint)
    const body = new URLSearchParams({ token: answer.poll.token }).toString()
    const until = now() + VALID_MS

    async function granted() {
      for (;;) {
        try {
          const { status, body: found } = await http.send('POST', endpoint, { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, expect: [200, 404], again: false })
          if (status === 200) return json(found)
          await pause(POLL_MS)
        } catch (error) {
          // The user may take minutes, and a PC that sleeps or changes its network in between is nothing special.
          if (!(error instanceof CloudSyncError) || (error.code !== 'offline' && error.code !== 'busy')) throw error
          await pause(Math.min(Math.max(error.retryAfter ?? 0, POLL_MS), MINUTE))
        }
        if (now() > until) fail('expired', 'the login was not finished within 20 minutes')
      }
    }
    async function wait() {
      try {
        const { server, loginName: name, appPassword: password } = await granted()
        if (!isText(name) || !isText(password)) notNextcloud()
        try {
          if (isText(server)) onServer(base, server)
          return { address: base.href, name, password, userId: await userIdOf({ address: base.href, name, password }, all) }
        } catch (error) {
          // This password is ours by now, and nobody else would ever take it back.
          await disconnect({ address: base.href, name, password }, { ...all, signal: undefined, pauses: [] }).catch(() => {})
          throw error
        }
      } finally {
        http.close()
      }
    }
    return { url: page.href, wait, cancel() {
      cancelled.abort(cloudError('expired', 'the login was cancelled'))
      http.close()
    } }
  } catch (error) {
    http.close()
    throw error
  }
}

/** The folder of a user has their id in it, which is not always what they sign in with (a mail address, for one). */
async function userIdOf({ address, name, password }, options) {
  const http = createHttp({ ...options, base: checkedAddress(address, options), login: { name, password } })
  try {
    const { body } = await http.send('GET', 'ocs/v2.php/cloud/user?format=json', { headers: OCS, expect: [200] })
    const id = json(body).ocs?.data?.id
    return isText(id) ? id : notNextcloud()
  } finally {
    http.close()
  }
}

/**
 * Takes back the password of this PC. True when it no longer works afterwards; false when the server keeps it, because
 * it is not one of an app. Forget it here in every case, also when this throws.
 * @param {{ address: string, name: string, password: string }} login @returns {Promise<boolean>}
 */
export async function disconnect({ address, name, password }, options = {}) {
  const http = createHttp({ ...options, base: checkedAddress(address, options), login: { name, password } })
  try {
    // 401: the user has taken it back already.
    return (await http.send('DELETE', 'ocs/v2.php/core/apppassword', { headers: OCS, expect: [200, 401, 403] })).status !== 403
  } finally {
    http.close()
  }
}
