// Telegram long-poll loop (getUpdates): the only way updates reach Void Code.
//
// Guarantees, in the order they matter:
// 1. Save, then acknowledge (plan 5.1 step 2). Telegram drops an update only when a later getUpdates carries an
//    offset past it. Each batch is written to `inbound` together with the new offset in ONE transaction
//    (store.saveUpdates) before the next getUpdates is sent. A crash before that commit loses nothing (Telegram
//    sends the batch again); a crash after it duplicates nothing (update_id is the key, duplicates are not
//    delivered). Rows still in state 'new' after a crash are handed to onUpdates again at the next start.
// 2. Exactly one poller per bot. On one PC the exclusive service port decides who polls (service.mjs); across PCs
//    or against another program only Telegram's 409 tells. A 409 must not start a ping-pong in which two pollers
//    keep terminating each other's long poll (acceptance 7), see "Conflicts" below.
// 3. Old commands never reach an agent (K16): the first poll for a bot (offset 0) drops whatever Telegram still
//    holds, using offset=-1.
//
// States (plan 6.5), persisted in poll_state for the panel and as diagnosis ("who polls"):
//   off          not started, or stopped
//   starting     getMe (is the token valid, is it the bot the store belongs to)
//   polling      rounds succeed
//   disturbed    network/timeout/5xx/429/store trouble; retried after 1, 2, 5, 10, 30, 30 ... s
//   conflict     another getUpdates or a webhook owns the bot; polling stops, one probe after 60 s, then one every
//                10 min, quietly (no state event per probe)
//   unauthorized 401/404: token wrong or revoked. Nothing is retried until kick() (or a new poller with a new token)
//   bot_mismatch the token belongs to a different bot than the store; service.mjs must call store.switchBot first
//
// Conflicts. Telegram answers a getUpdates that is cut short by a newer one with 409, so ANY request (also a probe)
// knocks the other poller out once. Rules that make this end instead of looping:
// - A 409 while polling is tolerated twice in a row (retry after 1 s, then 3 s). Only the third consecutive 409
//   without a successful round in between means "someone else polls": stop. In a real fight both sides collect
//   consecutive 409s; whoever reaches three first stops, and the other one's next round then succeeds, which resets
//   its count. A single probe from a stopped poller therefore never knocks the active one out for good.
// - A probe is one ordinary long-poll round. A live competitor re-polls during it and cuts it off (409: still in
//   conflict). Only a round that runs to its end proves that nobody else polls.
// - A webhook (409 "webhook is active") is a conflict at once; retrying cannot clear it. The panel offers to delete
//   it after asking (plan 6.5), then calls kick().
//
// Batching (plan 5.1 step 3: adaptive text windows, albums, text-then-photo, forwards) is NOT done here: it is
// time-based and needs the routing context, so intake owns it. The poller hands over each stored getUpdates batch
// as it arrives, in update_id order.
//
// onUpdates(rows) is called synchronously right after the commit and is not awaited, so a slow consumer (a
// download, a T3 call) never delays the next long poll. It must queue its own work and move each row out of state
// 'new' (store.transitionInbound) once handled; a returned promise that rejects is only logged.
import os from 'node:os'
import { TelegramError, redactToken } from './botapi.mjs'

/** The update types Void Code handles (plan 6.5). Everything else is never delivered by Telegram. */
export const ALLOWED_UPDATES = Object.freeze(['message', 'edited_message', 'callback_query', 'my_chat_member'])

export const POLLER_STATES = Object.freeze(['off', 'starting', 'polling', 'disturbed', 'conflict', 'unauthorized', 'bot_mismatch'])

export const DEFAULT_TIMING = Object.freeze({
  /** Long-poll timeout sent to Telegram (s). botapi adds its own grace to the HTTP deadline. */
  longPollS: 30,
  /** Updates per round (Telegram's maximum). */
  limit: 100,
  /** Waits after consecutive failures (plan 6.5: 1, 2, 5, 10, 30 s, then 30 s for good). */
  backoffMs: Object.freeze([1_000, 2_000, 5_000, 10_000, 30_000]),
  /** No finished request for this long while polling: the loop is restarted (plan 6.5: 150 s). */
  watchdogMs: 150_000,
  /** How often the watchdog looks. */
  watchdogCheckMs: 15_000,
  /** Waits after the 1st and 2nd consecutive 409; the next one means conflict. */
  conflictRetryMs: Object.freeze([1_000, 3_000]),
  /** First probe after a conflict began, then the interval between quiet probes (plan 6.5). */
  conflictProbeFirstMs: 60_000,
  conflictProbeEveryMs: 600_000,
  /** At most this many 'new' inbound rows are handed over again at start. */
  replayLimit: 10_000,
})

