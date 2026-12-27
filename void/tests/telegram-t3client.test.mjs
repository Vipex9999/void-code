// Telegram: the T3 client (lib/t3client.mjs) against an in-process fake of T3's server and CLI
// (fixtures/telegram/fake-t3.mjs). No network beyond 127.0.0.1 with ephemeral ports, never 24860-24864.
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createT3Client,
  readServerRuntime,
  parseIssuedSession,
  issueSession,
  decodeExit,
  respondFailureReason,
  commands,
  telegramCommandId,
  subscribeShellPayload,
  defaultBinPath,
  T3Error,
  DEFAULT_PROJECTION_FIELDS,
} from '../features/telegram/lib/t3client.mjs'
import { createFakeT3, setCliBehavior, readCliCalls, readCliSessions, sampleThread } from './fixtures/telegram/fake-t3.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FAKE_CLI = path.join(HERE, 'fixtures', 'telegram', 'fake-t3.mjs')
const FAST = {
  backoffMinMs: 20,
  backoffMaxMs: 150,
  discoveryRetryMs: 40,
  readyWaitMs: 4000,
  requestTimeoutMs: 4000,
  pingEveryMs: 1000,
  livenessTimeoutMs: 5000,
  noAccessRetryMs: 60_000,
  cliTimeoutMs: 20_000,
  openTimeoutMs: 3000,
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function waitFor(check, { timeoutMs = 30_000, what = 'condition' } = {}) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-t3-'))
}

function removeQuietly(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  } catch {}
}

/** A fake T3 plus a client on it; everything is torn down after the test. */
async function setup(t, { timing = {}, fake: fakeOptions = {}, cli, start = true, client: clientOptions = {} } = {}) {
  const home = tempHome()
  const data = path.join(home, 'void', 'telegram')
  if (cli) setCliBehavior(home, cli)
  const fake = await createFakeT3({ home, ...fakeOptions })
  const logs = []
  const states = []
  const items = []
  const client = createT3Client({
    paths: { t3: home, data },
    execPath: process.execPath,
    binPath: FAKE_CLI,
    log: (level, message) => logs.push(`${level} ${message}`),
    timing: { ...FAST, ...timing },
    ...clientOptions,
  })
  client.onState(s => states.push(s))
  client.onShell(item => items.push(item))
  t.after(async () => {
    await client.stop()
    await fake.close()
    removeQuietly(home)
  })
  if (start) client.start()
  /** No token the fake CLI ever issued may show up in a log line, the last error or the status. */
  const assertNoSecrets = () => {
    const visible = [...logs, String(client.status().lastError ?? ''), JSON.stringify(client.status())].join('\n')
    for (const entry of Object.values(readCliSessions(home))) assert.ok(!visible.includes(entry.token), 'a session token leaked into logs or status')
  }
  return { home, data, fake, client, logs, states, items, assertNoSecrets }
}

const ready = (client, what = 'ready') => waitFor(() => client.state === 'ready', { what })

// ---- pure parts ----

