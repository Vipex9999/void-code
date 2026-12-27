// The Telegram service's line to T3: finds the server it runs inside, gets its own bearer session from T3's
// CLI, and talks to the orchestration over T3's WebSocket RPC (Effect-RPC, JSON framing).
//
// Why the WebSocket and not /mcp (spec decision 1): MCP needs a full-access mcp-client session no CLI can
// issue, MCP sends are stamped createdBy "agent", and MCP cannot answer approvals or accept plans. The
// WebSocket path with a normal `cli-issued-session` holding orchestration:read + orchestration:operate can
// do all of it, and the server dedupes a resent commandId, so retries after a lost socket are safe.
//
// Contract (T3 0.1.15, read from source; see phase0/verify_t3-runtime-events.md):
//   discovery  <paths.t3>/userdata/server-runtime.json {pid, origin, ...}; only pid === our own pid counts,
//              so a test copy (own VOIDCODE_HOME) can never reach the user's server.
//   session    `<execPath> <dist>/bin.mjs auth session issue --scope orchestration:read
//              --scope orchestration:operate --ttl 1d --label ... --json` with ELECTRON_RUN_AS_NODE=1 and
//              VOIDCODE_HOME (apps/server/src/cli/auth.ts:293-326, output cliAuthFormat.ts:113-137);
//              `auth session revoke <id>` on stop and after a renewal (cli/auth.ts:348-376).
//   ticket     POST <origin>/api/auth/websocket-ticket/rpc, Authorization: Bearer → {ticket, expiresAt}.
//   socket     ws://<host>/ws?orchestrationProtocol=2&wsTicket=<ticket>; no Origin header (Node sends none).
//   framing    → {_tag:"Request",id,tag,payload,headers:[]} | {_tag:"Ack",requestId} | {_tag:"Interrupt",
//              requestId,interruptors:[]} | {_tag:"Ping"}
//              ← {_tag:"Chunk",requestId,values} | {_tag:"Exit",requestId,exit:{_tag:"Success",value} |
//              {_tag:"Failure",cause:[{_tag:"Fail",error}|{_tag:"Die",defect}|{_tag:"Interrupt"}]}} |
//              {_tag:"Pong"} (also an unsolicited heartbeat after 20 s idle) | {_tag:"Defect",defect}
//   streams    the shell stream is count-windowed: after 8 unacknowledged chunks it stops, so every Chunk
//              gets an Ack (terminal/OutputProtocol.ts). We never send ackWindow or frameParts, so frames
//              are never split.
//
// The token lives only in memory. Only the session id (not a secret: revoking needs local CLI access) is
// written to `<data>/t3-session.json`, so a session left behind by a hard kill (Windows ends the server
// without notice, spec decision 9) is revoked on the next start instead of living out its day.
import fs from 'node:fs'
import path from 'node:path'
import { spawn as nodeSpawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { LIMITS_MAX_AGE_MS, limitsOf, limitsStale } from './limits.mjs'

// ---- T3 shapes (documentation only; JSON on the wire, dates are ISO strings, ids plain strings) ----

/**
 * @typedef {'preparing'|'queued'|'starting'|'running'|'waiting'|'completed'|'interrupted'|'failed'|'cancelled'|'rolled_back'} RunStatus
 * @typedef {'command'|'file-read'|'file-change'|'mcp-elicitation'|'permission'} ProviderRequestKind
 * @typedef {ProviderRequestKind|'dynamic_tool_call'|'user_input'|'auth_refresh'} RuntimeRequestKind
 * @typedef {'accept'|'acceptForSession'|'acceptAlways'|'decline'|'cancel'} ApprovalDecision
 * @typedef {'usage_limit'|'provider_error'|'transport_error'|'permission_error'|'validation_error'|'unknown'} FailureClass
 */

/**
 * The one request a shell row shows (orchestrationV2.ts:2555-2563). Approvals win over user_input, newest
 * first. `userOnly: true` is a secret/link card: its id is a TURN ITEM id, not a runtime request, and
 * `runtime-request.respond` on it fails with "not found" — never relay it, say "answer at the PC".
 * `blocking: false` = an async question; the run keeps working (responseCapability "message").
 * @typedef {{ id: string, kind: RuntimeRequestKind, createdAt: string, blocking?: boolean, userOnly?: boolean }} PendingRuntimeRequestSummary
 */

/**
 * A thread row of the shell stream (orchestrationV2.ts:2576-2667; full form because we never ask for
 * compactShell). `latestVisibleMessage` is ALWAYS null from the server: message text comes from
 * getThreadProjection. `status` = the latest run's status, else "idle". `delegatedFrom`/`lineage` mark
 * subagent children. Finished-run duration: latestRunCompletedAt − (activityRunStartedAt seen while live ??
 * latestRunStartedAt ?? latestRunRequestedAt); skip runs with latestRunBackgroundWake.
 * @typedef {{
 *   id: string, projectId: string, title: string, providerInstanceId: string,
 *   modelSelection: { instanceId: string, model: string, options?: unknown },
 *   runtimeMode: 'approval-required'|'auto-accept-edits'|'auto'|'full-access', interactionMode: 'default'|'plan',
 *   branch: string|null, worktreePath: string|null,
 *   createdBy: 'user'|'agent'|'system', creationSource: 'web'|'mobile'|'mcp'|'provider'|'server',
 *   lineage?: object, delegatedFrom?: object,
 *   latestRunId: string|null, latestRunRequestedAt?: string|null, latestRunStartedAt?: string|null,
 *   latestRunCompletedAt?: string|null, latestRunStopRequested?: boolean, latestRunBackgroundWake?: boolean,
 *   activeRunId: string|null, activityRunStatus?: 'preparing'|'starting'|'running'|'waiting'|null,
 *   activityRunStartedAt?: string|null, status: 'idle'|RunStatus,
 *   lastError?: string|null, lastErrorClass?: FailureClass|null, lastErrorCode?: string|null,
 *   usageLimitResetAt?: string|null,
 *   limitRecovery?: { requestId?: string, runId: string, resetAt: string, autoResume: boolean, snooze?: boolean }|null,
 *   pendingRuntimeRequest: PendingRuntimeRequestSummary|null, latestVisibleMessage: null,
 *   latestUserMessageAt: string|null, latestUserAuthoredMessageAt?: string|null,
 *   hasActionableProposedPlan: boolean, pendingBackgroundTasks: unknown[], runningSubagentCount?: number,
 *   createdAt: string, updatedAt: string, archivedAt: string|null, deletedAt: string|null,
 *   settledOverride: 'settled'|'active'|null, settledAt: string|null, snoozedUntil?: string|null, pinnedAt?: string|null
 * }} ThreadShell
 * @typedef {{ id: string, title: string, workspaceRoot: string, archivedAt?: string|null }} ProjectShell
 */

/**
 * What onShell listeners receive, one value at a time, in server order (orchestrationV2.ts:2863-2920).
 * A `snapshot` REPLACES everything known (it also comes after a reconnect whose afterSequence the server
 * cannot replay), except one that carries `resolvedRepositoryIdentityRoots`: that is a project-identity refresh
 * with threads: [] (sent right after the real one and later on its own; recorded from 0.1.15 in
 * fixtures/telegram/recorded/shell-subscribe-chunk.json) and only updates the projects it lists. `synchronized` marks the end of the initial snapshot or replay. We never request
 * deltas, so `thread.patched`/`cursor` do not occur; `snapshot-required` is handled inside the client.
 * @typedef {{ kind: 'snapshot', snapshot: { schemaVersion: number, snapshotSequence: number, threads: ThreadShell[], archivedThreads: ThreadShell[], projects: ProjectShell[] }, resolvedRepositoryIdentityRoots?: string[] }
 *   | { kind: 'synchronized', throughSequence?: number }
 *   | { kind: 'thread.updated', sequence: number, location: 'active'|'archive', thread: ThreadShell }
 *   | { kind: 'thread.removed', sequence: number, location: 'active'|'archive', threadId: string }
 *   | { kind: 'project.updated', sequence: number, project: ProjectShell }
 *   | { kind: 'project.removed', sequence: number, projectId: string }} ShellItem
 */

/**
 * Slices of getThreadProjection (orchestrationV2.ts:2513-2538; unrequested slices come back as []).
 *
 * RuntimeRequest (:1499-1525): { id, nodeId, kind: RuntimeRequestKind, status: 'pending'|'resolved'|
 *   'expired'|'cancelled', responseCapability: {type:'live', providerSessionId, supportsFeedback?} |
 *   {type:'message'} | {type:'not_resumable', reason}, createdAt, resolvedAt, decision?, feedback?, answers? }
 *
 * turnItems joined on item.requestId === request.id:
 *   { type:'approval_request', id, requestId, requestKind: ProviderRequestKind, prompt?, reason?,
 *     fullAccessOverride?: 'ask_rule'|'provider_check', appName?, pushHooks?,
 *     options?: { decision: ApprovalDecision, label, warning? }[] }      // no options → web defaults:
 *                                                                        // cancel/decline/acceptForSession/accept
 *   { type:'user_input_request', id, requestId, questions: { id, header, question,
 *     options: { label, description, value?, preview? }[], multiSelect?, minSelections?, allowCustomAnswer?,
 *     initialAnswer?, required? }[], responseMode?: 'message' }
 *   { type:'assistant_message', id, messageId, text, streaming, phase?, delivery?: 'async' }
 *   { type:'proposed_plan', id, planId, markdown, streaming }
 *   (every item: id, threadId, runId, ordinal, status, title, startedAt, completedAt, updatedAt)
 *
 * plans: { kind:'proposed_plan', id: PlanId, threadId, runId, nodeId, status: 'draft'|'active'|'completed'|
 *   'superseded', markdown } | { kind:'todo_list', ..., steps, explanation? }. An actionable plan is
 *   kind proposed_plan + status active (= shell hasActionableProposedPlan).
 * messages: { id, threadId, runId, role: 'user'|'assistant'|'system', text, attachments, streaming,
 *   createdBy, creationSource, createdAt, updatedAt }
 * @typedef {{ thread: object, runs: object[], runtimeRequests: object[], turnItems: object[], plans: object[], messages: object[] }} ThreadProjection
 */

/** Slices getThreadProjection may name (orchestrationV2.ts OrchestrationV2ProjectionRecordField). */
export const PROJECTION_FIELDS = Object.freeze(['runs', 'attempts', 'nodes', 'subagents', 'providerSessions', 'providerThreads', 'providerTurns', 'runtimeRequests', 'messages', 'plans', 'turnItems', 'checkpointScopes', 'checkpoints', 'contextHandoffs', 'contextTransfers'])
/** What the Telegram service needs to show a request card. Leaving `fields` out loads the whole bounded snapshot. */
export const DEFAULT_PROJECTION_FIELDS = Object.freeze(['runtimeRequests', 'turnItems', 'plans'])
export const SESSION_SCOPES = Object.freeze(['orchestration:read', 'orchestration:operate'])
export const SESSION_LABEL = 'Void Code Telegram'

const HOUR = 3_600_000
export const DEFAULT_TIMING = Object.freeze({
  sessionTtl: '1d', // CLI --ttl
  renewEveryMs: 20 * HOUR, // renew well before the 24 h TTL ends
  renewRetryMs: 10 * 60_000, // a failed renewal is retried; the old session still has hours left
  minSessionLeftMs: HOUR, // a session with less left is replaced before connecting
  cliTimeoutMs: 60_000, // the CLI opens T3's database; slow disks need a while
  ticketTimeoutMs: 10_000,
  openTimeoutMs: 10_000,
  requestTimeoutMs: 30_000,
  readyWaitMs: 15_000, // how long a call waits for a connection before it fails with 'offline'
  pingEveryMs: 15_000,
  livenessTimeoutMs: 50_000, // the server writes a Pong after 20 s idle; two missed beats + slack = dead
  backoffMinMs: 500,
  backoffMaxMs: 30_000,
  discoveryRetryMs: 2_000, // server-runtime.json not written yet (the host starts with the server)
  noAccessRetryMs: 5 * 60_000,
  limitsWaitMs: 2_500, // getUsageLimits: how long a newer reading may take before the last one is used
  limitsAskEveryMs: 60_000, // and how often the providers are asked at most (one that fails keeps its old reading)
  maxResends: 2, // a call lost with its socket is sent again after the reconnect (same commandId)
})

// ---- errors ----

/**
 * Codes:
 *   'rejected'     T3 refused the command/request (typed failure; see `tag`, `detail`, respondFailureReason)
 *   'no-access'    our session lacks a scope or cannot be issued/renewed
 *   'offline'      no connection within readyWaitMs
 *   'disconnected' the socket went away before the answer; `maybeDelivered` — resending the same commandId
 *                  is safe (T3 replays the receipt)
 *   'timeout'      no answer within requestTimeoutMs; `maybeDelivered` as above
 *   'defect' | 'interrupted' | 'protocol' | 'stopped' | 'cli'
 */
export class T3Error extends Error {
  /** @param {string} code @param {string} message @param {{ raw?: unknown, tag?: string|null, detail?: string|null, maybeDelivered?: boolean }} [extra] */
  constructor(code, message, { raw = null, tag = null, detail = null, maybeDelivered = false } = {}) {
    super(message)
    this.name = 'T3Error'
    this.code = code
    this.raw = raw
    this.tag = tag
    this.detail = detail
    this.maybeDelivered = maybeDelivered
  }
}

/**
 * Why `runtime-request.respond` (or dismiss) failed, from T3's own messages (Orchestrator.ts:12518-12700):
 * 'not-found' (includes secret/link cards), 'closed' (resolved/expired/cancelled: answered at the PC first),
 * 'not-resumable', 'feedback-unsupported', 'unknown-question', 'missing-answer', 'provider-disabled', 'other'.
 * @param {unknown} error
 */
export function respondFailureReason(error) {
  if (!(error instanceof T3Error) || error.code !== 'rejected') return 'other'
  const text = `${error.detail ?? ''}\n${error.message ?? ''}`
  if (/Runtime request \S+ was not found/i.test(text)) return 'not-found'
  if (/Runtime request \S+ is (resolved|expired|cancelled)/i.test(text)) return 'closed'
  if (/Feedback requires/i.test(text)) return 'feedback-unsupported'
  if (/No question has the id/i.test(text)) return 'unknown-question'
  if (/Answer each question/i.test(text)) return 'missing-answer'
  if (/provider for this project is disabled/i.test(text)) return 'provider-disabled'
  if (/not.?resumable|can no longer be answered|cannot be resumed/i.test(text)) return 'not-resumable'
  return 'other'
}

/**
 * Turns an Effect-RPC exit into a value or a T3Error. The cause is an array of reasons on the wire
 * (`[{_tag:"Fail",error}]`); an older `{reasons:[...]}` form is accepted too.
 * @returns {{ ok: true, value: unknown } | { ok: false, error: T3Error }}
 */
export function decodeExit(exit) {
  if (exit && exit._tag === 'Success') return { ok: true, value: exit.value }
  const cause = exit?.cause
  const reasons = Array.isArray(cause) ? cause : Array.isArray(cause?.reasons) ? cause.reasons : []
  const fail = reasons.find(r => r?._tag === 'Fail')
  if (fail) {
    const error = fail.error ?? {}
    const tag = typeof error._tag === 'string' ? error._tag : null
    const message = typeof error.message === 'string' && error.message ? error.message : (tag ?? 'T3 refused the request')
    const detail = typeof error.detail === 'string' ? error.detail : null
    const code = tag === 'EnvironmentAuthorizationError' ? 'no-access' : 'rejected'
    return { ok: false, error: new T3Error(code, message, { raw: exit, tag, detail }) }
  }
  const die = reasons.find(r => r?._tag === 'Die')
  if (die) return { ok: false, error: new T3Error('defect', `T3 failed: ${describeDefect(die.defect)}`, { raw: exit }) }
  if (reasons.some(r => r?._tag === 'Interrupt')) return { ok: false, error: new T3Error('interrupted', 'T3 interrupted the request', { raw: exit }) }
  return { ok: false, error: new T3Error('protocol', 'T3 answered with an exit this client does not understand', { raw: exit }) }
}

function describeDefect(defect) {
  if (typeof defect === 'string') return defect.slice(0, 300)
  if (defect && typeof defect.message === 'string') return defect.message.slice(0, 300)
  return 'unknown defect'
}

// ---- server discovery ----

/**
 * The server this process belongs to, from `<t3Home>/userdata/server-runtime.json` (dev builds without an
 * explicit base dir write `<t3Home>/dev/…`). Only a record whose pid is ours counts: the extension host
 * runs inside T3's server, so anything else is another app (e.g. the user's real one next to a test copy).
 * @param {string} t3Home
 * @param {{ pid?: number, readFile?: (file: string) => string }} [options]
 * @returns {{ origin: string, port: number|null, pid: number, serverVersion: string|null, file: string } | null}
 */
export function readServerRuntime(t3Home, { pid = process.pid, readFile = file => fs.readFileSync(file, 'utf8') } = {}) {
  for (const folder of ['userdata', 'dev']) {
    const file = path.join(t3Home, folder, 'server-runtime.json')
    let record
    try {
      record = JSON.parse(readFile(file))
    } catch {
      continue
    }
    if (!record || typeof record !== 'object' || record.pid !== pid || typeof record.origin !== 'string') continue
    let url
    try {
      url = new URL(record.origin)
    } catch {
      continue
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
    return { origin: url.origin, port: Number.isInteger(record.port) ? record.port : null, pid: record.pid, serverVersion: typeof record.serverVersion === 'string' ? record.serverVersion : null, file }
  }
  return null
}

/** `<dist>/bin.mjs` as installed: this file is `<dist>/void/features/telegram/lib/t3client.mjs`. */
export function defaultBinPath() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'bin.mjs')
}