const PARKED = new Set(['unauthorized', 'bot_mismatch'])

/** @param {any} log */
function makeLog(log) {
  const emit = (level, text) => {
    const line = redactToken(text)
    try {
      if (typeof log === 'function') log(`[telegram] ${level}: poller: ${line}`)
      else log?.[level]?.(`poller: ${line}`)
    } catch {
      // a broken logger must not stop polling
    }
  }
  return {
    debug: t => emit('debug', t),
    info: t => emit('info', t),
    warn: t => emit('warn', t),
    error: t => emit('error', t),
  }
}

/** A short, token-free description of an error for poll_state and logs. */
function describeError(err) {
  if (err instanceof TelegramError) {
    return { kind: err.kind, code: err.code, message: redactToken(err.description || err.message).slice(0, 300) }
  }
  return { kind: 'internal', code: err?.code ?? null, message: redactToken(err?.message ?? String(err)).slice(0, 300) }
}

/**
 * @typedef {{ now(): number, setTimeout: Function, clearTimeout: Function }} Clock
 * @typedef {{ state: string, reason: string|null, since: number, error: object|null }} PollerStateEvent
 *
 * @param {object} deps
 * @param {ReturnType<import('./store.mjs').openStore>} deps.store
 * @param {{ call: Function, botId?: number|null }} deps.api  botapi client (or a test double with the same call())
 * @param {Clock} [deps.clock]
 * @param {any} [deps.log]
 * @param {(rows: object[], meta: { replay: boolean }) => unknown} [deps.onUpdates]  freshly stored inbound rows
 * @param {(event: PollerStateEvent) => void} [deps.onState]
 * @param {Partial<typeof DEFAULT_TIMING>} [deps.timing]
 * @param {boolean} [deps.skipBacklog]  offset=-1 on the first poll for a bot (default true, K16)
 * @param {boolean} [deps.replayOnStart]  hand 'new' inbound rows to onUpdates before the first poll (default true)
 * @param {{ pid?: number, host?: string }} [deps.identity]  written to poll_state.poller_info for diagnosis
 */
