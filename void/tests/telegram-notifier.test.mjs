// Watcher, request lifecycle and notifier (Telegram extension, phase 1). No network: a small in-memory T3 client
// stands in for t3client.mjs, the store runs in memory, and a fake clock drives every timer.
// Plan acceptance covered here: 11 (at the PC nothing reaches the phone, even with the window minimised) and 12
// (a run of ≥ 3 min that ends while the user is away rings).
import './lib/isolate.mjs'
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from '../features/telegram/lib/store.mjs'
import {
  createWatcher,
  createMemory,
  createKvMemory,
  describeOpenRequests,
  closureOf,
  classifyOutcome,
  lastAssistantText,
  threadInfo,
} from '../features/telegram/lib/watcher.mjs'
import { createRequests, closedStateFor, answerSummary, cardStateFor } from '../features/telegram/lib/requests.mjs'
import {
  createNotifier,
  involvement,
  presenceState,
  isQuietAt,
  quietEnd,
  doneToday,
  resolveSettings,
  DEFAULT_NOTIFIER_TIMING,
  outboxRow,
  photoRow,
} from '../features/telegram/lib/notifier.mjs'
import { decodeCallback } from '../features/telegram/lib/render.mjs'
import { sampleThread, sampleProject } from './fixtures/telegram/fake-t3.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

const MIN = 60_000
// 2026-12-08 12:00 UTC: outside the default quiet hours (22–07) in every time zone the tests pin (UTC).
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0)
const iso = ms => new Date(ms).toISOString()
const OWNER = { user_id: 4242, chat_id: 4242, paired_via: 'code' }

// ---- fakes ----

async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) await new Promise(r => setImmediate(r))
}

function fakeClock(start = T0) {
  let t = start
  let seq = 0
  const timers = []
  return {
    now: () => t,
    setTimeout(fn, ms) {
      const h = { at: t + Math.max(0, Number(ms) || 0), fn, id: seq++, unref() {} }
      timers.push(h)
      return h
    },
    clearTimeout(h) {
      const i = timers.indexOf(h)
      if (i >= 0) timers.splice(i, 1)
    },
    /** Moves time forward, firing due timers in order and letting promises settle after each. */
    async advance(ms) {
      const end = t + ms
      for (;;) {
        // Let pending work register its timers first: a fetch that fails a microtask later still has to see
        // the time it is about to sleep through.
        await settle()
        timers.sort((a, b) => a.at - b.at || a.id - b.id)
        const next = timers[0]
        if (!next || next.at > end) break
        timers.shift()
        t = Math.max(t, next.at)
        next.fn()
      }
      t = end
      await settle()
    },
    set(ms) {
      t = ms
    },
    pending: () => timers.length,
  }
}

/** Speaks the t3client surface the watcher uses: onShell, onState, getThreadProjection. */
function fakeT3() {
  const shellListeners = new Set()
  const stateListeners = new Set()
  const projections = new Map()
  const calls = []
  let failures = 0
  return {
    calls,
    onShell(cb) {
      shellListeners.add(cb)
      return () => shellListeners.delete(cb)
    },
    onState(cb) {
      stateListeners.add(cb)
      return () => stateListeners.delete(cb)
    },
    async getThreadProjection(threadId, fields) {
      calls.push({ threadId, fields: [...fields] })
      if (failures > 0) {
        failures--
        throw Object.assign(new Error('T3 is offline'), { code: 'offline' })
      }
      const p = projections.get(threadId) ?? {}
      return { thread: {}, runs: p.runs ?? [], runtimeRequests: p.runtimeRequests ?? [], turnItems: p.turnItems ?? [], plans: p.plans ?? [], messages: p.messages ?? [], checkpoints: p.checkpoints ?? [], attempts: [], providerThreads: p.providerThreads ?? [], providerTurns: [] }
    },
    emit(item) {
      for (const cb of [...shellListeners]) cb(item)
    },
    setState(s) {
      for (const cb of [...stateListeners]) cb(s)
    },
    setProjection(threadId, p) {
      projections.set(threadId, p)
    },
    failNext(n) {
      failures = n
    },
  }
}

const snapshot = (threads, archived = [], projects = [sampleProject()]) => ({
  kind: 'snapshot',
  snapshot: { schemaVersion: 1, snapshotSequence: 1, threads, archivedThreads: archived, projects },
})
const updated = (thread, location = 'active') => ({ kind: 'thread.updated', sequence: 2, location, thread })

function approvalProjection(id = 'req-1', { prompt = 'npm run db:migrate -- --env=staging', options, runId = 'run-1', supportsFeedback = true, reason } = {}) {
  return {
    runtimeRequests: [{ id, kind: 'command', status: 'pending', responseCapability: { type: 'live', providerSessionId: 's', supportsFeedback }, createdAt: iso(T0) }],
    turnItems: [{ id: `item-${id}`, type: 'approval_request', requestId: id, requestKind: 'command', prompt, runId, status: 'waiting', ...(reason ? { reason } : {}), ...(options ? { options } : {}) }],
  }
}

function questionProjection(id = 'q-1', questions = [{ id: 'q1', header: 'Tokens', question: 'Sollen die alten Session-Tokens ungültig werden?', options: [{ label: 'Ja, alle sofort', description: '' }, { label: 'Nur inaktive', description: '' }] }]) {
  return {
    runtimeRequests: [{ id, kind: 'user_input', status: 'pending', responseCapability: { type: 'live', providerSessionId: 's' }, createdAt: iso(T0) }],
    turnItems: [{ id: `item-${id}`, type: 'user_input_request', requestId: id, questions, runId: 'run-1', status: 'waiting' }],
  }
}

/** Everything wired like the service will wire it. */
function harness({ settings = {}, timing = {}, watcherTiming = {}, memory, speak = null, limits = null } = {}) {
  const clock = fakeClock()
  const store = openStore(':memory:', { clock })
  const t3 = fakeT3()
  const requests = createRequests({ store, clock })
  const watcher = createWatcher({ t3, clock, memory: memory ?? createMemory(), seed: id => requests.openKeys(id), timing: { detailsDelayMs: 0, ...watcherTiming } })
  const notifier = createNotifier({ store, requests, watcher, clock, settings: typeof settings === 'function' ? () => ({ timeZone: 'UTC', ...settings() }) : { timeZone: 'UTC', ...settings }, timing, speak, ...(limits ? { read: t3.getThreadProjection, limits } : {}) })
  const events = []
  watcher.on(e => events.push(e))
  watcher.on(e => notifier.handleEvent(e))
  watcher.start()
  const outbox = () => {
    // The store has no "list outbox" call (the outbox only ever takes the next row), so scan the ids.
    const rows = []
    for (let id = 1; id < 500; id++) {
      const row = store.getOutbox(id)
      if (row) rows.push(row)
    }
    return rows
  }
  const queued = () => outbox().filter(r => r.state === 'queued')
  const here = () => notifier.reportPresence({ idleSec: 2, state: 'active', locked: false, suspended: false })
  const away = () => notifier.reportPresence({ idleSec: 600, state: 'idle', locked: false, suspended: false })
  return { clock, store, t3, requests, watcher, notifier, events, outbox, queued, here, away }
}

/** Delivers a queued card like the outbox would and tells the notifier. */
let nextMid = 100
function deliver(h, row) {
  assert.ok(h.store.claimOutbox(row.id), 'row claimable')
  const mid = nextMid++
  h.store.completeOutbox(row.id, [mid])
  const rec = row.payload_json.record
  if (rec) h.store.recordSent({ chat_id: row.chat_id, message_id: mid, topic_id: row.topic_id, ...rec })
  if (row.kind === 'card') h.notifier.onCardSent(row.request_id, mid)
  return mid
}

// A done card goes out as a picture with the text as its caption (C1); its fallback is the text card.
const textOf = row => row.payload_json.params.text ?? row.payload_json.params.caption
const isLoud = row => row.payload_json.params.disable_notification === false
const buttons = row => (row.payload_json.params.reply_markup?.inline_keyboard ?? []).flat().map(b => decodeCallback(b.callback_data))

// ======================================================================================================

describe('watcher: pure helpers', { timeout: 15_000 }, () => {
  it('describes every pending request of a thread, not just the one the shell shows', () => {
    const shell = sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'a', kind: 'command', createdAt: iso(T0) } })
    const projection = {
      runtimeRequests: [
        { id: 'a', kind: 'command', status: 'pending', responseCapability: { type: 'live', supportsFeedback: true }, createdAt: iso(T0) },
        { id: 'b', kind: 'user_input', status: 'pending', responseCapability: { type: 'message' }, createdAt: iso(T0) },
        { id: 'c', kind: 'command', status: 'resolved', responseCapability: { type: 'live' }, createdAt: iso(T0) },
      ],
      turnItems: [
        { id: 'i-a', type: 'approval_request', requestId: 'a', requestKind: 'command', prompt: 'rm -rf build', options: [{ decision: 'accept', label: 'Yes' }, { decision: 'decline', label: 'No' }], runId: 'run-1' },
        { id: 'i-b', type: 'user_input_request', requestId: 'b', questions: [{ id: 'x', header: 'H', question: 'Welche?', options: [{ label: 'A', description: 'a', value: 'va' }], multiSelect: true }], runId: 'run-1' },
      ],
      plans: [{ kind: 'proposed_plan', id: 'p1', status: 'active', markdown: '1. Do it', runId: 'run-1' }, { kind: 'proposed_plan', id: 'p0', status: 'superseded', markdown: 'old' }],
    }
    const open = describeOpenRequests(projection, shell)
    assert.deepEqual([...open.keys()].sort(), ['plan:p1', 'runtime:a', 'runtime:b'])
    const a = open.get('runtime:a')
    assert.equal(a.cls, 'approval')
    assert.equal(a.supportsFeedback, true)
    assert.equal(a.approval.prompt, 'rm -rf build')
    assert.deepEqual(a.approval.options.map(o => o.decision), ['accept', 'decline'])
    const b = open.get('runtime:b')
    assert.equal(b.cls, 'question')
    assert.equal(b.blocking, false, 'responseCapability "message" = async question')
    assert.equal(b.questions[0].options[0].value, 'va')
    assert.equal(b.questions[0].multiSelect, true)
    assert.equal(open.get('plan:p1').markdown, '1. Do it')
  })

  it('treats a userOnly shell summary as a secret card and never as a question', () => {
    const shell = sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'item-s', kind: 'user_input', createdAt: iso(T0), userOnly: true } })
    const open = describeOpenRequests({ runtimeRequests: [], turnItems: [] }, shell)
    assert.deepEqual([...open.keys()], ['secret:item-s'])
    assert.equal(open.get('secret:item-s').cls, 'secret')
  })

  it('reads closures: resolved with answers, plan superseded, gone', () => {
    const p = {
      runtimeRequests: [{ id: 'r', status: 'resolved', answers: { q1: 'Nur inaktive' } }],
      plans: [{ kind: 'proposed_plan', id: 'p', status: 'superseded' }],
      turnItems: [],
    }
    assert.deepEqual(closureOf('runtime:r', p), { status: 'resolved', decision: null, answers: { q1: 'Nur inaktive' } })
    assert.equal(closureOf('plan:p', p).status, 'superseded')
    assert.equal(closureOf('runtime:zz', p).status, 'gone')
  })

  it('marks subagent children both ways T3 does: delegatedFrom, or lineage "subagent" (recorded 0.1.15 rows)', () => {
    const lineage = relationshipToParent => ({ parentThreadId: relationshipToParent ? 'parent-1' : null, relationshipToParent, rootThreadId: 'parent-1' })
    assert.equal(threadInfo(sampleThread({ lineage: lineage(null) })).subagent, false)
    assert.equal(threadInfo(sampleThread({ lineage: lineage('fork') })).subagent, false)
    assert.equal(threadInfo(sampleThread({ lineage: lineage('subagent'), creationSource: 'provider' })).subagent, true)
    assert.equal(threadInfo(sampleThread({ delegatedFrom: { environmentId: 'env-1', threadId: 'remote-1' } })).subagent, true)
    assert.equal(threadInfo(sampleThread({ delegatedFrom: null })).subagent, false)
  })

  it('classifies outcomes, including usage and rate limits', () => {
    assert.equal(classifyOutcome('completed').outcome, 'completed')
    const lim = classifyOutcome('failed', { lastErrorClass: 'usage_limit', usageLimitResetAt: iso(T0 + 3600_000), limitRecovery: { autoResume: true, resetAt: iso(T0) } })
    assert.equal(lim.outcome, 'limit')
    assert.equal(lim.limit.resetAt, T0 + 3600_000)
    assert.equal(lim.limit.autoResume, true)
    assert.equal(classifyOutcome('failed', { lastErrorClass: 'provider_error', lastErrorCode: 'rate_limit_exceeded' }).outcome, 'limit')
    const err = classifyOutcome('failed', { lastErrorClass: 'provider_error', lastError: 'boom' })
    assert.deepEqual(err, { outcome: 'failed', error: { errorClass: 'provider_error', message: 'boom', code: null } })
  })

  it('takes the last finished answer of the run, not a streaming or older one', () => {
    const p = {
      messages: [
        { role: 'assistant', runId: 'r0', text: 'older run', createdAt: iso(T0) },
        { role: 'assistant', runId: 'r1', text: 'first part', createdAt: iso(T0 + 1000) },
        { role: 'user', runId: 'r1', text: 'user', createdAt: iso(T0 + 1500) },
        { role: 'assistant', runId: 'r1', text: 'final answer', createdAt: iso(T0 + 2000) },
        { role: 'assistant', runId: 'r1', text: 'still typing', streaming: true, createdAt: iso(T0 + 3000) },
      ],
    }
    assert.equal(lastAssistantText(p, 'r1'), 'final answer')
    assert.equal(lastAssistantText({ messages: [] }, 'r1'), null)
  })
})

