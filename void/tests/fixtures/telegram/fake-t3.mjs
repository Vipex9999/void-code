// A fake of the parts of T3's server the Telegram service talks to, for tests only. Two roles in one file:
//
// 1. Imported: `createFakeT3({ home })` starts an in-process HTTP server on 127.0.0.1 with an ephemeral port
//    (never 24860-24863), writes `<home>/userdata/server-runtime.json` pointing at it, answers
//    `POST /api/auth/websocket-ticket/rpc`, and speaks T3's WebSocket RPC on `GET /ws?orchestrationProtocol=2`:
//    Effect-RPC JSON framing, count-windowed shell stream that stalls without Acks, scripted snapshot /
//    thread.updated, dispatch receipts (deduped by commandId), scripted failures, Ping → Pong, heartbeats.
//    The WebSocket server side is a minimal hand-written RFC 6455 implementation (text frames, ping/pong,
//    close, fragmented client messages), because Node has a WebSocket client but no server.
//
// 2. Run as a program (`node fake-t3.mjs auth session issue ... --json`): a stand-in for T3's CLI
//    (`apps/server/src/cli/auth.ts`). Like the real CLI it shares state with the server through files under
//    VOIDCODE_HOME (the real one shares statev2.sqlite), so a session the CLI issues is valid on the fake server
//    at once and a session it revokes closes that session's sockets. Behaviour is scripted through
//    `<home>/fake-cli/behavior.json`; every call is recorded in `<home>/fake-cli/calls.jsonl` (without tokens).
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const ALLOWED_SCOPES = new Set(['orchestration:read', 'orchestration:operate', 'access:write', 'settings:write', 'source-control:write', 'providers:manage'])

// ---- state shared between the fake server and the fake CLI (files under VOIDCODE_HOME) ----

