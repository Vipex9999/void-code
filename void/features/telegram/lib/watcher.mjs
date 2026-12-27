// Turns T3's shell stream into per-thread events the Telegram side can act on: a request opened, changed or
// closed, a plan proposed, a run started or finished (with outcome, duration and the last answer), a thread
// renamed, archived or removed.
//
// Why a diff and not T3's own events: the shell stream (orchestration.subscribeShell, via t3client.mjs) is the only
// subscription that covers every thread at once, and it carries state, not events. So the watcher keeps the last
// state it processed per thread and emits the difference. That also makes reconnects cheap: a fresh snapshot is
// just another state to diff against, so nothing that was already reported is reported again.
//
// What the shell does not carry (phase0/verify_t3-runtime-events.md):
// - message text (`latestVisibleMessage` is always null): the last answer of a finished run is read with
//   getThreadProjection(['messages']).
// - every pending request: the shell shows ONE (approvals before questions, newest first), so whenever that
//   summary or the run state moves, the full set is read with getThreadProjection(['runtimeRequests',
//   'turnItems', 'plans']) and diffed by key.
// - secret/link cards are only visible as a shell summary with userOnly:true; their id is a turn item id.
//
// Ordering: every thread has one serial "pump". A step diffs the newest shell row against the last processed one,
// fetches what it needs, then emits in this order: shell events (renamed, archived, user message), request.closed,
// run.finished, run.started, request.opened/changed. Updates that arrive while a step waits are coalesced into the
// next step (the diff is always against the last processed state, so a run that started and ended in between is
// still seen by its id). Nothing is emitted for a step whose thread was removed meanwhile.
//
// Restarts: run state per thread can be kept in a small `memory` (kv-backed in the service, see createKvMemory),
// so a run that finished while the service was down is reported once (`late: true`), and a run already reported is
// never reported again. The same memory keeps "pending" runs: a run the shell stopped showing (a follow-up was
// queued, so latestRunId moved on) while T3 still had it working. Nothing else tracks such a run any more, so the
// watcher re-reads `runs` on later updates of that thread until the run ends, and then reports it with its own
// answer. Requests the store already knows are passed in through `seed`, so after a restart the
// watcher reports their real closure (answered at the PC, expired, ...) instead of silently forgetting them.

/** Run states that are still working (orchestrationV2.ts:2729-2735). */
export const LIVE_STATUSES = Object.freeze(['preparing', 'queued', 'starting', 'running', 'waiting'])
/** Run states that end a run. */
export const TERMINAL_STATUSES = Object.freeze(['completed', 'interrupted', 'failed', 'cancelled', 'rolled_back'])
/** Projection slices needed to describe every pending request. */
export const REQUEST_FIELDS = Object.freeze(['runtimeRequests', 'turnItems', 'plans'])

export const DEFAULT_WATCHER_TIMING = Object.freeze({
  detailsDelayMs: 150, // a burst of shell updates (status, request, plan) becomes one projection read
  retryMs: 3_000, // first retry of a failed projection read; doubles per attempt
  maxFetchAttempts: 4, // after this the step is emitted with what is known and the thread is marked stale
  staleRetryMs: 60_000, // a stale thread is read again after this (or at once when a newer row arrives)
  removeGraceMs: 2_000, // thread.removed from one list is often followed by thread.updated in the other
  multiPendingRefreshMs: 5_000, // with several pending requests, a non-shown one can close silently: re-read then
  staleFinishMs: 60 * 60_000, // finishes older than this (late after a restart) are recorded but not reported
  pendingRecheckMs: 5_000, // a replaced run still working is re-read at most this often (at once when the run state moves)
  pendingRunMaxMs: 24 * 60 * 60_000, // a replaced run whose end is never seen is given up after this
})

/** Replaced runs kept per thread while their end is unknown; the oldest is given up first. */
const MAX_PENDING_RUNS = 16
/** Run ids whose finish was reported or deliberately dropped, kept per thread so no path reports one twice. */
const MAX_REPORTED_RUNS = 32

const LIVE = new Set(LIVE_STATUSES)
const TERMINAL = new Set(TERMINAL_STATUSES)
const RATE_LIMIT_CODE = /rate.?limit|usage.?limit|quota|too.?many.?requests|\b429\b/i
// T3 continues a limited thread by itself; a try that ends this soon at the limit was only refused, it did not work.
const REFUSED_WITHIN_MS = 2 * 60_000
// T3 tries a refused continuation again 2, 5 and 15 minutes later; refused the fourth time in a row, it stops
// (REFUSED_CONTINUATION_BACKOFF_MINUTES, backport 0203).
const REFUSALS_UNTIL_GIVEN_UP = 4

// ---- small pure helpers ----

/** ISO string (T3 DateTimeUtc on the wire) or number → epoch ms, else null. */
export function toMs(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const n = Date.parse(String(value))
  return Number.isNaN(n) ? null : n
}

const arr = v => (Array.isArray(v) ? v : [])
const str = v => (typeof v === 'string' ? v : v == null ? null : String(v))

/** Key of a request across modules: `<source>:<t3 id>`; source is runtime | plan | secret. */
export function requestKey(source, id) {
  return `${source}:${id}`
}

/** '<source>:<id>' → { source, t3Id }; ids may themselves contain ':'. */
export function parseRequestKey(key) {
  const s = String(key ?? '')
  const i = s.indexOf(':')
  return i < 0 ? { source: s, t3Id: '' } : { source: s.slice(0, i), t3Id: s.slice(i + 1) }
}

/**
 * The part of a shell row the Telegram side reads. Project fields are resolved when read (projects can be renamed
 * independently of threads).
 * @param {object} shell ThreadShell
 * @param {'active'|'archive'} [location]
 */
export function threadInfo(shell, location = 'active') {
  const status = typeof shell?.status === 'string' ? shell.status : 'idle'
  const p = shell?.pendingRuntimeRequest
  return {
    id: shell.id,
    title: str(shell.title) ?? '',
    projectId: str(shell.projectId),
    provider: str(shell.providerInstanceId),
    model: str(shell.modelSelection?.model),
    runtimeMode: str(shell.runtimeMode),
    interactionMode: str(shell.interactionMode),
    worktreePath: str(shell.worktreePath),
    status,
    live: LIVE.has(status),
    archived: location === 'archive' || Boolean(shell.archivedAt),
    deleted: Boolean(shell.deletedAt),
    // Subagent children still get cards; the router leaves them out of free-text routing. T3 marks them two ways
    // (contracts isDelegatedAppThread): delegatedFrom (a delegated task) or lineage.relationshipToParent "subagent"
    // (a provider's own child, which cannot even take a message). The recorded shell rows of 0.1.15 carry lineage
    // on every row and delegatedFrom only on delegated ones.
    subagent: shell.delegatedFrom != null || shell.lineage?.relationshipToParent === 'subagent',
    runId: str(shell.latestRunId),
    finishedAt: toMs(shell.latestRunCompletedAt),
    pending: p && p.id ? { id: String(p.id), kind: str(p.kind), blocking: p.blocking !== false, userOnly: p.userOnly === true } : null,
    hasPlan: shell.hasActionableProposedPlan === true,
    // latestUserMessageAt moves for every user-role message, also ones an agent or an MCP tool wrote into the
    // thread; latestUserAuthoredMessageAt (sent by 0.1.15, see recorded/shell-thread-updated.json) only for what a
    // person typed. When T3 sends the field it is the truth, even when null; older rows fall back to the other one.
    latestUserMessageAt: toMs(shell.latestUserAuthoredMessageAt !== undefined ? shell.latestUserAuthoredMessageAt : shell.latestUserMessageAt),
    updatedAt: toMs(shell.updatedAt),
  }
}