describe('watcher: events from the shell stream', { timeout: 15_000 }, () => {
  let h
  beforeEach(() => {
    h = harness()
  })
  afterEach(async () => {
    await h.watcher.stop()
    h.notifier.stop()
    h.store.close()
  })

  it('a project-only refresh after the snapshot (recorded from T3 0.1.15) keeps every thread and its open request', async () => {
    // The real subscribe answer: the snapshot, then a "snapshot" with threads: [] and resolvedRepositoryIdentityRoots.
    const chunk = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'telegram', 'recorded', 'shell-subscribe-chunk.json'), 'utf8'))
    const [full, refresh] = chunk.values
    assert.ok(refresh.resolvedRepositoryIdentityRoots && refresh.snapshot.threads.length === 0)
    h.t3.setProjection('launch-check-thread', approvalProjection())
    const waiting = { ...full.snapshot.threads.find(th => th.id === 'launch-check-thread'), status: 'waiting', latestRunId: 'run-1', activeRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }
    h.t3.emit({ ...full, snapshot: { ...full.snapshot, threads: full.snapshot.threads.map(th => (th.id === waiting.id ? waiting : th)) } })
    h.t3.emit(refresh)
    await h.watcher.idle()
    await settle()
    assert.deepEqual(h.watcher.threads().map(th => th.id).sort(), ['launch-check-other', 'launch-check-thread'])
    assert.equal(h.watcher.thread('launch-check-thread').project, 'Launch Check')
    const types = h.events.map(e => e.type)
    assert.ok(!types.includes('thread.removed'), 'no thread is removed')
    assert.ok(!types.includes('request.closed'), 'the open approval stays open')
    assert.equal(h.events.filter(e => e.type === 'request.opened').length, 1)
  })

  it('treats the first snapshot as a baseline but reports pending requests with their full details', async () => {
    h.t3.setProjection('thread-1', approvalProjection())
    h.t3.emit(snapshot([
      sampleThread({ status: 'waiting', latestRunId: 'run-1', activeRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }),
      sampleThread({ id: 'thread-2', status: 'completed', latestRunId: 'run-9', latestRunCompletedAt: iso(T0 - 1000) }),
    ]))
    await h.watcher.idle()
    await settle()
    const types = h.events.map(e => e.type)
    assert.ok(!types.includes('run.finished'), 'an old completed run is not news')
    assert.ok(!types.includes('run.started'))
    const opened = h.events.filter(e => e.type === 'request.opened')
    assert.equal(opened.length, 1)
    assert.equal(opened[0].detail.approval.prompt, 'npm run db:migrate -- --env=staging')
    const synced = h.events.find(e => e.type === 'synced')
    assert.ok(synced)
    assert.deepEqual(synced.threadIds.sort(), ['thread-1', 'thread-2'])
    assert.deepEqual(synced.open['thread-1'], ['runtime:req-1'])
    assert.deepEqual(synced.open['thread-2'], [])
    assert.equal(h.t3.calls.length, 1, 'only the thread with something pending is read')
  })

  it('reports a run start and its finish with duration from the work start, and the last answer', async () => {
    h.t3.emit(snapshot([sampleThread()]))
    await h.watcher.idle()
    h.t3.emit(updated(sampleThread({ status: 'preparing', latestRunId: 'run-1', activeRunId: 'run-1', latestRunRequestedAt: iso(T0) })))
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-1', activeRunId: 'run-1', latestRunRequestedAt: iso(T0), activityRunStartedAt: iso(T0 + 5000) })))
    await h.watcher.idle()
    h.t3.setProjection('thread-1', {
      messages: [{ role: 'assistant', runId: 'run-1', text: 'Fertig: alle 38 Tests grün.', createdAt: iso(T0 + 4 * MIN) }],
    })
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-1', latestRunRequestedAt: iso(T0), latestRunStartedAt: iso(T0 + 1000), latestRunCompletedAt: iso(T0 + 5000 + 4 * MIN) })))
    await h.watcher.idle()
    const started = h.events.filter(e => e.type === 'run.started')
    assert.equal(started.length, 1, 'preparing → running is one start')
    const fin = h.events.filter(e => e.type === 'run.finished')
    assert.equal(fin.length, 1)
    assert.equal(fin[0].outcome, 'completed')
    assert.equal(fin[0].durationMs, 4 * MIN, 'measured from activityRunStartedAt seen while live')
    assert.equal(fin[0].text, 'Fertig: alle 38 Tests grün.')
  })

  it('reports a run that started and ended between two updates, and skips background wakes', async () => {
    h.t3.emit(snapshot([sampleThread()]))
    await h.watcher.idle()
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-quick', latestRunRequestedAt: iso(T0), latestRunCompletedAt: iso(T0 + 20_000) })))
    await h.watcher.idle()
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-wake', latestRunBackgroundWake: true })))
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-wake', latestRunBackgroundWake: true, latestRunCompletedAt: iso(T0 + 30_000) })))
    await h.watcher.idle()
    const fin = h.events.filter(e => e.type === 'run.finished')
    assert.deepEqual(fin.map(e => e.runId), ['run-quick'])
    assert.ok(!h.events.some(e => e.type === 'run.started' && e.runId === 'run-wake'))
  })

  it('a live run replaced by another id finishes with the status read from runs', async () => {
    h.t3.emit(snapshot([sampleThread()]))
    await h.watcher.idle()
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-a', activityRunStartedAt: iso(T0) })))
    await h.watcher.idle()
    h.t3.setProjection('thread-1', { runs: [{ id: 'run-a', status: 'failed', requestedAt: iso(T0), completedAt: iso(T0 + 60_000) }] })
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-b', activityRunStartedAt: iso(T0 + 61_000) })))
    await h.watcher.idle()
    const fin = h.events.filter(e => e.type === 'run.finished')
    assert.equal(fin.length, 1)
    assert.equal(fin[0].runId, 'run-a')
    assert.equal(fin[0].status, 'failed')
    assert.equal(fin[0].durationMs, 60_000)
    const order = h.events.filter(e => e.type.startsWith('run.')).map(e => `${e.type}:${e.runId}`)
    assert.deepEqual(order, ['run.started:run-a', 'run.finished:run-a', 'run.started:run-b'], 'the old run ends before the new one starts')
  })

  it('a reconnect snapshot with the same state reports nothing twice; changes made while away are reported once', async () => {
    const waiting = sampleThread({ status: 'waiting', latestRunId: 'run-1', activityRunStartedAt: iso(T0), pendingRuntimeRequest: { id: 'q-1', kind: 'user_input', createdAt: iso(T0) } })
    h.t3.emit(snapshot([sampleThread()]))
    await h.watcher.idle()
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-1', activityRunStartedAt: iso(T0) })))
    h.t3.setProjection('thread-1', questionProjection())
    h.t3.emit(updated(waiting))
    await h.watcher.idle()
    const before = h.events.length
    // Reconnect: identical snapshot.
    h.t3.emit(snapshot([waiting]))
    await h.watcher.idle()
    await settle()
    const fresh = h.events.slice(before).filter(e => e.type !== 'synced')
    assert.deepEqual(fresh, [], 'no duplicate events after a reconnect')
    // While disconnected: the question was answered at the PC and the run completed.
    h.t3.setProjection('thread-1', {
      runtimeRequests: [{ id: 'q-1', kind: 'user_input', status: 'resolved', answers: { q1: 'Nur inaktive' } }],
      messages: [{ role: 'assistant', runId: 'run-1', text: 'Erledigt.' }],
    })
    const done = sampleThread({ status: 'completed', latestRunId: 'run-1', latestRunCompletedAt: iso(T0 + 5 * MIN) })
    h.t3.emit(snapshot([done]))
    await h.watcher.idle()
    h.t3.emit(snapshot([done]))
    await h.watcher.idle()
    await settle()
    const closed = h.events.filter(e => e.type === 'request.closed')
    assert.equal(closed.length, 1)
    assert.equal(closed[0].closure.status, 'resolved')
    assert.deepEqual(closed[0].closure.answers, { q1: 'Nur inaktive' })
    assert.equal(h.events.filter(e => e.type === 'run.finished').length, 1)
    const order = h.events.filter(e => ['request.closed', 'run.finished'].includes(e.type)).map(e => e.type)
    assert.deepEqual(order, ['request.closed', 'run.finished'], 'cards close before the done card')
  })

  it('opens and closes several pending requests of one thread independently', async () => {
    const both = {
      runtimeRequests: [...approvalProjection('a').runtimeRequests, ...questionProjection('b').runtimeRequests],
      turnItems: [...approvalProjection('a').turnItems, ...questionProjection('b').turnItems],
    }
    h.t3.setProjection('thread-1', both)
    h.t3.emit(snapshot([sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'a', kind: 'command', createdAt: iso(T0) } })]))
    await h.watcher.idle()
    assert.deepEqual(h.events.filter(e => e.type === 'request.opened').map(e => e.detail.key).sort(), ['runtime:a', 'runtime:b'])
    // The approval is decided at the PC; the shell now shows the question.
    h.t3.setProjection('thread-1', { runtimeRequests: [{ ...both.runtimeRequests[0], status: 'resolved', decision: 'accept' }, both.runtimeRequests[1]], turnItems: both.turnItems })
    h.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'b', kind: 'user_input', createdAt: iso(T0) } })))
    await h.watcher.idle()
    const closed = h.events.filter(e => e.type === 'request.closed')
    assert.deepEqual(closed.map(e => [e.key, e.closure.status, e.closure.decision]), [['runtime:a', 'resolved', 'accept']])
  })

  it('reports proposed plans, and a superseded plan as closed', async () => {
    h.t3.emit(snapshot([sampleThread()]))
    await h.watcher.idle()
    h.t3.setProjection('thread-1', { plans: [{ kind: 'proposed_plan', id: 'p1', status: 'active', markdown: '1. A\n2. B' }] })
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-1', hasActionableProposedPlan: true })))
    await h.watcher.idle()
    h.t3.setProjection('thread-1', { plans: [{ kind: 'proposed_plan', id: 'p1', status: 'superseded' }, { kind: 'proposed_plan', id: 'p2', status: 'active', markdown: '1. C' }] })
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-2', hasActionableProposedPlan: true, updatedAt: iso(T0 + 1) })))
    await h.watcher.idle()
    const plans = h.events.filter(e => e.type.startsWith('request.')).map(e => `${e.type}:${e.key ?? e.detail.key}`)
    assert.deepEqual(plans, ['request.opened:plan:p1', 'request.closed:plan:p1', 'request.opened:plan:p2'])
  })

  it('waits for a request whose turn item is not projected yet, and retries a failed read', async () => {
    const h2 = harness({ watcherTiming: { retryMs: 1000, maxFetchAttempts: 4 } })
    try {
      h2.t3.emit(snapshot([sampleThread()]))
      await h2.watcher.idle()
      h2.t3.setProjection('thread-1', { runtimeRequests: approvalProjection().runtimeRequests, turnItems: [] })
      h2.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } })))
      await settle()
      assert.equal(h2.events.filter(e => e.type === 'request.opened').length, 0, 'no card without its text')
      h2.t3.setProjection('thread-1', approvalProjection())
      h2.t3.failNext(1)
      await h2.clock.advance(1000) // retry 1: fails (offline)
      await h2.clock.advance(2000) // retry 2: succeeds
      await h2.watcher.idle()
      const opened = h2.events.filter(e => e.type === 'request.opened')
      assert.equal(opened.length, 1)
      assert.equal(opened[0].detail.approval.prompt, 'npm run db:migrate -- --env=staging')
      assert.equal(h2.t3.calls.length, 3)
    } finally {
      await h2.watcher.stop()
      h2.store.close()
    }
  })

  it('still reports a finish when details stay unavailable', async () => {
    const h2 = harness({ watcherTiming: { retryMs: 100, maxFetchAttempts: 2, staleRetryMs: 10 * MIN } })
    try {
      h2.t3.emit(snapshot([sampleThread({ status: 'running', latestRunId: 'run-1', activityRunStartedAt: iso(T0) })]))
      await h2.watcher.idle()
      h2.t3.failNext(5)
      h2.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-1', latestRunCompletedAt: iso(T0 + 10 * MIN) })))
      await h2.clock.advance(500)
      await h2.watcher.idle()
      const fin = h2.events.filter(e => e.type === 'run.finished')
      assert.equal(fin.length, 1)
      assert.equal(fin[0].text, null)
      assert.equal(fin[0].textKnown, false)
      assert.equal(fin[0].durationMs, 10 * MIN)
    } finally {
      await h2.watcher.stop()
      h2.store.close()
    }
  })

  it('a removal followed by an update in the other list is an archive, not a deletion', async () => {
    h.t3.emit(snapshot([sampleThread()]))
    await h.watcher.idle()
    h.t3.emit({ kind: 'thread.removed', sequence: 3, location: 'active', threadId: 'thread-1' })
    h.t3.emit(updated(sampleThread({ archivedAt: iso(T0) }), 'archive'))
    await h.clock.advance(5000)
    await h.watcher.idle()
    assert.ok(h.events.some(e => e.type === 'thread.archived'))
    assert.ok(!h.events.some(e => e.type === 'thread.removed'))
    h.t3.emit({ kind: 'thread.removed', sequence: 4, location: 'archive', threadId: 'thread-1' })
    await h.clock.advance(5000)
    assert.ok(h.events.some(e => e.type === 'thread.removed'))
    assert.equal(h.watcher.thread('thread-1'), null)
  })

  it('reports renames and user messages, and resolves the project name when read', async () => {
    h.t3.emit(snapshot([sampleThread()]))
    await h.watcher.idle()
    h.t3.emit(updated(sampleThread({ title: 'Login reparieren', latestUserMessageAt: iso(T0 + 1000) })))
    await h.watcher.idle()
    assert.deepEqual(h.events.filter(e => e.type === 'thread.renamed').map(e => [e.from, e.to]), [['Fix the login page', 'Login reparieren']])
    assert.equal(h.events.filter(e => e.type === 'user.message').length, 1)
    assert.equal(h.watcher.thread('thread-1').project, 'Void Code')
    h.t3.emit({ kind: 'project.updated', sequence: 5, project: sampleProject({ title: 'Webshop' }) })
    assert.equal(h.watcher.thread('thread-1').project, 'Webshop')
  })

  it('coalesces a burst of updates into one projection read', async () => {
    const h2 = harness({ watcherTiming: { detailsDelayMs: 200 } })
    try {
      h2.t3.emit(snapshot([sampleThread({ status: 'running', latestRunId: 'run-1' })]))
      await h2.watcher.idle()
      h2.t3.setProjection('thread-1', approvalProjection())
      for (let i = 0; i < 5; i++) {
        h2.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) }, updatedAt: iso(T0 + i) })))
        await h2.clock.advance(50)
      }
      // Each newer row restarts the wait, so the read happens 200 ms after the last one.
      await h2.clock.advance(1000)
      await h2.watcher.idle()
      assert.equal(h2.t3.calls.length, 1)
      assert.equal(h2.events.filter(e => e.type === 'request.opened').length, 1)
    } finally {
      await h2.watcher.stop()
      h2.store.close()
    }
  })
})