test('discovery: only a server-runtime.json with our own pid counts; dev folder is the fallback', () => {
  const home = tempHome()
  try {
    assert.equal(readServerRuntime(home), null, 'no file')
    const file = path.join(home, 'userdata', 'server-runtime.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '{ broken')
    assert.equal(readServerRuntime(home), null, 'malformed JSON')
    fs.writeFileSync(file, JSON.stringify({ version: 1, pid: process.pid + 1, port: 5, origin: 'http://127.0.0.1:5' }))
    assert.equal(readServerRuntime(home), null, 'another process (e.g. the user\'s real app next to a test copy)')
    fs.writeFileSync(file, JSON.stringify({ version: 1, pid: process.pid, port: 5, origin: 'file:///etc/passwd' }))
    assert.equal(readServerRuntime(home), null, 'not http')
    fs.writeFileSync(file, JSON.stringify({ version: 1, pid: process.pid, port: 4711, origin: 'http://127.0.0.1:4711/', serverVersion: '0.1.15' }))
    assert.deepEqual(readServerRuntime(home), { origin: 'http://127.0.0.1:4711', port: 4711, pid: process.pid, serverVersion: '0.1.15', file })
    fs.rmSync(file)
    const dev = path.join(home, 'dev', 'server-runtime.json')
    fs.mkdirSync(path.dirname(dev), { recursive: true })
    fs.writeFileSync(dev, JSON.stringify({ version: 1, pid: 77, port: 1, origin: 'http://127.0.0.1:1' }))
    assert.equal(readServerRuntime(home, { pid: 78 }), null)
    assert.equal(readServerRuntime(home, { pid: 77 })?.origin, 'http://127.0.0.1:1')
  } finally {
    removeQuietly(home)
  }
})

test('CLI output: JSON is found between log lines; anything else fails without echoing stdout', () => {
  const json = JSON.stringify({ sessionId: 'ses_1', token: 'tok_secret', method: 'bearer-access-token', scopes: ['orchestration:read', 'orchestration:operate'], subject: 'cli-issued-session', client: {}, expiresAt: '2026-12-09T10:00:00.000Z' }, null, 2)
  const parsed = parseIssuedSession(`level=INFO message="x"\n${json}\n`)
  assert.deepEqual(parsed, { sessionId: 'ses_1', token: 'tok_secret', expiresAt: Date.parse('2026-12-09T10:00:00.000Z'), scopes: ['orchestration:read', 'orchestration:operate'] })
  for (const bad of ['', 'Token: tok_secret', '{"sessionId":"ses_1"}', '{"token":"tok_secret","sessionId":""}']) {
    assert.throws(() => parseIssuedSession(bad), error => error instanceof T3Error && !error.message.includes('tok_secret'))
  }
  assert.ok(Number.isNaN(parseIssuedSession('{"sessionId":"a","token":"b","expiresAt":"never"}').expiresAt))
})

test('the CLI runs as `<exe> <bin.mjs> auth session issue` with exactly our scopes, 1d, ELECTRON_RUN_AS_NODE and VOIDCODE_HOME', async () => {
  const home = tempHome()
  try {
    const issued = await issueSession({ execPath: process.execPath, binPath: FAKE_CLI, t3Home: home })
    assert.match(issued.sessionId, /^ses_/)
    assert.ok(issued.expiresAt > Date.now() + 23 * 3_600_000 && issued.expiresAt <= Date.now() + 24 * 3_600_000)
    const [call] = readCliCalls(home)
    assert.deepEqual(call.args, ['auth', 'session', 'issue', '--scope', 'orchestration:read', '--scope', 'orchestration:operate', '--ttl', '1d', '--label', 'Void Code Telegram', '--json'])
    assert.equal(call.electronRunAsNode, '1')
    assert.equal(call.t3Home, home)
    assert.deepEqual(readCliSessions(home)[issued.sessionId].scopes, ['orchestration:read', 'orchestration:operate'])

    setCliBehavior(home, { issue: 'noisy' })
    assert.ok((await issueSession({ execPath: process.execPath, binPath: FAKE_CLI, t3Home: home })).token)

    setCliBehavior(home, { issue: 'ok', scopes: ['orchestration:read'] })
    await assert.rejects(issueSession({ execPath: process.execPath, binPath: FAKE_CLI, t3Home: home }), { code: 'no-access', message: /orchestration:operate/ })

    await assert.rejects(issueSession({ execPath: process.execPath, binPath: path.join(home, 'missing', 'bin.mjs'), t3Home: home }), { code: 'no-access', message: /missing/ })
  } finally {
    removeQuietly(home)
  }
})

test('the CLI is given up on when it hangs', async () => {
  const home = tempHome()
  try {
    setCliBehavior(home, { issue: 'hang' })
    const started = Date.now()
    await assert.rejects(issueSession({ execPath: process.execPath, binPath: FAKE_CLI, t3Home: home, timeoutMs: 600 }), { code: 'no-access', message: /did not finish in time/ })
    assert.ok(Date.now() - started < 5000)
  } finally {
    removeQuietly(home)
  }
})

test('exits: success, typed failure, auth failure, die, interrupt and the older {reasons} form', () => {
  assert.deepEqual(decodeExit({ _tag: 'Success', value: { sequence: 4 } }), { ok: true, value: { sequence: 4 } })
  const rejected = decodeExit({ _tag: 'Failure', cause: [{ _tag: 'Fail', error: { _tag: 'OrchestrationV2DispatchCommandError', commandId: 'c', commandType: 'runtime-request.respond', message: 'Runtime request R is resolved.', detail: 'Runtime request R is resolved.' } }] })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error.code, 'rejected')
  assert.equal(rejected.error.tag, 'OrchestrationV2DispatchCommandError')
  assert.equal(respondFailureReason(rejected.error), 'closed')
  const auth = decodeExit({ _tag: 'Failure', cause: { reasons: [{ _tag: 'Fail', error: { _tag: 'EnvironmentAuthorizationError', message: 'needs orchestration:operate' } }] } })
  assert.equal(auth.error.code, 'no-access')
  assert.equal(decodeExit({ _tag: 'Failure', cause: [{ _tag: 'Die', defect: { message: 'boom' } }] }).error.code, 'defect')
  assert.equal(decodeExit({ _tag: 'Failure', cause: [{ _tag: 'Interrupt', fiberId: null }] }).error.code, 'interrupted')
  assert.equal(decodeExit({ _tag: 'Weird' }).error.code, 'protocol')
  assert.equal(decodeExit(undefined).error.code, 'protocol')
})

test('respond failures are told apart by T3\'s own messages', () => {
  const err = message => new T3Error('rejected', message, { detail: message })
  assert.equal(respondFailureReason(err('Runtime request R1 was not found.')), 'not-found')
  assert.equal(respondFailureReason(err('Runtime request R1 is expired.')), 'closed')
  assert.equal(respondFailureReason(err('Runtime request R1 is cancelled.')), 'closed')
  assert.equal(respondFailureReason(err('Feedback requires a live approval that supports it and a decline decision.')), 'feedback-unsupported')
  assert.equal(respondFailureReason(err('No question has the id "q9".')), 'unknown-question')
  assert.equal(respondFailureReason(err('Answer each question before sending.')), 'missing-answer')
  assert.equal(respondFailureReason(err('The provider for this project is disabled.')), 'provider-disabled')
  assert.equal(respondFailureReason(err('Something else')), 'other')
  assert.equal(respondFailureReason(new T3Error('timeout', 'Runtime request R1 was not found.')), 'other', 'only refusals are classified')
  assert.equal(respondFailureReason(new Error('x')), 'other')
})

test('command builders produce the exact payloads T3 expects', () => {
  assert.equal(telegramCommandId('cb', '4711'), 'tg:cb:4711')
  assert.equal(telegramCommandId('upd', 99, 'send'), 'tg:upd:99:send')
  assert.deepEqual(commands.respondApproval({ commandId: 'c1', threadId: 'T', requestId: 'R', decision: 'accept' }), { type: 'runtime-request.respond', commandId: 'c1', threadId: 'T', requestId: 'R', decision: 'accept' })
  assert.deepEqual(commands.respondApproval({ commandId: 'c1', threadId: 'T', requestId: 'R', decision: 'decline', feedback: 'use pnpm' }).feedback, 'use pnpm')
  assert.throws(() => commands.respondApproval({ commandId: 'c1', threadId: 'T', requestId: 'R', decision: 'accept', feedback: 'x' }), /decline/)
  assert.throws(() => commands.respondApproval({ commandId: 'c1', threadId: 'T', requestId: 'R', decision: 'yes' }), /unknown decision/)
  assert.throws(() => commands.respondApproval({ commandId: '', threadId: 'T', requestId: 'R', decision: 'accept' }), /commandId/)
  assert.deepEqual(commands.respondAnswers({ commandId: 'c2', threadId: 'T', requestId: 'R', answers: { q1: 'A', q2: ['X', 'Y'] } }), { type: 'runtime-request.respond', commandId: 'c2', threadId: 'T', requestId: 'R', answers: { q1: 'A', q2: ['X', 'Y'] } })
  assert.throws(() => commands.respondAnswers({ commandId: 'c2', threadId: 'T', requestId: 'R', answers: { q1: 3 } }), /string/)
  assert.deepEqual(commands.dismissUserInput({ commandId: 'c3', threadId: 'T', requestId: 'R' }), { type: 'thread.user-input.dismiss', commandId: 'c3', threadId: 'T', requestId: 'R' })
  assert.deepEqual(commands.sendMessage({ commandId: 'c4', threadId: 'T', text: 'hi' }), {
    type: 'message.dispatch', commandId: 'c4', threadId: 'T', messageId: 'c4', createdBy: 'user', creationSource: 'mobile', text: 'hi', attachments: [], deliveryIntent: 'auto', dispatchMode: { type: 'start_immediately' },
  })
  const queued = commands.sendMessage({ commandId: 'c5', threadId: 'T', text: 'later', mode: 'queue' })
  assert.deepEqual(queued.dispatchMode, { type: 'queue_after_active' })
  assert.equal('deliveryIntent' in queued, false)
  const [mode, send] = commands.acceptPlan({ commandId: 'tg:cb:9', threadId: 'T', planId: 'P' })
  assert.deepEqual(mode, { type: 'thread.interaction-mode.set', commandId: 'tg:cb:9:mode', threadId: 'T', interactionMode: 'default' })
  assert.equal(send.type, 'message.dispatch')
  assert.equal(send.commandId, 'tg:cb:9:send')
  assert.deepEqual(send.sourcePlanRef, { threadId: 'T', planId: 'P' })
  assert.deepEqual(send.dispatchMode, { type: 'start_immediately' })
  assert.equal(send.createdBy, 'user')
  assert.equal(send.creationSource, 'mobile')
  assert.deepEqual(commands.stopThread({ commandId: 'c6', threadId: 'T' }), { type: 'thread.stop', commandId: 'c6', threadId: 'T' })
  assert.deepEqual(commands.interruptRun({ commandId: 'c7', threadId: 'T', runId: 'run-1' }), { type: 'run.interrupt', commandId: 'c7', threadId: 'T', runId: 'run-1', holdQueue: true })
  assert.deepEqual(subscribeShellPayload(), { requestCompletionMarker: true })
  assert.deepEqual(subscribeShellPayload(12), { requestCompletionMarker: true, afterSequence: 12 })
  assert.ok(defaultBinPath().endsWith(path.join('void', 'bin.mjs')) || defaultBinPath().endsWith('bin.mjs'))
})

// ---- against the fake server ----

/** A snapshot of the threads; T3 also sends project-only refreshes as kind "snapshot" (resolvedRepositoryIdentityRoots). */
const fullSnapshot = i => i.kind === 'snapshot' && i.resolvedRepositoryIdentityRoots === undefined

test('connects: own session from the CLI, Bearer ticket, no Origin anywhere, full-form shell subscription, snapshot first', async t => {
  const { home, data, fake, client, states, items, assertNoSecrets } = await setup(t)
  await ready(client)
  await waitFor(() => items.some(i => i.kind === 'synchronized'), { what: 'synchronized' })
  assert.deepEqual(states.slice(0, 2), ['connecting', 'ready'])
  assert.equal(items[0].kind, 'snapshot')
  assert.equal(items[0].snapshot.threads[0].id, 'thread-1')
  // Like T3 0.1.15 for a project that is no git repository: a project-only refresh follows, passed on as it is.
  assert.equal(items[1].kind, 'snapshot')
  assert.deepEqual(items[1].snapshot.threads, [])
  assert.ok(Array.isArray(items[1].resolvedRepositoryIdentityRoots))
  assert.equal(items[2].kind, 'synchronized')

  const sessions = Object.entries(readCliSessions(home))
  assert.equal(sessions.length, 1)
  const [sessionId, entry] = sessions[0]
  assert.deepEqual(fake.record.ticketRequests, [{ authorization: `Bearer ${entry.token}`, origin: null, method: 'POST' }])
  assert.equal(fake.record.upgrades.length, 1)
  assert.equal(fake.record.upgrades[0].origin, null)
  assert.match(fake.record.upgrades[0].url, /^\/ws\?orchestrationProtocol=2&wsTicket=wst_/)
  const subscribe = fake.record.requests.find(r => r.tag === 'orchestration.subscribeShell')
  assert.deepEqual(subscribe.payload, { requestCompletionMarker: true })
  assert.deepEqual(subscribe.headers, [])

  // Only the id goes to disk, never the token.
  const noted = fs.readFileSync(path.join(data, 't3-session.json'), 'utf8')
  assert.ok(noted.includes(sessionId))
  assert.ok(!noted.includes(entry.token))
  const status = client.status()
  assert.equal(status.state, 'ready')
  assert.equal(status.origin, fake.origin)
  assert.equal(status.lastSequence, 100, 'the project-only refresh never moves the cursor')
  assertNoSecrets()
})

test('every chunk is acknowledged, so a long burst arrives whole and in order through a 2-chunk window', async t => {
  const { fake, client, items } = await setup(t, { fake: { ackWindow: 2 } })
  await ready(client)
  await waitFor(() => items.some(i => i.kind === 'synchronized'))
  for (let n = 0; n < 40; n++) fake.updateThread(sampleThread({ title: `step ${n}`, status: 'running' }))
  await waitFor(() => items.filter(i => i.kind === 'thread.updated').length === 40, { what: '40 updates' })
  const titles = items.filter(i => i.kind === 'thread.updated').map(i => i.thread.title)
  assert.deepEqual(titles, Array.from({ length: 40 }, (_, n) => `step ${n}`))
  assert.equal(client.status().lastSequence, fake.sequence)
  const shellId = fake.record.requests.find(r => r.tag === 'orchestration.subscribeShell').id
  const acks = () => fake.record.acks.filter(id => id === shellId).length
  await waitFor(() => acks() >= 42, { what: 'the last acknowledgements, which are still on their way' })
  assert.equal(acks(), 42, 'snapshot + synchronized + 40 updates')
})

test('dispatch: receipts, replay of a known commandId, refusals as T3Error; thread projections by field', async t => {
  const { fake, client } = await setup(t)
  await ready(client)
  const approve = commands.respondApproval({ commandId: telegramCommandId('cb', 'abc'), threadId: 'thread-1', requestId: 'req-1', decision: 'accept' })
  const first = await client.dispatch(approve)
  const again = await client.dispatch(approve)
  assert.equal(first.sequence, again.sequence, 'T3 replays the first receipt')
  assert.equal(fake.record.commands.length, 1, 'acted once')
  assert.deepEqual(fake.record.commands[0], approve)

  fake.failCommands(command => (command.requestId === 'req-gone' ? { message: 'Runtime request req-gone is resolved.', detail: 'Runtime request req-gone is resolved.' } : undefined))
  const refusal = await client.dispatch(commands.respondApproval({ commandId: 'tg:cb:late', threadId: 'thread-1', requestId: 'req-gone', decision: 'decline' })).catch(e => e)
  assert.ok(refusal instanceof T3Error)
  assert.equal(refusal.code, 'rejected')
  assert.equal(refusal.tag, 'OrchestrationV2DispatchCommandError')
  assert.equal(respondFailureReason(refusal), 'closed')
  assert.ok(refusal.raw?.cause, 'the raw exit is kept for the log')

  await assert.rejects(client.dispatch({ type: 'thread.stop' }), TypeError)
  await assert.rejects(client.dispatch(null), TypeError)

  fake.setProjection('thread-1', {
    thread: { id: 'thread-1' },
    runtimeRequests: [{ id: 'req-1', kind: 'command', status: 'pending', responseCapability: { type: 'live', providerSessionId: 'ps', supportsFeedback: true } }],
    turnItems: [{ type: 'approval_request', id: 'ti-1', requestId: 'req-1', requestKind: 'command', prompt: 'npm test' }],
    plans: [],
    messages: [{ id: 'm1', role: 'assistant', text: 'Done.' }],
  })
  const projection = await client.getThreadProjection('thread-1')
  assert.deepEqual(fake.record.requests.at(-1).payload, { threadId: 'thread-1', fields: [...DEFAULT_PROJECTION_FIELDS] })
  assert.equal(projection.turnItems[0].prompt, 'npm test')
  assert.deepEqual(projection.messages, [], 'unrequested slices are empty')
  const messages = await client.getThreadProjection('thread-1', ['messages'])
  assert.equal(messages.messages[0].text, 'Done.')
  await assert.rejects(client.getThreadProjection('nope'), { code: 'rejected', tag: 'OrchestrationV2GetThreadProjectionError' })
  await assert.rejects(client.getThreadProjection('thread-1', ['message']), /unknown projection fields/)
  await assert.rejects(client.getThreadProjection(''), TypeError)
})

test('usage limits: read from T3\'s configuration, of which nothing else comes out or into the log', async t => {
  const { fake, client, logs } = await setup(t)
  await ready(client)
  const usageLimits = (usedPercent, checkedAt) => ({ checkedAt: new Date(checkedAt).toISOString(), windows: [{ id: 'five_hour', kind: 'session', label: 'Session', usedPercent, windowDurationMins: 300 }, { id: 'seven_day_fable', kind: 'weekly', label: 'Weekly', usedPercent: 99 }] })
  const config = limits => ({
    cwd: 'C:/Users/someone/project', settings: { secret: 'hunter2hunter2' },
    providers: [{ instanceId: 'claudeAgent', driver: 'claudeAgent', displayName: 'someone@example.org', enabled: true, installed: true, models: [], auth: { email: 'someone@example.org' }, usageLimits: limits }],
  })
  fake.setConfig(config(usageLimits(41, Date.now())))
  const limits = await client.getUsageLimits({ instanceId: 'claudeAgent', model: 'claude-opus-5-5' })
  assert.deepEqual(limits.map(a => [a.provider, a.account, a.windows.map(w => [w.kind, w.hours, w.percent])]), [['Claude', null, [['hours', 5, 41]]]])
  assert.doesNotMatch(JSON.stringify(limits) + logs.join(), /someone|hunter2|cwd/)
  assert.equal(fake.record.requests.filter(r => r.tag === 'server.refreshProviders').length, 0, 'fresh enough')
  assert.deepEqual(await client.getUsageLimits({ instanceId: 'codex' }), [])

  // An old reading: T3 is asked to read again first, once for everybody who asks meanwhile.
  fake.setConfig(config(usageLimits(41, Date.now() - 6 * 60_000)))
  fake.onRefresh(async () => {
    await sleep(50)
    fake.setConfig(config(usageLimits(43, Date.now())))
  })
  const both = await Promise.all([client.getUsageLimits(), client.getUsageLimits()])
  assert.deepEqual(both.map(l => l[0].windows[0].percent), [43, 43])
  assert.deepEqual(fake.record.requests.filter(r => r.tag === 'server.refreshProviders').map(r => r.payload), [{ limitsOnly: true }])
})

test('usage limits: a slow or failing refresh gives the last reading with its time, and is not repeated at once', async t => {
  const { fake, client, logs } = await setup(t, { timing: { limitsWaitMs: 80 } })
  await ready(client)
  const checkedAt = new Date(Date.now() - 20 * 60_000).toISOString()
  fake.setConfig({ providers: [{ instanceId: 'codex', driver: 'codex', enabled: true, installed: true, models: [], usageLimits: { checkedAt, windows: [{ id: 'primary', kind: 'monthly', label: 'Monthly', usedPercent: 12 }] } }] })
  let release
  fake.onRefresh(() => new Promise((_, reject) => (release = reject)))
  const [codex] = await client.getUsageLimits()
  assert.equal(codex.checkedAt, Date.parse(checkedAt))
  assert.deepEqual([codex.windows[0].kind, codex.windows[0].percent], ['month', 12])
  assert.deepEqual(fake.record.interrupts, [], 'the reading goes on for the next question')
  release(new Error('someone@example.org is signed out'))
  await waitFor(() => logs.some(l => l.includes('usage limits')), { what: 'the failure in the log' })
  assert.doesNotMatch(logs.join(), /someone/)
  assert.equal((await client.getUsageLimits())[0].windows[0].percent, 12)
  assert.equal(fake.record.requests.filter(r => r.tag === 'server.refreshProviders').length, 1)
})

test('a lost connection reconnects with afterSequence and gets the missed updates exactly once', async t => {
  const { fake, client, items, states } = await setup(t)
  await ready(client)
  await waitFor(() => items.some(i => i.kind === 'synchronized'))
  fake.updateThread(sampleThread({ title: 'before', status: 'running' }))
  await waitFor(() => items.some(i => i.thread?.title === 'before'))
  const seen = client.status().lastSequence
  const upgrades = fake.record.upgrades.length

  fake.dropConnections()
  await waitFor(() => client.state !== 'ready', { what: 'loss noticed' })
  // While we are away: two updates the server keeps for replay.
  fake.updateThread(sampleThread({ title: 'missed 1', status: 'waiting' }))
  fake.updateThread(sampleThread({ title: 'missed 2', status: 'completed' }))
  await waitFor(() => client.state === 'ready' && fake.record.upgrades.length > upgrades, { what: 'reconnect' })
  await waitFor(() => items.some(i => i.thread?.title === 'missed 2'), { what: 'replay' })

  const resubscribe = fake.record.requests.filter(r => r.tag === 'orchestration.subscribeShell').at(-1)
  assert.equal(resubscribe.payload.afterSequence, seen)
  const titles = items.filter(i => i.kind === 'thread.updated').map(i => i.thread.title)
  assert.deepEqual(titles, ['before', 'missed 1', 'missed 2'])
  assert.equal(items.filter(fullSnapshot).length, 1, 'a replay, not a second snapshot')
  assert.ok(states.includes('offline'))
})

test('a project-only refresh later in the stream reaches listeners but never moves the cursor', async t => {
  const { fake, client, items } = await setup(t)
  await ready(client)
  await waitFor(() => items.some(i => i.kind === 'synchronized'))
  const before = client.status().lastSequence
  const refresh = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'telegram', 'recorded', 'shell-subscribe-chunk.json'), 'utf8')).values[1]
  fake.publish({ ...refresh, snapshot: { ...refresh.snapshot, snapshotSequence: 3 } })
  await waitFor(() => items.filter(i => i.resolvedRepositoryIdentityRoots).length >= 2, { what: 'the refresh' })
  assert.equal(client.status().lastSequence, before)
})