const cliDir = home => path.join(home, 'fake-cli')
const sessionsFile = home => path.join(cliDir(home), 'sessions.json')
const behaviorFile = home => path.join(cliDir(home), 'behavior.json')
const callsFile = home => path.join(cliDir(home), 'calls.jsonl')

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
  // Windows refuses to replace a file another process is reading at that instant (the fake server polls
  // sessions.json); retry briefly instead of failing the scripted CLI call.
  for (let tries = 0; ; tries++) {
    try {
      fs.renameSync(tmp, file)
      return
    } catch (error) {
      if (tries >= 50 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
}

const readSessions = home => readJsonFile(sessionsFile(home), { sessions: {} })

/**
 * Read-modify-write of sessions.json under a lock. The real CLI writes to SQLite in a transaction; two fake
 * CLI runs at once (a leftover revoke next to a fresh issue) would otherwise lose one of the two writes.
 */
function updateSessions(home, change) {
  const lock = path.join(cliDir(home), 'sessions.lock')
  fs.mkdirSync(cliDir(home), { recursive: true })
  for (let tries = 0; ; tries++) {
    try {
      fs.mkdirSync(lock)
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      if (tries >= 500) {
        // A run killed while holding the lock (5 s): take it over.
        fs.rmdirSync(lock)
        continue
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    }
  }
  try {
    const state = readSessions(home)
    const result = change(state)
    writeJsonFile(sessionsFile(home), state)
    return result
  } finally {
    // Not rmSync: in Node 24.13 it silently leaves a folder whose path has an umlaut.
    fs.rmdirSync(lock)
  }
}

/** Sets what the fake CLI does next: `{ issue: 'ok'|'fail'|'garbage'|'hang'|'noisy', revoke: 'ok'|'fail', scopes? }`. */
export function setCliBehavior(home, behavior) {
  writeJsonFile(behaviorFile(home), behavior)
}

/** Every recorded CLI call: `{ args, electronRunAsNode, t3Home }` (tokens are never recorded). */
export function readCliCalls(home) {
  try {
    return fs.readFileSync(callsFile(home), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  } catch {
    return []
  }
}

/** All sessions the fake CLI issued, by id: `{ token, scopes, subject, expiresAt, revoked }`. */
export function readCliSessions(home) {
  return readSessions(home).sessions
}

// ---- the fake CLI ----

async function runCli(argv) {
  const home = process.env.VOIDCODE_HOME
  if (!home) {
    process.stderr.write('VOIDCODE_HOME is not set\n')
    process.exit(2)
  }
  fs.mkdirSync(cliDir(home), { recursive: true })
  fs.appendFileSync(callsFile(home), JSON.stringify({ args: argv, electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null, t3Home: home }) + '\n')
  const behavior = readJsonFile(behaviorFile(home), {})
  const [group, sub, verb, ...rest] = argv
  if (group !== 'auth' || sub !== 'session') {
    process.stderr.write(`unknown command: ${argv.join(' ')}\n`)
    process.exit(2)
  }
  if (verb === 'issue') {
    const scopes = []
    let ttl = null
    let label = null
    let json = false
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i]
      if (flag === '--scope') scopes.push(rest[++i])
      else if (flag === '--ttl') ttl = rest[++i]
      else if (flag === '--label') label = rest[++i]
      else if (flag === '--json') json = true
      else {
        process.stderr.write(`unknown flag ${flag}\n`)
        process.exit(2)
      }
    }
    for (const scope of scopes) {
      if (!ALLOWED_SCOPES.has(scope)) {
        process.stderr.write(`invalid scope ${scope}\n`)
        process.exit(2)
      }
    }
    const ttlMatch = /^(\d+)(ms|s|m|h|d|w)$/.exec(ttl ?? '30d')
    if (!ttlMatch) {
      process.stderr.write('Invalid duration. Use values like 5m, 1h, 30d, or 15 minutes.\n')
      process.exit(2)
    }
    if (behavior.issue === 'fail') {
      process.stderr.write('ServerAuthInternalError: could not open the session store (scripted)\n')
      process.exit(1)
    }
    if (behavior.issue === 'hang') {
      setInterval(() => {}, 1000)
      return
    }
    const unitMs = { ms: 1, s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[ttlMatch[2]]
    const sessionId = `ses_${crypto.randomUUID()}`
    const token = `t3tok_${crypto.randomBytes(24).toString('base64url')}`
    const expiresAt = new Date(Date.now() + Number(ttlMatch[1]) * unitMs).toISOString()
    const granted = behavior.scopes ?? (scopes.length ? [...new Set(scopes)] : ['orchestration:read', 'orchestration:operate', 'access:write'])
    updateSessions(home, state => {
      state.sessions[sessionId] = { token, scopes: granted, subject: 'cli-issued-session', label, expiresAt, revoked: false }
    })
    if (behavior.issue === 'garbage') {
      // A broken CLI that prints the token but no JSON: the client must not echo stdout anywhere.
      process.stdout.write(`Issued bearer access token ${sessionId}.\nToken: ${token}\n`)
      return
    }
    const out = { sessionId, token, method: 'bearer-access-token', scopes: granted, subject: 'cli-issued-session', client: { label }, expiresAt }
    // 'noisy': a log line before the JSON, as a CLI with logs on stdout would print.
    if (behavior.issue === 'noisy') process.stdout.write('timestamp=2026-12-08T00:00:00Z level=INFO message="sweeping uploads"\n')
    process.stdout.write(json ? JSON.stringify(out, null, 2) + '\n' : `Issued bearer access token ${sessionId}.\nToken: ${token}\n`)
    return
  }
  if (verb === 'revoke') {
    const id = rest[0]
    if (behavior.revoke === 'fail') {
      process.stderr.write('could not reach the session store (scripted)\n')
      process.exit(1)
    }
    const found = updateSessions(home, state => {
      const live = Boolean(state.sessions[id] && !state.sessions[id].revoked)
      if (live) state.sessions[id].revoked = true
      return live
    })
    process.stdout.write(found ? `Revoked session ${id}.\n` : `No active session found for ${id}.\n`)
    return
  }
  process.stderr.write(`unknown verb ${verb}\n`)
  process.exit(2)
}

// ---- RFC 6455 server framing (only what the client side of the test needs) ----

function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8')
  let header
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length])
  } else if (body.length < 65536) {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(body.length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = 0x80 | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(body.length), 2)
  }
  return Buffer.concat([header, body])
}