/**
 * How a run ended, from its status and (only when the shell row still shows that run) the shell's error fields.
 * A usage limit is `failed` + lastErrorClass usage_limit (orchestrationV2ThreadError.ts:106-115); providers that
 * report a rate limit as a provider error are recognised by their error code.
 * @returns {{ outcome: string, error?: object, limit?: object }}
 */
export function classifyOutcome(status, shell = null) {
  if (status === 'failed') {
    const cls = shell?.lastErrorClass ?? null
    if (cls === 'usage_limit' || RATE_LIMIT_CODE.test(String(shell?.lastErrorCode ?? ''))) {
      // The recovery may still be the one of the run before; and a reset that lies before the end of this run is the
      // provider repeating the old one, no time to wait for (T3: usageLimitNoticeResetAt).
      const recovery = shell?.limitRecovery ?? null
      const own = recovery && (recovery.runId == null || recovery.runId === shell.latestRunId) ? recovery : null
      const end = toMs(shell?.latestRunCompletedAt)
      const ahead = value => {
        const ms = toMs(value)
        return ms != null && (end == null || ms > end) ? ms : null
      }
      return {
        outcome: 'limit',
        limit: { resetAt: ahead(shell?.usageLimitResetAt) ?? ahead(own?.resetAt), autoResume: own?.autoResume === true },
      }
    }
    return { outcome: 'failed', error: { errorClass: cls, message: str(shell?.lastError), code: str(shell?.lastErrorCode) } }
  }
  if (TERMINAL.has(status)) return { outcome: status }
  return { outcome: 'unknown' }
}

const runsById = projection => new Map(arr(projection?.runs).filter(Boolean).map(r => [String(r.id), r]))

/** The ids of the runs this one continued after a usage limit, newest first. */
function continuedRuns(runs, runId) {
  const chain = []
  for (let id = str(runs.get(runId)?.usageLimitContinuationOfRunId); id && id !== runId && !chain.includes(id) && chain.length < 10; id = str(runs.get(id)?.usageLimitContinuationOfRunId)) chain.push(id)
  return chain
}

/**
 * The runs this one only tried to continue, newest first: after a usage limit T3 goes on by itself, and when the
 * provider still refuses, it tries again up to three times, each time as a new run that ends at the same limit. Empty
 * for a run that is no such try, that worked for a while, or that ran into a limit with a later reset: a new limit.
 */
function refusedRuns(projection, runId, shell, end) {
  const runs = runsById(projection)
  const run = runs.get(runId)
  const began = toMs(run?.startedAt) ?? toMs(run?.requestedAt)
  if (!run?.usageLimitContinuationOfRunId || (toMs(shell?.usageLimitResetAt) ?? 0) > end || (began != null && end - began > REFUSED_WITHIN_MS)) return []
  return continuedRuns(runs, runId)
}

/** A run T3 counts as a refused try: a continuation that ended at a usage limit with no later reset. */
function refusedTry(projection, run) {
  if (!run?.usageLimitContinuationOfRunId || run.status !== 'failed') return false
  const failure = arr(projection?.turnItems)
    .filter(i => i && i.type === 'error' && i.status === 'failed' && String(i.runId) === String(run.id) && (run.rootNodeId == null || i.nodeId === run.rootNodeId))
    .sort((a, b) => (toMs(a.updatedAt) ?? 0) - (toMs(b.updatedAt) ?? 0) || Number(a.ordinal ?? 0) - Number(b.ordinal ?? 0))
    .at(-1)?.failure
  return failure?.class === 'usage_limit' && !((toMs(failure.resetAt) ?? 0) > (toMs(run.completedAt) ?? toMs(run.requestedAt) ?? 0))
}

/**
 * The runs before this one, newest first, when T3 has given up going on by itself: this run and the three before it
 * were all refused tries, so no further one is planned (T3: usageLimitRecoveryResetAt). Null otherwise, also when
 * the projection lacks what it takes to know.
 */
function givenUpAfter(projection, runId) {
  const runs = runsById(projection)
  const chain = continuedRuns(runs, runId)
  const tries = [runId, ...chain].slice(0, REFUSALS_UNTIL_GIVEN_UP)
  return tries.length === REFUSALS_UNTIL_GIVEN_UP && tries.every(id => refusedTry(projection, runs.get(id))) ? chain : null
}

function normalizeQuestion(q) {
  return {
    id: str(q?.id),
    header: str(q?.header) ?? '',
    question: str(q?.question) ?? '',
    options: arr(q?.options).filter(Boolean).map(o => ({
      label: str(o.label) ?? '',
      description: str(o.description) ?? '',
      ...(o.value !== undefined && o.value !== null ? { value: String(o.value) } : {}),
    })),
    ...(q?.multiSelect === true ? { multiSelect: true } : {}),
    ...(Number.isFinite(q?.minSelections) ? { minSelections: q.minSelections } : {}),
    ...(typeof q?.allowCustomAnswer === 'boolean' ? { allowCustomAnswer: q.allowCustomAnswer } : {}),
    ...(typeof q?.required === 'boolean' ? { required: q.required } : {}),
  }
}

/**
 * @typedef {object} RequestDetail everything a card needs about one open request
 * @property {string} key            `<source>:<t3Id>`
 * @property {'runtime'|'plan'|'secret'} source
 * @property {string} t3Id           runtime request id, plan id, or turn item id (secret/link card)
 * @property {string} kind           T3 RuntimeRequestKind, or 'plan' / 'secret'
 * @property {'question'|'approval'|'plan'|'secret'} cls
 * @property {boolean} blocking      false = async question (responseCapability "message"); the run keeps going
 * @property {string|null} [capability]  'live' | 'message' | 'not_resumable'
 * @property {boolean} [supportsFeedback] decline may carry a note
 * @property {number|null} createdAt
 * @property {string|null} runId
 * @property {boolean} complete      false when the turn item was not projected yet (no texts)
 * @property {object[]} [questions]  normalized UserInputQuestion[]
 * @property {{ requestKind: string, prompt: string|null, reason: string|null, appName: string|null,
 *   options: { decision: string, label: string|null }[], fullAccessOverride: string|null }} [approval]
 * @property {string} [markdown]     plan text
 */

