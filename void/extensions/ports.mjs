// The ports of Void Code's local services on 127.0.0.1: the extension host, the Token Optimizer bar, Computer Use, Telegram and
// Cloud Sync.
//
// Every normal start uses the standard block 24860-24864. A copy of the app started for a test next to the user's
// own (tools/lib/isolated-app.mjs) gets another block through VOID_PORT_BASE, so it never reaches the services of the
// user's real app and the user's app never answers in its place. The desktop app hands the block to its window and
// blocks the standard ports there (void/desktop/ports.cjs). A VOID_PORT_BASE that is not a usable port stops the
// services instead of falling back to the standard block.
export const DEFAULT_BASE = 24860
export const SERVICES = Object.freeze({ extensions: 0, bar: 1, computerUse: 2, telegram: 3, cloudSync: 4 })

export function portBase(env = process.env) {
  const raw = env.VOID_PORT_BASE
  if (raw === undefined || raw === '') return DEFAULT_BASE
  const base = Number(raw)
  if (!Number.isInteger(base) || base < 1024 || base > 65500 || base === DEFAULT_BASE) {
    throw new Error(`VOID_PORT_BASE must be a free port block between 1024 and 65500 other than ${DEFAULT_BASE}, not "${raw}"`)
  }
  return base
}

/** The port of one service: extensions, bar, computerUse, telegram or cloudSync. */
export function servicePort(service, env = process.env) {
  if (!(service in SERVICES)) throw new Error(`unknown Void Code service: ${service}`)
  return portBase(env) + SERVICES[service]
}

/**
 * For a service whose port was taken when it asked for it: another Void Code server answers there, often the one from
 * before a restart that has not quite ended. This one stays quiet, asks again every few seconds and takes over as soon
 * as the port is free ("listening" comes then, once). Call it right after server.listen(). `onWait` runs before each new
 * try, `onBusy` once. It never keeps the program running and ends with server.close().
 */
export function waitForPort(server, port, { retryMs = 3_000, onBusy = () => {}, onWait = () => {} } = {}) {
  let timer = null
  let closed = false
  let said = false
  server.on('error', error => {
    // An error of a server that already listens has nothing to do with the port.
    if (closed || timer || server.listening) return
    if (!said) onBusy(error)
    said = true
    timer = setTimeout(() => {
      timer = null
      if (closed || server.listening) return
      onWait()
      server.listen(port, '127.0.0.1')
    }, retryMs)
    timer.unref()
  })
  server.once('close', () => {
    closed = true
    clearTimeout(timer)
  })
  return server
}