describe('watcher: restarts', { timeout: 15_000 }, () => {
  it('reports a run that finished while the service was down, once, from remembered run state', async () => {
    const clock = fakeClock()
    const store = openStore(':memory:', { clock })
    const memory = createKvMemory(store)
    const run = async thread => {
      const t3 = fakeT3()
      t3.setProjection('thread-1', { messages: [{ role: 'assistant', runId: 'run-1', text: 'done' }] })
      const w = createWatcher({ t3, clock, memory, timing: { detailsDelayMs: 0 } })
      const events = []
      w.on(e => events.push(e))
      w.start()
      t3.emit(snapshot([thread]))
      await w.idle()
      await w.stop()
      return events
    }
    try {
      const first = await run(sampleThread({ status: 'running', latestRunId: 'run-1', activityRunStartedAt: iso(T0) }))
      assert.ok(!first.some(e => e.type.startsWith('run.')))
      assert.equal(store.kvGet('watch.runs')['thread-1'].live, true, 'the live run is remembered in the store')
      clock.set(T0 + 10 * MIN)
      const done = sampleThread({ status: 'completed', latestRunId: 'run-1', latestRunCompletedAt: iso(T0 + 8 * MIN) })
      const second = await run(done)
      const fin = second.filter(e => e.type === 'run.finished')
      assert.equal(fin.length, 1)
      assert.equal(fin[0].late, true)
      assert.equal(fin[0].durationMs, 8 * MIN)
      const third = await run(done)
      assert.ok(!third.some(e => e.type === 'run.finished'), 'reported once only')
    } finally {
      store.close()
    }
  })

  it('reports the real closure of requests the store still had open, and re-describes the ones still pending', async () => {
    const h = harness()
    try {
      // The store remembers two open requests from before the restart.
      h.requests.apply({ type: 'request.opened', threadId: 'thread-1', detail: describeOpenRequests(approvalProjection('a'), null).get('runtime:a') })
      h.requests.apply({ type: 'request.opened', threadId: 'thread-1', detail: describeOpenRequests(questionProjection('b'), null).get('runtime:b') })
      assert.deepEqual(h.requests.openKeys('thread-1').sort(), ['runtime:a', 'runtime:b'])
      // After the restart T3 says: a was answered at the PC, b is still waiting.
      h.t3.setProjection('thread-1', {
        runtimeRequests: [{ id: 'a', kind: 'command', status: 'resolved', decision: 'decline' }, ...questionProjection('b').runtimeRequests],
        turnItems: questionProjection('b').turnItems,
      })
      h.t3.emit(snapshot([sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'b', kind: 'user_input', createdAt: iso(T0) } })]))
      await h.watcher.idle()
      const closed = h.events.filter(e => e.type === 'request.closed')
      assert.deepEqual(closed.map(e => [e.key, e.closure.status]), [['runtime:a', 'resolved']])
      const opened = h.events.filter(e => e.type === 'request.opened')
      assert.deepEqual(opened.map(e => [e.detail.key, e.resync]), [['runtime:b', true]])
      const a = h.store.requestByT3('runtime', 'thread-1', 'a')
      assert.equal(a.state, 'done')
      assert.equal(a.resolved_by, 'pc')
      assert.equal(h.store.listRequests().length, 2, 'no second row for b')
    } finally {
      await h.watcher.stop()
      h.store.close()
    }
  })

  it('closes store requests of threads the snapshot no longer lists', async () => {
    const h = harness()
    try {
      h.requests.apply({ type: 'request.opened', threadId: 'gone-thread', detail: describeOpenRequests(approvalProjection('x'), null).get('runtime:x') })
      h.t3.emit(snapshot([sampleThread()]))
      await h.watcher.idle()
      await settle()
      const row = h.store.requestByT3('runtime', 'gone-thread', 'x')
      assert.equal(row.state, 'cancelled')
      assert.equal(row.resolved_by, 'sync')
    } finally {
      await h.watcher.stop()
      h.store.close()
    }
  })
})

// ======================================================================================================

describe('requests: lifecycle and first answer wins', { timeout: 15_000 }, () => {
  let clock, store, requests
  const open = (id = 'a', projection = approvalProjection(id)) => {
    const d = describeOpenRequests(projection, null).get(`runtime:${id}`)
    return requests.apply({ type: 'request.opened', threadId: 'thread-1', detail: d })[0].request
  }
  beforeEach(() => {
    clock = fakeClock()
    store = openStore(':memory:', { clock })
    requests = createRequests({ store, clock })
  })
  afterEach(() => store.close())

  it('opens once per T3 request and keeps decisions and steps', () => {
    const r = open('a', approvalProjection('a', { options: [{ decision: 'accept', label: 'Y' }, { decision: 'cancel', label: 'N' }] }))
    assert.equal(r.state, 'created')
    assert.deepEqual(r.allowed_decisions_json, ['accept', 'cancel'])
    assert.equal(r.text_answerable, false)
    const again = requests.apply({ type: 'request.opened', threadId: 'thread-1', detail: describeOpenRequests(approvalProjection('a'), null).get('runtime:a') })
    assert.equal(again[0].created, false)
    assert.equal(store.listRequests().length, 1)
    const q = open('q', questionProjection('q'))
    assert.equal(q.text_answerable, true)
    assert.equal(q.steps_json[0].options[1].label, 'Nur inaktive')
  })

  it('of two simultaneous answers exactly one wins', () => {
    const r = open()
    requests.cardQueued(r.id)
    requests.cardSent(r.id, 77)
    const first = requests.claim(r.id)
    const second = requests.claim(r.id)
    assert.ok(first)
    assert.equal(second, null)
    // The PC answers while the phone's answer is in flight: only noted, the responder decides.
    const effects = requests.apply({ type: 'request.closed', threadId: 'thread-1', key: 'runtime:a', closure: { status: 'resolved', decision: 'decline' } })
    assert.deepEqual(effects, [])
    assert.equal(store.getRequest(r.id).state, 'claiming')
    // T3 refused ours (it was closed): the PC won.
    const eff = requests.closedElsewhere(r.id)
    assert.equal(eff.request.state, 'done')
    assert.equal(eff.request.resolved_by, 'pc')
    assert.equal(eff.card.state, 'decidedPc')
    assert.equal(requests.resolve(r.id, { decision: 'accept' }), null, 'a late success cannot overwrite')
  })

  it('our answer wins: done by telegram, with the decision on the closed card', () => {
    const r = open()
    requests.cardSent(r.id, 77)
    requests.claim(r.id)
    const eff = requests.resolve(r.id, { decision: 'accept' })
    assert.equal(eff.request.resolved_by, 'telegram')
    assert.equal(eff.card.state, 'approved')
    assert.equal(eff.card.via, 'telegram')
    assert.equal(requests.claim(r.id), null)
  })

  it('closes from T3 with the PC answer quoted, and leaves a closed request closed', () => {
    const r = open('q', questionProjection('q'))
    requests.cardSent(r.id, 5)
    const [eff] = requests.apply({ type: 'request.closed', threadId: 'thread-1', key: 'runtime:q', closure: { status: 'resolved', answers: { q1: 'Nur inaktive', q2: ['A', 'B'] } } })
    assert.equal(eff.card.state, 'answeredPc')
    assert.equal(eff.card.answer, 'Nur inaktive; A, B')
    assert.equal(eff.card.via, 'pc')
    assert.deepEqual(requests.apply({ type: 'request.closed', threadId: 'thread-1', key: 'runtime:q', closure: { status: 'cancelled' } }), [])
    assert.equal(store.getRequest(r.id).state, 'done')
  })

  it('maps T3 states to closed states', () => {
    assert.deepEqual(closedStateFor('runtime', { status: 'expired' }), { state: 'expired', by: 't3' })
    assert.deepEqual(closedStateFor('runtime', { status: 'cancelled' }), { state: 'cancelled', by: 't3' })
    assert.deepEqual(closedStateFor('plan', { status: 'completed' }), { state: 'done', by: 'pc' })
    assert.deepEqual(closedStateFor('plan', { status: 'superseded' }), { state: 'superseded', by: 't3' })
    assert.equal(closedStateFor('runtime', { status: 'pending' }), null)
    assert.equal(answerSummary({ a: { answers: ['x', 'y'] } }), 'x, y')
    assert.equal(cardStateFor({ source: 'soft', kind: 'soft', state: 'done' }), null, 'soft questions have no card to close')
  })

  it('reopens a request that only we had inferred as gone, but never one that was answered', () => {
    const r = open()
    requests.apply({ type: 'thread.removed', threadId: 'thread-1' })
    assert.equal(store.getRequest(r.id).resolved_by, 'sync')
    const [eff] = requests.apply({ type: 'request.opened', threadId: 'thread-1', detail: describeOpenRequests(approvalProjection('a'), null).get('runtime:a') })
    assert.equal(eff.reopened, true)
    assert.equal(eff.request.state, 'created')
    requests.apply({ type: 'request.closed', threadId: 'thread-1', key: 'runtime:a', closure: { status: 'resolved' } })
    assert.deepEqual(requests.apply({ type: 'request.opened', threadId: 'thread-1', detail: describeOpenRequests(approvalProjection('a'), null).get('runtime:a') }), [])
  })

  it('a card that arrives after its request closed is reported for closing', () => {
    const r = open()
    requests.cardQueued(r.id)
    requests.apply({ type: 'request.closed', threadId: 'thread-1', key: 'runtime:a', closure: { status: 'resolved' } })
    const res = requests.cardSent(r.id, 99)
    assert.equal(res.closedMeanwhile, true)
    assert.equal(res.request.card_message_id, 99)
    assert.equal(res.effect.card.state, 'decidedPc')
  })

  it('expires soft questions after 24 h and ends them when the user moves on', () => {
    const s1 = requests.openSoft({ threadId: 'thread-1', runId: 'run-1', question: 'A oder B?' })
    assert.equal(s1.state, 'open')
    const s2 = requests.openSoft({ threadId: 'thread-1', runId: 'run-2', question: 'C oder D?' })
    assert.equal(store.getRequest(s1.id).state, 'superseded')
    requests.apply({ type: 'user.message', threadId: 'thread-1', at: clock.now() })
    assert.equal(store.getRequest(s2.id).state, 'done')
    const s3 = requests.openSoft({ threadId: 'thread-1', runId: 'run-3', question: 'E?' })
    assert.deepEqual(requests.sweep(clock.now() + 23 * 60 * MIN).filter(e => e.request.id === s3.id), [])
    const swept = requests.sweep(clock.now() + 24 * 60 * MIN + 1)
    assert.equal(swept.length, 1)
    assert.equal(swept[0].request.state, 'expired')
  })

  it('a stale claim goes back to open, or closes when T3 closed it meanwhile', () => {
    const a = open('a')
    const b = open('b')
    for (const r of [a, b]) {
      requests.cardSent(r.id, r.id + 10)
      requests.claim(r.id)
    }
    requests.apply({ type: 'request.closed', threadId: 'thread-1', key: 'runtime:b', closure: { status: 'resolved' } })
    assert.deepEqual(requests.sweep(clock.now() + MIN), [], 'not stale yet')
    const effects = requests.sweep(clock.now() + 3 * MIN)
    assert.equal(store.getRequest(a.id).state, 'open')
    assert.equal(store.getRequest(b.id).state, 'done')
    assert.deepEqual(effects.map(e => e.request.id), [b.id])
  })
})

// ======================================================================================================

