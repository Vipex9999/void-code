// The life of a request on the Telegram side (plan 5.11), kept in the store's `request` table:
//
//   created ─card queued─► queued ─card delivered─► open ─tap/text─► claiming ─T3 ok─► done (telegram)
//      │                     │                        │                  └─T3 "not open"─► done (pc)
//      └──── T3 closed it first (answered at the PC, expired, run cancelled, superseded) ──► done(pc) | expired |
//                                                                                          cancelled | superseded
//   card could not be sent at all ─► undeliverable
//
// "First answer wins" (plan 1.6): PC and phone are live at the same time. The store's compare-and-set
// (transitionRequest) makes every step atomic, so of a tap and a PC answer arriving together exactly one moves the
// row: a claim only succeeds from 'open', and a closure from T3 never touches a row that is being claimed. While a
// claim is in flight, a closure reported by T3 is only noted; the responder's result decides (its dispatch either
// succeeded, or T3 said "not open" because the PC was first).
//
// This module is synchronous and does not talk to Telegram or T3. It returns "effects" that tell the notifier which
// card to send, edit or close. State names are the store's (REQUEST_STATES); store.listOpenRequests,
// latestOpenCard and cleanup rely on them.
import { REQUEST_STATES } from './store.mjs'
import { parseRequestKey, requestKey } from './watcher.mjs'
import { noteChange } from './asked.mjs'

const MINUTE = 60_000
/** A soft question (5.6) counts for 24 h at most. */
export const SOFT_TTL_MS = 24 * 60 * MINUTE
/** A claim older than this is stale: the responder died or hung between claim and result. */
export const CLAIM_TIMEOUT_MS = 2 * MINUTE

/** Open states a closure from T3 may end directly. 'claiming' is left to the responder. */
export const CLOSABLE_STATES = Object.freeze(REQUEST_STATES.open.filter(s => s !== 'claiming'))
/** States of a request whose card has not reached Telegram yet. */
export const UNSENT_STATES = Object.freeze(['created', 'queued', 'sending'])
/** Web defaults when an approval lists no options (ComposerPendingApprovalActions.tsx:27-41). */
export const DEFAULT_DECISIONS = Object.freeze(['cancel', 'decline', 'acceptForSession', 'accept'])

/**
 * Same classes as router.requestClass, from a store row.
 * @returns {'approval'|'question'|'plan'|'soft'|'secret'}
 */
export function classOf(req) {
  if (!req) return 'approval'
  if (req.source === 'secret' || req.kind === 'secret') return 'secret'
  if (req.source === 'plan' || req.kind === 'plan') return 'plan'
  if (req.source === 'soft' || req.kind === 'soft') return 'soft'
  if (req.kind === 'user_input' || req.kind === 'telegram_ask' || req.source === 'mcp_ask') return 'question'
  return 'approval'
}

/**
 * Where a request ends when T3 says it is no longer open.
 * @param {string} source runtime | plan | secret
 * @param {{ status?: string }} closure
 * @returns {{ state: string, by: string }|null} null = T3 still has it open
 */
export function closedStateFor(source, closure) {
  const status = closure?.status ?? 'gone'
  if (status === 'pending' || status === 'active') return null
  // 'sync' marks closures we inferred (the request vanished): if T3 shows it again, it is reopened.
  if (status === 'gone') return { state: 'cancelled', by: 'sync' }
  if (source === 'plan') {
    if (status === 'completed') return { state: 'done', by: 'pc' }
    if (status === 'superseded') return { state: 'superseded', by: 't3' }
    return { state: 'cancelled', by: 'sync' }
  }
  if (source === 'secret') {
    if (status === 'resolved') return { state: 'done', by: 'pc' }
    return { state: 'cancelled', by: 'pc' }
  }
  if (status === 'resolved') return { state: 'done', by: 'pc' }
  if (status === 'expired') return { state: 'expired', by: 't3' }
  if (status === 'cancelled') return { state: 'cancelled', by: 't3' }
  return { state: 'cancelled', by: 'sync' }
}