/**
 * Every request of a thread that waits for the user, from a projection (runtimeRequests + turnItems + plans) and
 * the shell row (secret/link cards are only reliable there).
 * @param {object} projection
 * @param {object} [shell]
 * @returns {Map<string, RequestDetail>}
 */
export function describeOpenRequests(projection, shell = null) {
  const out = new Map()
  const items = arr(projection?.turnItems)
  const byRequest = new Map()
  for (const it of items) {
    if (it && it.requestId && (it.type === 'approval_request' || it.type === 'user_input_request')) byRequest.set(String(it.requestId), it)
  }
  for (const r of arr(projection?.runtimeRequests)) {
    if (!r || r.status !== 'pending' || !r.id) continue
    const id = String(r.id)
    const item = byRequest.get(id) ?? null
    const cap = r.responseCapability ?? {}
    const isQuestion = r.kind === 'user_input' || item?.type === 'user_input_request'
    /** @type {RequestDetail} */
    const d = {
      key: requestKey('runtime', id),
      source: 'runtime',
      t3Id: id,
      kind: str(r.kind) ?? (isQuestion ? 'user_input' : 'permission'),
      cls: isQuestion ? 'question' : 'approval',
      blocking: cap.type !== 'message',
      capability: str(cap.type),
      supportsFeedback: cap.type === 'live' && cap.supportsFeedback === true,
      createdAt: toMs(r.createdAt),
      runId: str(item?.runId),
      complete: Boolean(item),
    }
    if (isQuestion) d.questions = arr(item?.questions).map(normalizeQuestion)
    else {
      d.approval = {
        requestKind: str(item?.requestKind) ?? d.kind,
        prompt: str(item?.prompt),
        reason: str(item?.reason),
        appName: str(item?.appName),
        options: arr(item?.options).filter(o => o && o.decision).map(o => ({ decision: String(o.decision), label: str(o.label) })),
        fullAccessOverride: str(item?.fullAccessOverride),
      }
    }
    out.set(d.key, d)
  }

  // Secret and link cards: never relayed, only announced (spec decision 4). A secret card waits while its run is
  // live; the shell's own rule for link cards needs data we do not read, so those count only while the shell
  // shows them (ProjectionStore.ts:2009-2029).
  const live = shell && LIVE.has(shell.status)
  const liveRuns = new Set([shell?.latestRunId, shell?.activeRunId].filter(Boolean).map(String))
  for (const it of items) {
    if (it?.type !== 'secret_request' || it.status !== 'waiting' || !it.id) continue
    if (!live || !liveRuns.has(String(it.runId))) continue
    const id = String(it.id)
    out.set(requestKey('secret', id), secretDetail(id, toMs(it.startedAt ?? it.updatedAt), str(it.runId)))
  }
  const p = shell?.pendingRuntimeRequest
  if (p?.userOnly === true && p.id) {
    const id = String(p.id)
    if (!out.has(requestKey('secret', id))) out.set(requestKey('secret', id), secretDetail(id, toMs(p.createdAt), str(shell?.latestRunId)))
  }

  for (const pl of arr(projection?.plans)) {
    if (!pl || pl.kind !== 'proposed_plan' || pl.status !== 'active' || !pl.id) continue
    const id = String(pl.id)
    out.set(requestKey('plan', id), {
      key: requestKey('plan', id),
      source: 'plan',
      t3Id: id,
      kind: 'plan',
      cls: 'plan',
      blocking: false,
      createdAt: toMs(pl.createdAt ?? pl.updatedAt),
      runId: str(pl.runId),
      complete: true,
      markdown: str(pl.markdown) ?? '',
    })
  }
  return out
}

function secretDetail(id, createdAt, runId) {
  return { key: requestKey('secret', id), source: 'secret', t3Id: id, kind: 'secret', cls: 'secret', blocking: true, createdAt, runId, complete: true }
}

/**
 * How a request that is no longer open ended, read from a projection.
 * status: 'resolved' | 'expired' | 'cancelled' (runtime), 'completed' | 'superseded' | 'draft' (plan),
 * 'resolved' | 'declined' | 'cancelled' (secret/link), 'pending' (still open), or 'gone' (not in the projection).
 * @returns {{ status: string, decision?: string|null, answers?: object|null }}
 */
export function closureOf(key, projection) {
  const { source, t3Id } = parseRequestKey(key)
  if (!projection) return { status: 'gone' }
  if (source === 'runtime') {
    const r = arr(projection.runtimeRequests).find(x => x && String(x.id) === t3Id)
    if (!r) return { status: 'gone' }
    return { status: String(r.status ?? 'gone'), decision: str(r.decision), answers: r.answers && typeof r.answers === 'object' ? r.answers : null }
  }
  if (source === 'plan') {
    const pl = arr(projection.plans).find(x => x && String(x.id) === t3Id)
    if (!pl) return { status: 'gone' }
    return { status: pl.status === 'active' ? 'pending' : String(pl.status ?? 'gone') }
  }
  if (source === 'secret') {
    const it = arr(projection.turnItems).find(x => x && String(x.id) === t3Id)
    if (!it) return { status: 'gone' }
    const s = it.secretStatus ?? it.linkStatus
    if (s === 'saved' || s === 'linked') return { status: 'resolved' }
    if (s === 'declined') return { status: 'declined' }
    if (s === 'cancelled' || s === 'failed') return { status: 'cancelled' }
    return { status: it.status === 'waiting' ? 'gone' : 'resolved' } // still "waiting" but no longer shown: moved past
  }
  return { status: 'gone' }
}

/**
 * The last finished assistant text of a run: from `messages` (role assistant, not streaming, same run), falling
 * back to `assistant_message` turn items. null when neither slice was read or nothing matches.
 * With a runId, an entry of another run is never taken: the newest text of an older run on a done card is a stale
 * answer presented as this run's. The whole list counts only when no runId is asked for or no entry carries one.
 */
export function lastAssistantText(projection, runId) {
  const pick = list => {
    if (!list.length) return null
    if (runId == null || !list.some(m => m.runId != null)) return list[list.length - 1]
    const own = list.filter(m => String(m.runId) === String(runId))
    return own.length ? own[own.length - 1] : null
  }
  const messages = arr(projection?.messages).filter(m => m && m.role === 'assistant' && m.streaming !== true && typeof m.text === 'string' && m.text.trim())
  const fromMessages = pick(sortByTime(messages))
  if (fromMessages) return fromMessages.text
  const items = arr(projection?.turnItems).filter(i => i && i.type === 'assistant_message' && i.streaming !== true && typeof i.text === 'string' && i.text.trim())
  return pick(sortByTime(items))?.text ?? null
}

function sortByTime(list) {
  return list
    .map((x, i) => ({ x, i, t: toMs(x.createdAt ?? x.completedAt ?? x.updatedAt) ?? 0 }))
    .sort((a, b) => a.t - b.t || (a.x.ordinal ?? a.i) - (b.x.ordinal ?? b.i))
    .map(e => e.x)
}

function fingerprint(d) {
  const { createdAt, complete, seeded, ...rest } = d
  return JSON.stringify(rest)
}