export function createPoller({
  store,
  api,
  clock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: t => clearTimeout(t) },
  log,
  onUpdates,
  onState,
  timing = {},
  skipBacklog = true,
  replayOnStart = true,
  identity = {},
}) {
  if (!store || !api || typeof api.call !== 'function') throw new TypeError('createPoller: store and api are required')
  const T = { ...DEFAULT_TIMING, ...timing }
  const L = makeLog(log)
  const ident = { pid: identity.pid ?? process.pid, host: identity.host ?? safeHostname() }
  const listeners = new Set(onState ? [onState] : [])

  let running = false
  let gen = 0 // loop generation: a watchdog restart or stop() makes older loops exit at their next check
  /** @type {Set<Promise<void>>} */
  const loops = new Set()
  /** @type {AbortController|null} the current request or wait; aborted by stop(), kick() and the watchdog */
  let current = null
  let kickPending = false
  let watchdogTimer = null

  let state = 'off'
  let reason = null
  let since = clock.now()
  let lastError = null
  let me = null
  let replayed = false
  let nextDelay = 0
  let nextAttemptAt = null
  let backoffIndex = 0
  let consecutiveConflicts = 0
  let conflictProbes = 0
  let lastProgressAt = clock.now()
  let startedAt = null

  // ---- state ----

  function info(extra = {}) {
    return {
      pid: ident.pid,
      host: ident.host,
      startedAt,
      botId: me?.id ?? api.botId ?? null,
      username: me?.username ?? null,
      reason,
      lastError,
      nextAttemptAt,
      ...extra,
    }
  }

  /** Writes poll_state; a store that is closed or locked must never break the loop. */
  function persist(patch) {
    try {
      store.setPollState(patch)
    } catch (err) {
      L.warn(`cannot write poll_state (${err?.message ?? err})`)
    }
  }

  /**
   * @param {string} next
   * @param {{ reason?: string|null, error?: object|null, quiet?: boolean, extra?: object }} [opts]
   */
  function setState(next, { reason: why = null, error = null, extra } = {}) {
    const at = clock.now()
    const changed = next !== state || why !== reason
    if (next !== state) since = at
    const previous = state
    state = next
    reason = why
    if (error) lastError = error
    else if (next === 'polling') lastError = null
    /** @type {Record<string, unknown>} */
    const patch = { state: next, poller_info: info(extra) }
    if (next === 'polling') Object.assign(patch, { conflict_since: null, outage_since: null })
    if (next === 'conflict' && previous !== 'conflict') patch.conflict_since = at
    if (next === 'disturbed' && previous !== 'disturbed') patch.outage_since = at
    persist(patch)
    if (!changed) return
    const event = { state: next, reason: why, since, error: lastError }
    for (const fn of listeners) {
      try {
        fn(event)
      } catch (err) {
        L.warn(`state listener failed (${err?.message ?? err})`)
      }
    }
  }

  // ---- waiting and requests (all abortable) ----

  const alive = myGen => running && myGen === gen

  function wait(ms) {
    return new Promise(resolve => {
      const ctl = new AbortController()
      current = ctl
      const done = () => {
        clock.clearTimeout(timer)
        if (current === ctl) current = null
        resolve()
      }
      const timer = clock.setTimeout(done, Math.max(0, ms))
      ctl.signal.addEventListener('abort', done, { once: true })
    })
  }

  async function request(method, params) {
    const ctl = new AbortController()
    current = ctl
    try {
      return await api.call(method, params, { signal: ctl.signal })
    } finally {
      if (current === ctl) current = null
      lastProgressAt = clock.now()
    }
  }

  // ---- the loop ----

  async function run(myGen) {
    while (alive(myGen)) {
      try {
        if (PARKED.has(state)) {
          // Waits until kick() or stop(): retrying a refused token or a foreign store cannot help by itself.
          await wait(2 ** 31 - 1)
          if (!alive(myGen)) return
          if (!kickPending) continue
          kickPending = false
          me = null
          setState('starting')
          continue
        }
        if (nextDelay > 0) {
          nextAttemptAt = clock.now() + nextDelay
          const ms = nextDelay
          nextDelay = 0
          await wait(ms)
          lastProgressAt = clock.now()
          nextAttemptAt = null
          if (!alive(myGen)) return
          kickPending = false
        }
        if (!me) await startup(myGen)
        else await round(myGen)
      } catch (err) {
        if (!alive(myGen)) return
        failure(err)
      }
    }
  }

  async function startup(myGen) {
    if (state !== 'conflict' && state !== 'disturbed') setState('starting')
    const got = await request('getMe', {})
    if (!alive(myGen)) return
    const expected = safeRead(() => store.getBot()?.bot_id ?? null)
    if (expected != null && got?.id !== expected) {
      L.error(`the token belongs to bot ${got?.id}, the store to bot ${expected}; not polling`)
      setState('bot_mismatch', { reason: 'bot_mismatch', extra: { tokenBotId: got?.id ?? null, storeBotId: expected } })
      return
    }
    // Adoption before replay: replayed rows are already ours, the backlog is not.
    if (skipBacklog && store.getPollState().offset === 0) await adopt(myGen)
    if (!alive(myGen)) return
    if (replayOnStart && !replayed) {
      replayed = true
      replay()
    }
    me = got
    L.info(`polling as @${got?.username ?? '?'} (bot ${got?.id ?? '?'})`)
  }

  /**
   * K16: the first poll for a bot that may have been used before (ClaudeControl, Hermes, an earlier pairing). offset=-1
   * makes Telegram forget everything but the newest update; that one is skipped too by storing an offset past it.
   * An empty queue stores offset 1, which confirms nothing (update ids are positive) but marks the bot as adopted,
   * so a restart before the first real update does not drop what arrived in the meantime.
   */
  async function adopt(myGen) {
    const updates = await request('getUpdates', { offset: -1, limit: 1, timeout: 0, allowed_updates: ALLOWED_UPDATES })
    if (!alive(myGen)) return
    const ids = Array.isArray(updates) ? updates.map(u => u?.update_id).filter(Number.isSafeInteger) : []
    const last = ids.length ? Math.max(...ids) : null
    store.setOffset(last === null ? 1 : last + 1)
    L.info(last === null ? 'adopted the bot (nothing waiting)' : `adopted the bot: skipped old updates up to ${last}`)
    safeRead(() => store.logEvent({ action: 'poller.backlog_skipped', actor: 'poller', channel: 'telegram', detail: { lastUpdateId: last } }))
  }

  function replay() {
    let rows = []
    try {
      rows = store.listInbound({ state: 'new', limit: T.replayLimit })
    } catch (err) {
      L.warn(`cannot read unprocessed updates (${err?.message ?? err})`)
      return
    }
    if (rows.length) L.info(`handing over ${rows.length} stored update(s) that were not processed before the restart`)
    deliver(rows, true)
  }

  async function round(myGen) {
    const { offset } = store.getPollState()
    const params = { timeout: T.longPollS, limit: T.limit, allowed_updates: ALLOWED_UPDATES }
    if (offset) params.offset = offset
    const updates = await request('getUpdates', params)
    // A loop replaced by the watchdog must not store or deliver: the new loop fetches the same batch again.
    if (!alive(myGen)) return
    if (!Array.isArray(updates)) throw new TelegramError({ kind: 'network', method: 'getUpdates', description: 'getUpdates returned no list' })
    // The store may have switched bots while this long poll ran (a new token in the panel): the batch belongs to the
    // old bot and must neither be stored as the new bot's inbound nor move the new bot's offset. The check and the
    // save run in one synchronous stretch (no await between them), so a switchBot in this process cannot slip in.
    const expected = store.getBot()?.bot_id ?? null
    const foreign = expected != null && me?.id != null && expected !== me.id
    let fresh = []
    if (!foreign && updates.length) fresh = store.saveUpdates(updates).fresh
    if (foreign) {
      L.warn(`the store switched to bot ${safeRead(() => store.getBot()?.bot_id)} while polling bot ${me?.id}; dropping the batch`)
      setState('bot_mismatch', { reason: 'bot_mismatch', extra: { tokenBotId: me?.id ?? null, storeBotId: safeRead(() => store.getBot()?.bot_id ?? null) } })
      return
    }
    // Only now may the next getUpdates acknowledge the batch.
    consecutiveConflicts = 0
    backoffIndex = 0
    if (state === 'conflict') L.info('conflict is over: polling again')
    conflictProbes = 0
    const at = clock.now()
    if (state !== 'polling' || reason !== null) setState('polling')
    persist({ last_roundtrip_at: at })
    deliver(fresh, false)
  }

  function deliver(rows, replay) {
    if (!rows.length || !onUpdates) return
    try {
      const result = onUpdates(rows, { replay })
      if (result && typeof result.then === 'function') {
        result.then(undefined, err => L.error(`update handler failed (${err?.message ?? err}); rows stay 'new' for the next start`))
      }
    } catch (err) {
      L.error(`update handler failed (${err?.message ?? err}); rows stay 'new' for the next start`)
    }
  }

  // ---- failures ----

  function failure(err) {
    lastProgressAt = clock.now()
    if (err instanceof TelegramError && err.aborted && kickPending) {
      // kick(): the request was cut on purpose; go again at once.
      kickPending = false
      nextDelay = 0
      return
    }
    const desc = describeError(err)
    if (err instanceof TelegramError && err.kind === 'unauthorized') {
      L.error(`Telegram refused the token (${desc.code ?? 'local'}); polling stopped`)
      me = null
      setState('unauthorized', { reason: 'token_invalid', error: desc })
      return
    }
    if (err instanceof TelegramError && err.kind === 'conflict') return conflict(err, desc)
    if (state === 'conflict') {
      // A probe that failed for another reason proves nothing either way: stay in conflict, probe again later.
      nextDelay = T.conflictProbeEveryMs
      lastError = desc
      persist({ poller_info: info({ lastProbeAt: clock.now() }) })
      return
    }
    if (err instanceof TelegramError && err.kind === 'flood') {
      const ms = Math.max(1, Number(err.retryAfter) || 1) * 1000
      nextDelay = ms
      L.warn(`getUpdates hit the flood limit; waiting ${Math.round(ms / 1000)} s`)
      setState('disturbed', { reason: 'flood', error: desc })
      return
    }
    const list = T.backoffMs
    nextDelay = list[Math.min(backoffIndex, list.length - 1)]
    backoffIndex++
    const why = err instanceof TelegramError ? err.kind : 'internal'
    L.warn(`${me ? 'getUpdates' : 'start'} failed (${desc.kind}: ${desc.message}); next try in ${Math.round(nextDelay / 100) / 10} s`)
    setState('disturbed', { reason: why, error: desc })
  }

  function conflict(err, desc) {
    const webhook = /webhook/i.test(err.description ?? '')
    if (state !== 'conflict' && !webhook) {
      consecutiveConflicts++
      if (consecutiveConflicts <= T.conflictRetryMs.length) {
        // Possibly a one-off: a probe from a stopped poller, or Telegram still holding our own previous long poll.
        nextDelay = T.conflictRetryMs[consecutiveConflicts - 1]
        L.info(`getUpdates was cut off by another request (${consecutiveConflicts}); trying again`)
        return
      }
    }
    const why = webhook ? 'webhook' : 'other_poller'
    if (state !== 'conflict' || reason !== why) {
      if (state !== 'conflict') conflictProbes = 0
      L.warn(webhook ? 'a webhook is set for this bot; polling stopped' : 'another program or PC polls this bot; polling stopped')
      setState('conflict', { reason: why, error: desc })
    } else {
      // Quiet: the state stays, only the diagnosis is refreshed.
      lastError = desc
      persist({ poller_info: info({ lastProbeAt: clock.now() }) })
    }
    nextDelay = conflictProbes === 0 ? T.conflictProbeFirstMs : T.conflictProbeEveryMs
    conflictProbes++
  }

  // ---- watchdog ----

  function armWatchdog() {
    clearWatchdog()
    watchdogTimer = clock.setTimeout(checkWatchdog, T.watchdogCheckMs)
    watchdogTimer?.unref?.()
  }

  function clearWatchdog() {
    if (watchdogTimer) clock.clearTimeout(watchdogTimer)
    watchdogTimer = null
  }

  function checkWatchdog() {
    watchdogTimer = null
    if (!running) return
    // In conflict or parked states long silences are planned; everything else completes a request at least every
    // long-poll timeout + grace (45 s) or backoff (≤ 30 s).
    const expectsProgress = !PARKED.has(state) && state !== 'conflict'
    if (expectsProgress && clock.now() - lastProgressAt > T.watchdogMs) {
      L.warn(`no finished request for ${Math.round((clock.now() - lastProgressAt) / 1000)} s; restarting the loop`)
      safeRead(() => store.logEvent({ action: 'poller.watchdog', actor: 'poller', channel: 'telegram', detail: { state } }))
      restartLoop()
    }
    armWatchdog()
  }

  function restartLoop() {
    gen++
    current?.abort()
    current = null
    lastProgressAt = clock.now()
    spawn(gen)
  }

  function spawn(myGen) {
    const p = run(myGen).catch(err => L.error(`loop crashed (${err?.message ?? err})`))
    loops.add(p)
    p.finally(() => loops.delete(p))
  }

  // ---- public ----

  return {
    /** Starts polling (returns at once). Calling it twice is harmless. */
    start() {
      if (running) return
      running = true
      startedAt = clock.now()
      lastProgressAt = startedAt
      me = null
      nextDelay = 0
      backoffIndex = 0
      consecutiveConflicts = 0
      conflictProbes = 0
      kickPending = false
      gen++
      setState('starting')
      armWatchdog()
      spawn(gen)
    },

    /** Stops polling: cuts the long poll and waits for the loop to end. The offset stays where it is. */
    async stop() {
      if (!running) return
      running = false
      gen++
      clearWatchdog()
      current?.abort()
      current = null
      await Promise.allSettled([...loops])
      me = null
      nextAttemptAt = null
      setState('off')
    },

    /**
     * Try now instead of waiting: after resume from sleep, a network change, "Erneut prüfen" in the panel, after
     * the webhook was removed, or after a new token for an 'unauthorized' poller.
     * @param {string} [why]
     */
    kick(why = 'kick') {
      if (!running) return
      L.info(`kick (${why})`)
      kickPending = true
      backoffIndex = 0
      lastProgressAt = clock.now()
      current?.abort()
    },

    /** @param {(event: PollerStateEvent) => void} fn @returns {() => void} unsubscribe */
    onState(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    get state() {
      return state
    },

    get running() {
      return running
    },

    /** Snapshot for the panel and /status. Contains no secrets. */
    status() {
      let ps = {}
      try {
        ps = store.getPollState()
      } catch {}
      return {
        state,
        reason,
        since,
        botId: me?.id ?? api.botId ?? null,
        username: me?.username ?? null,
        offset: ps.offset ?? null,
        lastRoundtripAt: ps.last_roundtrip_at ?? null,
        conflictSince: ps.conflict_since ?? null,
        outageSince: ps.outage_since ?? null,
        nextAttemptAt,
        lastError,
      }
    },
  }
}

function safeHostname() {
  try {
    return os.hostname()
  } catch {
    return null
  }
}

function safeRead(fn) {
  try {
    return fn()
  } catch {
    return null
  }
}