test('a pruned history answers the resume with a snapshot, which resets the cursor', async t => {
  const { fake, client, items } = await setup(t)
  await ready(client)
  await waitFor(() => items.some(i => i.kind === 'synchronized'))
  fake.dropConnections()
  await waitFor(() => client.state !== 'ready')
  fake.advance(10)
  fake.prune() // everything up to the head is gone; afterSequence 100 is below the pruned mark
  fake.advance(1)
  await waitFor(() => items.filter(fullSnapshot).length === 2, { what: 'second snapshot' })
  assert.equal(client.status().lastSequence >= 111, true)
})

test('snapshot-required is handled inside: the client subscribes fresh and listeners only see the snapshot', async t => {
  const { fake, client, items } = await setup(t)
  await ready(client)
  await waitFor(() => items.some(i => i.kind === 'synchronized'))
  fake.publish({ kind: 'snapshot-required' })
  await waitFor(() => items.filter(fullSnapshot).length === 2, { what: 'fresh snapshot' })
  assert.ok(!items.some(i => i.kind === 'snapshot-required'))
  const subs = fake.record.requests.filter(r => r.tag === 'orchestration.subscribeShell')
  assert.deepEqual(subs.at(-1).payload, { requestCompletionMarker: true })
  assert.ok(fake.record.requests.length >= 2)
})

