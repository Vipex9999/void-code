// The ports of Void Code's local services on 127.0.0.1: the extension host, the Token Optimizer bar, Computer Use and Telegram.
//
// Every normal start uses the standard block 24860-24863. A copy of the app started for a test next to the user's
// own (tools/lib/isolated-app.mjs) gets another block through VOID_PORT_BASE, so it never reaches the services of the
// user's real app and the user's app never answers in its place. The desktop app hands the block to its window and
// blocks the standard ports there (void/desktop/ports.cjs). A VOID_PORT_BASE that is not a usable port stops the
// services instead of falling back to the standard block.
export const DEFAULT_BASE = 24860
export const SERVICES = Object.freeze({ extensions: 0, bar: 1, computerUse: 2, telegram: 3 })

export function portBase(env = process.env) {
  const raw = env.VOID_PORT_BASE
  if (raw === undefined || raw === '') return DEFAULT_BASE
  const base = Number(raw)
  if (!Number.isInteger(base) || base < 1024 || base > 65500 || base === DEFAULT_BASE) {
    throw new Error(`VOID_PORT_BASE must be a free port block between 1024 and 65500 other than ${DEFAULT_BASE}, not "${raw}"`)
  }
  return base
}

/** The port of one service: extensions, bar, computerUse or telegram. */
export function servicePort(service, env = process.env) {
  if (!(service in SERVICES)) throw new Error(`unknown Void Code service: ${service}`)
  return portBase(env) + SERVICES[service]
}