/** A short, plain answer text from T3's answers record (string | string[] | {answers: string[]} per question). */
export function answerSummary(answers) {
  if (!answers || typeof answers !== 'object') return null
  const parts = []
  for (const value of Object.values(answers)) {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value.answers : value
    if (Array.isArray(v)) parts.push(v.map(String).filter(Boolean).join(', '))
    else if (v !== null && v !== undefined && String(v).trim()) parts.push(String(v))
  }
  const text = parts.filter(Boolean).join('; ').trim()
  return text || null
}

/**
 * What the closed card should say (render.closedCard `state`), or null when there is no card to close (soft
 * questions live on the done card; a secret notice has no buttons).
 * @param {object} req store row after the transition
 */
export function cardStateFor(req) {
  const cls = classOf(req)
  if (cls === 'soft' || cls === 'secret') return null
  switch (req.state) {
    case 'done': {
      if (req.resolved_by === 'telegram') {
        const r = req.resolution_json ?? {}
        if (cls === 'approval') return r.decision === 'accept' ? 'approved' : 'declined'
        if (cls === 'plan') return r.revised ? 'planRevised' : 'planAccepted'
        return r.restPc ? 'restPc' : 'answered'
      }
      if (cls === 'question') return 'answeredPc'
      if (cls === 'plan') return 'planAccepted'
      return 'decidedPc'
    }
    case 'expired':
      return 'expired'
    case 'superseded':
      return 'superseded'
    case 'undeliverable':
      return 'undeliverable'
    default:
      return 'cancelled'
  }
}

/**
 * @typedef {{ type: 'opened', request: object, detail: object, created: boolean, reopened: boolean }
 *   | { type: 'changed', request: object, detail: object }
 *   | { type: 'closed', request: object, previous: string, card: { state: string, answer: string|null, via: 'pc'|'telegram'|null, at: number }|null }} Effect
 */

/**
 * @param {object} deps
 * @param {object} deps.store  store.mjs
 * @param {{ now(): number }} [deps.clock]
 * @param {Function|object} [deps.log]
 * @param {{ softTtlMs?: number, claimTimeoutMs?: number }} [deps.timing]
 */