test('a command lost with its socket is sent again after the reconnect with the same commandId and acts once', async t => {
  const { fake, client } = await setup(t)
  await ready(client)
  let held = true
  fake.holdCommands(() => held)
  const command = commands.sendMessage({ commandId: telegramCommandId('upd', 1001), threadId: 'thread-1', text: 'Bitte auch die Tests' })
  const result = client.dispatch(command)
  await waitFor(() => fake.record.dispatches.length === 1, { what: 'first send' })
  held = false
  fake.dropConnections()
  const receipt = await result
  assert.ok(receipt.sequence > 0)
  assert.equal(fake.record.dispatches.length, 2)
  assert.equal(fake.record.dispatches[1].commandId, command.commandId)
  assert.equal(fake.record.commands.length, 1)
})

test('an unanswered call times out as maybeDelivered and the server is told to stop', async t => {
  const { fake, client } = await setup(t)
  await ready(client)
  fake.holdCommands(() => true)
  const error = await client.dispatch(commands.stopThread({ commandId: 'tg:cb:stop', threadId: 'thread-1' }), { timeoutMs: 150 }).catch(e => e)
  assert.equal(error.code, 'timeout')
  assert.equal(error.maybeDelivered, true)
  const sent = fake.record.requests.find(r => r.tag === 'orchestration.dispatchCommand')
  await waitFor(() => fake.record.interrupts.includes(sent.id), { what: 'Interrupt for the abandoned request' })
  assert.equal(client.state, 'ready', 'one slow answer does not drop the connection')
})