/** One accepted WebSocket: parses masked client frames, reassembles fragments, answers pings. */
class FakeSocket {
  constructor(socket, onText, onClose) {
    this.socket = socket
    this.onText = onText
    this.onClose = onClose
    this.buffer = Buffer.alloc(0)
    this.fragments = null
    this.closed = false
    socket.on('data', chunk => this.#feed(chunk))
    socket.on('close', () => this.#finish())
    socket.on('error', () => this.#finish())
  }

  #finish() {
    if (this.closed) return
    this.closed = true
    this.onClose()
  }

  #feed(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      if (this.buffer.length < 2) return
      const fin = (this.buffer[0] & 0x80) !== 0
      const opcode = this.buffer[0] & 0x0f
      const masked = (this.buffer[1] & 0x80) !== 0
      let length = this.buffer[1] & 0x7f
      let offset = 2
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        length = Number(this.buffer.readBigUInt64BE(2))
        offset = 10
      }
      if (!masked) {
        // RFC 6455 5.1: a server must close the connection on an unmasked client frame.
        this.close(1002, 'unmasked frame')
        return
      }
      if (this.buffer.length < offset + 4 + length) return
      const mask = this.buffer.subarray(offset, offset + 4)
      const payload = Buffer.from(this.buffer.subarray(offset + 4, offset + 4 + length))
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
      this.buffer = this.buffer.subarray(offset + 4 + length)
      this.#frame(fin, opcode, payload)
      if (this.closed) return
    }
  }

  #frame(fin, opcode, payload) {
    if (opcode === 0x8) {
      if (!this.closed) {
        try {
          this.socket.write(encodeFrame(0x8, payload.subarray(0, 2)))
        } catch {}
        this.socket.end()
      }
      this.#finish()
      return
    }
    if (opcode === 0x9) {
      this.#write(encodeFrame(0xa, payload))
      return
    }
    if (opcode === 0xa) return
    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) this.onText(payload.toString('utf8'))
      else this.fragments = [payload]
      return
    }
    if (opcode === 0x0 && this.fragments) {
      this.fragments.push(payload)
      if (fin) {
        const whole = Buffer.concat(this.fragments)
        this.fragments = null
        this.onText(whole.toString('utf8'))
      }
    }
  }

  #write(buffer) {
    if (this.closed) return
    try {
      this.socket.write(buffer)
    } catch {}
  }

  sendText(text) {
    this.#write(encodeFrame(0x1, text))
  }

  close(code = 1000, reason = '') {
    if (this.closed) return
    const body = Buffer.alloc(2 + Buffer.byteLength(reason))
    body.writeUInt16BE(code, 0)
    body.write(reason, 2)
    this.#write(encodeFrame(0x8, body))
    this.socket.end()
    this.#finish()
  }

  /** Drops the TCP connection without a close frame, like a crashed server or a lost network. */
  destroy() {
    this.socket.destroy()
    this.#finish()
  }
}

// ---- sample data ----

/** A ThreadShell in the wire form T3 0.1.15 sends (full form, no compactShell). */
export function sampleThread(overrides = {}) {
  const now = '2026-12-08T10:00:00.000Z'
  return {
    id: 'thread-1',
    projectId: 'project-1',
    title: 'Fix the login page',
    providerInstanceId: 'claudeAgent',
    modelSelection: { instanceId: 'claudeAgent', model: 'claude-opus-5-5' },
    runtimeMode: 'full-access',
    interactionMode: 'default',
    branch: null,
    worktreePath: null,
    createdBy: 'user',
    creationSource: 'web',
    lineage: { rootThreadId: 'thread-1' },
    latestRunId: null,
    activeRunId: null,
    status: 'idle',
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: null,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    ...overrides,
  }
}

export function sampleProject(overrides = {}) {
  return { id: 'project-1', title: 'Void Code', workspaceRoot: 'C:/work/void-code', archivedAt: null, ...overrides }
}

// ---- the fake server ----

/**
 * @param {{ home: string, pid?: number, ackWindow?: number, heartbeatMs?: number, writeRuntime?: boolean }} options
 *   ackWindow: chunks a stream may have unacknowledged before it stalls (T3: 8 for the shell).
 *   heartbeatMs: send `{"_tag":"Pong"}` after this much idle time (T3: 20 s); 0 = off.
 */