export function createRequests({ store, clock = { now: () => Date.now() }, log, timing = {} } = {}) {
  if (!store) throw new TypeError('requests: store required')
  const softTtlMs = timing.softTtlMs ?? SOFT_TTL_MS
  const claimTimeoutMs = timing.claimTimeoutMs ?? CLAIM_TIMEOUT_MS
  const now = () => clock.now()
  const logger = (level, message) => {
    try {
      if (typeof log === 'function') log(level, message)
      else if (log && typeof log[level] === 'function') log[level](message)
    } catch {}
  }

  function closedEffect(row, previous) {
    const state = cardStateFor(row)
    if (!state) return { type: 'closed', request: row, previous, card: null }
    const r = row.resolution_json ?? {}
    const answer = row.resolved_by === 'telegram' ? r.answerText ?? r.note ?? null : answerSummary(r.answers)
    const via = row.resolved_by === 'telegram' ? 'telegram' : row.resolved_by === 'pc' ? 'pc' : null
    return { type: 'closed', request: row, previous, card: { state, answer, via, at: row.resolved_at ?? now() } }
  }

  /** Moves an open request to a closed state; null when it was not in `from` (someone else won). */
  function close(req, from, state, by, resolution) {
    const row = store.transitionRequest(req.id, from, state, { resolved_at: now(), resolved_by: by, resolution_json: resolution ?? null })
    return row ? closedEffect(row, req.state) : null
  }

  function rowFor(threadId, d) {
    const approval = d.cls === 'approval'
    const decisions = approval ? (d.approval?.options?.length ? d.approval.options.map(o => o.decision) : [...DEFAULT_DECISIONS]) : null
    return {
      thread_id: threadId,
      source: d.source,
      t3_request_id: d.t3Id,
      kind: d.kind,
      blocking: d.blocking !== false,
      // Plans take text too ("umsetzen" or a revision); approvals and secrets never take text.
      text_answerable: d.cls === 'question' || d.cls === 'plan',
      steps_json: d.cls === 'question' ? d.questions ?? [] : null,
      allowed_decisions_json: decisions,
    }
  }

  function onOpened(e) {
    const d = e.detail
    if (!d?.source || !d.t3Id) return []
    const { request, created } = store.openRequest(rowFor(e.threadId, d))
    if (created) return [{ type: 'opened', request, detail: d, created: true, reopened: false }]
    if (REQUEST_STATES.closed.includes(request.state)) {
      // Only closures we inferred ourselves are undone; a request answered or decided stays closed even if T3
      // still lists it for a moment.
      if (request.resolved_by !== 'sync') {
        logger('debug', `requests: ${d.key} still pending in T3 but ${request.state} here`)
        return []
      }
      const row = store.transitionRequest(request.id, request.state, 'created', { resolved_at: null, resolved_by: null, resolution_json: null, card_message_id: null })
      return row ? [{ type: 'opened', request: row, detail: d, created: false, reopened: true }] : []
    }
    // Questions can change while open (T3 re-sends the item): keep the steps current.
    if (d.cls === 'question' && JSON.stringify(request.steps_json ?? []) !== JSON.stringify(d.questions ?? [])) {
      const row = newQuestions(request, d)
      // It changed while the service was away: a card on the phone still shows the old question.
      return [request.state === 'created' ? { type: 'opened', request: row, detail: d, created: false, reopened: false } : { type: 'changed', request: row, detail: d }]
    }
    return [{ type: 'opened', request, detail: d, created: false, reopened: false }]
  }

  /** Other questions: the answers given so far belonged to the old ones. */
  function newQuestions(req, d) {
    const row = store.updateRequest(req.id, { steps_json: d.questions ?? [], step_index: 0, answers_json: null })
    noteChange(store, req, row)
    return row
  }

  function onChanged(e) {
    const d = e.detail
    const req = store.requestByT3(d.source, e.threadId, d.t3Id)
    if (!req || !REQUEST_STATES.open.includes(req.state)) return onOpened(e)
    const patch = rowFor(e.threadId, d)
    // Approvals and plans keep the card inputs the notifier stored (notifier.cardInputs); only questions carry
    // their steps here.
    if (d.cls === 'question' && JSON.stringify(req.steps_json ?? []) !== JSON.stringify(patch.steps_json)) newQuestions(req, d)
    const before = store.getRequest(req.id)
    const row = store.updateRequest(req.id, { kind: patch.kind, blocking: patch.blocking, allowed_decisions_json: patch.allowed_decisions_json })
    noteChange(store, before, row)
    return [{ type: 'changed', request: row, detail: d }]
  }

  function onClosed(threadId, key, closure) {
    const { source, t3Id } = parseRequestKey(key)
    const req = store.requestByT3(source, threadId, t3Id)
    if (!req || REQUEST_STATES.closed.includes(req.state)) return []
    const target = closedStateFor(source, closure)
    if (!target) return []
    const resolution = compactClosure(closure)
    if (req.state === 'claiming') {
      // Our own answer may be the reason it closed; the responder knows. Note it for resolve()/release()/sweep().
      store.updateRequest(req.id, { resolution_json: { ...(req.resolution_json ?? {}), t3Closed: resolution } })
      return []
    }
    const effect = close(req, CLOSABLE_STATES, target.state, target.by, resolution)
    return effect ? [effect] : []
  }

  function compactClosure(closure) {
    const out = { status: closure?.status ?? 'gone' }
    if (closure?.decision) out.decision = closure.decision
    if (closure?.answers) out.answers = closure.answers
    return out
  }

  function closeThread(threadId, status = 'gone') {
    const effects = []
    for (const req of store.listOpenRequests({ threadId })) {
      if (req.state === 'claiming') continue
      const target = req.source === 'soft' ? { state: 'cancelled', by: 'sync' } : closedStateFor(req.source, { status })
      if (!target) continue
      const effect = close(req, CLOSABLE_STATES, target.state, target.by, { status })
      if (effect) effects.push(effect)
    }
    return effects
  }

  /** The user wrote to the thread or a new run started: an earlier soft question has been moved past (5.6). */
  function endSoft(threadId) {
    const effects = []
    for (const req of store.listOpenRequests({ threadId })) {
      if (req.source !== 'soft') continue
      const effect = close(req, CLOSABLE_STATES, 'done', 'pc', { status: 'moved_on' })
      if (effect) effects.push(effect)
    }
    return effects
  }

  const api = {
    classOf,
    cardStateFor,

    get(id) {
      return store.getRequest(id)
    },

    /** Keys the watcher should treat as already known for a thread (its `seed`). Soft questions have no T3 side. */
    openKeys(threadId) {
      return store
        .listOpenRequests({ threadId })
        .filter(r => r.t3_request_id && (r.source === 'runtime' || r.source === 'plan' || r.source === 'secret'))
        .map(r => requestKey(r.source, r.t3_request_id))
    },

    /**
     * Applies a watcher event to the store.
     * @param {object} event WatcherEvent
     * @returns {Effect[]}
     */
    apply(event) {
      switch (event?.type) {
        case 'request.opened':
          return onOpened(event)
        case 'request.changed':
          return onChanged(event)
        case 'request.closed':
          return onClosed(event.threadId, event.key, event.closure)
        case 'thread.removed':
          return closeThread(event.threadId, 'gone')
        case 'synced': {
          // Threads the store still has open requests for but T3 no longer lists at all.
          const alive = new Set(event.threadIds ?? [])
          const threads = new Set(store.listOpenRequests().map(r => r.thread_id))
          return [...threads].filter(id => !alive.has(id)).flatMap(id => closeThread(id, 'gone'))
        }
        case 'user.message':
        case 'run.started':
          return endSoft(event.threadId)
        default:
          return []
      }
    },

    /**
     * A soft question (5.6): the done card ends with a real question. It is answerable by text for 24 h and ends
     * with the next user message or run. Earlier soft questions of the thread are superseded.
     * @returns {object|null} the request row
     */
    openSoft({ threadId, runId, question }) {
      if (!threadId || !runId) return null
      for (const old of store.listOpenRequests({ threadId })) {
        if (old.source === 'soft' && old.t3_request_id !== String(runId)) close(old, CLOSABLE_STATES, 'superseded', 'sync', { status: 'superseded' })
      }
      const { request } = store.openRequest({
        thread_id: threadId,
        source: 'soft',
        t3_request_id: String(runId),
        kind: 'soft',
        blocking: false,
        text_answerable: true,
        steps_json: question ? [{ question: String(question) }] : null,
        state: 'open',
        expires_at: now() + softTtlMs,
      })
      return request
    },

    /** The card was handed to the outbox. created → queued. */
    cardQueued(id) {
      return store.transitionRequest(id, 'created', 'queued')
    },

    /**
     * The card reached Telegram. → open with its message id. If the request closed while the card was on its way,
     * the message id is still stored so the card can be closed, and `closedMeanwhile` says so.
     * @returns {{ request: object|null, closedMeanwhile: boolean, effect: Effect|null }}
     */
    cardSent(id, messageId) {
      const mid = Number(messageId)
      const row = store.transitionRequest(id, UNSENT_STATES, 'open', Number.isSafeInteger(mid) ? { card_message_id: mid } : {})
      if (row) return { request: row, closedMeanwhile: false, effect: null }
      const req = store.getRequest(id)
      if (!req) return { request: null, closedMeanwhile: false, effect: null }
      const updated = Number.isSafeInteger(mid) ? store.updateRequest(id, { card_message_id: mid }) : req
      if (REQUEST_STATES.closed.includes(updated.state)) return { request: updated, closedMeanwhile: true, effect: closedEffect(updated, updated.state) }
      return { request: updated, closedMeanwhile: false, effect: null }
    },

    /**
     * The card could not be sent. final → undeliverable (plan 5.11); otherwise back to created, so the notifier
     * offers it again (for example when the user goes away later).
     */
    cardFailed(id, { final = true } = {}) {
      if (final) return store.transitionRequest(id, UNSENT_STATES, 'undeliverable', { resolved_at: now(), resolved_by: 'system' })
      return store.transitionRequest(id, ['queued', 'sending'], 'created')
    },

    /** Records whether the card had to hide secrets (the router never lets a typed "ja" approve those). */
    markRedacted(id, redacted) {
      const req = store.getRequest(id)
      if (!req || Boolean(req.redacted) === Boolean(redacted)) return req
      return store.updateRequest(id, { redacted: Boolean(redacted) })
    },

    /** Step progress of a multi-question card (responder). */
    update(id, patch) {
      return store.updateRequest(id, patch)
    },

    /**
     * open → claiming. Exactly one of several simultaneous answers gets the row.
     * @returns {object|null} the claimed row, or null when it was not open (answered elsewhere, closed, claimed)
     */
    claim(id) {
      return store.transitionRequest(id, 'open', 'claiming', { resolution_json: { claimedAt: now() } })
    },

    /**
     * The responder gives a claim back (T3 failed transiently). If T3 closed the request meanwhile, it is closed
     * instead of reopened. @returns {{ request: object|null, effects: Effect[] }}
     */
    release(id) {
      const req = store.getRequest(id)
      if (!req || req.state !== 'claiming') return { request: req, effects: [] }
      const noted = req.resolution_json?.t3Closed
      if (noted) {
        const target = closedStateFor(req.source, noted)
        if (target) {
          const effect = close(req, 'claiming', target.state, target.by, noted)
          return { request: effect?.request ?? store.getRequest(id), effects: effect ? [effect] : [] }
        }
      }
      return { request: store.transitionRequest(id, 'claiming', 'open', { resolution_json: null }), effects: [] }
    },

    /**
     * Our answer went through: claiming → done (telegram). resolution is stored for the closed card:
     * { decision?, answerText?, note?, revised?, restPc? }.
     * @returns {Effect|null}
     */
    resolve(id, resolution = {}) {
      const req = store.getRequest(id)
      if (!req) return null
      const { t3Closed, claimedAt, ...rest } = req.resolution_json ?? {}
      return close(req, 'claiming', 'done', 'telegram', { ...rest, ...resolution })
    },

    /**
     * T3 refused our answer because the request is no longer open (respondFailureReason 'closed' / 'not-found'):
     * the PC was first. Works from claiming and from any open state.
     * @returns {Effect|null}
     */
    closedElsewhere(id, { status = 'resolved' } = {}) {
      const req = store.getRequest(id)
      if (!req || REQUEST_STATES.closed.includes(req.state)) return null
      const noted = req.resolution_json?.t3Closed
      const closure = noted ?? { status }
      const target = closedStateFor(req.source, closure) ?? { state: 'done', by: 'pc' }
      return close(req, REQUEST_STATES.open, target.state, target.by, closure)
    },

    /**
     * Expiry and stale claims. Expired: any open request whose expires_at passed (soft questions after 24 h).
     * A claim older than claimTimeoutMs is closed when T3 already reported the request closed (the PC was first,
     * our dispatch never came back), else given back to 'open'.
     * @returns {Effect[]}
     */
    sweep(at = now()) {
      const effects = []
      for (const req of store.listRequests({ state: CLOSABLE_STATES, expiresBefore: at })) {
        const effect = close(req, CLOSABLE_STATES, 'expired', 'timeout', { status: 'expired' })
        if (effect) effects.push(effect)
      }
      for (const req of store.listRequests({ state: 'claiming' })) {
        const claimedAt = Number(req.resolution_json?.claimedAt ?? 0)
        if (at - claimedAt < claimTimeoutMs) continue
        const res = api.release(req.id)
        effects.push(...res.effects)
        logger('warn', `requests: claim on ${req.id} timed out`)
      }
      return effects
    },
  }
  return api
}