test('a revoked session is replaced by a new one from the CLI and the client is back without help', async t => {
  const { home, fake, client, assertNoSecrets } = await setup(t)
  await ready(client)
  const before = Object.keys(readCliSessions(home))
  fake.revokeAll() // what `t3 auth session revoke` or a reset of T3's data does: the server closes the socket
  await waitFor(() => Object.keys(readCliSessions(home)).length === 2 && client.state === 'ready', { what: 'new session' })
  const issues = readCliCalls(home).filter(c => c.args[2] === 'issue')
  assert.equal(issues.length, 2)
  const last = fake.record.ticketRequests.at(-1)
  const fresh = Object.entries(readCliSessions(home)).find(([id]) => !before.includes(id))[1]
  assert.equal(last.authorization, `Bearer ${fresh.token}`)
  await client.dispatch(commands.dismissUserInput({ commandId: 'tg:cb:d', threadId: 'thread-1', requestId: 'r' }))
  assertNoSecrets()
})

test('a CLI that cannot issue leaves the client in no-access; calls fail at once with that code', async t => {
  const { client, fake, assertNoSecrets } = await setup(t, { cli: { issue: 'fail' } })
  await waitFor(() => client.state === 'no-access', { what: 'no-access' })
  assert.match(client.status().lastError, /scripted/)
  // At once: before any timer or answer from outside gets a turn.
  const first = await Promise.race([client.dispatch(commands.stopThread({ commandId: 'x', threadId: 'T' })).catch(e => e.code), new Promise(r => setImmediate(r, 'waited'))])
  assert.equal(first, 'no-access')
  assert.equal(fake.record.ticketRequests.length, 0)
  assertNoSecrets()
})