// ---- the CLI ----

/**
 * Runs `<execPath> <binPath> <args>` as T3's CLI. Never throws; output is capped so a runaway child cannot
 * fill memory. ELECTRON_RUN_AS_NODE makes the app exe behave as Node (the server process itself runs that
 * way); VOIDCODE_HOME makes the CLI open the same data folder as our server.
 */
export function runCli({ execPath, binPath, t3Home, args, env = process.env, spawn = nodeSpawn, timeoutMs = DEFAULT_TIMING.cliTimeoutMs }) {
  return new Promise(resolve => {
    let child
    try {
      child = spawn(execPath, [binPath, ...args], {
        env: { ...env, ELECTRON_RUN_AS_NODE: '1', VOIDCODE_HOME: t3Home },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: String(error?.message ?? error), timedOut: false })
      return
    }
    const CAP = 1 << 20
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let done = false
    const finish = result => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(result)
    }
    child.stdout?.on('data', d => {
      if (stdout.length < CAP) stdout += d
    })
    child.stderr?.on('data', d => {
      if (stderr.length < CAP) stderr += d
    })
    const timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill()
      } catch {}
      // A child that ignores the kill must not hold the caller forever.
      finish({ code: null, stdout, stderr, timedOut })
    }, timeoutMs)
    child.on('error', error => finish({ code: null, stdout, stderr: stderr || String(error?.message ?? error), timedOut }))
    child.on('close', code => finish({ code, stdout, stderr, timedOut }))
  })
}