// ---- memory of runs across restarts ----

/**
 * In-process run memory (default). The service passes createKvMemory(store) so the memory survives restarts.
 * @returns {{ get(id: string): object|null, set(id: string, value: object|null): void, prune?(keep: string[]): void }}
 */
export function createMemory() {
  const map = new Map()
  return {
    get: id => map.get(id) ?? null,
    set: (id, value) => (value ? map.set(id, value) : map.delete(id)),
    prune: keep => {
      const k = new Set(keep)
      for (const id of [...map.keys()]) if (!k.has(id)) map.delete(id)
    },
  }
}

/**
 * Run memory in the store's kv table: one JSON document (`watch.runs`), cached in memory and written only when a
 * run starts or ends, so the write rate is a few per run, not per shell update.
 * @param {{ kvGet(key: string, fallback?: unknown): unknown, kvSet(key: string, value: unknown): unknown }} store
 */
export function createKvMemory(store, key = 'watch.runs') {
  let cache = null
  const load = () => {
    if (cache) return cache
    const v = store.kvGet(key, {})
    cache = v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : {}
    return cache
  }
  const save = () => {
    try {
      store.kvSet(key, Object.keys(cache).length ? cache : null)
    } catch {
      // Losing this only means a run that ends during a later downtime is not reported; never break the stream.
    }
  }
  return {
    get: id => load()[id] ?? null,
    set: (id, value) => {
      const c = load()
      if (value) c[id] = value
      else if (id in c) delete c[id]
      else return
      save()
    },
    prune: keep => {
      const c = load()
      const k = new Set(keep)
      let changed = false
      for (const id of Object.keys(c)) if (!k.has(id)) (delete c[id], (changed = true))
      if (changed) save()
    },
  }
}

// ---- the watcher ----

/**
 * @typedef {object} WatcherEvent
 * @property {string} type  'thread.renamed' {from, to} | 'thread.archived' | 'thread.unarchived' | 'thread.removed'
 *   | 'user.message' {at} | 'run.started' {runId, startedAt} | 'run.finished' (see below)
 *   | 'request.opened' {detail, resync} | 'request.changed' {detail} | 'request.closed' {key, source, t3Id, closure}
 *   | 'synced' {threadIds, open: Record<threadId, key[]>, initial}
 * @property {string} [threadId]
 * @property {number} at     epoch ms (watcher clock)
 *
 * run.finished: { runId, status, outcome: 'completed'|'failed'|'limit'|'interrupted'|'cancelled'|'rolled_back'|'unknown',
 *   startedAt, completedAt, durationMs, stopRequested, text (last answer, null when unknown), textKnown,
 *   error?: {errorClass, message, code}, limit?: {resetAt, autoResume, refused?: string[], gaveUp?: string[]}, late (finished while we were not watching) }
 */

/**
 * @param {object} deps
 * @param {{ onShell(cb: Function): Function, getThreadProjection(id: string, fields?: string[]): Promise<object>,
 *   onState?(cb: Function): Function, state?: string }} deps.t3   t3client.mjs (or a fake)
 * @param {{ now(): number, setTimeout: Function, clearTimeout: Function }} [deps.clock]
 * @param {Function|object} [deps.log]
 * @param {ReturnType<typeof createMemory>} [deps.memory]
 * @param {(threadId: string) => string[]} [deps.seed]  request keys the store still has open for a thread
 * @param {(threadId: string, runId: string) => boolean} [deps.isMuted]  a run that Cloud Sync brought from another PC,
 *   where it was reported already
 * @param {Partial<typeof DEFAULT_WATCHER_TIMING>} [deps.timing]
 */