test('a CLI that prints the token in an unexpected form: no-access and the token appears nowhere', async t => {
  const { home, client, logs, assertNoSecrets } = await setup(t, { cli: { issue: 'garbage' } })
  await waitFor(() => client.state === 'no-access')
  assert.equal(Object.keys(readCliSessions(home)).length, 1, 'the fake did issue one')
  assert.ok(logs.length > 0)
  assertNoSecrets()
})

test('a session without operate scope ends the shell stream with an auth error: no-access', async t => {
  const { fake, client } = await setup(t, { start: false })
  fake.failStreams({ _tag: 'EnvironmentAuthorizationError', message: 'This session needs orchestration:read.', requiredScope: 'orchestration:read' })
  client.start()
  await waitFor(() => client.state === 'no-access', { what: 'no-access' })
  assert.match(client.status().lastError, /orchestration:read/)
})

test('another process\'s server-runtime.json is never used: no CLI run, no request, calls fail offline', async t => {
  const { home, fake, client } = await setup(t, { fake: { pid: process.pid + 1 }, timing: { readyWaitMs: 300 } })
  await sleep(300)
  assert.notEqual(client.state, 'ready')
  assert.equal(readCliCalls(home).length, 0)
  assert.equal(fake.record.ticketRequests.length + fake.record.upgrades.length, 0)
  await assert.rejects(client.getThreadProjection('thread-1'), { code: 'offline' })
  assert.match(client.status().lastError, /not found/)
})