describe('notifier: pure rules', { timeout: 15_000 }, () => {
  it('presence: idle ≥ 3 min, locked, suspended, stale or missing reports mean away', () => {
    const T = DEFAULT_NOTIFIER_TIMING
    const base = { lastReportAt: T0, reportIdleMs: 0, locked: false, suspended: false, gone: false }
    assert.equal(presenceState(base, T0 + 1000, T, T0 - 60_000).state, 'here')
    assert.equal(presenceState({ ...base, reportIdleMs: 170_000 }, T0 + 10_000, T, T0).state, 'away', 'idle time is extrapolated')
    assert.equal(presenceState({ ...base, locked: true }, T0, T, T0).state, 'away')
    assert.equal(presenceState({ ...base, suspended: true }, T0, T, T0).state, 'away')
    assert.equal(presenceState(base, T0 + 31_000, T, T0).state, 'away', 'no report for 30 s')
    assert.equal(presenceState({ ...base, lastReportAt: null }, T0 + 5000, T, T0).state, 'unknown')
    assert.equal(presenceState({ ...base, lastReportAt: null }, T0 + 25_000, T, T0).state, 'away', 'no desktop process = away')
  })

  it('quiet hours wrap around midnight', () => {
    const q = { enabled: true, from: '22:00', to: '07:00' }
    assert.equal(isQuietAt(Date.UTC(2026, 11, 8, 23, 30), q, 'UTC'), true)
    assert.equal(isQuietAt(Date.UTC(2026, 11, 8, 6, 59), q, 'UTC'), true)
    assert.equal(isQuietAt(Date.UTC(2026, 11, 8, 7, 0), q, 'UTC'), false)
    assert.equal(isQuietAt(Date.UTC(2026, 11, 8, 12, 0), q, 'UTC'), false)
    assert.equal(isQuietAt(Date.UTC(2026, 11, 8, 23, 30), { ...q, enabled: false }, 'UTC'), false)
    assert.equal(isQuietAt(Date.UTC(2026, 11, 8, 13, 0), { enabled: true, from: '12:00', to: '14:00' }, 'UTC'), true)
  })

  it('quietEnd is the next end of the quiet hours, also in the night the clocks change', () => {
    const q = { enabled: true, from: '22:00', to: '07:00' }
    assert.equal(quietEnd(Date.UTC(2026, 11, 8, 23, 30, 12), q, 'UTC'), Date.UTC(2026, 11, 9, 7, 0))
    assert.equal(quietEnd(Date.UTC(2026, 11, 9, 6, 59, 59), q, 'UTC'), Date.UTC(2026, 11, 9, 7, 0))
    assert.equal(quietEnd(Date.UTC(2026, 11, 9, 7, 0), q, 'UTC'), null)
    assert.equal(quietEnd(Date.UTC(2026, 11, 8, 23, 30), { ...q, enabled: false }, 'UTC'), null)
    // Berlin: 28 March 2027 goes to summer time (+2), 31 October 2027 back to +1.
    assert.equal(quietEnd(Date.UTC(2027, 2, 27, 22, 0), q, 'Europe/Berlin'), Date.UTC(2027, 2, 28, 5, 0))
    assert.equal(quietEnd(Date.UTC(2027, 9, 30, 21, 0), q, 'Europe/Berlin'), Date.UTC(2027, 9, 31, 6, 0))
  })

  it('doneToday counts threads whose latest run finished today on the user\'s clock', () => {
    const at = Date.UTC(2026, 11, 8, 23, 30) // 9 December, 00:30 in Berlin
    const done = (finishedAt, more) => ({ status: 'completed', finishedAt, ...more })
    const threads = [done(at - MIN), done(at - 60 * MIN), done(at, { subagent: true }), done(at, { deleted: true }), done(null), done(at, { status: 'running' }), done(at, { status: 'failed' })]
    assert.equal(doneToday(threads, at, 'Europe/Berlin'), 1)
    assert.equal(doneToday(threads, at, 'UTC'), 2)
    assert.equal(doneToday(undefined, at, 'UTC'), 0)
    assert.equal(threadInfo(sampleThread({ latestRunCompletedAt: iso(at) })).finishedAt, at)
  })

  it('involvement follows K9', () => {
    const info = { latestUserMessageAt: T0 }
    assert.deepEqual(involvement({ link: { last_in_at: T0 - 2000 }, info, runId: 'r', durationMs: 1000, away: false }).reasons, ['telegram'])
    assert.equal(involvement({ link: { last_in_at: T0 - 5 * MIN }, info, runId: 'r', durationMs: 1000, away: false }).involved, false, 'a later message came from the PC')
    assert.deepEqual(involvement({ link: { involved_run_id: 'r' }, info, runId: 'r', durationMs: 0, away: false }).reasons, ['card'])
    assert.deepEqual(involvement({ link: { follow: true }, info, runId: 'r', durationMs: 0, away: false }).reasons, ['followed'])
    assert.deepEqual(involvement({ link: null, info, runId: 'r', durationMs: 3 * MIN, away: true }).reasons, ['away_long'])
    assert.equal(involvement({ link: null, info, runId: 'r', durationMs: 3 * MIN - 1, away: true }).involved, false)
    assert.equal(involvement({ link: null, info, runId: 'r', durationMs: 10 * MIN, away: false }).involved, false)
  })

  it('falls back to defaults for unknown settings', () => {
    const s = resolveSettings({ mode: 'sometimes', detail: 'hint', quiet: { from: '25:00', approvalsLoud: true } })
    assert.equal(s.mode, 'away')
    assert.equal(s.detail, 'hint')
    assert.equal(s.quiet.from, '22:00')
    assert.equal(s.quiet.approvalsLoud, true)
  })
})