/** The last meaningful stderr line, short; stdout is never used because it may carry a token. */
function cliFailure(result) {
  if (result.timedOut) return 'the T3 command did not finish in time'
  const line = String(result.stderr ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).pop()
  return (line ? line.slice(0, 300) : `exit ${result.code}`).replace(/\bBearer\s+\S+/gi, 'Bearer ••••')
}

/**
 * Reads `auth session issue --json` output: `{sessionId, token, method, scopes, subject, client, expiresAt}`.
 * Tolerates log lines around the JSON object. Throws a T3Error that never contains stdout.
 * @returns {{ sessionId: string, token: string, expiresAt: number, scopes: string[] }}
 */
export function parseIssuedSession(stdout) {
  const text = String(stdout ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  let data = null
  if (start >= 0 && end > start) {
    try {
      data = JSON.parse(text.slice(start, end + 1))
    } catch {}
  }
  if (!data || typeof data.token !== 'string' || !data.token.trim() || typeof data.sessionId !== 'string' || !data.sessionId.trim()) {
    throw new T3Error('cli', 'T3 did not hand out a session (unexpected CLI output)')
  }
  const expiresAt = Date.parse(data.expiresAt)
  return { sessionId: data.sessionId, token: data.token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : NaN, scopes: Array.isArray(data.scopes) ? data.scopes.map(String) : [] }
}

/** Issues our session (spec decision 2). Throws T3Error code 'no-access' when the CLI cannot. */
export async function issueSession({ execPath, binPath, t3Home, env, spawn, timeoutMs, ttl = DEFAULT_TIMING.sessionTtl, label = SESSION_LABEL, now = Date.now }) {
  if (!binPath || !fs.existsSync(binPath)) throw new T3Error('no-access', `T3's command line is missing (${path.basename(binPath ?? 'bin.mjs')})`)
  const args = ['auth', 'session', 'issue', ...SESSION_SCOPES.flatMap(s => ['--scope', s]), '--ttl', ttl, '--label', label, '--json']
  const result = await runCli({ execPath, binPath, t3Home, args, env, spawn, timeoutMs })
  if (result.code !== 0) throw new T3Error('no-access', `T3 did not hand out a session: ${cliFailure(result)}`)
  let issued
  try {
    issued = parseIssuedSession(result.stdout)
  } catch (error) {
    throw new T3Error('no-access', error.message)
  }
  const missing = SESSION_SCOPES.filter(s => issued.scopes.length && !issued.scopes.includes(s))
  if (missing.length) throw new T3Error('no-access', `T3 handed out a session without ${missing.join(', ')}`)
  // Unknown expiry: assume the TTL we asked for, so renewal still happens in time.
  if (!Number.isFinite(issued.expiresAt)) issued.expiresAt = now() + 24 * HOUR
  return issued
}

/** Revokes a session; resolves true when T3 confirmed or did not know it (both leave it unusable). */
export async function revokeSession({ execPath, binPath, t3Home, env, spawn, timeoutMs }, sessionId) {
  if (!sessionId || !binPath || !fs.existsSync(binPath)) return false
  const result = await runCli({ execPath, binPath, t3Home, args: ['auth', 'session', 'revoke', sessionId], env, spawn, timeoutMs })
  return result.code === 0
}

// ---- commands (orchestrationV2.ts OrchestrationV2Command; every id is ours to choose) ----

/**
 * A commandId derived from Telegram ids, so a replayed update or a double tap dispatches the same id and
 * T3 answers with the first receipt instead of acting twice. `part` separates multi-command flows.
 * @param {'upd'|'cb'|string} source  'upd' = update_id, 'cb' = callback_query.id
 * @param {string|number} id
 * @param {string} [part]
 */
export function telegramCommandId(source, id, part) {
  const base = `tg:${source}:${id}`
  return part ? `${base}:${part}` : base
}

const need = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} must be a non-empty string`)
  return value
}

/** Builders for the commands the Telegram service sends; each returns the exact payload T3 expects. */
export const commands = Object.freeze({
  /** Approval answer (orchestrationV2.ts:4079-4088). `feedback` only with decision 'decline' and a live
   *  request whose responseCapability.supportsFeedback is true, else T3 refuses. */
  respondApproval({ commandId, threadId, requestId, decision, feedback }) {
    if (!['accept', 'acceptForSession', 'acceptAlways', 'decline', 'cancel'].includes(decision)) throw new TypeError(`unknown decision ${decision}`)
    const command = { type: 'runtime-request.respond', commandId: need(commandId, 'commandId'), threadId: need(threadId, 'threadId'), requestId: need(requestId, 'requestId'), decision }
    if (feedback !== undefined) {
      if (decision !== 'decline') throw new TypeError('feedback goes only with decision "decline"')
      command.feedback = need(feedback, 'feedback')
    }
    return command
  },
  /** Question answers keyed by question.id: option.value ?? option.label, string[] for multiSelect, free
   *  text as string; a skipped optional question has no key (client-runtime pendingUserInput.ts). */
  respondAnswers({ commandId, threadId, requestId, answers, attachmentsByQuestionId }) {
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new TypeError('answers must be an object keyed by question id')
    for (const [key, value] of Object.entries(answers)) {
      if (!(typeof value === 'string' || (Array.isArray(value) && value.every(v => typeof v === 'string')))) throw new TypeError(`answer ${key} must be a string or string[]`)
    }
    const command = { type: 'runtime-request.respond', commandId: need(commandId, 'commandId'), threadId: need(threadId, 'threadId'), requestId: need(requestId, 'requestId'), answers }
    if (attachmentsByQuestionId) command.attachmentsByQuestionId = attachmentsByQuestionId
    return command
  },
  /** Closes a question without answering (orchestrationV2.ts:4089-4094). */
  dismissUserInput({ commandId, threadId, requestId }) {
    return { type: 'thread.user-input.dismiss', commandId: need(commandId, 'commandId'), threadId: need(threadId, 'threadId'), requestId: need(requestId, 'requestId') }
  },
  /**
   * A user message from Telegram, stamped as the user's own (createdBy "user", creationSource "mobile";
   * ws.ts:2683-2688). `mode` mirrors the web composer (client-runtime commands.ts:914-972):
   * 'auto' (default: start an idle thread, otherwise T3 decides steer/queue), 'queue', 'steer', 'restart',
   * 'start'. The messageId equals the commandId, so a resend is the same message.
   */
  sendMessage({ commandId, threadId, text, attachments = [], mode = 'auto', sourcePlanRef }) {
    if (typeof text !== 'string') throw new TypeError('text must be a string')
    if (!['auto', 'queue', 'steer', 'restart', 'start'].includes(mode)) throw new TypeError(`unknown mode ${mode}`)
    const command = {
      type: 'message.dispatch',
      commandId: need(commandId, 'commandId'),
      threadId: need(threadId, 'threadId'),
      messageId: commandId,
      createdBy: 'user',
      creationSource: 'mobile',
      text,
      attachments,
    }
    if (sourcePlanRef) command.sourcePlanRef = { threadId: need(sourcePlanRef.threadId, 'sourcePlanRef.threadId'), planId: need(sourcePlanRef.planId, 'sourcePlanRef.planId') }
    if (mode === 'auto' || mode === 'steer' || mode === 'restart') command.deliveryIntent = mode
    command.dispatchMode = mode === 'queue' ? { type: 'queue_after_active' } : { type: 'start_immediately' }
    return command
  },
  setInteractionMode({ commandId, threadId, interactionMode }) {
    if (interactionMode !== 'default' && interactionMode !== 'plan') throw new TypeError(`unknown interaction mode ${interactionMode}`)
    return { type: 'thread.interaction-mode.set', commandId: need(commandId, 'commandId'), threadId: need(threadId, 'threadId'), interactionMode }
  },
  /**
   * Accepting a plan is two commands, in order (there is no accept RPC; Claude's ExitPlanMode is denied
   * and kept as a proposed_plan): leave plan mode, then send a message that references the plan, which
   * marks it completed (Orchestrator.ts:8481-8517). Ids: `<commandId>:mode`, `<commandId>:send`.
   */
  acceptPlan({ commandId, threadId, planId, text = 'Implement the plan.' }) {
    need(commandId, 'commandId')
    return [
      commands.setInteractionMode({ commandId: `${commandId}:mode`, threadId, interactionMode: 'default' }),
      commands.sendMessage({ commandId: `${commandId}:send`, threadId, text, mode: 'start', sourcePlanRef: { threadId, planId } }),
    ]
  },
  /** The web's Stop button (client-runtime commands.ts:1022-1030): interrupts the turn, holds the queue,
   *  stops delegated tasks. Needs the server capability threadStop (present in 0.1.15). */
  stopThread({ commandId, threadId, reason }) {
    const command = { type: 'thread.stop', commandId: need(commandId, 'commandId'), threadId: need(threadId, 'threadId') }
    if (reason) command.reason = String(reason)
    return command
  },
  /** Fallback interrupt of one run (older servers): holdQueue keeps queued messages from starting. */
  interruptRun({ commandId, threadId, runId, reason }) {
    const command = { type: 'run.interrupt', commandId: need(commandId, 'commandId'), threadId: need(threadId, 'threadId'), runId: need(runId, 'runId'), holdQueue: true }
    if (reason) command.reason = String(reason)
    return command
  },
})

/** The subscribeShell payload: full rows (no compactShell/compactIds/acceptShellDeltas), with a marker. */
export function subscribeShellPayload(afterSequence) {
  const payload = { requestCompletionMarker: true }
  if (Number.isInteger(afterSequence) && afterSequence >= 0) payload.afterSequence = afterSequence
  return payload
}

// ---- the client ----

const noop = () => {}

/** `log` may be a function (level, message, extra) or an object with info/warn/error/debug. */
function makeLog(log) {
  if (typeof log === 'function') return (level, message, extra) => log(level, message, extra)
  if (log && typeof log === 'object') return (level, message, extra) => (log[level] ?? log.info ?? noop).call(log, message, extra)
  return noop
}

const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) }

/**
 * @param {{
 *   paths: { t3: string, data?: string },
 *   execPath?: string, binPath?: string, log?: Function|object,
 *   WebSocketImpl?: typeof WebSocket, fetch?: typeof fetch,
 *   clock?: { now(): number, setTimeout: Function, clearTimeout: Function },
 *   spawn?: Function, env?: object, pid?: number, sessionFile?: string|null,
 *   timing?: Partial<typeof DEFAULT_TIMING>
 * }} deps
 */
export function createT3Client({
  paths,
  execPath = process.execPath,
  binPath = defaultBinPath(),
  log,
  WebSocketImpl = globalThis.WebSocket,
  fetch = globalThis.fetch,
  clock = realClock,
  spawn = nodeSpawn,
  env = process.env,
  pid = process.pid,
  sessionFile = paths?.data ? path.join(paths.data, 't3-session.json') : null,
  timing = {},
} = {}) {
  if (!paths?.t3) throw new TypeError('createT3Client needs paths.t3')
  const T = { ...DEFAULT_TIMING, ...timing }
  const say = makeLog(log)
  const cli = { execPath, binPath, t3Home: paths.t3, env, spawn, timeoutMs: T.cliTimeoutMs }

  /** @type {'offline'|'connecting'|'ready'|'no-access'} */
  let state = 'offline'
  let lastError = null
  let started = false
  let stopped = false
  /** @type {{ sessionId: string, token: string, expiresAt: number, issuedAt: number } | null} */
  let session = null
  let sessionPromise = null
  let origin = null
  let lastSequence = null
  let connectedAt = null
  let attempt = 0 // reconnect attempts since the last good connection
  let generation = 0 // bumps on every new connection attempt; stale callbacks compare against it
  let nextRequestId = 0
  let conn = null // { ws, gen, shellId, lastReceived, lastSent, timers }
  let retryTimer = null
  let renewTimer = null
  const pending = new Map() // requestId -> { resolve, reject, timer, maybeDelivered }
  const shellListeners = new Set()
  const stateListeners = new Set()
  const readyWaiters = new Set()
  const secrets = new Set() // tokens and tickets, redacted from anything we log

  const redact = text => {
    let out = String(text ?? '')
    for (const s of secrets) if (s) out = out.split(s).join('••••')
    return out
  }
  const logSafe = (level, message, extra) => say(level, redact(message), extra)

  function setState(next, error = undefined) {
    if (error !== undefined) lastError = error === null ? null : redact(error)
    if (state === next) return
    state = next
    logSafe(next === 'ready' ? 'info' : 'debug', `t3: ${next}${lastError && next !== 'ready' ? ` (${lastError})` : ''}`)
    if (next === 'ready') {
      for (const waiter of [...readyWaiters]) waiter.resolve()
    } else if (next === 'no-access' || stopped) {
      for (const waiter of [...readyWaiters]) waiter.reject(stopped ? new T3Error('stopped', 'the T3 client was stopped') : new T3Error('no-access', lastError ?? 'no access to T3'))
    }
    for (const cb of stateListeners) {
      try {
        cb(next)
      } catch (error) {
        logSafe('warn', `t3: state listener failed: ${error?.message ?? error}`)
      }
    }
  }

  // ---- the session ----

  function persistSessionId(record) {
    if (!sessionFile) return
    try {
      fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
      const tmp = `${sessionFile}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(record) + '\n')
      fs.renameSync(tmp, sessionFile)
    } catch (error) {
      logSafe('warn', `t3: could not note the session id: ${error?.message ?? error}`)
    }
  }

  function revokeQuietly(sessionId, why) {
    if (!sessionId) return Promise.resolve(false)
    return revokeSession(cli, sessionId).then(
      ok => {
        logSafe(ok ? 'debug' : 'warn', `t3: ${ok ? 'revoked' : 'could not revoke'} ${why} session`)
        return ok
      },
      () => false,
    )
  }

  /** One issue at a time: a renewal and a reconnect asking together share the same CLI run. */
  function obtainSession() {
    sessionPromise ??= issueSession({ ...cli, now: clock.now })
      .then(issued => {
        secrets.add(issued.token)
        session = { sessionId: issued.sessionId, token: issued.token, expiresAt: issued.expiresAt, issuedAt: clock.now() }
        persistSessionId({ sessionId: issued.sessionId, expiresAt: new Date(issued.expiresAt).toISOString() })
        scheduleRenewal()
        logSafe('info', 't3: session issued')
        return session
      })
      .finally(() => {
        sessionPromise = null
      })
    return sessionPromise
  }

  function scheduleRenewal(delay) {
    if (renewTimer) clock.clearTimeout(renewTimer)
    renewTimer = null
    if (stopped || !session) return
    const untilExpiry = session.expiresAt - clock.now() - T.minSessionLeftMs
    const wait = Math.max(1_000, Math.min(delay ?? T.renewEveryMs, untilExpiry > 0 ? untilExpiry : 1_000))
    renewTimer = clock.setTimeout(renew, wait)
  }

  async function renew() {
    renewTimer = null
    if (stopped || !session) return
    const old = session
    try {
      await obtainSession()
    } catch (error) {
      // Keep the old session while it lasts; when it runs out the ticket gets 401 and connect() takes over.
      session = old
      logSafe('warn', `t3: session renewal failed: ${error?.message ?? error}`)
      scheduleRenewal(T.renewRetryMs)
      return
    }
    if (stopped) return
    // Move the socket to the new session first, then revoke the old one, so nothing races its close.
    reconnectNow('session renewed')
    revokeQuietly(old.sessionId, 'previous')
  }

  // ---- connecting ----

  function backoffDelay() {
    const base = Math.min(T.backoffMaxMs, T.backoffMinMs * 2 ** Math.min(attempt, 16))
    // Jitter so a server restart does not see every client at the same instant (and to avoid lockstep loops).
    return Math.round(base / 2 + Math.random() * (base / 2))
  }

  function scheduleConnect(delay) {
    if (stopped) return
    if (retryTimer) clock.clearTimeout(retryTimer)
    retryTimer = clock.setTimeout(() => {
      retryTimer = null
      connect()
    }, Math.max(0, delay))
  }

  async function fetchTicket(token) {
    const controller = new AbortController()
    const timer = clock.setTimeout(() => controller.abort(), T.ticketTimeoutMs)
    try {
      // Node's fetch sends no Origin header; T3 checks Origin only for cookie sessions, but /mcp refuses any.
      const res = await fetch(new URL('/api/auth/websocket-ticket/rpc', origin), { method: 'POST', headers: { authorization: `Bearer ${token}` }, signal: controller.signal })
      if (res.status === 401 || res.status === 403) {
        await res.body?.cancel?.().catch?.(noop)
        return { denied: true, status: res.status }
      }
      if (!res.ok) {
        await res.body?.cancel?.().catch?.(noop)
        throw new T3Error('offline', `T3 answered ${res.status} for a socket ticket`)
      }
      const body = await res.json()
      if (typeof body?.ticket !== 'string' || !body.ticket) throw new T3Error('protocol', 'T3 sent no socket ticket')
      secrets.add(body.ticket)
      return { ticket: body.ticket }
    } catch (error) {
      if (error instanceof T3Error) throw error
      throw new T3Error('offline', `T3 is not reachable (${error?.name === 'AbortError' ? 'timeout' : (error?.cause?.code ?? error?.message ?? 'error')})`)
    } finally {
      clock.clearTimeout(timer)
    }
  }

  async function connect() {
    if (stopped) return
    const gen = ++generation
    const stale = () => stopped || gen !== generation
    setState('connecting')
    try {
      const runtime = readServerRuntime(paths.t3, { pid })
      if (!runtime) throw Object.assign(new T3Error('offline', 'T3 server not found yet'), { discovery: true })
      origin = runtime.origin

      let fresh = false
      if (!session || session.expiresAt - clock.now() < T.minSessionLeftMs) {
        await obtainSession()
        fresh = true
      }
      if (stale()) return
      let answer = await fetchTicket(session.token)
      if (stale()) return
      if (answer.denied && !fresh) {
        // Revoked, expired after a long sleep, or T3's data was reset: one new session, then give up.
        logSafe('info', `t3: session refused (${answer.status}), issuing a new one`)
        session = null
        await obtainSession()
        if (stale()) return
        answer = await fetchTicket(session.token)
        if (stale()) return
      }
      if (answer.denied) throw new T3Error('no-access', `T3 refused our session (${answer.status})`)
      await openSocket(gen, answer.ticket)
    } catch (error) {
      if (stale()) return
      const message = error instanceof T3Error ? error.message : String(error?.message ?? error)
      if (error?.code === 'no-access') {
        setState('no-access', message)
        scheduleConnect(T.noAccessRetryMs)
        return
      }
      setState('offline', message)
      attempt++
      scheduleConnect(error?.discovery ? T.discoveryRetryMs : backoffDelay())
    }
  }

  function openSocket(gen, ticket) {
    return new Promise((resolve, reject) => {
      const url = new URL('/ws', origin)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('orchestrationProtocol', '2')
      url.searchParams.set('wsTicket', ticket)
      let ws
      try {
        ws = new WebSocketImpl(url.href)
      } catch (error) {
        reject(new T3Error('offline', `could not open the T3 socket: ${error?.message ?? error}`))
        return
      }
      try {
        ws.binaryType = 'arraybuffer' // keeps decoding synchronous, so messages stay in order
      } catch {}
      const c = { ws, gen, shellId: null, lastReceived: clock.now(), lastSent: clock.now(), opened: false, heartbeat: null, openTimer: null, dead: false }
      c.openTimer = clock.setTimeout(() => {
        if (c.opened) return
        c.dead = true
        try {
          ws.close()
        } catch {}
        reject(new T3Error('offline', 'the T3 socket did not open in time'))
      }, T.openTimeoutMs)
      ws.addEventListener('open', () => {
        if (c.dead || gen !== generation || stopped) {
          c.dead = true
          try {
            ws.close(1000)
          } catch {}
          resolve() // the caller sees it is stale and stops there
          return
        }
        c.opened = true
        clock.clearTimeout(c.openTimer)
        conn = c
        connectedAt = clock.now()
        startHeartbeat(c)
        subscribe(c)
        setState('ready', null)
        resolve()
      })
      ws.addEventListener('message', event => {
        if (c.dead || conn !== c) return
        c.lastReceived = clock.now()
        onFrame(c, event.data)
      })
      ws.addEventListener('close', event => {
        clock.clearTimeout(c.openTimer)
        if (!c.opened) {
          if (!c.dead) {
            c.dead = true
            // The upgrade was refused (bad ticket: 401) or the server is gone; the handshake status is not
            // visible to a WHATWG WebSocket, so the next attempt asks for a ticket again and learns from that.
            reject(new T3Error('offline', `the T3 socket closed before it opened (${event?.code ?? '?'})`))
          }
          return
        }
        lost(c, `socket closed (${event?.code ?? '?'})`)
      })
      ws.addEventListener('error', () => {
        // 'close' always follows 'error' in the WHATWG API; handling happens there.
      })
    })
  }

  function startHeartbeat(c) {
    const tick = Math.max(10, Math.min(T.pingEveryMs, T.livenessTimeoutMs) / 3)
    const beat = () => {
      if (c.dead || conn !== c) return
      const now = clock.now()
      if (now - c.lastReceived > T.livenessTimeoutMs) {
        lost(c, 'no sign of life from T3')
        return
      }
      // T3 writes a Pong after 20 s idle on its own; our Ping covers proxies and lets us notice a dead peer.
      if (now - c.lastSent >= T.pingEveryMs) sendFrame(c, { _tag: 'Ping' })
      c.heartbeat = clock.setTimeout(beat, tick)
    }
    c.heartbeat = clock.setTimeout(beat, tick)
  }

  /**
   * The connection is gone (or we gave up on it): clean up now, never wait for a close handshake.
   * `planned` (a renewal) skips the offline state and the backoff; the caller connects again at once.
   */
  function lost(c, why, { planned = false } = {}) {
    if (c.dead) return
    c.dead = true
    clock.clearTimeout(c.heartbeat)
    clock.clearTimeout(c.openTimer)
    try {
      c.ws.close(1000)
    } catch {}
    if (conn !== c) return
    conn = null
    connectedAt = null
    for (const [id, p] of pending) {
      pending.delete(id)
      clock.clearTimeout(p.timer)
      p.reject(new T3Error(stopped ? 'stopped' : 'disconnected', stopped ? 'the T3 client was stopped' : `the T3 connection was lost (${why})`, { maybeDelivered: p.maybeDelivered }))
    }
    if (stopped || planned) return
    logSafe('info', `t3: connection lost: ${why}`)
    if (state === 'no-access') return // the retry is already planned
    setState('offline', why)
    attempt++
    scheduleConnect(backoffDelay())
  }

  function reconnectNow(why) {
    if (stopped) return
    if (conn) lost(conn, why, { planned: true })
    if (retryTimer) clock.clearTimeout(retryTimer)
    retryTimer = null
    attempt = 0
    connect()
  }

  function sendFrame(c, frame) {
    try {
      c.ws.send(JSON.stringify(frame))
      c.lastSent = clock.now()
      return true
    } catch {
      return false
    }
  }

  function subscribe(c, { fresh = false } = {}) {
    if (fresh) lastSequence = null
    c.shellId = String(++nextRequestId)
    sendFrame(c, { _tag: 'Request', id: c.shellId, tag: 'orchestration.subscribeShell', payload: subscribeShellPayload(lastSequence ?? undefined), headers: [] })
  }

  function trackSequence(item) {
    // A project-identity refresh (resolvedRepositoryIdentityRoots) is metadata only; it never moves the cursor.
    if (item?.kind === 'snapshot' && item.resolvedRepositoryIdentityRoots !== undefined) return
    if (item?.kind === 'snapshot' && Number.isInteger(item.snapshot?.snapshotSequence)) {
      // A snapshot is authoritative, even if lower (T3's data was reset): replay must start from it.
      lastSequence = item.snapshot.snapshotSequence
      return
    }
    const seq = Number.isInteger(item?.sequence) ? item.sequence : Number.isInteger(item?.throughSequence) ? item.throughSequence : null
    if (seq !== null && (lastSequence === null || seq > lastSequence)) lastSequence = seq
  }

  function onFrame(c, data) {
    let text
    if (typeof data === 'string') text = data
    else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) text = new TextDecoder().decode(data)
    else {
      logSafe('warn', 't3: ignored a frame of unknown type')
      return
    }
    let frame
    try {
      frame = JSON.parse(text)
    } catch {
      logSafe('warn', 't3: ignored a frame that is not JSON')
      return
    }
    switch (frame?._tag) {
      case 'Chunk': {
        if (frame.requestId !== c.shellId) return // an old stream we already left; never Ack it
        const values = Array.isArray(frame.values) ? frame.values : []
        let resubscribe = false
        for (const item of values) {
          if (item?.kind === 'snapshot-required') {
            resubscribe = true
            break
          }
          trackSequence(item)
          for (const cb of shellListeners) {
            try {
              cb(item)
            } catch (error) {
              logSafe('warn', `t3: shell listener failed: ${error?.message ?? error}`)
            }
          }
        }
        // Ack after the listeners ran: they get each item synchronously and queue their own async work.
        sendFrame(c, { _tag: 'Ack', requestId: frame.requestId })
        if (values.length) attempt = 0 // the server is really serving us; a later loss starts backoff fresh
        if (resubscribe) {
          sendFrame(c, { _tag: 'Interrupt', requestId: c.shellId, interruptors: [] })
          subscribe(c, { fresh: true })
        }
        return
      }
      case 'Exit': {
        if (frame.requestId === c.shellId) {
          shellEnded(c, frame.exit)
          return
        }
        const p = pending.get(frame.requestId)
        if (!p) return
        pending.delete(frame.requestId)
        clock.clearTimeout(p.timer)
        const decoded = decodeExit(frame.exit)
        if (decoded.ok) p.resolve(decoded.value)
        else p.reject(decoded.error)
        return
      }
      case 'Pong':
        return
      case 'Defect':
        logSafe('warn', `t3: server defect: ${describeDefect(frame.defect)}`)
        lost(c, 'server defect')
        return
      default:
        logSafe('debug', `t3: ignored frame ${String(frame?._tag).slice(0, 40)}`)
    }
  }

  function shellEnded(c, exit) {
    const decoded = decodeExit(exit)
    if (!decoded.ok && decoded.error.code === 'no-access') {
      setState('no-access', `T3 refused the shell stream: ${decoded.error.message}`)
      lost(c, 'no access')
      scheduleConnect(T.noAccessRetryMs)
      return
    }
    // The shell stream never ends on its own; anything else means start over with a new connection.
    logSafe('warn', `t3: shell stream ended (${decoded.ok ? 'success' : decoded.error.message})`)
    lost(c, 'shell stream ended')
  }

  // ---- calls ----

  function waitReady(ms) {
    if (stopped) return Promise.reject(new T3Error('stopped', 'the T3 client was stopped'))
    if (state === 'ready' && conn) return Promise.resolve()
    if (state === 'no-access') return Promise.reject(new T3Error('no-access', lastError ?? 'no access to T3'))
    if (!started) return Promise.reject(new T3Error('offline', 'the T3 client is not started'))
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: () => {
          cleanup()
          resolve()
        },
        reject: error => {
          cleanup()
          reject(error)
        },
      }
      const timer = clock.setTimeout(() => waiter.reject(new T3Error('offline', lastError ? `T3 is not reachable: ${lastError}` : 'T3 is not reachable')), ms)
      const cleanup = () => {
        clock.clearTimeout(timer)
        readyWaiters.delete(waiter)
      }
      readyWaiters.add(waiter)
    })
  }

  function request(tag, payload, { timeoutMs = T.requestTimeoutMs, maybeDelivered = false } = {}) {
    const c = conn
    if (!c) return Promise.reject(new T3Error('disconnected', 'not connected to T3'))
    return new Promise((resolve, reject) => {
      const id = String(++nextRequestId)
      const timer = clock.setTimeout(() => {
        if (!pending.delete(id)) return
        // Tell the server we stopped waiting; for a command it may still take effect (maybeDelivered).
        sendFrame(c, { _tag: 'Interrupt', requestId: id, interruptors: [] })
        reject(new T3Error('timeout', `T3 did not answer ${tag} in time`, { maybeDelivered }))
      }, timeoutMs)
      pending.set(id, { resolve, reject, timer, maybeDelivered })
      if (!sendFrame(c, { _tag: 'Request', id, tag, payload, headers: [] })) {
        pending.delete(id)
        clock.clearTimeout(timer)
        reject(new T3Error('disconnected', 'the T3 socket refused the request', { maybeDelivered: false }))
      }
    })
  }

  let limitsAsked = null // { at, done }: the last request for newer limits
  /** Asks T3 to read the providers' limits again; resolves once it has, or after limitsWaitMs, whichever is first. */
  function refreshLimits() {
    if (!limitsAsked || (limitsAsked.settled && clock.now() - limitsAsked.at >= T.limitsAskEveryMs)) {
      const asked = { at: clock.now(), settled: false, done: null }
      // Not given up on when the wait is over: the reading a slow provider finishes later serves the next question.
      asked.done = call('server.refreshProviders', { limitsOnly: true }, { maxResends: 0 })
        .catch(error => logSafe('debug', `t3: the usage limits were not read again (${error?.code ?? 'error'})`))
        .finally(() => {
          asked.settled = true
        })
      limitsAsked = asked
    }
    const { done } = limitsAsked
    return new Promise(resolve => {
      const timer = clock.setTimeout(resolve, T.limitsWaitMs)
      done.then(() => {
        clock.clearTimeout(timer)
        resolve()
      })
    })
  }

  /** Waits for a connection, sends, and sends again after a reconnect when the socket died under it. */
  async function call(tag, payload, options = {}) {
    const resends = options.maxResends ?? T.maxResends
    for (let tries = 0; ; tries++) {
      await waitReady(options.readyWaitMs ?? T.readyWaitMs)
      try {
        return await request(tag, payload, options)
      } catch (error) {
        if (error?.code === 'disconnected' && tries < resends && !stopped) continue
        throw error
      }
    }
  }

  return {
    /** Starts discovery and connecting in the background; returns at once (spec decision 7). */
    start() {
      if (started) return
      started = true
      stopped = false
      // A session left by a hard kill: revoke it in the background; the new one never depends on it.
      if (sessionFile) {
        let leftover = null
        try {
          leftover = JSON.parse(fs.readFileSync(sessionFile, 'utf8'))?.sessionId ?? null
        } catch {}
        if (leftover) revokeQuietly(String(leftover), 'leftover')
      }
      connect()
    },

    /** Closes the connection, fails pending calls with 'stopped' and revokes our session (awaitable). */
    async stop() {
      if (stopped || !started) return
      stopped = true
      generation++
      if (retryTimer) clock.clearTimeout(retryTimer)
      if (renewTimer) clock.clearTimeout(renewTimer)
      retryTimer = renewTimer = null
      if (conn) lost(conn, 'stopped')
      for (const [id, p] of pending) {
        pending.delete(id)
        clock.clearTimeout(p.timer)
        p.reject(new T3Error('stopped', 'the T3 client was stopped'))
      }
      setState('offline', null)
      for (const waiter of [...readyWaiters]) waiter.reject(new T3Error('stopped', 'the T3 client was stopped'))
      const current = session ?? (sessionPromise ? await sessionPromise.catch(() => null) : null)
      session = null
      if (current) {
        const ok = await revokeQuietly(current.sessionId, 'our')
        if (ok && sessionFile) {
          try {
            // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut.
            fs.unlinkSync(sessionFile)
          } catch {}
        }
      }
      started = false
    },

    /** Every shell item in order (snapshot first, then updates). Returns an unsubscribe function. */
    onShell(cb) {
      shellListeners.add(cb)
      return () => shellListeners.delete(cb)
    },

    /** Called with the new state on every change. Returns an unsubscribe function. */
    onState(cb) {
      stateListeners.add(cb)
      return () => stateListeners.delete(cb)
    },

    /**
     * @param {string} threadId
     * @param {string[]} [fields] slices to load (see PROJECTION_FIELDS)
     * @returns {Promise<ThreadProjection>}
     */
    async getThreadProjection(threadId, fields = DEFAULT_PROJECTION_FIELDS, options = {}) {
      need(threadId, 'threadId')
      const unknown = fields.filter(f => !PROJECTION_FIELDS.includes(f))
      if (unknown.length) throw new TypeError(`unknown projection fields: ${unknown.join(', ')}`)
      return call('orchestration.getThreadProjection', { threadId, fields: [...fields] }, options)
    },

    /**
     * The providers' usage limits, as limits.mjs lets them out: no mail address, folder or setting. A reading older
     * than five minutes is asked for again first; if that takes too long, the last one goes out with its checkedAt.
     * @param {{ instanceId?: string|null, model?: string|null }} [thread]  a thread's provider instance and model: only
     *   what limits that thread. Without it: every account.
     * @returns {Promise<import('./limits.mjs').Account[]>}
     */
    async getUsageLimits({ instanceId = null, model = null } = {}) {
      // The answer is T3's whole configuration: read, filtered and dropped here.
      let config = await call('server.getConfig', {})
      if (limitsStale(config, { instanceId, now: clock.now(), maxAgeMs: LIMITS_MAX_AGE_MS })) {
        await refreshLimits()
        config = await call('server.getConfig', {}).catch(() => config)
      }
      return limitsOf(config, { instanceId, model, now: clock.now() })
    },

    /**
     * Sends one orchestration command; resolves `{ sequence }`. Throws T3Error. Safe to repeat with the
     * same commandId: T3 replays the first receipt.
     */
    async dispatch(command, options = {}) {
      if (!command || typeof command.type !== 'string') throw new TypeError('dispatch needs a command with a type')
      need(command.commandId, 'commandId')
      const value = await call('orchestration.dispatchCommand', command, { ...options, maybeDelivered: true })
      return { sequence: Number(value?.sequence) }
    },

    /**
     * One call to T3's HTTP API with our session (the voice endpoints: /api/voice/…, scope orchestration:operate).
     * Waits for the connection like a command; the timeout covers the answer's body too.
     * @param {string} pathname
     * @param {{ method?: string, body?: Uint8Array|string, headers?: Record<string,string>, timeoutMs?: number, readyWaitMs?: number, as?: 'json'|'bytes' }} [o]
     * @returns {Promise<{ ok: boolean, status: number, data: any }>} data: parsed JSON (null if none) or the bytes
     */
    async http(pathname, { method = 'GET', body, headers = {}, timeoutMs = 60_000, readyWaitMs, as = 'json' } = {}) {
      await waitReady(readyWaitMs ?? T.readyWaitMs)
      if (!session || !origin) throw new T3Error('offline', 'T3 is not connected')
      const controller = new AbortController()
      const timer = clock.setTimeout(() => controller.abort(), timeoutMs)
      try {
        const res = await fetch(new URL(pathname, origin), { method, body, headers: { ...headers, authorization: `Bearer ${session.token}` }, signal: controller.signal })
        let data = null
        if (as === 'bytes') data = new Uint8Array(await res.arrayBuffer())
        else {
          const text = await res.text()
          try {
            data = text ? JSON.parse(text) : null
          } catch {
            data = null
          }
        }
        return { ok: res.ok, status: res.status, data }
      } catch (error) {
        throw new T3Error(controller.signal.aborted ? 'timeout' : 'offline', redact(String(error?.message ?? error)))
      } finally {
        clock.clearTimeout(timer)
      }
    },

    get state() {
      return state
    },

    /** For the status page and /status: nothing secret in here. */
    status() {
      return {
        state,
        lastError,
        origin,
        lastSequence,
        connectedAt,
        sessionExpiresAt: session ? new Date(session.expiresAt).toISOString() : null,
      }
    },
  }
}