test('the server file may appear after start (the host starts with the server)', async t => {
  const { fake, client } = await setup(t, { fake: { writeRuntime: false } })
  await sleep(150)
  assert.equal(client.state === 'offline' || client.state === 'connecting', true)
  fs.mkdirSync(path.dirname(fake.runtimeFile), { recursive: true })
  fs.writeFileSync(fake.runtimeFile, JSON.stringify({ version: 1, pid: process.pid, port: fake.port, origin: fake.origin, startedAt: new Date().toISOString() }))
  await ready(client)
})

test('pings keep the line alive; a silent server is given up on and the client returns when it speaks again', async t => {
  const { fake, client, states } = await setup(t, { timing: { pingEveryMs: 60, livenessTimeoutMs: 400 } })
  await ready(client)
  await waitFor(() => fake.record.pings >= 2, { what: 'pings' })
  const upgrades = fake.record.upgrades.length
  fake.silence(true)
  await waitFor(() => client.state !== 'ready', { what: 'silence noticed' })
  assert.ok(states.includes('offline'))
  fake.silence(false)
  await waitFor(() => client.state === 'ready' && fake.record.upgrades.length > upgrades, { what: 'back' })
})

test('a server that sends heartbeats only (no traffic) stays connected past the liveness limit', async t => {
  const { client, fake } = await setup(t, { fake: { heartbeatMs: 80 }, timing: { pingEveryMs: 60_000, livenessTimeoutMs: 300 } })
  await ready(client)
  const upgrades = fake.record.upgrades.length
  await sleep(900)
  assert.equal(client.state, 'ready')
  assert.equal(fake.record.upgrades.length, upgrades)
})