describe('notifier: what reaches the phone', { timeout: 15_000 }, () => {
  let h
  const startWith = async (thread, projection) => {
    if (projection) h.t3.setProjection('thread-1', projection)
    h.t3.emit(snapshot([thread]))
    await h.watcher.idle()
    await settle()
  }
  const finishRun = async ({ minutes, text = 'Die Suche indexiert jetzt auch Unterseiten; alle 38 Tests grün.', runId = 'run-1', thread = 'thread-1' } = {}) => {
    h.t3.setProjection(thread, { messages: [{ role: 'assistant', runId, text }] })
    h.t3.emit(updated(sampleThread({ id: thread, status: 'completed', latestRunId: runId, latestRunCompletedAt: iso(h.clock.now()) })))
    await h.watcher.idle()
    await settle()
  }
  const startRun = async ({ startedAt, runId = 'run-1', thread = 'thread-1' } = {}) => {
    h.t3.emit(updated(sampleThread({ id: thread, status: 'running', latestRunId: runId, activityRunStartedAt: iso(startedAt ?? h.clock.now()) })))
    await h.watcher.idle()
  }
  beforeEach(() => {
    h = harness()
    h.store.setOwner(OWNER)
  })
  afterEach(async () => {
    await h.watcher.stop()
    h.notifier.stop()
    h.store.close()
  })

  it('acceptance 11: at the PC (window minimised or not) nothing reaches the phone in the default mode', async () => {
    h.here() // presence.cjs reports from the main process: a minimised window still reports activity
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    h.t3.setProjection('thread-1', questionProjection())
    h.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', activityRunStartedAt: iso(T0), pendingRuntimeRequest: { id: 'q-1', kind: 'user_input', createdAt: iso(T0) } })))
    await h.watcher.idle()
    for (let i = 0; i < 12; i++) {
      await h.clock.advance(5000)
      h.here()
      h.notifier.tick()
    }
    assert.equal(h.store.requestByT3('runtime', 'thread-1', 'q-1').state, 'created', 'the card is held, not dropped')
    await h.clock.advance(5 * MIN)
    h.here()
    await finishRun()
    h.notifier.tick()
    assert.deepEqual(h.outbox(), [], 'no outbox rows at all')
  })

  it('a thread the user talks to over Telegram asks and answers there at once, even while the PC counts the user as here', async () => {
    // Found in the first real test: the user wrote from the phone while the PC was not idle yet, and neither the
    // question nor the answer came back.
    h.here()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    h.store.ensureThreadLink('thread-1', {})
    h.store.updateThreadLink('thread-1', { last_in_at: T0 })
    h.t3.setProjection('thread-1', questionProjection())
    h.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', activityRunStartedAt: iso(T0), latestUserMessageAt: iso(T0 + 1000), pendingRuntimeRequest: { id: 'q-1', kind: 'user_input', createdAt: iso(T0) } })))
    await h.watcher.idle()
    h.notifier.tick()
    const card = h.outbox().find(r => r.kind === 'card')
    assert.ok(card, 'the question goes out')
    assert.equal(card.not_before, null, 'at once, no grace delay')
    const before = h.outbox().length
    await h.clock.advance(MIN)
    h.here()
    await finishRun()
    h.notifier.tick()
    assert.ok(h.outbox().length > before, 'the answer goes out too')
    assert.match(JSON.stringify(h.outbox().slice(before)), /Unterseiten/)
  })

  it('once the user writes in the thread at the PC again, it stays quiet there while the user is at the PC', async () => {
    h.here()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    h.store.ensureThreadLink('thread-1', {})
    h.store.updateThreadLink('thread-1', { last_in_at: T0 })
    const atPc = iso(T0 + 2 * MIN)
    h.t3.setProjection('thread-1', questionProjection())
    h.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', activityRunStartedAt: iso(T0), latestUserMessageAt: atPc, pendingRuntimeRequest: { id: 'q-1', kind: 'user_input', createdAt: iso(T0) } })))
    await h.watcher.idle()
    h.notifier.tick()
    assert.equal(h.store.requestByT3('runtime', 'thread-1', 'q-1').state, 'created', 'held')
    h.t3.setProjection('thread-1', { messages: [{ role: 'assistant', runId: 'run-1', text: 'fertig' }] })
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-1', latestUserMessageAt: atPc, latestRunCompletedAt: iso(h.clock.now()) })))
    await h.watcher.idle()
    await settle()
    h.notifier.tick()
    assert.deepEqual(h.outbox(), [], 'nothing reaches the phone')
  })

  it('going away sends held cards at once and one silent "Du bist weg" line', async () => {
    h.here()
    await startWith(sampleThread({ status: 'running', latestRunId: 'run-1' }))
    h.t3.setProjection('thread-1', approvalProjection())
    h.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } })))
    await h.watcher.idle()
    assert.equal(h.outbox().length, 0)
    h.away()
    const rows = h.queued()
    assert.deepEqual(rows.map(r => r.kind).sort(), ['card', 'info'])
    const card = rows.find(r => r.kind === 'card')
    assert.ok(isLoud(card), 'a card that needs the user rings')
    assert.match(textOf(card), /npm run db:migrate/)
    assert.equal(card.payload_json.record.kind, 'card')
    assert.equal(card.not_before, null)
    const line = rows.find(r => r.kind === 'info')
    assert.equal(isLoud(line), false)
    assert.match(textOf(line), /^Du bist weg · 1 Thread läuft\n🟠 Fix the login page · #[A-Z0-9]{2,3}$/)
    assert.equal(h.store.getRequest(card.request_id).state, 'queued')
    // Coming back and leaving again does not send the card twice.
    h.here()
    h.away()
    assert.equal(h.outbox().filter(r => r.kind === 'card').length, 1)
    assert.equal(h.queued().filter(r => r.kind === 'card').length, 1)
  })

  it('without any report from the desktop the user counts as away after the start-up grace', async () => {
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    assert.equal(h.outbox().length, 0, 'presence unknown right after start: held')
    await h.clock.advance(DEFAULT_NOTIFIER_TIMING.presenceStartupGraceMs + 1)
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'card').length, 1)
    assert.equal(h.queued().filter(r => r.kind === 'info').length, 0, 'no "Du bist weg" without a real change')
  })

  it('a locked screen or a suspended PC counts as away', async () => {
    h.here()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    h.notifier.reportPresence({ event: 'lock' })
    assert.equal(h.queued().filter(r => r.kind === 'card').length, 1)
    assert.equal(h.notifier.presence().reason, 'locked')
    h.notifier.reportPresence({ event: 'unlock' })
    assert.equal(h.notifier.presence().state, 'here')
    h.notifier.reportPresence({ event: 'suspend' })
    assert.equal(h.notifier.presence().state, 'away')
  })

  it('acceptance 12: a run of ≥ 3 min that ends while the user is away rings', async () => {
    h.away()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(4 * MIN)
    h.away()
    await finishRun()
    // background finishes wait for the batch window
    await h.clock.advance(DEFAULT_NOTIFIER_TIMING.batchSettleMs)
    h.notifier.tick()
    const rows = h.queued().filter(r => r.kind === 'done')
    assert.equal(rows.length, 1)
    assert.ok(isLoud(rows[0]))
    assert.match(textOf(rows[0]), /^✅ <b>Fix the login page<\/b>\n/)
    assert.match(textOf(rows[0]), /🟠 Claude · 4 min · /, 'nothing else is known of the run: no picture, the text says how long it took')
    assert.match(textOf(rows[0]), /38 Tests grün/)
    assert.equal(rows[0].priority, 3)
  })

  it('C1: a run that ends with a question stays a text card (it is edited once answered)', async () => {
    await h.watcher.stop()
    h = harness({ limits: async () => assert.fail('nothing is read for it') })
    h.store.setOwner(OWNER)
    h.away()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(4 * MIN)
    h.away()
    await finishRun({ text: 'Die Middleware ist umgebaut. Soll ich die Admin-Sessions auch ausnehmen?' })
    await h.clock.advance(DEFAULT_NOTIFIER_TIMING.batchSettleMs)
    h.notifier.tick()
    const [row] = h.queued().filter(r => r.kind === 'done')
    assert.equal(row.payload_json.method, 'sendMessage')
    assert.match(textOf(row), /fragt nach/)
  })

  describe('C1: a finished run waits a few seconds for its numbers', () => {
    const LIMITS = async () => [{ checkedAt: T0, windows: [{ kind: 'hours', hours: 5, percent: 62, resetsAt: T0 + 9 * 60 * MIN }] }]
    const counted = (runId, more = {}) => ({
      runs: [{ id: runId, ordinal: 1, checkpointId: 'cp' }],
      checkpoints: [{ id: 'cp', scopeId: 's', runId, ordinalWithinScope: 1, status: 'ready', files: ['a.ts', 'b.ts', 'c.ts'].map(path => ({ path, additions: 4, deletions: 1 })) }],
      messages: [{ role: 'assistant', runId, text: 'Alle 38 Tests grün.' }],
      ...more,
    })
    const uncounted = runId => ({ ...counted(runId), runs: [{ id: runId, ordinal: 1, checkpointId: null }], checkpoints: [] })
    const doneRows = () => h.outbox().filter(r => r.kind === 'done')
    let said
    /** A thread the user talks to over Telegram (so nothing is batched), whose run has just ended. */
    const ended = async ({ projection = uncounted('run-1'), settings = {}, talk = true, minutes = 4, thread = 'thread-1' } = {}) => {
      await h.watcher.stop()
      h.notifier.stop()
      h.store.close()
      said = []
      h = harness({ settings: { voiceReplies: 'always', ...settings }, limits: LIMITS, speak: o => said.push([o.text, doneRows().map(r => r.not_before)]) })
      h.store.setOwner(OWNER)
      if (settings.mode === 'always') h.here()
      else h.away()
      await startWith(sampleThread())
      h.store.ensureThreadLink(thread, {})
      if (talk) h.store.updateThreadLink(thread, { last_in_at: T0, last_in_mid: 77 })
      await startRun({ startedAt: T0 })
      await h.clock.advance(minutes * MIN)
      if (settings.mode === 'always') h.here()
      else h.away()
      await end(projection)
    }
    const end = async (projection, runId = 'run-1') => {
      h.t3.setProjection('thread-1', projection)
      h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: runId, latestRunCompletedAt: iso(h.clock.now()) })))
      await h.watcher.idle()
      await settle(12)
    }

    it('there at once: one card, a picture with the text as its caption and the whole text beside it', async () => {
      await ended({ projection: counted('run-1') })
      const [row, ...more] = doneRows()
      assert.equal(more.length, 0)
      const p = row.payload_json
      assert.equal(p.method, 'sendPhoto')
      assert.equal(row.not_before, null)
      assert.deepEqual([p.image.kind, p.image.durationMs, p.image.files.count, p.image.meters.map(m => m.percent)], ['done', 4 * MIN, 3, [62]])
      assert.match(p.params.caption, /^✅ <b>Fix the login page<\/b>\nAlle 38 Tests grün\.\n\n🟠 Claude · #[A-Z0-9]{2,3}$/)
      assert.match(p.fallback.params.text, /\n3 Dateien geändert \(\+12 −3\)\n12:00 bis 12:04 · 5 Std\. 62 %\n\n🟠 Claude · 4 min · #/)
      for (const params of [p.params, p.fallback.params]) {
        assert.equal(params.reply_parameters.message_id, 77, 'both quote the message they answer')
        assert.equal(params.disable_notification, false, 'the picture rings like the card would')
      }
      assert.equal(p.fallback.record.kind, 'card')
      assert.equal(said.length, 1)
      const done = h.store.listEvents().find(e => e.action === 'done_facts')
      assert.ok(done, 'how long it took is in the log')
    })

    it('counted two seconds later: the text lies in the queue meanwhile, then the picture takes its place', async () => {
      await ended()
      const at = h.clock.now()
      const [text] = doneRows()
      assert.equal(text.payload_json.method, 'sendMessage')
      assert.equal(text.not_before, at + DEFAULT_NOTIFIER_TIMING.factsHoldMs)
      assert.doesNotMatch(textOf(text), /Datei|Std\./, 'no number that is not known yet')
      assert.deepEqual(said, [], 'the voice waits for the card')
      assert.equal(h.notifier.pending(), true, 'the PC stays awake for it')
      h.t3.setProjection('thread-1', counted('run-1'))
      await h.clock.advance(2_000)
      const rows = doneRows()
      assert.equal(rows.length, 1)
      assert.equal(rows[0].id, text.id, 'in place, never a second card')
      assert.equal(rows[0].payload_json.image.files.count, 3)
      assert.equal(rows[0].not_before, null)
      assert.equal(h.notifier.pending(), false)
      assert.deepEqual(said, [['Alle 38 Tests grün.', [null]]], 'now the voice')
    })

    it('never counted: after four seconds the card goes without the files', async () => {
      await ended()
      await h.clock.advance(4_000)
      const [row] = doneRows()
      assert.equal(row.payload_json.method, 'sendPhoto')
      assert.equal(row.payload_json.image.files, null)
      assert.doesNotMatch(row.payload_json.fallback.params.text, /Datei/)
      assert.equal(row.not_before, null)
    })

    it('a card already on its way is not sent again', async () => {
      await ended()
      const [row] = doneRows()
      h.clock.set(row.not_before)
      assert.ok(h.store.claimOutbox(row.id))
      await h.clock.advance(1)
      await h.clock.advance(5_000)
      assert.equal(doneRows().length, 1)
      assert.equal(doneRows()[0].state, 'sending')
      assert.equal(said.length, 1, 'the voice still comes')
    })

    it('an approval overtakes the waiting card', async () => {
      await ended()
      h.t3.setProjection('thread-1', { ...uncounted('run-1'), ...approvalProjection('req-9', { runId: 'run-2' }) })
      h.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-2', pendingRuntimeRequest: { id: 'req-9', kind: 'command', createdAt: iso(h.clock.now()) } })))
      await h.watcher.idle()
      await settle()
      assert.equal(h.store.nextOutbox().kind, 'card')
      const card = h.queued().find(r => r.kind === 'card')
      assert.equal(card.payload_json.method, 'sendMessage')
      assert.equal(card.payload_json.image, undefined, 'approvals never get a picture')
    })

    for (const event of ['suspend', 'quit', 'session-end', null]) {
      it(`${event ?? 'the bot switched off'}: the waiting card goes at once, as a text with what is known`, async () => {
        await ended()
        if (event) h.notifier.reportPresence({ event })
        else h.notifier.flush()
        const [row, ...more] = doneRows()
        assert.equal(more.length, 0)
        assert.equal(row.not_before, null)
        assert.equal(row.payload_json.method, 'sendMessage', 'no time to draw')
        assert.match(textOf(row), /12:00 bis 12:04 · 5 Std\. 62 %/)
        assert.equal(h.notifier.pending(), false)
        h.t3.setProjection('thread-1', counted('run-1'))
        await h.clock.advance(10_000)
        assert.deepEqual(doneRows(), [row], 'nothing comes after it')
      })
    }

    it('the service stops or crashes: the text is in the queue and due soon', async () => {
      await ended()
      const [row] = doneRows()
      assert.equal(row.state, 'queued')
      assert.match(textOf(row), /Alle 38 Tests grün/)
      h.notifier.stop()
      assert.equal(doneRows().length, 1)
      assert.equal(doneRows()[0].not_before, null)
    })

    it('at the PC the 45 seconds stay; leaving during the wait drops them, not the numbers', async () => {
      await ended({ settings: { mode: 'always' }, talk: false })
      const grace = h.clock.now() + DEFAULT_NOTIFIER_TIMING.graceMs
      assert.equal(doneRows()[0].not_before, grace)
      h.t3.setProjection('thread-1', counted('run-1'))
      await h.clock.advance(1_000)
      assert.equal(doneRows()[0].not_before, grace)
      assert.equal(doneRows()[0].payload_json.method, 'sendPhoto')

      await ended({ settings: { mode: 'always' }, talk: false })
      h.away()
      assert.equal(doneRows()[0].payload_json.method, 'sendMessage', 'still waiting for its numbers')
      h.t3.setProjection('thread-1', counted('run-1'))
      await h.clock.advance(1_000)
      const [row] = doneRows()
      assert.deepEqual([row.not_before, row.payload_json.method], [null, 'sendPhoto'])
    })

    it('over the hourly cap a newer result is not replaced by the numbers of an older one', async () => {
      await ended({ projection: counted('run-1') })
      for (let i = 2; i <= 10; i++) {
        await startRun({ runId: `run-${i}` })
        await end(counted(`run-${i}`), `run-${i}`)
      }
      await startRun({ runId: 'run-11' })
      await end({ ...uncounted('run-11'), messages: [{ role: 'assistant', runId: 'run-11', text: 'Elf.' }] }, 'run-11')
      await startRun({ runId: 'run-12' })
      await end({ ...counted('run-12'), messages: [{ role: 'assistant', runId: 'run-12', text: 'Zwölf.' }] }, 'run-12')
      await h.clock.advance(10_000)
      const capped = doneRows().filter(r => r.dedupe_key === 'capped:thread-1')
      assert.equal(capped.length, 1)
      assert.match(textOf(capped[0]), /Zwölf/)
      assert.ok(capped[0].not_before > h.clock.now() + 30 * MIN, 'and still waits for its hour')
    })

    it('several finishes: every card is ready before the summary, which stays the newest message', async () => {
      await ended({ talk: false, projection: uncounted('run-1') })
      const second = sampleThread({ id: 'thread-2', title: 'Suche reparieren', status: 'running', latestRunId: 'run-2', activityRunStartedAt: iso(T0) })
      h.t3.emit(updated(second))
      await h.watcher.idle()
      await startRun({ runId: 'run-3', startedAt: h.clock.now() - 5 * MIN })
      h.away()
      await end(uncounted('run-3'), 'run-3')
      h.t3.setProjection('thread-2', counted('run-2'))
      h.t3.emit(updated({ ...second, status: 'completed', latestRunCompletedAt: iso(h.clock.now()) }))
      await h.watcher.idle()
      await h.clock.advance(DEFAULT_NOTIFIER_TIMING.batchSettleMs)
      h.notifier.tick()
      const rows = h.queued().filter(r => ['done', 'info'].includes(r.kind))
      assert.match(textOf(rows.at(-1)), /2 Threads fertig/)
      assert.deepEqual(rows.slice(-3, -1).map(r => [r.payload_json.method, r.not_before]), [['sendPhoto', null], ['sendPhoto', null]])
    })

    it('a finish at the very end of the two minutes: the summary waits for its numbers too', async () => {
      await ended({ talk: false, projection: uncounted('run-1') })
      const second = sampleThread({ id: 'thread-2', title: 'Suche reparieren', status: 'running', latestRunId: 'run-2', activityRunStartedAt: iso(T0) })
      h.t3.emit(updated(second))
      await h.watcher.idle()
      await startRun({ runId: 'run-3', startedAt: h.clock.now() - 5 * MIN })
      await end(uncounted('run-3'), 'run-3')
      await h.clock.advance(DEFAULT_NOTIFIER_TIMING.batchWindowMs)
      h.t3.setProjection('thread-2', uncounted('run-2'))
      h.t3.emit(updated({ ...second, status: 'completed', latestRunCompletedAt: iso(h.clock.now()) }))
      await h.watcher.idle()
      await settle(12)
      const summary = () => h.queued().filter(r => r.kind === 'info' && /2 Threads fertig/.test(textOf(r)))
      h.notifier.tick()
      assert.equal(summary().length, 0)
      h.t3.setProjection('thread-2', counted('run-2'))
      await h.clock.advance(5_000)
      h.notifier.tick()
      assert.equal(summary().length, 1)
      assert.ok(doneRows().every(r => r.id < summary()[0].id && r.not_before === null))
    })

    it('pictures off: the same waits, all of it in the text; text that stays on the PC reads nothing', async () => {
      await ended({ projection: counted('run-1'), settings: { imageCards: false } })
      const [row] = doneRows()
      assert.equal(row.payload_json.method, 'sendMessage')
      assert.equal(row.payload_json.image, undefined)
      assert.match(textOf(row), /3 Dateien geändert \(\+12 −3\)\n12:00 bis 12:04 · 5 Std\. 62 %/)
      await ended({ projection: counted('run-1'), settings: { detail: 'hint' } })
      assert.equal(doneRows()[0].payload_json.method, 'sendMessage')
      assert.match(textOf(doneRows()[0]), /^✅ <b>Fix the login page<\/b>\nFertig\n\n🟠 Claude · 4 min · #[A-Z0-9]+$/)
      assert.ok(!h.t3.calls.some(c => c.fields.includes('checkpoints')))
    })
  })

  it('D1/D2: a long run while away gets a live card; its finish deletes it and the done card goes out below', async () => {
    h.away()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(MIN)
    h.away()
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'live').length, 0, 'a background run is not the user\'s yet')
    await h.clock.advance(3 * MIN) // now a long run: its finish would ring, so it shows
    h.away()
    h.notifier.tick()
    const [card] = h.queued().filter(r => r.kind === 'live')
    assert.equal(card.payload_json.method, 'sendMessage')
    assert.match(card.payload_json.params.text, /^▶ <b>Fix the login page<\/b> · 4 min/)
    assert.equal(card.loud, false)
    assert.ok(h.store.claimOutbox(card.id))
    h.store.completeOutbox(card.id, [4711])
    assert.equal(h.notifier.onLiveSent(card, { messageIds: [4711] }), true)
    await finishRun()
    await h.clock.advance(DEFAULT_NOTIFIER_TIMING.batchSettleMs)
    h.notifier.tick()
    const q = h.queued()
    assert.ok(q.some(r => r.kind === 'live' && r.payload_json.method === 'deleteMessage' && r.payload_json.params.message_id === 4711))
    assert.ok(q.some(r => r.kind === 'done'))
    assert.deepEqual(h.notifier.liveCards(), [])
  })

  it('D1: no live card at the PC, and none with the setting off', async () => {
    h.here()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(5 * MIN)
    h.here()
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'live').length, 0)
    await h.watcher.stop()
    h.notifier.stop()
    h.store.close()
    h = harness({ settings: { liveCards: false } })
    h.store.setOwner(OWNER)
    h.away()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(5 * MIN)
    h.away()
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'live').length, 0)
  })

  it('photoRow keeps the reply quote and the buttons of the caption', () => {
    const text = outboxRow({ chatId: 1, kind: 'done', params: { text: 'x', parse_mode: 'HTML', reply_parameters: { message_id: 9, allow_sending_without_reply: true } }, record: { kind: 'card' }, loud: true, priority: 3 })
    const row = photoRow(text, { spec: { kind: 'done' }, caption: { text: 'cap', reply_markup: { inline_keyboard: [[{ text: 'a', callback_data: 'b' }]] } } })
    assert.deepEqual(row.payload_json.params.reply_parameters, { message_id: 9, allow_sending_without_reply: true })
    assert.equal(row.payload_json.params.reply_markup.inline_keyboard[0][0].text, 'a')
    assert.equal(row.payload_json.params.disable_notification, false)
    assert.equal(row.payload_json.fallback.params.text, 'x')
    assert.equal(row.priority, 3)
  })

  it('a short uninvolved run sends nothing; a short run the user started from Telegram rings at once', async () => {
    h.away()
    await startWith(sampleThread())
    await startRun()
    await h.clock.advance(MIN)
    h.away()
    await finishRun()
    await h.clock.advance(MIN)
    h.notifier.tick()
    assert.equal(h.outbox().length, 0)
    // Now the user writes over Telegram (responder sets last_in_at) and the agent answers quickly.
    h.store.ensureThreadLink('thread-1', {})
    h.store.updateThreadLink('thread-1', { last_in_at: h.clock.now() })
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-2', latestUserMessageAt: iso(h.clock.now() + 500), activityRunStartedAt: iso(h.clock.now()) })))
    await h.watcher.idle()
    await h.clock.advance(20_000)
    h.away()
    await finishRun({ runId: 'run-2', text: 'Klar, mache ich.' })
    const rows = h.queued().filter(r => r.kind === 'done')
    assert.equal(rows.length, 1, 'sent without waiting for a batch')
    assert.ok(isLoud(rows[0]))
  })

  it('several background finishes within the window become one loud summary plus silent cards', async () => {
    h.away()
    const t2 = sampleThread({ id: 'thread-2', title: 'Suche reparieren' })
    const t3 = sampleThread({ id: 'thread-3', title: 'API-Docs' })
    h.t3.emit(snapshot([sampleThread(), t2, t3]))
    await h.watcher.idle()
    for (const id of ['thread-1', 'thread-2', 'thread-3']) await startRun({ thread: id, runId: `run-${id}`, startedAt: T0 })
    await h.clock.advance(10 * MIN)
    for (const id of ['thread-1', 'thread-2', 'thread-3']) {
      h.away()
      await finishRun({ thread: id, runId: `run-${id}` })
      await h.clock.advance(10_000)
    }
    h.notifier.tick()
    assert.equal(h.queued().length, 0, 'still inside the settle time')
    await h.clock.advance(DEFAULT_NOTIFIER_TIMING.batchSettleMs)
    h.notifier.tick()
    const rows = h.queued()
    const done = rows.filter(r => r.kind === 'done')
    const summary = rows.filter(r => r.kind === 'info')
    assert.equal(done.length, 3)
    assert.ok(done.every(r => !isLoud(r)), 'the individual cards are silent')
    assert.equal(summary.length, 1)
    assert.ok(isLoud(summary[0]))
    assert.match(textOf(summary[0]), /3 Threads fertig/)
    assert.ok(summary[0].id > Math.max(...done.map(r => r.id)), 'the loud summary is the newest message')
  })

  it('mode "always": while here a card waits 45 s and is never sent when answered at the PC in time', async () => {
    await h.watcher.stop()
    h = harness({ settings: { mode: 'always' } })
    h.store.setOwner(OWNER)
    h.here()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    const [card] = h.queued()
    assert.equal(card.not_before, h.clock.now() + 45_000)
    // Answered at the PC 10 s later.
    await h.clock.advance(10_000)
    h.here()
    h.t3.setProjection('thread-1', { runtimeRequests: [{ id: 'req-1', status: 'resolved', decision: 'accept' }] })
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-1' })))
    await h.watcher.idle()
    assert.equal(h.store.getOutbox(card.id).state, 'cancelled')
    assert.equal(h.queued().length, 0, 'no closing edit for a card that never left')
  })

  it('mode "always": every finished run reaches the phone and rings, also of a thread only used at the PC', async () => {
    // Found in use: with "Immer" and the default doneMode 'involved' every finish ended as done_skipped not_involved.
    await h.watcher.stop()
    h = harness({ settings: { mode: 'always' } })
    h.store.setOwner(OWNER)
    h.here() // Void Code in the background, the user at the PC in another program
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(MIN)
    h.here()
    await finishRun()
    const [row] = h.queued().filter(r => r.kind === 'done')
    assert.ok(row, 'the finish is queued')
    assert.ok(isLoud(row), 'and rings')
    assert.equal(row.not_before, h.clock.now() + DEFAULT_NOTIFIER_TIMING.graceMs, 'at the PC after the grace')
    assert.match(textOf(row), /38 Tests grün/)
    // Away: a short run is sent at once (or with the batch), loud as well.
    h.away()
    await startRun({ runId: 'run-2' })
    await h.clock.advance(30_000)
    h.away()
    await finishRun({ runId: 'run-2', text: 'Zweiter Lauf fertig.' })
    await h.clock.advance(DEFAULT_NOTIFIER_TIMING.batchSettleMs)
    h.notifier.tick()
    const second = h.queued().filter(r => r.kind === 'done' || r.kind === 'info').find(r => /Zweiter Lauf/.test(textOf(r)))
    assert.ok(second, 'the second finish is queued too')
    assert.ok(isLoud(second))
    assert.deepEqual(h.store.listEvents().filter(e => e.action === 'done_skipped'), [], 'nothing skipped')
  })

  it('mode "always" with finished runs set to "none" still sends no done cards', async () => {
    await h.watcher.stop()
    h = harness({ settings: { mode: 'always', doneMode: 'none' } })
    h.store.setOwner(OWNER)
    h.away()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(5 * MIN)
    h.away()
    await finishRun()
    await h.clock.advance(DEFAULT_NOTIFIER_TIMING.batchSettleMs)
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'done').length, 0)
  })

  it('mode "always": leaving during the grace sends the waiting card at once', async () => {
    await h.watcher.stop()
    h = harness({ settings: { mode: 'always' } })
    h.store.setOwner(OWNER)
    h.here()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    h.away()
    const cards = h.queued().filter(r => r.kind === 'card')
    assert.equal(cards.length, 1)
    assert.equal(cards[0].not_before, null)
  })

  it('mode "followed": only followed threads', async () => {
    await h.watcher.stop()
    h = harness({ settings: { mode: 'followed' } })
    h.store.setOwner(OWNER)
    h.away()
    h.t3.setProjection('thread-1', approvalProjection())
    h.t3.setProjection('thread-2', approvalProjection('req-2'))
    h.store.ensureThreadLink('thread-2', {})
    h.store.updateThreadLink('thread-2', { follow: true })
    const pending = id => ({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id, kind: 'command', createdAt: iso(T0) } })
    h.t3.emit(snapshot([sampleThread(pending('req-1')), sampleThread({ id: 'thread-2', ...pending('req-2') })]))
    await h.watcher.idle()
    const cards = h.queued().filter(r => r.kind === 'card')
    assert.deepEqual(cards.map(r => r.thread_id), ['thread-2'])
  })

  it('a card answered at the PC after it was sent is closed in place; one still in flight is closed when it lands', async () => {
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'q-1', kind: 'user_input', createdAt: iso(T0) } }), questionProjection())
    const [card] = h.queued().filter(r => r.kind === 'card')
    const mid = deliver(h, card)
    const r = h.store.getRequest(card.request_id)
    assert.equal(r.state, 'open')
    assert.equal(r.card_message_id, mid)
    h.t3.setProjection('thread-1', { runtimeRequests: [{ id: 'q-1', status: 'resolved', answers: { q1: 'Nur inaktive' } }] })
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-1' })))
    await h.watcher.idle()
    const [edit] = h.queued().filter(r => r.kind === 'edit')
    assert.equal(edit.payload_json.method, 'editMessageText')
    assert.equal(edit.payload_json.params.message_id, mid)
    assert.match(edit.payload_json.params.text, /Nur inaktive/)
    assert.equal(edit.payload_json.params.reply_markup, undefined, 'buttons are gone')

    // Second request: its card is being sent when the PC answers.
    h.t3.setProjection('thread-1', approvalProjection('req-2'))
    h.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-2', kind: 'command', createdAt: iso(T0) } })))
    await h.watcher.idle()
    const card2 = h.queued().find(r => r.kind === 'card')
    h.store.claimOutbox(card2.id) // in flight
    h.t3.setProjection('thread-1', { runtimeRequests: [{ id: 'req-2', status: 'resolved', decision: 'decline' }] })
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-1', updatedAt: iso(T0 + 9) })))
    await h.watcher.idle()
    assert.equal(h.queued().filter(r => r.kind === 'edit' && r.request_id === card2.request_id).length, 0)
    h.store.completeOutbox(card2.id, [555])
    h.notifier.onCardSent(card2.request_id, 555)
    const close = h.queued().find(r => r.kind === 'edit' && r.request_id === card2.request_id)
    assert.ok(close, 'closed once it landed')
    assert.equal(close.payload_json.params.message_id, 555)
  })

  it('the answer given at the PC to a question about a password never reaches the closed card', async () => {
    h.away()
    const waiting = sampleThread({ title: 'Kennwort = sommer77', status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'q-1', kind: 'user_input', createdAt: iso(T0) } })
    await startWith(waiting, questionProjection('q-1', [{ id: 'q1', header: 'Zugang', question: 'Wie lautet das Passwort der Datenbank?', options: [] }]))
    const [card] = h.queued().filter(r => r.kind === 'card')
    deliver(h, card)
    h.t3.setProjection('thread-1', { runtimeRequests: [{ id: 'q-1', status: 'resolved', answers: { q1: 'blaueWiese' } }] })
    h.t3.emit(updated(sampleThread({ title: 'Kennwort = sommer77', status: 'running', latestRunId: 'run-1' })))
    await h.watcher.idle()
    const [edit] = h.queued().filter(r => r.kind === 'edit')
    assert.match(edit.payload_json.params.text, /Am PC beantwortet/)
    assert.ok(!JSON.stringify(h.outbox()).match(/blaueWiese|sommer77/))
  })

  it('a done card hides a password in German text and tables, in the card, the caption and the spoken text', async () => {
    const spoken = []
    h.notifier.stop()
    h = harness({ settings: { voiceReplies: 'always' }, speak: o => spoken.push(o) })
    h.store.setOwner(OWNER)
    h.away()
    await startWith(sampleThread({ status: 'running', latestRunId: 'run-1', activeRunId: 'run-1', latestRunStartedAt: iso(T0) }))
    h.t3.setProjection('thread-1', { messages: [{ role: 'assistant', runId: 'run-1', text: 'Zugang ist angelegt.\n\n| Benutzer | Kennwort |\n|---|---|\n| max | blaueWiese |\n\nDas **Passwort** lautet: `rotesMeer`', createdAt: iso(T0 + 1000) }] })
    await h.clock.advance(5 * MIN)
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-1', activeRunId: null, latestRunStartedAt: iso(T0), latestRunCompletedAt: iso(T0 + 5 * MIN) })))
    await h.watcher.idle()
    const [row] = h.queued().filter(r => r.kind === 'done')
    assert.match(textOf(row), /••••/)
    assert.equal(spoken.length, 1)
    assert.ok(!JSON.stringify([h.outbox(), spoken]).match(/blaueWiese|rotesMeer/))
  })

  it('a redacted approval offers only "Ablehnen", and a typed "ja" is blocked through the redacted flag', async () => {
    h.away()
    await startWith(
      sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }),
      approvalProjection('req-1', { prompt: 'curl -H "Authorization: Bearer abcdefghijklmnop1234567890" https://api.example.com' }),
    )
    const [card] = h.queued().filter(r => r.kind === 'card')
    assert.ok(!textOf(card).includes('abcdefghijklmnop1234567890'), 'the secret never reaches the outbox')
    const choices = buttons(card).map(b => b.choice)
    assert.ok(!choices.includes('accept'))
    assert.ok(choices.includes('decline'))
    assert.equal(h.store.getRequest(card.request_id).redacted, true)
  })

  it('an approval whose reason does not fit offers no "Erlauben", and a typed "ja" is blocked as well', async () => {
    h.away()
    const reason = `Zugriff auf ${'example.com '.repeat(120)}`
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection('req-1', { reason }))
    const [card] = h.queued().filter(r => r.kind === 'card')
    assert.deepEqual(buttons(card).map(b => b.choice).filter(c => c !== 'stop'), ['decline', 'more'])
    assert.equal(h.store.getRequest(card.request_id).redacted, true)
  })

  it('a plain approval offers "Erlauben" and stays unredacted', async () => {
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    const [card] = h.queued().filter(r => r.kind === 'card')
    assert.ok(buttons(card).some(b => b.choice === 'accept'))
    assert.equal(h.store.getRequest(card.request_id).redacted, false)
  })

  it('detail "hint": the approval card has no content and only "Ablehnen"; done cards carry no answer', async () => {
    await h.watcher.stop()
    h = harness({ settings: { detail: 'hint' } })
    h.store.setOwner(OWNER)
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', activityRunStartedAt: iso(T0), pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    const [card] = h.queued().filter(r => r.kind === 'card')
    assert.ok(!textOf(card).includes('db:migrate'))
    assert.match(textOf(card), /am PC entscheiden/)
    assert.deepEqual(buttons(card).map(b => b.choice), ['decline'])
    assert.equal(h.store.getRequest(card.request_id).redacted, true)
    h.store.updateThreadLink('thread-1', { last_in_at: T0 })
    await finishRun({ text: 'Geheime Details der Antwort' })
    const done = h.queued().find(r => r.kind === 'done')
    assert.ok(!textOf(done).includes('Geheime Details'))
  })

  it('a secret request is announced, never relayed, and blocks nothing else', async () => {
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'item-secret', kind: 'user_input', createdAt: iso(T0), userOnly: true } }), {})
    const [card] = h.queued()
    assert.equal(card.kind, 'card')
    assert.match(textOf(card), /braucht ein Geheimnis/)
    assert.equal(card.payload_json.record.kind, 'info')
    assert.equal(card.payload_json.params.reply_markup, undefined, 'nothing to tap')
    assert.equal(h.store.getRequest(card.request_id).source, 'secret')
  })

  it('quiet hours: cards go out silently, approvals can stay loud, and the morning brings one summary', async () => {
    await h.watcher.stop()
    h = harness({ settings: { quiet: { enabled: true, from: '22:00', to: '07:00', approvalsLoud: false } } })
    h.store.setOwner(OWNER)
    h.clock.set(Date.UTC(2026, 11, 8, 23, 0))
    h.away()
    h.notifier.tick() // quiet period starts
    h.t3.setProjection('thread-1', questionProjection())
    h.t3.emit(snapshot([sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'q-1', kind: 'user_input', createdAt: iso(T0) } }), sampleThread({ id: 'thread-2', status: 'running', latestRunId: 'run-2', activityRunStartedAt: iso(h.clock.now()) })]))
    await h.watcher.idle()
    const [card] = h.queued()
    assert.equal(isLoud(card), false, 'silent at night')
    deliver(h, card)
    // A long run ends at night.
    await h.clock.advance(30 * MIN)
    h.away()
    await finishRun({ thread: 'thread-2', runId: 'run-2' })
    await h.clock.advance(MIN)
    h.away()
    h.notifier.tick()
    const done = h.queued().find(r => r.kind === 'done')
    assert.equal(isLoud(done), false)
    // No nudge at night, even after 20 min.
    await h.clock.advance(25 * MIN)
    h.away()
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'nudge').length, 0)
    // The service keeps running through the night (tick every few seconds; a 10-min step is enough here).
    while (h.clock.now() < Date.UTC(2026, 11, 9, 7, 0, 30)) {
      await h.clock.advance(10 * MIN)
      h.away()
      h.notifier.tick()
      if (h.clock.now() < Date.UTC(2026, 11, 9, 7, 0)) assert.equal(h.queued().filter(r => r.dedupe_key === 'morning').length, 0)
    }
    const morning = h.queued().filter(r => r.dedupe_key === 'morning')
    assert.equal(morning.length, 1)
    assert.ok(isLoud(morning[0]))
    assert.match(textOf(morning[0]), /Über Nacht: 1 Frage offen, 1 fertig/)
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.dedupe_key === 'morning').length, 1, 'only once')
  })

  it('quiet hours with "Freigaben trotzdem laut": approvals ring at night', async () => {
    await h.watcher.stop()
    h = harness({ settings: { quiet: { enabled: true, from: '22:00', to: '07:00', approvalsLoud: true } } })
    h.store.setOwner(OWNER)
    h.clock.set(Date.UTC(2026, 11, 8, 23, 0))
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    assert.ok(isLoud(h.queued()[0]))
  })

  it('one loud nudge after 20 min for a blocking request, as a reply to its card, only while away', async () => {
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    const [card] = h.queued()
    const mid = deliver(h, card)
    await h.clock.advance(19 * MIN)
    h.away()
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'nudge').length, 0)
    await h.clock.advance(2 * MIN)
    h.here()
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'nudge').length, 0, 'not while the user is at the PC')
    h.away()
    h.notifier.tick()
    const nudges = h.queued().filter(r => r.kind === 'nudge')
    assert.equal(nudges.length, 1)
    assert.ok(isLoud(nudges[0]))
    assert.equal(nudges[0].payload_json.params.reply_parameters.message_id, mid)
    await h.clock.advance(30 * MIN)
    h.away()
    h.notifier.tick()
    assert.equal(h.outbox().filter(r => r.kind === 'nudge').length, 1, 'at most once')
  })

  describe('spoken answers (7.2)', () => {
    const spokenRun = async ({ settings = {}, lastVoiceAt = T0, latestUserMessageAt = T0, detail } = {}) => {
      await h.watcher.stop()
      h.notifier.stop()
      h.store.close()
      const said = []
      h = harness({ settings, speak: o => said.push(o) })
      h.store.setOwner(OWNER)
      h.away()
      await startWith(sampleThread({ latestUserMessageAt: iso(latestUserMessageAt) }))
      h.store.ensureThreadLink('thread-1', {})
      h.store.updateThreadLink('thread-1', { last_in_at: T0, last_in_mid: 77, last_voice_at: lastVoiceAt, ...(detail ? { detail } : {}) })
      h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-1', activityRunStartedAt: iso(h.clock.now()), latestUserMessageAt: iso(latestUserMessageAt) })))
      await h.watcher.idle()
      await h.clock.advance(MIN)
      h.away()
      h.t3.setProjection('thread-1', { messages: [{ role: 'assistant', runId: 'run-1', text: 'Fertig: **alle 38 Tests** grün.' }] })
      h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-1', latestRunCompletedAt: iso(h.clock.now()), latestUserMessageAt: iso(latestUserMessageAt) })))
      await h.watcher.idle()
      await settle()
      return said
    }

    it('a thread the user spoke to answers with a voice too, after the text card, as a reply to the user', async () => {
      const said = await spokenRun()
      assert.equal(said.length, 1)
      assert.equal(said[0].threadId, 'thread-1')
      assert.equal(said[0].runId, 'run-1')
      assert.match(said[0].text, /alle 38 Tests/)
      assert.equal(said[0].replyTo, 77)
      assert.equal(said[0].lang, 'de')
      assert.ok(h.queued().some(r => r.kind === 'done'), 'the text card still goes out')
    })

    it('no voice when the user typed last, wrote at the PC since, chose "off", or keeps content on the PC', async () => {
      assert.deepEqual(await spokenRun({ lastVoiceAt: null }), [], 'typed last')
      assert.deepEqual(await spokenRun({ lastVoiceAt: T0 - 10 * MIN, latestUserMessageAt: T0 }), [], 'wrote at the PC after speaking')
      assert.deepEqual(await spokenRun({ settings: { voiceReplies: 'off' } }), [], 'off')
      assert.deepEqual(await spokenRun({ detail: 'hint' }), [], 'detail hint: no content leaves the PC')
    })

    it('"always" speaks every answer that reaches the phone, also of a thread the user typed to', async () => {
      const said = await spokenRun({ settings: { voiceReplies: 'always' }, lastVoiceAt: null })
      assert.equal(said.length, 1)
    })

    it('a speaker that throws costs only the voice', async () => {
      await h.watcher.stop()
      h.notifier.stop()
      h.store.close()
      h = harness({ speak: () => { throw new Error('boom') } })
      h.store.setOwner(OWNER)
      h.away()
      await startWith(sampleThread({ latestUserMessageAt: iso(T0) }))
      h.store.ensureThreadLink('thread-1', {})
      h.store.updateThreadLink('thread-1', { last_in_at: T0, last_voice_at: T0 })
      await startRun()
      await h.clock.advance(MIN)
      h.away()
      await finishRun()
      assert.ok(h.queued().some(r => r.kind === 'done'))
    })
  })

  it('a thread the user talks to over Telegram is nudged there while the PC still counts the user as here', async () => {
    h.here()
    h.store.ensureThreadLink('thread-1', {})
    h.store.updateThreadLink('thread-1', { last_in_at: T0 })
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', latestUserMessageAt: iso(T0), pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    const card = h.queued().find(r => r.kind === 'card')
    assert.ok(card, 'the approval goes out at once')
    deliver(h, card)
    await h.clock.advance(21 * MIN)
    h.here()
    h.notifier.tick()
    assert.equal(h.queued().filter(r => r.kind === 'nudge').length, 1)
  })

  it('an 11th result in an hour is held back and replaced by newer ones', async () => {
    h.away()
    await startWith(sampleThread())
    h.store.ensureThreadLink('thread-1', {})
    h.store.updateThreadLink('thread-1', { follow: true })
    for (let i = 1; i <= 12; i++) {
      h.store.updateThreadLink('thread-1', { last_in_at: h.clock.now() }) // a conversation: sent at once
      await startRun({ runId: `run-${i}` })
      await h.clock.advance(MIN)
      h.away()
      await finishRun({ runId: `run-${i}`, text: `Antwort ${i}` })
    }
    const rows = h.queued().filter(r => r.kind === 'done')
    const capped = rows.filter(r => r.dedupe_key === 'capped:thread-1')
    assert.equal(rows.length - capped.length, 10)
    assert.equal(capped.length, 1, 'one row stands in for the rest')
    assert.match(textOf(capped[0]), /Antwort 12/)
    assert.ok(capped[0].not_before > h.clock.now())
  })

  it('request cards do not use up the result budget: ten approvals answered at the PC, then the finish still goes out', async () => {
    await h.watcher.stop()
    h = harness({ settings: { mode: 'always' } })
    h.store.setOwner(OWNER)
    h.here()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    for (let i = 1; i <= 10; i++) {
      h.t3.setProjection('thread-1', approvalProjection(`req-${i}`))
      h.t3.emit(updated(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: `req-${i}`, kind: 'command', createdAt: iso(h.clock.now()) }, updatedAt: iso(h.clock.now()) })))
      await h.watcher.idle()
      await h.clock.advance(5000)
      h.here()
      h.t3.setProjection('thread-1', { runtimeRequests: [{ id: `req-${i}`, status: 'resolved', decision: 'accept' }] })
      h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-1', updatedAt: iso(h.clock.now()) })))
      await h.watcher.idle()
    }
    assert.equal(h.outbox().filter(r => r.kind === 'card' && r.state === 'cancelled').length, 10, 'all answered at the PC in time')
    await finishRun()
    const [done] = h.queued().filter(r => r.kind === 'done')
    assert.equal(done.dedupe_key, 'done:thread-1:run-1', 'not capped')
  })

  it('mode "always" allows more results per hour before holding them back', async () => {
    await h.watcher.stop()
    h = harness({ settings: { mode: 'always' } })
    h.store.setOwner(OWNER)
    h.away()
    await startWith(sampleThread())
    for (let i = 1; i <= 12; i++) {
      await startRun({ runId: `run-${i}` })
      await h.clock.advance(MIN)
      h.away()
      await finishRun({ runId: `run-${i}`, text: `Antwort ${i}` })
    }
    const rows = h.queued().filter(r => r.kind === 'done')
    assert.equal(rows.length, 12)
    assert.ok(rows.every(r => r.dedupe_key.startsWith('done:')), 'none capped')
  })

  it('a lone finish while away goes straight into the outbox, not into a batch in memory', async () => {
    h.away()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(4 * MIN)
    h.away()
    await finishRun()
    assert.equal(h.queued().filter(r => r.kind === 'done').length, 1, 'queued without waiting for the batch window')
    assert.equal(h.notifier.pending(), false)
  })

  it('a batch waiting in memory goes into the outbox when the PC goes to sleep or Void Code quits', async () => {
    h.away()
    const t2 = sampleThread({ id: 'thread-2', title: 'Suche reparieren' })
    h.t3.emit(snapshot([sampleThread(), t2]))
    await h.watcher.idle()
    await startRun({ thread: 'thread-1', runId: 'run-a', startedAt: T0 })
    await startRun({ thread: 'thread-2', runId: 'run-b', startedAt: T0 })
    await h.clock.advance(5 * MIN)
    h.away()
    await finishRun({ thread: 'thread-1', runId: 'run-a' })
    assert.equal(h.notifier.pending(), true, 'batched while thread-2 still runs')
    assert.equal(h.queued().filter(r => r.kind === 'done').length, 0)
    h.notifier.reportPresence({ event: 'suspend' })
    assert.equal(h.notifier.pending(), false)
    const [done] = h.queued().filter(r => r.kind === 'done')
    assert.ok(done, 'in the outbox before the PC sleeps')
    assert.ok(isLoud(done))
  })

  it('mode "always": a finish waiting out the grace goes out at once when the user leaves or quits', async () => {
    await h.watcher.stop()
    h = harness({ settings: { mode: 'always' } })
    h.store.setOwner(OWNER)
    h.here()
    await startWith(sampleThread())
    await startRun({ startedAt: T0 })
    await h.clock.advance(MIN)
    h.here()
    await finishRun()
    const [row] = h.queued().filter(r => r.kind === 'done')
    assert.ok(row.not_before > h.clock.now())
    h.notifier.reportPresence({ event: 'quit' })
    const rows = h.outbox().filter(r => r.kind === 'done')
    assert.equal(rows.length, 1, 'replaced in place, not sent twice')
    assert.equal(rows[0].not_before, null)
    assert.equal(rows[0].state, 'queued')
  })

  it('switching to "always" sends a question held under "away" (with the grace), without waiting for the user to leave', async () => {
    await h.watcher.stop()
    let mode = 'away'
    h = harness({ settings: () => ({ mode }) })
    h.store.setOwner(OWNER)
    h.here()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'q-1', kind: 'user_input', createdAt: iso(T0) } }), questionProjection())
    assert.equal(h.store.requestByT3('runtime', 'thread-1', 'q-1').state, 'created', 'held at the PC')
    mode = 'always'
    h.notifier.settingsChanged()
    const [card] = h.queued().filter(r => r.kind === 'card')
    assert.ok(card, 'queued now')
    assert.equal(card.not_before, h.clock.now() + DEFAULT_NOTIFIER_TIMING.graceMs)
  })

  it('a queued card whose request changes after the user came back is held again and sent on leaving, not lost', async () => {
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    const opened = h.events.find(e => e.type === 'request.opened')
    assert.ok(opened)
    const id = h.store.requestByT3('runtime', 'thread-1', 'req-1').id
    assert.equal(h.store.getRequest(id).state, 'queued')
    h.here()
    h.notifier.handleEvent({ type: 'request.changed', threadId: 'thread-1', detail: { ...opened.detail, prompt: 'npm run db:migrate -- --env=prod' }, at: h.clock.now() })
    assert.equal(h.store.getRequest(id).state, 'created', 'back to held, not stuck in queued')
    assert.equal(h.queued().filter(r => r.kind === 'card').length, 0)
    h.away()
    assert.equal(h.queued().filter(r => r.kind === 'card').length, 1, 'sent when the user leaves')
  })

  it('a done card that asks back opens a soft question linked to the card', async () => {
    h.away()
    await startWith(sampleThread())
    h.store.ensureThreadLink('thread-1', {})
    h.store.updateThreadLink('thread-1', { last_in_at: T0 })
    await startRun()
    await finishRun({ text: 'Ich habe zwei Varianten gebaut.\n\nWelches Format soll ich nehmen: A oder B?' })
    const [done] = h.queued().filter(r => r.kind === 'done')
    assert.match(textOf(done), /fragt nach/)
    const soft = h.store.getRequest(done.payload_json.record.request_id)
    assert.equal(soft.source, 'soft')
    assert.equal(soft.state, 'open')
    // The user answers at the PC: the soft question ends.
    h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-2', latestUserMessageAt: iso(h.clock.now() + 1) })))
    await h.watcher.idle()
    assert.equal(h.store.getRequest(soft.id).state, 'done')
  })

  it('errors and limits of involved threads ring; a stop by the user does not', async () => {
    h.away()
    await startWith(sampleThread())
    h.store.ensureThreadLink('thread-1', {})
    h.store.updateThreadLink('thread-1', { follow: true })
    await startRun({ runId: 'r1' })
    h.t3.emit(updated(sampleThread({ status: 'failed', latestRunId: 'r1', lastError: 'Connection reset; token=abcd1234secret', lastErrorClass: 'transport_error', latestRunCompletedAt: iso(h.clock.now()) })))
    await h.watcher.idle()
    await startRun({ runId: 'r2' })
    h.t3.emit(updated(sampleThread({ status: 'failed', latestRunId: 'r2', lastErrorClass: 'usage_limit', usageLimitResetAt: iso(h.clock.now() + 3600_000), limitRecovery: { runId: 'r2', resetAt: iso(h.clock.now() + 3600_000), autoResume: true }, latestRunCompletedAt: iso(h.clock.now()) })))
    await h.watcher.idle()
    await startRun({ runId: 'r3' })
    h.t3.emit(updated(sampleThread({ status: 'interrupted', latestRunId: 'r3', latestRunStopRequested: true, latestRunCompletedAt: iso(h.clock.now()) })))
    await h.watcher.idle()
    const rows = h.queued().filter(r => r.kind === 'done')
    assert.equal(rows.length, 2)
    assert.match(textOf(rows[0]), /^⚠ <b>Fix the login pa…<\/b> · abgebrochen\nVerbindung abgebrochen\.\n/)
    assert.ok(!textOf(rows[0]).includes('abcd1234secret'), 'error text is redacted too')
    assert.match(textOf(rows[1]), /^⏸ <b>[^<]+<\/b> · Limit\nWieder frei ca\. /)
    assert.ok(rows.every(isLoud))
  })

  // T3 goes on by itself after a limit; refused, it tries again after 2, 5 and 15 minutes, each time as a new run.
  describe('a usage limit and the tries to go on after it', () => {
    const HOUR = 3600_000
    const limitRun = (id, of, at, ran = 3000) => ({ id, status: 'failed', requestedAt: iso(at - ran), startedAt: iso(at - ran), completedAt: iso(at), ...(of ? { usageLimitContinuationOfRunId: of } : {}) })
    const runs = []
    const limits = () => h.queued().filter(r => r.kind === 'done').map(textOf)
    /** A run that ends at the limit `ran` ms after its start; `resetAt` is what the provider says, `retryAt` T3's own plan. */
    async function limited(runId, { of = null, resetAt = null, retryAt = null, ran = 3000 } = {}) {
      await startRun({ runId })
      h.clock.advance(ran)
      const at = h.clock.now()
      runs.push(limitRun(runId, of, at, ran))
      h.t3.setProjection('thread-1', { runs: [...runs] })
      h.t3.emit(updated(sampleThread({
        status: 'failed', latestRunId: runId, lastErrorClass: 'usage_limit', usageLimitResetAt: resetAt && iso(resetAt), latestRunCompletedAt: iso(at),
        limitRecovery: retryAt ? { runId, resetAt: iso(retryAt), autoResume: true } : null,
      })))
      await h.watcher.idle()
    }
    beforeEach(async () => {
      runs.length = 0
      h.away()
      await startWith(sampleThread())
      h.store.ensureThreadLink('thread-1', {})
      h.store.updateThreadLink('thread-1', { follow: true })
    })

    it('brings one card, however often T3 is refused', async () => {
      const reset = h.clock.now() + HOUR
      await limited('r1', { resetAt: reset, retryAt: reset })
      assert.equal(limits().length, 1)
      h.clock.set(reset + 1000)
      await limited('r2', { of: 'r1', resetAt: reset, retryAt: h.clock.now() + 2 * 60_000 })
      h.clock.advance(2 * 60_000)
      await limited('r3', { of: 'r2', resetAt: reset, retryAt: h.clock.now() + 5 * 60_000 })
      h.clock.advance(5 * 60_000)
      await limited('r4', { of: 'r3', resetAt: reset })
      assert.equal(limits().length, 1, limits().join('\n---\n'))
      const skipped = h.store.listEvents({ threadId: 'thread-1' }).filter(e => e.action === 'done_skipped')
      assert.deepEqual(skipped.map(e => [e.detail.run, e.detail.reason]), [['r4', 'same_limit'], ['r3', 'same_limit'], ['r2', 'same_limit']])
    })

    it('brings a card for the next limit: a later reset, or a try that got to work', async () => {
      const reset = h.clock.now() + HOUR
      await limited('r1', { resetAt: reset, retryAt: reset })
      h.clock.set(reset + 1000)
      await limited('r2', { of: 'r1', resetAt: reset + 5 * HOUR })
      assert.equal(limits().length, 2)
      await limited('r3', { of: 'r2', ran: 20 * 60_000 })
      assert.equal(limits().length, 3)
      await limited('r4')
      assert.equal(limits().length, 4, 'a run of its own, sent by the user')
    })

    it('tells of the limit once the user is away, when the first card was not sent', async () => {
      await h.watcher.stop()
      h.store.close()
      h = harness({ settings: { mode: 'away' } })
      h.store.setOwner(OWNER)
      h.here()
      await startWith(sampleThread())
      h.store.ensureThreadLink('thread-1', {})
      h.store.updateThreadLink('thread-1', { follow: true })
      const reset = h.clock.now() + HOUR
      await limited('r1', { resetAt: reset, retryAt: reset })
      assert.equal(limits().length, 0)
      h.away()
      h.clock.set(reset + 1000)
      h.away()
      const retry = h.clock.now() + 3000 + 2 * 60_000
      await limited('r2', { of: 'r1', resetAt: reset, retryAt: retry })
      assert.equal(limits().length, 1)
      assert.ok(limits()[0].includes(new Date(retry).toISOString().slice(11, 16)), `names the next try, not the past reset: ${limits()[0]}`)
    })

    // The same chain with the errors T3 keeps of each run: they say whether a try was refused.
    const errors = []
    async function refused(runId, of, { resetAt = null, retryAt = null, completed = null } = {}) {
      await startRun({ runId })
      h.clock.advance(3000)
      const at = completed ?? h.clock.now()
      runs.push({ ...limitRun(runId, of, at), rootNodeId: `node-${runId}` })
      errors.push({ type: 'error', status: 'failed', runId, nodeId: `node-${runId}`, updatedAt: iso(at), failure: { class: 'usage_limit', resetAt: resetAt && iso(resetAt) } })
      h.t3.setProjection('thread-1', { runs: [...runs], turnItems: [...errors] })
      const shell = sampleThread({
        status: 'failed', latestRunId: runId, lastErrorClass: 'usage_limit', usageLimitResetAt: resetAt && iso(resetAt), latestRunCompletedAt: iso(at),
        limitRecovery: retryAt ? { runId, resetAt: iso(retryAt), autoResume: true } : null,
      })
      h.t3.emit(updated(shell))
      await h.watcher.idle()
      return shell
    }
    /** The first limit and the tries T3 makes until just before its last one. */
    async function untilTheLastTry() {
      errors.length = 0
      const reset = h.clock.now() + HOUR
      await refused('r1', null, { resetAt: reset, retryAt: reset })
      h.clock.set(reset + 1000)
      await refused('r2', 'r1', { resetAt: reset, retryAt: h.clock.now() + 2 * 60_000 })
      h.clock.advance(2 * 60_000)
      await refused('r3', 'r2', { retryAt: h.clock.now() + 5 * 60_000 })
      h.clock.advance(5 * 60_000)
      await refused('r4', 'r3', { retryAt: h.clock.now() + 15 * 60_000 })
      h.clock.advance(15 * 60_000)
    }
    const edits = () => h.queued().filter(r => r.kind === 'edit')
    const gaveUp = () => limits().filter(text => text.includes('Macht nicht mehr von selbst weiter. Schreib etwas, dann geht es weiter.'))

    it('says once that T3 stopped trying, and takes the promise off the sent card', async () => {
      errors.length = 0
      const reset = h.clock.now() + HOUR
      await refused('r1', null, { resetAt: reset, retryAt: reset })
      const [card] = h.queued().filter(r => r.kind === 'done')
      assert.match(textOf(card), /Läuft danach von selbst weiter\./)
      const mid = deliver(h, card)
      h.clock.set(reset + 1000)
      await refused('r2', 'r1', { resetAt: reset, retryAt: h.clock.now() + 2 * 60_000 })
      await refused('r3', 'r2', { retryAt: h.clock.now() + 5 * 60_000 })
      await refused('r4', 'r3', { retryAt: h.clock.now() + 15 * 60_000 })
      assert.deepEqual([limits(), edits()], [[], []], 'another try is still coming')
      // The last try alone would not count (short, not followed): the card sent for this limit makes it count.
      h.store.updateThreadLink('thread-1', { follow: false })
      const last = await refused('r5', 'r4')
      assert.equal(gaveUp().length, 1, limits().join('\n---\n'))
      assert.equal(limits().length, 1)
      const [notice] = h.queued().filter(r => r.kind === 'done')
      assert.ok(isLoud(notice))
      assert.deepEqual(buttons(notice), [])
      assert.doesNotMatch(textOf(notice), /Wieder frei|Läuft danach/)
      const [edit] = edits()
      assert.equal(edit.payload_json.params.message_id, mid)
      assert.match(edit.payload_json.params.text, /Limit\nWieder frei ca\. /)
      assert.doesNotMatch(edit.payload_json.params.text, /von selbst/)
      // After a restart of the service the same end is read again: nothing new.
      h.t3.emit(snapshot([last]))
      h.t3.emit(updated(last))
      await h.watcher.idle()
      h.notifier.handleEvent({ type: 'run.finished', threadId: 'thread-1', runId: 'r5', outcome: 'limit', completedAt: h.clock.now(), limit: { gaveUp: ['r4', 'r3', 'r2', 'r1'] } })
      assert.equal(limits().length, 1)
      assert.equal(edits().length, 1)
    })

    it('changes a card that still waits, and drops the notice once the user goes on', async () => {
      await untilTheLastTry()
      await refused('r5', 'r4')
      const [first, notice] = h.queued().filter(r => r.kind === 'done')
      assert.doesNotMatch(textOf(first), /von selbst/)
      assert.match(textOf(notice), /Macht nicht mehr/)
      await startRun({ runId: 'r6' })
      assert.equal(gaveUp().length, 0)
      assert.equal(limits().length, 1)
    })

    it('says nothing of giving up when the user already wrote, or the thread is archived', async () => {
      for (const moved of [{ latestUserAuthoredMessageAt: iso(T0 + 100 * HOUR) }, { archivedAt: iso(T0) }]) {
        await untilTheLastTry()
        runs.push({ ...limitRun('r5', 'r4', h.clock.now()) })
        const info = { id: 'thread-1', runId: 'r5', live: false, archived: Boolean(moved.archivedAt), latestUserMessageAt: moved.latestUserAuthoredMessageAt ? Date.parse(moved.latestUserAuthoredMessageAt) : null }
        const thread = h.watcher.thread
        h.watcher.thread = () => info
        h.notifier.handleEvent({ type: 'run.finished', threadId: 'thread-1', runId: 'r5', outcome: 'limit', completedAt: h.clock.now(), limit: { gaveUp: ['r4', 'r3', 'r2', 'r1'] } })
        h.watcher.thread = thread
        assert.equal(gaveUp().length, 0)
        runs.length = 0
      }
    })

    it('drops the waiting notice when the thread is deleted', async () => {
      await untilTheLastTry()
      await refused('r5', 'r4')
      assert.equal(gaveUp().length, 1)
      h.t3.emit({ kind: 'thread.removed', sequence: 3, location: 'active', threadId: 'thread-1' })
      await h.clock.advance(3000)
      assert.equal(h.watcher.thread('thread-1'), null)
      assert.equal(gaveUp().length, 0)
    })

    it('tells of a last try that ended while the service was off, and not again after the next start', async () => {
      await h.watcher.stop()
      const memory = createMemory()
      h.store.close()
      h = harness({ memory })
      h.store.setOwner(OWNER)
      h.away()
      await startWith(sampleThread())
      h.store.ensureThreadLink('thread-1', {})
      h.store.updateThreadLink('thread-1', { follow: true })
      await untilTheLastTry()
      await h.watcher.stop()
      const at = h.clock.now()
      runs.push({ ...limitRun('r5', 'r4', at), rootNodeId: 'node-r5' })
      errors.push({ type: 'error', status: 'failed', runId: 'r5', nodeId: 'node-r5', updatedAt: iso(at), failure: { class: 'usage_limit', resetAt: null } })
      const last = sampleThread({ status: 'failed', latestRunId: 'r5', lastErrorClass: 'usage_limit', latestRunCompletedAt: iso(at) })
      const { store, clock } = h
      for (const start of ['first', 'second']) {
        await clock.advance(60_000)
        const t3 = fakeT3()
        t3.setProjection('thread-1', { runs: [...runs], turnItems: [...errors] })
        const requests = createRequests({ store, clock })
        const watcher = createWatcher({ t3, clock, memory, seed: id => requests.openKeys(id), timing: { detailsDelayMs: 0 } })
        const notifier = createNotifier({ store, requests, watcher, clock, settings: { timeZone: 'UTC' } })
        watcher.on(e => notifier.handleEvent(e))
        watcher.start()
        notifier.reportPresence({ idleSec: 600, state: 'idle', locked: false, suspended: false })
        t3.emit(snapshot([last]))
        await watcher.idle()
        await watcher.stop()
        notifier.stop()
        for (const row of h.queued()) deliver(h, row)
        assert.equal(h.outbox().filter(r => r.payload_json.gaveUp).length, 1, `${start} start`)
      }
    })

    it('does not call it given up when one of the tries named a later reset', async () => {
      await untilTheLastTry()
      errors.find(e => e.runId === 'r3').failure.resetAt = iso(h.clock.now() + HOUR)
      await refused('r5', 'r4')
      assert.equal(gaveUp().length, 0)
    })

    it('says no time that has passed', async () => {
      await limited('r1', { resetAt: h.clock.now() - HOUR })
      assert.equal(limits().length, 1)
      assert.doesNotMatch(limits()[0], /Wieder frei/)
    })
  })

  it('without an owner nothing is queued, but requests are still tracked', async () => {
    h.store.clearOwner()
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    assert.equal(h.outbox().length, 0)
    assert.equal(h.store.requestByT3('runtime', 'thread-1', 'req-1').state, 'created')
  })

  it('a deleted thread releases its handle and closes its sent cards', async () => {
    h.away()
    await startWith(sampleThread({ status: 'waiting', latestRunId: 'run-1', pendingRuntimeRequest: { id: 'req-1', kind: 'command', createdAt: iso(T0) } }), approvalProjection())
    const [card] = h.queued()
    deliver(h, card)
    h.t3.emit(snapshot([]))
    await h.watcher.idle()
    await settle()
    assert.ok(h.store.getThreadLink('thread-1').handle_reserved_until > h.clock.now())
    assert.equal(h.store.getRequest(card.request_id).state, 'cancelled')
    const edit = h.queued().find(r => r.kind === 'edit')
    assert.ok(edit)
  })
})