export function createWatcher({ t3, clock = globalThis, log, memory = createMemory(), seed = null, isMuted = () => false, timing = {} } = {}) {
  if (!t3 || typeof t3.onShell !== 'function' || typeof t3.getThreadProjection !== 'function') {
    throw new TypeError('watcher: t3 client with onShell and getThreadProjection required')
  }
  const T = { ...DEFAULT_WATCHER_TIMING, ...timing }
  const now = () => (typeof clock.now === 'function' ? clock.now() : Date.now())
  const logger = makeLogger(log)
  const listeners = new Set()
  /** @type {Map<string, object>} */
  const threads = new Map()
  const projects = new Map()
  const sleepers = new Set()
  let firstSnapshotDone = false
  let snapshotGen = 0
  let stopped = true
  let unsubShell = null
  let unsubState = null
  let lastT3State = null

  function emit(event) {
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch (err) {
        logger('error', `watcher: listener failed on ${event.type}: ${err?.message ?? err}`)
      }
    }
  }

  function sleep(ms) {
    return new Promise(resolve => {
      const entry = { resolve, handle: null }
      entry.handle = clock.setTimeout(() => {
        sleepers.delete(entry)
        resolve()
      }, Math.max(0, ms))
      sleepers.add(entry)
    })
  }

  function newThreadState(id, initial) {
    const st = {
      id,
      initial, // seen in the first snapshot after start: a baseline, not news
      latest: null,
      location: 'active',
      processed: null, // last processed shell row
      info: null,
      run: null, // { id, live, startedAt, wake, late }
      // runId → { runId, startedAt, since, late }: replaced runs T3 still showed working (or that could not be
      // read); re-read on later updates until they end. Persisted with the run memory.
      pendingRuns: new Map(),
      pendingDue: false, // a timer asks for the pending runs to be read again
      pendingTimer: null, // { due, handle }
      lastPendingCheckAt: 0,
      reported: [], // run ids already reported (or dropped on purpose), newest last
      memo: null, // JSON of the last run memory written for this thread
      open: new Map(), // key → RequestDetail (or a seeded stub)
      stale: false, // the last projection read failed; the open set may be outdated
      retryDue: false,
      failures: 0,
      lastMultiRefreshAt: 0,
      removeTimer: null,
      staleTimer: null,
      running: null,
      removed: false,
    }
    // Replaced runs still waiting for their end when the service stopped: they are read again on the first step.
    let m = null
    try {
      m = memory.get(id)
    } catch {}
    if (m && m.pending && typeof m.pending === 'object') {
      for (const [runId, p] of Object.entries(m.pending)) {
        if (!runId || !p || typeof p !== 'object') continue
        st.pendingRuns.set(runId, { runId, startedAt: Number.isFinite(p.startedAt) ? p.startedAt : null, since: Number.isFinite(p.since) ? p.since : now(), late: p.late === true })
      }
    }
    // What memory holds now, so the first step clears a record that no longer applies instead of keeping it.
    if (m) st.memo = JSON.stringify(m)
    if (typeof seed === 'function') {
      let keys = []
      try {
        keys = arr(seed(id))
      } catch (err) {
        logger('warn', `watcher: seed failed for ${id}: ${err?.message ?? err}`)
      }
      for (const key of keys) {
        const { source, t3Id } = parseRequestKey(key)
        if (t3Id) st.open.set(key, { key, source, t3Id, seeded: true })
      }
    }
    return st
  }

  // ---- shell stream ----

  function onShell(item) {
    if (stopped || !item || typeof item !== 'object') return
    try {
      switch (item.kind) {
        case 'snapshot':
          // A snapshot WITH resolvedRepositoryIdentityRoots is no snapshot of the threads: T3 sends it right after
          // the real one (and later on its own) to update the repository identity of some projects, with
          // threads: [] (ShellStream.ts enrichmentSnapshotItem; client-runtime shellReducer.ts: "metadata-only,
          // structure and sequence never change"). Taken as a full snapshot it removed every thread (seen in the
          // packaged app: the picker had no thread, and a later refresh would close every open card as "gone").
          if (item.resolvedRepositoryIdentityRoots !== undefined) {
            for (const p of arr(item.snapshot?.projects)) if (p?.id) projects.set(String(p.id), { ...(projects.get(String(p.id)) ?? {}), ...p })
          } else {
            applySnapshot(item.snapshot ?? {})
          }
          break
        case 'thread.updated':
          if (item.thread?.id) upsert(item.thread, item.location === 'archive' ? 'archive' : 'active', false)
          break
        case 'thread.removed':
          scheduleRemoval(String(item.threadId ?? ''), item.location)
          break
        case 'project.updated':
          if (item.project?.id) projects.set(String(item.project.id), item.project)
          break
        case 'project.removed':
          projects.delete(String(item.projectId ?? ''))
          break
        default:
          break // 'synchronized' and anything newer: nothing to diff
      }
    } catch (err) {
      // t3client acks the chunk after listeners ran; a bug here must not stall the stream.
      logger('error', `watcher: shell item ${item.kind} failed: ${err?.message ?? err}`)
    }
  }

  function applySnapshot(snapshot) {
    projects.clear()
    for (const p of arr(snapshot.projects)) if (p?.id) projects.set(String(p.id), p)
    const initial = !firstSnapshotDone
    firstSnapshotDone = true
    logger('debug', `watcher: snapshot with ${arr(snapshot.threads).length} threads, ${arr(snapshot.archivedThreads).length} archived`)
    const seen = new Set()
    for (const th of arr(snapshot.threads)) {
      if (!th?.id) continue
      seen.add(String(th.id))
      upsert(th, 'active', initial, true)
    }
    for (const th of arr(snapshot.archivedThreads)) {
      if (!th?.id || seen.has(String(th.id))) continue
      seen.add(String(th.id))
      upsert(th, 'archive', initial, true)
    }
    // A snapshot is complete: a thread it does not list is gone (deleted while we were disconnected).
    for (const st of [...threads.values()]) if (!seen.has(st.id)) removeNow(st)
    const gen = ++snapshotGen
    const ids = [...seen]
    Promise.all(ids.map(id => threads.get(id)?.running ?? null)).then(() => {
      if (stopped || gen !== snapshotGen) return
      const open = {}
      for (const id of ids) {
        const st = threads.get(id)
        if (st && !st.stale) open[id] = [...st.open.keys()]
      }
      try {
        memory.prune?.(ids)
      } catch {}
      emit({ type: 'synced', threadIds: ids, open, initial, at: now() })
    })
  }

  function upsert(shell, location, initial, fromSnapshot = false) {
    const id = String(shell.id)
    let st = threads.get(id)
    if (!st) {
      st = newThreadState(id, initial)
      threads.set(id, st)
    }
    if (st.removeTimer) {
      clock.clearTimeout(st.removeTimer)
      st.removeTimer = null
    }
    // A resync re-reads every thread that has (or had) something open: a non-shown request may have closed.
    if (fromSnapshot && (st.open.size || shell.pendingRuntimeRequest || shell.hasActionableProposedPlan)) st.retryDue = true
    st.latest = shell
    st.location = location
    kick(st)
  }

  function scheduleRemoval(id, location) {
    const st = threads.get(id)
    if (!st) return
    // Leaving the list it is not in (archive → active move) is not a removal.
    if (location && location !== st.location) return
    if (st.removeTimer) clock.clearTimeout(st.removeTimer)
    st.removeTimer = clock.setTimeout(() => {
      st.removeTimer = null
      removeNow(st)
    }, T.removeGraceMs)
  }

  function removeNow(st) {
    if (st.removed) return
    st.removed = true
    if (st.removeTimer) clock.clearTimeout(st.removeTimer)
    if (st.staleTimer) clock.clearTimeout(st.staleTimer)
    if (st.pendingTimer) clock.clearTimeout(st.pendingTimer.handle)
    threads.delete(st.id)
    try {
      memory.set(st.id, null)
    } catch {}
    const at = now()
    for (const [key, d] of st.open) {
      emit({ type: 'request.closed', threadId: st.id, key, source: d.source, t3Id: d.t3Id, closure: { status: 'gone' }, at })
    }
    st.open.clear()
    emit({ type: 'thread.removed', threadId: st.id, at })
  }

  function kick(st) {
    if (st.running || stopped || st.removed) return
    st.running = pump(st)
      .catch(err => logger('error', `watcher: thread ${st.id} failed: ${err?.stack ?? err}`))
      .finally(() => {
        st.running = null
        // Something arrived after the last loop check but before `running` was cleared.
        if (!stopped && !st.removed && (st.latest !== st.processed || st.retryDue || st.pendingDue)) kick(st)
      })
  }

  // ---- one step: diff, fetch, emit ----

  async function pump(st) {
    while (!stopped && !st.removed) {
      if (st.latest === st.processed && !st.retryDue && !st.pendingDue) return
      if (!st.latest) return // a pending-run timer for a thread whose first row has not arrived
      if (T.detailsDelayMs > 0 && st.processed && requestRelevant(st, threadInfo(st.latest, st.location))) {
        const before = st.latest
        await sleep(T.detailsDelayMs)
        if (stopped || st.removed) return
        if (st.latest !== before) continue // more is coming; diff once it settles
      }
      const step = diff(st, st.latest)
      let projection = null
      let fetchFailed = false
      if (step.fields.size) {
        const result = await fetchFor(st, step)
        if (result === RESTART) continue
        if (stopped || st.removed) return
        if (result === FAILED) fetchFailed = true
        else projection = result
      }
      commit(st, step, projection, fetchFailed)
    }
  }

  const RESTART = Symbol('restart')
  const FAILED = Symbol('failed')

  /** Reads the projection for a step, retrying with backoff; a newer row while waiting restarts the step. */
  async function fetchFor(st, step) {
    const fields = [...step.fields]
    for (;;) {
      try {
        const projection = await t3.getThreadProjection(st.id, fields)
        const p = projection && typeof projection === 'object' ? { ...projection, __fields: fields } : { __fields: fields }
        // A request whose turn item is not projected yet has no text: wait for it rather than sending an empty
        // card, but not forever.
        if (step.wantsRequests && st.failures + 1 < T.maxFetchAttempts) {
          const current = describeOpenRequests(p, step.shell)
          const incomplete = [...current.values()].some(d => d.complete === false && !st.open.has(d.key))
          if (incomplete) throw new Error('request details not projected yet')
        }
        st.failures = 0
        return p
      } catch (err) {
        st.failures++
        if (stopped || st.removed) return FAILED
        if (st.failures >= T.maxFetchAttempts) {
          logger('warn', `watcher: details for ${st.id} unavailable: ${err?.message ?? err}`)
          st.failures = 0
          return FAILED
        }
        await sleep(T.retryMs * 2 ** (st.failures - 1))
        if (stopped || st.removed) return FAILED
        if (st.latest !== step.shell) return RESTART
      }
    }
  }

  /** Whether a change between two infos can change the set of open requests. */
  function requestRelevant(st, next) {
    const prev = st.info
    if (!prev) return Boolean(next.pending || next.hasPlan || st.open.size)
    const a = prev.pending
    const b = next.pending
    if ((a?.id ?? null) !== (b?.id ?? null) || (a?.kind ?? null) !== (b?.kind ?? null) || (a?.userOnly ?? false) !== (b?.userOnly ?? false) || (a?.blocking ?? true) !== (b?.blocking ?? true)) return true
    if (prev.hasPlan !== next.hasPlan) return true
    const anything = st.open.size > 0 || next.pending || next.hasPlan
    if (anything && (prev.status !== next.status || prev.runId !== next.runId)) return true
    if (anything && prev.archived !== next.archived) return true
    if (st.open.size > 1 && prev.updatedAt !== next.updatedAt && now() - st.lastMultiRefreshAt >= T.multiPendingRefreshMs) return true
    return false
  }

  /** Pure with respect to `st`: computes what the newest row means, without committing it. */
  function diff(st, shell) {
    const info = threadInfo(shell, st.location)
    const prev = st.info
    const first = st.processed === null
    const shellEvents = []
    if (!first) {
      if (info.title && prev.title !== info.title) shellEvents.push({ type: 'thread.renamed', from: prev.title, to: info.title })
      if (!prev.archived && info.archived) shellEvents.push({ type: 'thread.archived' })
      if (prev.archived && !info.archived) shellEvents.push({ type: 'thread.unarchived' })
      if (info.latestUserMessageAt != null && (prev.latestUserMessageAt == null || info.latestUserMessageAt > prev.latestUserMessageAt)) {
        shellEvents.push({ type: 'user.message', at: info.latestUserMessageAt })
      }
    }
    const runStep = trackRun(st, shell, info, first)
    const pendingStep = pendingChecks(st, shell, info, first, runStep)
    // Replaced runs first: they are older than anything the newest row reports.
    const finishes = [...pendingStep.finishes, ...runStep.finishes]
    const wantsRequests = st.retryDue || st.stale || requestRelevant(st, info)
    const fields = new Set()
    if (wantsRequests) for (const f of REQUEST_FIELDS) fields.add(f)
    if (finishes.some(f => f.status === 'completed' || f.vanished)) fields.add('messages')
    // A run at its limit: `runs` says whether it only continued one that had stopped at the same limit, and with the
    // errors in `turnItems` whether T3 gave up going on.
    const atLimit = finishes.some(f => f.runId === info.runId && classifyOutcome(f.status, shell).outcome === 'limit')
    if (atLimit || finishes.some(f => f.vanished)) fields.add('runs')
    if (atLimit) fields.add('turnItems')
    return { shell, info, shellEvents, wantsRequests, fields, ...runStep, finishes, pendingChecked: pendingStep.checked, pendingSkipped: pendingStep.skipped, pendingDueSeen: st.pendingDue }
  }

  /**
   * The replaced runs (st.pendingRuns) to read again in this step. Any row of the thread may be the one that comes
   * with their end, but a long run can bring many rows, so a row that does not move the run state (other run id,
   * status or active run; the first row after a restart; a timer) reads them at most every pendingRecheckMs. A row
   * skipped that way schedules the read, so the end is never missed for want of another row.
   */
  function pendingChecks(st, shell, info, first, runStep) {
    const finishes = []
    if (!st.pendingRuns.size) return { finishes, checked: false, skipped: false }
    const prev = st.info
    const moved = first || st.pendingDue || !prev || prev.runId !== info.runId || prev.status !== info.status || str(st.processed?.activeRunId) !== str(shell.activeRunId)
    if (!moved && now() - st.lastPendingCheckAt < T.pendingRecheckMs) return { finishes, checked: false, skipped: true }
    for (const p of st.pendingRuns.values()) {
      if (p.runId === runStep.adopted || runStep.finishes.some(f => f.runId === p.runId)) continue
      // A pending run that turns out to have ended while the service was down is a late finish.
      finishes.push({ runId: p.runId, status: null, vanished: true, pending: true, guard: true, since: p.since, startedAt: p.startedAt, completedAt: null, wake: false, late: p.late || first })
    }
    return { finishes, checked: true, skipped: false }
  }

  /**
   * Run bookkeeping. A finish is reported when a run we saw live ends (same id, terminal status), when a live run
   * is replaced by another id (status read from `runs`; still working there = kept pending, see pendingChecks), and —
   * only while we are watching the thread — when a new run id is already terminal (it started and ended between two
   * updates or during a downtime we remember). `guard` marks finishes that must not repeat one already reported; a
   * same-run finish has none, because a run resumed after a usage limit legitimately ends a second time.
   *
   * A run that ended on another PC and came with Cloud Sync looks like that last case and is no news. The server knows
   * which ones it brought since it started; for one from before that, the thread counts as visited when the run ended.
   */
  function trackRun(st, shell, info, first) {
    const id = info.runId
    const wake = shell.latestRunBackgroundWake === true
    const finishes = []
    let started = null
    let run = st.run ? { ...st.run } : null
    let watching = !first
    if (first) {
      let m = null
      try {
        m = memory.get(st.id)
      } catch {}
      if (m && m.runId) {
        run = { id: String(m.runId), live: m.live === true, startedAt: m.startedAt ?? null, wake: m.wake === true }
        watching = true
      }
    }
    const late = first
    let resumed = null
    if (run && id !== run.id) {
      if (run.live) finishes.push({ runId: run.id, status: null, vanished: true, guard: true, startedAt: run.startedAt, completedAt: null, wake: run.wake, late })
      run = null
    }
    if (!id) return { run: null, finishes, started, adopted: null, resumed: null }
    const shellStart = toMs(shell.activityRunStartedAt) ?? toMs(shell.latestRunStartedAt) ?? toMs(shell.latestRunRequestedAt)
    let adopted = null
    if (!run && st.pendingRuns.has(id)) {
      // A replaced run is the thread's run again: track it as before, without announcing a second start.
      run = { id, live: true, startedAt: st.pendingRuns.get(id).startedAt ?? null, wake }
      adopted = id
    }
    if (!run) {
      run = { id, live: info.live, startedAt: shellStart, wake }
      if (info.live) {
        if (!first && !wake) started = { runId: id, startedAt: shellStart }
      } else if (watching && TERMINAL.has(info.status) && !wake) {
        const completedAt = toMs(shell.latestRunCompletedAt)
        const seen = late && completedAt != null && (toMs(shell.lastVisitedAt) ?? -Infinity) >= completedAt
        if (!seen && !isMuted(st.id, id)) finishes.push({ runId: id, status: info.status, vanished: false, guard: true, startedAt: shellStart, completedAt, wake, late })
      }
      return { run, finishes, started, adopted, resumed: null }
    }
    // Same run as before. The wake flag follows the newest row: T3 recomputes latestRunBackgroundWake for the same
    // run id, and a user message steered into a background wake makes it a run the user waits for.
    run.wake = wake
    if (run.live && info.live) {
      // activityRunStartedAt is T3's "work started" and only shown while live: the most exact duration base.
      const activity = toMs(shell.activityRunStartedAt)
      if (activity != null) run.startedAt = activity
      else if (run.startedAt == null) run.startedAt = shellStart
    } else if (run.live && !info.live) {
      finishes.push({ runId: id, status: info.status, vanished: false, startedAt: run.startedAt ?? shellStart, completedAt: toMs(shell.latestRunCompletedAt), wake, late })
      run.live = false
    } else if (!run.live && info.live) {
      run.live = true // the same run working again (e.g. resumed after a usage limit): no second start
      if (run.startedAt == null) run.startedAt = shellStart
      // It will end once more, and that end must be reportable even when it arrives as a replaced (guarded) run.
      resumed = id
    }
    return { run, finishes, started, adopted, resumed }
  }

  function commit(st, step, projection, fetchFailed) {
    const at = now()
    const threadId = st.id
    const out = []
    for (const e of step.shellEvents) out.push({ ...e, threadId, at })

    const opened = []
    if (step.wantsRequests) {
      if (projection) {
        const current = describeOpenRequests(projection, step.shell)
        for (const [key, d] of st.open) {
          if (current.has(key)) continue
          const closure = closureOf(key, projection)
          // A request reported pending again by the projection but not described (no turn item yet) stays open.
          if (closure.status === 'pending') {
            current.set(key, d)
            continue
          }
          out.push({ type: 'request.closed', threadId, key, source: d.source, t3Id: d.t3Id, closure, at })
        }
        for (const [key, d] of current) {
          const before = st.open.get(key)
          if (!before) opened.push({ type: 'request.opened', threadId, detail: d, resync: false, at })
          else if (before.seeded) opened.push({ type: 'request.opened', threadId, detail: d, resync: true, at })
          else if (fingerprint(before) !== fingerprint(d)) opened.push({ type: 'request.changed', threadId, detail: d, at })
        }
        st.open = current
        st.stale = false
        st.lastMultiRefreshAt = at
      } else if (fetchFailed) {
        markStale(st)
      }
    }
    st.retryDue = false

    const pending = new Map(st.pendingRuns)
    if (step.adopted) pending.delete(step.adopted)
    const reported = [...st.reported]
    if (step.resumed) {
      const i = reported.indexOf(step.resumed)
      if (i >= 0) reported.splice(i, 1)
    }
    const markReported = runId => {
      if (!reported.includes(runId)) reported.push(runId)
      while (reported.length > MAX_REPORTED_RUNS) reported.shift()
    }
    let unread = false
    for (const f of step.finishes) {
      if (f.guard && reported.includes(f.runId)) {
        pending.delete(f.runId)
        continue
      }
      if (f.wake) {
        pending.delete(f.runId)
        continue
      }
      const e = finishEvent(st, f, step.shell, projection, at)
      if (e && e.type === 'pending') {
        const since = f.since ?? at
        if (at - since > T.pendingRunMaxMs) {
          // Never seen ending (or never readable): give up instead of keeping it forever. An "unknown" finish
          // would not reach the phone anyway.
          logger('warn', `watcher: gave up on run ${f.runId} of ${threadId}: no end seen within ${Math.round(T.pendingRunMaxMs / 60_000)} min`)
          pending.delete(f.runId)
          markReported(f.runId)
          continue
        }
        // Still working in T3 = it did not end while we were away; an unread one keeps what was known.
        pending.set(f.runId, { runId: f.runId, startedAt: e.startedAt ?? null, since, late: e.unread ? f.late === true : false })
        if (e.unread) unread = true
        continue
      }
      pending.delete(f.runId)
      markReported(f.runId)
      if (e) out.push(e)
    }
    if (pending.size > MAX_PENDING_RUNS) {
      const oldest = [...pending.values()].sort((a, b) => a.since - b.since).slice(0, pending.size - MAX_PENDING_RUNS)
      for (const p of oldest) {
        logger('warn', `watcher: gave up on run ${p.runId} of ${threadId}: too many replaced runs pending`)
        pending.delete(p.runId)
        markReported(p.runId)
      }
    }
    if (step.started) out.push({ type: 'run.started', threadId, runId: step.started.runId, startedAt: step.started.startedAt, at })
    out.push(...opened)

    // Commit before emitting, so a listener that reads watcher.thread() sees the new state.
    st.info = step.info
    st.run = step.run
    st.processed = step.shell
    st.pendingRuns = pending
    st.reported = reported
    // A step that read `runs` for a replaced run counts as a check, also the one that made it pending.
    if (step.pendingChecked || (projection && step.finishes.some(f => f.vanished))) st.lastPendingCheckAt = at
    if (step.pendingDueSeen) st.pendingDue = false
    if (!pending.size) {
      if (st.pendingTimer) clock.clearTimeout(st.pendingTimer.handle)
      st.pendingTimer = null
    } else if (unread) {
      schedulePendingCheck(st, T.staleRetryMs)
    } else if (step.pendingSkipped) {
      schedulePendingCheck(st, T.pendingRecheckMs - (at - st.lastPendingCheckAt))
    }
    rememberRun(st)
    for (const e of out) emit(e)
  }

  /** Reads the pending runs again after `ms` (an earlier scheduled read is kept). */
  function schedulePendingCheck(st, ms) {
    const due = now() + Math.max(0, ms)
    if (st.pendingTimer) {
      if (st.pendingTimer.due <= due) return
      clock.clearTimeout(st.pendingTimer.handle)
    }
    const timer = { due, handle: null }
    timer.handle = clock.setTimeout(() => {
      if (st.pendingTimer === timer) st.pendingTimer = null
      if (stopped || st.removed || !st.pendingRuns.size) return
      st.pendingDue = true
      kick(st)
    }, Math.max(0, ms))
    st.pendingTimer = timer
  }

  function markStale(st) {
    st.stale = true
    if (st.staleTimer) clock.clearTimeout(st.staleTimer)
    st.staleTimer = clock.setTimeout(() => {
      st.staleTimer = null
      if (stopped || st.removed || !st.stale) return
      st.retryDue = true
      kick(st)
    }, T.staleRetryMs)
  }

  /** Writes the run memory of a thread when it changed: the tracked run and the replaced runs still pending. */
  function rememberRun(st) {
    const run = st.run
    let record = null
    if (run || st.pendingRuns.size) {
      record = { runId: run?.id ?? null, live: run?.live === true, startedAt: run?.startedAt ?? null, wake: run?.wake === true }
      if (st.pendingRuns.size) {
        record.pending = {}
        for (const p of st.pendingRuns.values()) record.pending[p.runId] = { startedAt: p.startedAt ?? null, since: p.since, late: p.late === true }
      }
    }
    const memo = JSON.stringify(record)
    if (memo === st.memo) return
    if (st.memo === null && record === null) return // nothing known before or now: no write
    try {
      memory.set(st.id, record)
      st.memo = memo
    } catch (err) {
      logger('warn', `watcher: run memory write failed: ${err?.message ?? err}`)
    }
  }

  /**
   * The run.finished event for a finish, null when it is not reported, or { type: 'pending', unread, startedAt }
   * for a replaced run whose end is not known yet (still working in T3, or `runs` could not be read).
   */
  function finishEvent(st, f, shell, projection, at) {
    let status = f.status
    let completedAt = f.completedAt
    let startedAt = f.startedAt
    if (f.vanished) {
      // Without a successful read of `runs` the end of a replaced run is unknown: keep it and read again later,
      // rather than reporting an "unknown" outcome nobody is told about.
      if (!projection || !arr(projection.__fields).includes('runs')) return { type: 'pending', unread: true, startedAt }
      const r = arr(projection.runs).find(x => x && String(x.id) === f.runId)
      if (r) {
        status = r.status ?? null
        completedAt = toMs(r.completedAt)
        startedAt = startedAt ?? toMs(r.workStartedAt) ?? toMs(r.startedAt) ?? toMs(r.requestedAt)
      }
      if (r?.backgroundWake === true) return null
      // T3 still sees it working (a follow-up was queued behind it): nothing else tracks it now, so keep it.
      if (status && LIVE.has(status)) return { type: 'pending', unread: false, startedAt }
    }
    if (status && LIVE.has(status)) return null
    const same = String(shell?.latestRunId ?? '') === f.runId
    const { outcome, error, limit } = classifyOutcome(status ?? 'unknown', same ? shell : null)
    const end = completedAt ?? at
    const refused = limit ? refusedRuns(projection, f.runId, shell, end) : []
    const gaveUp = limit ? givenUpAfter(projection, f.runId) : null
    // Late finishes (we were not running) and pending ones whose end we only learn now that are old news are
    // remembered, not reported.
    if ((f.late || f.pending) && at - end > T.staleFinishMs) return null
    const textKnown = Boolean(projection && Array.isArray(projection.__fields) && projection.__fields.includes('messages'))
    return {
      type: 'run.finished',
      threadId: st.id,
      runId: f.runId,
      status: status ?? 'unknown',
      outcome,
      startedAt: startedAt ?? null,
      completedAt: end,
      durationMs: startedAt != null ? Math.max(0, end - startedAt) : null,
      stopRequested: same && shell?.latestRunStopRequested === true,
      text: outcome === 'completed' && textKnown ? lastAssistantText(projection, f.runId) : null,
      textKnown,
      ...(error ? { error } : {}),
      ...(limit ? { limit: { ...limit, ...(refused.length ? { refused } : {}), ...(gaveUp ? { gaveUp } : {}) } } : {}),
      late: f.late === true,
      at,
    }
  }

  // ---- public ----

  function view(st) {
    if (!st?.info) return null
    const project = st.info.projectId ? projects.get(st.info.projectId) : null
    return {
      ...st.info,
      project: str(project?.title),
      workspaceRoot: str(project?.workspaceRoot),
      cwd: st.info.worktreePath ?? str(project?.workspaceRoot),
      runStartedAt: st.run?.live ? st.run.startedAt ?? null : null,
      openKeys: [...st.open.keys()],
      userOnlyPending: [...st.open.values()].some(d => d.source === 'secret') || st.info.pending?.userOnly === true,
    }
  }

  return {
    start() {
      if (!stopped) return
      stopped = false
      unsubShell = t3.onShell(onShell)
      if (typeof t3.onState === 'function') {
        unsubState = t3.onState(state => {
          // Back online: threads whose last read failed are read again at once (a snapshot follows anyway).
          if (state === 'ready' && lastT3State !== 'ready') {
            for (const st of threads.values()) {
              if (st.stale) st.retryDue = true
              if (st.pendingRuns.size) st.pendingDue = true
              if (st.retryDue || st.pendingDue) kick(st)
            }
          }
          lastT3State = state
        })
      }
    },
    async stop() {
      stopped = true
      unsubShell?.()
      unsubState?.()
      unsubShell = unsubState = null
      for (const entry of sleepers) {
        clock.clearTimeout(entry.handle)
        entry.resolve()
      }
      sleepers.clear()
      for (const st of threads.values()) {
        if (st.removeTimer) clock.clearTimeout(st.removeTimer)
        if (st.staleTimer) clock.clearTimeout(st.staleTimer)
        if (st.pendingTimer) clock.clearTimeout(st.pendingTimer.handle)
      }
      await Promise.all([...threads.values()].map(st => st.running))
    },
    /** @param {(event: WatcherEvent) => void} listener @returns {() => void} */
    on(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** Live view of one thread (null when unknown or removed). */
    thread(id) {
      return view(threads.get(String(id)))
    },
    /** Every known thread (active and archived). */
    threads() {
      return [...threads.values()].map(view).filter(Boolean)
    },
    project(id) {
      return projects.get(String(id)) ?? null
    },
    /**
     * Live fields the router's snapshot wants on each handle (router.mjs ThreadInfo).
     * @returns {{ status: string, archived: boolean, deleted: boolean, user_only_pending: boolean, last_activity_at: number|null }|null}
     */
    liveState(id) {
      const v = view(threads.get(String(id)))
      if (!v) return null
      return { status: v.status, archived: v.archived, deleted: v.deleted, user_only_pending: v.userOnlyPending, last_activity_at: v.updatedAt }
    },
    /** Counts for the service's diagnostics (no titles, no text). */
    stats() {
      let withInfo = 0
      let running = 0
      let stale = 0
      for (const st of threads.values()) {
        if (st.info) withInfo++
        if (st.running) running++
        if (st.stale) stale++
      }
      let pendingRuns = 0
      for (const st of threads.values()) pendingRuns += st.pendingRuns.size
      return { tracked: threads.size, withInfo, running, stale, pendingRuns, projects: projects.size, stopped, snapshots: snapshotGen }
    },
    /** Whether the first snapshot has been processed. */
    get synced() {
      return firstSnapshotDone
    },
    /** Resolves when no thread has work in flight (tests, shutdown). */
    async idle() {
      for (let i = 0; i < 100; i++) {
        const running = [...threads.values()].map(st => st.running).filter(Boolean)
        if (!running.length) return
        await Promise.all(running)
      }
    },
  }
}

function makeLogger(log) {
  return (level, message) => {
    try {
      if (typeof log === 'function') log(level, message)
      else if (log && typeof log[level] === 'function') log[level](message)
    } catch {
      // a logger that throws must not break the watcher
    }
  }
}