export async function createFakeT3({ home, pid = process.pid, ackWindow = 8, heartbeatMs = 0, writeRuntime = true } = {}) {
  const tickets = new Map() // ticket -> sessionId (single use)
  const sockets = new Set() // { ws, sessionId, streams: Map<requestId, Stream> }
  /** Every shell item the fake has published, with its sequence (the replay log). */
  const log = []
  let sequence = 100
  let prunedThrough = 0
  let snapshotState = { threads: [sampleThread()], archivedThreads: [], projects: [sampleProject()] }
  const projections = new Map()
  const receipts = new Map() // commandId -> sequence
  const record = {
    ticketRequests: [], // { authorization, origin, method }
    upgrades: [], // { url, origin, ticket, ticketValid }; Node 26 sends a handshake refused with 401 twice (same ticket)
    requests: [], // every decoded Request frame
    acks: [], // requestIds
    interrupts: [], // requestIds the client gave up on
    pings: 0,
    commands: [], // dispatched commands that took effect (not replays)
    dispatches: [], // every dispatch payload, replays too
  }
  let commandFailure = null
  let commandHold = null
  let silent = false
  let projectionFailure = null
  let serverConfig = { providers: [] }
  let refreshProviders = () => {}
  let streamFailure = null
  let rejectUpgrades = null

  const validSession = sessionId => {
    const entry = readSessions(home).sessions[sessionId]
    return entry && !entry.revoked && Date.parse(entry.expiresAt) > Date.now() ? entry : null
  }
  const sessionByToken = token => {
    for (const [id, entry] of Object.entries(readSessions(home).sessions)) if (entry.token === token) return validSession(id) ? { id, ...entry } : null
    return null
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'POST' && url.pathname === '/api/auth/websocket-ticket/rpc') {
      const authorization = req.headers.authorization ?? null
      record.ticketRequests.push({ authorization, origin: req.headers.origin ?? null, method: req.method })
      const token = /^Bearer (.+)$/.exec(authorization ?? '')?.[1]
      const session = token ? sessionByToken(token) : null
      if (!session) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ _tag: 'EnvironmentAuthInvalidError', reason: 'invalid_credential' }))
        return
      }
      const ticket = `wst_${crypto.randomBytes(16).toString('base64url')}`
      tickets.set(ticket, session.id)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ticket, expiresAt: new Date(Date.now() + 60_000).toISOString() }))
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end('{"error":"not_found"}')
  })

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const ticket = url.searchParams.get('wsTicket')
    const sessionId = ticket ? tickets.get(ticket) : null
    if (ticket) tickets.delete(ticket)
    const ticketValid = Boolean(sessionId && validSession(sessionId))
    record.upgrades.push({ url: req.url, origin: req.headers.origin ?? null, ticket, ticketValid })
    const refuse = (status, text) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
    }
    if (url.pathname !== '/ws') return refuse(404, 'Not Found')
    if (url.searchParams.get('orchestrationProtocol') !== '2') return refuse(426, 'Upgrade Required')
    if (rejectUpgrades) return refuse(rejectUpgrades, 'Refused')
    if (!ticketValid) return refuse(401, 'Unauthorized')
    const key = req.headers['sec-websocket-key']
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64')
    // No Sec-WebSocket-Extensions in the answer: permessage-deflate offered by the client is declined.
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.setNoDelay(true)
    const conn = { sessionId, streams: new Map(), lastWrite: Date.now(), ws: null }
    conn.ws = new FakeSocket(socket, text => onMessage(conn, text), () => sockets.delete(conn))
    sockets.add(conn)
  })

  const send = (conn, message) => {
    if (silent) return
    conn.lastWrite = Date.now()
    conn.ws.sendText(JSON.stringify(message))
  }

  const exitSuccess = (conn, requestId, value) => send(conn, { _tag: 'Exit', requestId, exit: { _tag: 'Success', value } })
  const exitFail = (conn, requestId, error) => send(conn, { _tag: 'Exit', requestId, exit: { _tag: 'Failure', cause: [{ _tag: 'Fail', error }] } })

  /** A count-windowed stream like T3's OutputProtocol: at most `ackWindow` chunks in flight. */
  const pump = (conn, stream) => {
    while (stream.queue.length && stream.inFlight < ackWindow) {
      stream.inFlight++
      send(conn, { _tag: 'Chunk', requestId: stream.id, values: stream.queue.shift() })
    }
  }

  const shellSnapshot = () => ({
    kind: 'snapshot',
    snapshot: { schemaVersion: 1, snapshotSequence: sequence, threads: snapshotState.threads, archivedThreads: snapshotState.archivedThreads, projects: snapshotState.projects },
  })

  /**
   * What a subscription without replay gets, like T3 0.1.15 (ShellStream.ts shellStreamItemsFromInitialSnapshot):
   * the snapshot, then, when a project's repository identity resolved to nothing (a folder that is no git
   * repository, like every sample project here), a second "snapshot" that only refreshes those projects, with
   * threads: [] and resolvedRepositoryIdentityRoots (recorded/shell-subscribe-chunk.json).
   */
  const initialShellItems = () => {
    const full = shellSnapshot()
    const roots = [...new Set(full.snapshot.projects.filter(p => p?.workspaceRoot && p.repositoryIdentity == null).map(p => p.workspaceRoot))]
    if (!roots.length) return [full]
    const projects = full.snapshot.projects.filter(p => roots.includes(p.workspaceRoot))
    return [full, { kind: 'snapshot', snapshot: { ...full.snapshot, projects, threads: [], archivedThreads: [] }, resolvedRepositoryIdentityRoots: roots }]
  }

  function onMessage(conn, text) {
    let message
    try {
      message = JSON.parse(text)
    } catch {
      send(conn, { _tag: 'Defect', defect: 'bad json' })
      return
    }
    if (message._tag === 'Ping') {
      record.pings++
      send(conn, { _tag: 'Pong' })
      return
    }
    if (message._tag === 'Ack') {
      record.acks.push(message.requestId)
      const stream = conn.streams.get(message.requestId)
      if (stream) {
        stream.inFlight = Math.max(0, stream.inFlight - 1)
        pump(conn, stream)
      }
      return
    }
    if (message._tag === 'Interrupt') {
      record.interrupts.push(message.requestId)
      conn.streams.delete(message.requestId)
      send(conn, { _tag: 'Exit', requestId: message.requestId, exit: { _tag: 'Failure', cause: [{ _tag: 'Interrupt', fiberId: null }] } })
      return
    }
    if (message._tag !== 'Request') return
    record.requests.push(message)
    const { id, tag, payload } = message
    if (tag === 'orchestration.subscribeShell') {
      if (streamFailure) {
        exitFail(conn, id, streamFailure)
        return
      }
      const stream = { id, queue: [], inFlight: 0, payload }
      conn.streams.set(id, stream)
      const after = payload?.afterSequence
      if (after !== undefined && after >= prunedThrough && after <= sequence) {
        const replay = log.filter(item => item.sequence > after)
        if (replay.length) stream.queue.push(replay)
      } else {
        stream.queue.push(initialShellItems())
      }
      if (payload?.requestCompletionMarker) stream.queue.push([{ kind: 'synchronized', throughSequence: sequence }])
      pump(conn, stream)
      return
    }
    if (tag === 'orchestration.getThreadProjection') {
      if (projectionFailure) {
        exitFail(conn, id, projectionFailure)
        return
      }
      const full = projections.get(payload?.threadId)
      if (!full) {
        exitFail(conn, id, { _tag: 'OrchestrationV2GetThreadProjectionError', threadId: payload?.threadId, message: `Thread ${payload?.threadId} was not found.` })
        return
      }
      const fields = new Set(payload.fields ?? ['runs', 'runtimeRequests', 'messages', 'plans', 'turnItems'])
      const sliced = { thread: full.thread }
      for (const key of ['runs', 'attempts', 'providerThreads', 'providerTurns', 'runtimeRequests', 'messages', 'plans', 'turnItems', 'checkpoints']) sliced[key] = fields.has(key) ? (full[key] ?? []) : []
      exitSuccess(conn, id, sliced)
      return
    }
    if (tag === 'server.getConfig') {
      exitSuccess(conn, id, serverConfig)
      return
    }
    if (tag === 'server.refreshProviders') {
      // T3 answers a limitsOnly refresh without providers, once every one of them was read again.
      Promise.resolve(refreshProviders(payload)).then(
        () => exitSuccess(conn, id, { providers: [] }),
        error => exitFail(conn, id, { _tag: 'ServerProviderRefreshError', message: String(error?.message ?? error) }),
      )
      return
    }
    if (tag === 'orchestration.dispatchCommand') {
      record.dispatches.push(payload)
      if (receipts.has(payload?.commandId)) {
        // T3 replays the original receipt for a commandId it has seen (ws.ts:2697-2698).
        exitSuccess(conn, id, { sequence: receipts.get(payload.commandId) })
        return
      }
      const failure = commandFailure?.(payload)
      if (failure) {
        exitFail(conn, id, { _tag: 'OrchestrationV2DispatchCommandError', commandId: payload.commandId, commandType: payload.type, message: failure.message, ...(failure.detail ? { detail: failure.detail } : {}) })
        return
      }
      if (commandHold?.(payload)) return // never answered: timeout tests
      sequence++
      receipts.set(payload.commandId, sequence)
      record.commands.push(payload)
      exitSuccess(conn, id, { sequence })
      return
    }
    exitFail(conn, id, { _tag: 'RpcClientError', message: `unknown method ${tag}` })
  }

  // The real server closes a socket when its session is revoked or expires (ws.ts:4858-4870).
  const watcher = setInterval(() => {
    for (const conn of [...sockets]) if (!validSession(conn.sessionId)) conn.ws.close(1000, 'session ended')
    if (heartbeatMs > 0 && !silent) for (const conn of sockets) if (Date.now() - conn.lastWrite >= heartbeatMs) send(conn, { _tag: 'Pong' })
  }, 25)
  watcher.unref()

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  const origin = `http://127.0.0.1:${port}`
  const runtimeFile = path.join(home, 'userdata', 'server-runtime.json')
  if (writeRuntime) writeJsonFile(runtimeFile, { version: 1, pid, port, origin, startedAt: new Date().toISOString(), serverVersion: '0.1.15-fake' })

  const publish = item => {
    sequence++
    const stamped = { ...item, sequence }
    log.push(stamped)
    for (const conn of sockets) {
      for (const stream of conn.streams.values()) {
        stream.queue.push([stamped])
        pump(conn, stream)
      }
    }
    return stamped
  }

  return {
    home,
    port,
    origin,
    runtimeFile,
    record,
    get sequence() {
      return sequence
    },
    get connections() {
      return sockets.size
    },
    /** Replaces what the next snapshot contains. */
    setSnapshot(next) {
      snapshotState = { threads: [], archivedThreads: [], projects: [], ...next }
    },
    /** Publishes a `thread.updated` to every open shell stream and keeps it for replay. */
    updateThread(thread, location = 'active') {
      const index = snapshotState.threads.findIndex(t => t.id === thread.id)
      if (index >= 0) snapshotState.threads[index] = thread
      else snapshotState.threads.push(thread)
      return publish({ kind: 'thread.updated', location, thread })
    },
    /** Publishes any shell item (kind and fields as T3 sends them); `sequence` is added. */
    publish,
    /** Bumps the sequence without publishing, as events the shell filters out do. */
    advance(by = 1) {
      sequence += by
    },
    /** Pretends the event log was pruned: an older afterSequence gets a fresh snapshot. */
    prune() {
      prunedThrough = sequence
    },
    setProjection(threadId, projection) {
      projections.set(threadId, projection)
    },
    /** What server.getConfig answers. */
    setConfig(config) {
      serverConfig = config
    },
    /** `fn(payload)`: what a server.refreshProviders does; answered when its promise is done. */
    onRefresh(fn) {
      refreshProviders = fn
    },
    /** `fn(command) -> { message, detail? } | undefined`: makes matching dispatches fail as T3 would. */
    failCommands(fn) {
      commandFailure = fn
    },
    /** `fn(command) -> boolean`: matching dispatches are never answered. */
    holdCommands(fn) {
      commandHold = fn
    },
    failProjections(error) {
      projectionFailure = error
    },
    /** Makes subscribeShell end with this error (e.g. EnvironmentAuthorizationError). */
    failStreams(error) {
      streamFailure = error
    },
    /** Answers every upgrade with this HTTP status (null = normal). */
    rejectUpgrades(status) {
      rejectUpgrades = status
    },
    /** Stops writing anything (no Pong, no chunks, no exits) to simulate a hung connection. */
    silence(on = true) {
      silent = on
    },
    /** Drops every connection without a close frame. */
    dropConnections() {
      for (const conn of [...sockets]) conn.ws.destroy()
    },
    revokeAll() {
      updateSessions(home, state => {
        for (const entry of Object.values(state.sessions)) entry.revoked = true
      })
    },
    async close() {
      clearInterval(watcher)
      for (const conn of [...sockets]) conn.ws.destroy()
      await new Promise(resolve => server.close(() => resolve()))
    },
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).catch(error => {
    process.stderr.write(String(error?.stack ?? error) + '\n')
    process.exit(1)
  })
}