test('renewal: a new session, the socket moves over without an offline blip, the old session is revoked', async t => {
  const { home, fake, client, states, items } = await setup(t, { timing: { renewEveryMs: 1500 } })
  await ready(client)
  await waitFor(() => items.some(i => i.kind === 'synchronized'))
  const firstId = Object.keys(readCliSessions(home))[0]
  const mark = states.length
  await waitFor(() => readCliSessions(home)[firstId]?.revoked === true, { what: 'old session revoked' })
  await ready(client)
  assert.ok(!states.slice(mark).includes('offline'), `states after renewal: ${states.slice(mark).join(',')}`)
  const calls = readCliCalls(home)
  assert.deepEqual(calls.find(c => c.args[2] === 'revoke').args, ['auth', 'session', 'revoke', firstId])
  const subs = fake.record.requests.filter(r => r.tag === 'orchestration.subscribeShell')
  assert.ok(subs.length >= 2)
  assert.equal(subs[1].payload.afterSequence, 100, 'resumes, no second snapshot')
  assert.equal(items.filter(fullSnapshot).length, 1)
  const live = Object.entries(readCliSessions(home)).filter(([, s]) => !s.revoked)
  assert.ok(live.length >= 1)
})

test('stop: pending calls fail with stopped, the session is revoked and forgotten, nothing reconnects', async t => {
  const { home, data, fake, client } = await setup(t)
  await ready(client)
  fake.holdCommands(() => true)
  const pendingCall = client.dispatch(commands.stopThread({ commandId: 'tg:cb:s', threadId: 'thread-1' })).catch(e => e)
  await waitFor(() => fake.record.dispatches.length === 1)
  const [id] = Object.keys(readCliSessions(home))
  await client.stop()
  assert.equal((await pendingCall).code, 'stopped')
  assert.equal(client.state, 'offline')
  assert.equal(readCliSessions(home)[id].revoked, true)
  assert.equal(fs.existsSync(path.join(data, 't3-session.json')), false)
  const upgrades = fake.record.upgrades.length
  await sleep(250)
  assert.equal(fake.record.upgrades.length, upgrades)
  await assert.rejects(client.dispatch(commands.stopThread({ commandId: 'y', threadId: 'T' })), { code: 'stopped' })
})

test('a session left behind by a hard kill is revoked on the next start', async t => {
  const { home, data, client } = await setup(t, { start: false })
  const leftover = await issueSession({ execPath: process.execPath, binPath: FAKE_CLI, t3Home: home })
  fs.mkdirSync(data, { recursive: true })
  fs.writeFileSync(path.join(data, 't3-session.json'), JSON.stringify({ sessionId: leftover.sessionId }))
  client.start()
  await ready(client)
  await waitFor(() => readCliSessions(home)[leftover.sessionId].revoked === true, { what: 'leftover revoked' })
  const ours = Object.entries(readCliSessions(home)).filter(([id, s]) => id !== leftover.sessionId && !s.revoked)
  assert.equal(ours.length, 1)
  assert.ok(fs.readFileSync(path.join(data, 't3-session.json'), 'utf8').includes(ours[0][0]))
})

test('calls wait for the first connection instead of failing during start', async t => {
  const { client, fake } = await setup(t, { start: false })
  fake.setProjection('thread-1', { thread: { id: 'thread-1' }, runtimeRequests: [], turnItems: [], plans: [] })
  client.start()
  const projection = await client.getThreadProjection('thread-1')
  assert.equal(projection.thread.id, 'thread-1')
})

test('a refused upgrade (bad ticket) is retried with a fresh ticket', async t => {
  const { fake, client } = await setup(t, { start: false })
  // An attempt is a ticket, not an upgrade: Node 26's fetch sends a handshake refused with 401 once more by
  // itself (WHATWG fetch's authentication retry), with the same ticket, which T3 has used up by then.
  const attempts = () => [...new Set(fake.record.upgrades.map(u => u.ticket))]
  fake.rejectUpgrades(401)
  client.start()
  await waitFor(() => attempts().length >= 2, { what: 'retries' })
  assert.notEqual(client.state, 'ready')
  fake.rejectUpgrades(null)
  await ready(client)
  const tickets = attempts()
  assert.ok(tickets.length >= 3, 'a ticket per attempt')
  assert.equal(fake.record.ticketRequests.length, tickets.length, 'every ticket asked for was used in one attempt')
  assert.equal(fake.record.upgrades.at(-1).ticketValid, true, 'the attempt that got through used a fresh ticket')
})
