// Watcher run bookkeeping (Telegram extension): runs replaced by a queued follow-up while still working, replaced
// runs whose state cannot be read, background wakes a user steers into, user-authored vs. agent-written messages,
// and which answer a done card shows. No network: a small in-memory T3 client stands in for t3client.mjs, the
// store runs in memory, and a fake clock drives every timer.
import './lib/isolate.mjs'
import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createWatcher, createKvMemory, lastAssistantText, threadInfo } from '../features/telegram/lib/watcher.mjs'
import { sampleThread, sampleProject } from './fixtures/telegram/fake-t3.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0)
const iso = ms => new Date(ms).toISOString()

// ---- fakes (the same small ones telegram-notifier.test.mjs uses) ----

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
  }
}

/** Speaks the t3client surface the watcher uses: onShell, onState, getThreadProjection. */
function fakeT3() {
  const shellListeners = new Set()
  const projections = new Map()
  const calls = []
  let failures = 0
  return {
    calls,
    onShell(cb) {
      shellListeners.add(cb)
      return () => shellListeners.delete(cb)
    },
    async getThreadProjection(threadId, fields) {
      calls.push({ threadId, fields: [...fields] })
      if (failures > 0) {
        failures--
        throw Object.assign(new Error('T3 is offline'), { code: 'offline' })
      }
      const p = projections.get(threadId) ?? {}
      return { thread: {}, runs: p.runs ?? [], runtimeRequests: p.runtimeRequests ?? [], turnItems: p.turnItems ?? [], plans: p.plans ?? [], messages: p.messages ?? [] }
    },
    emit(item) {
      for (const cb of [...shellListeners]) cb(item)
    },
    setProjection(threadId, p) {
      projections.set(threadId, p)
    },
    failNext(n) {
      failures = n
    },
  }
}

const snapshot = threads => ({ kind: 'snapshot', snapshot: { schemaVersion: 1, snapshotSequence: 1, threads, archivedThreads: [], projects: [sampleProject()] } })
const updated = thread => ({ kind: 'thread.updated', sequence: 2, location: 'active', thread })

function harness({ timing = {}, clock = fakeClock(), store = openStore(':memory:', { clock }), isMuted } = {}) {
  const t3 = fakeT3()
  const memory = createKvMemory(store)
  const watcher = createWatcher({ t3, clock, memory, isMuted, timing: { detailsDelayMs: 0, ...timing } })
  const events = []
  watcher.on(e => events.push(e))
  watcher.start()
  const finished = () => events.filter(e => e.type === 'run.finished')
  const kv = () => store.kvGet('watch.runs')?.['thread-1'] ?? null
  return { clock, store, t3, watcher, events, finished, kv }
}

// Run A works; the user sends a follow-up, T3 queues it as run B: the shell row now names B (queued) while A runs.
const runningA = (extra = {}) => sampleThread({ status: 'running', latestRunId: 'run-a', activeRunId: 'run-a', activityRunStartedAt: iso(T0), ...extra })
const queuedB = (extra = {}) => sampleThread({ status: 'queued', latestRunId: 'run-b', activeRunId: 'run-a', latestRunRequestedAt: iso(T0 + MIN), ...extra })
const runningB = (extra = {}) => sampleThread({ status: 'running', latestRunId: 'run-b', activeRunId: 'run-b', activityRunStartedAt: iso(T0 + 4 * MIN), ...extra })
const runsWhileQueued = { runs: [{ id: 'run-a', status: 'running', requestedAt: iso(T0) }, { id: 'run-b', status: 'queued', requestedAt: iso(T0 + MIN) }] }
const runsAfterA = {
  runs: [{ id: 'run-a', status: 'completed', requestedAt: iso(T0), completedAt: iso(T0 + 4 * MIN) }, { id: 'run-b', status: 'running', requestedAt: iso(T0 + MIN) }],
  messages: [
    { role: 'assistant', runId: 'run-a', text: 'Antwort auf A', createdAt: iso(T0 + 4 * MIN - 1000) },
    { role: 'user', runId: 'run-b', text: 'und noch das', createdAt: iso(T0 + MIN) },
  ],
}

async function startA(h) {
  h.t3.emit(snapshot([sampleThread()]))
  await h.watcher.idle()
  h.t3.emit(updated(runningA()))
  await h.watcher.idle()
  h.t3.setProjection('thread-1', runsWhileQueued)
  h.clock.set(T0 + MIN)
  h.t3.emit(updated(queuedB()))
  await h.watcher.idle()
}

describe('watcher: a run replaced by a queued follow-up', { timeout: 15_000 }, () => {
  let h
  beforeEach(() => {
    h = harness()
  })
  afterEach(async () => {
    await h.watcher.stop()
    h.store.close()
  })

  it('keeps the replaced run pending (in the run memory too) and reports it with its own answer when it ends', async () => {
    await startA(h)
    assert.deepEqual(h.finished(), [], 'run A still works in T3: no finish yet')
    assert.equal(h.watcher.stats().pendingRuns, 1)
    assert.equal(h.kv().pending['run-a'].startedAt, T0, 'the pending run is in the store')
    assert.equal(h.kv().runId, 'run-b', 'B is tracked as the thread run')

    h.t3.setProjection('thread-1', runsAfterA)
    h.clock.set(T0 + 4 * MIN + 2000)
    h.t3.emit(updated(runningB()))
    await h.watcher.idle()
    const fin = h.finished()
    assert.equal(fin.length, 1)
    assert.equal(fin[0].runId, 'run-a')
    assert.equal(fin[0].outcome, 'completed')
    assert.equal(fin[0].text, 'Antwort auf A')
    assert.equal(fin[0].durationMs, 4 * MIN)
    assert.equal(fin[0].late, false)
    assert.equal(h.watcher.stats().pendingRuns, 0)
    assert.equal(h.kv().pending, undefined, 'nothing pending in the store any more')

    // B's own tracking still works, with B's own answer.
    h.t3.setProjection('thread-1', {
      runs: [runsAfterA.runs[0], { id: 'run-b', status: 'completed', completedAt: iso(T0 + 6 * MIN) }],
      messages: [...runsAfterA.messages, { role: 'assistant', runId: 'run-b', text: 'Antwort auf B', createdAt: iso(T0 + 6 * MIN) }],
    })
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-b', activeRunId: null, latestRunCompletedAt: iso(T0 + 6 * MIN) })))
    await h.watcher.idle()
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-b', activeRunId: null, latestRunCompletedAt: iso(T0 + 6 * MIN), title: 'renamed' })))
    await h.watcher.idle()
    assert.deepEqual(h.finished().map(e => [e.runId, e.text]), [['run-a', 'Antwort auf A'], ['run-b', 'Antwort auf B']])
    const order = h.events.filter(e => e.type.startsWith('run.')).map(e => `${e.type}:${e.runId}`)
    assert.deepEqual(order, ['run.started:run-a', 'run.started:run-b', 'run.finished:run-a', 'run.finished:run-b'])
  })

  it('reads a pending run again on a row that does not move the run state at most every few seconds, and never misses its end', async () => {
    await startA(h)
    const reads = h.t3.calls.length
    // A row that only touches updatedAt, right after the last read: skipped, but a read is scheduled.
    h.t3.setProjection('thread-1', runsAfterA)
    h.t3.emit(updated(queuedB({ updatedAt: iso(T0 + MIN + 1000) })))
    await h.watcher.idle()
    assert.equal(h.t3.calls.length, reads, 'no read for a row within the recheck interval')
    assert.deepEqual(h.finished(), [])
    await h.clock.advance(5_000)
    await h.watcher.idle()
    assert.equal(h.t3.calls.length, reads + 1)
    assert.ok(h.t3.calls.at(-1).fields.includes('runs') && h.t3.calls.at(-1).fields.includes('messages'))
    assert.deepEqual(h.finished().map(e => [e.runId, e.text]), [['run-a', 'Antwort auf A']])
  })

  it('a replaced run that becomes the thread run again is tracked, not started or finished twice', async () => {
    await startA(h)
    // B was taken back; the shell shows A again.
    h.t3.setProjection('thread-1', { runs: [{ id: 'run-a', status: 'running' }, { id: 'run-b', status: 'cancelled', completedAt: iso(T0 + 2 * MIN) }] })
    h.t3.emit(updated(runningA({ updatedAt: iso(T0 + 2 * MIN) })))
    await h.watcher.idle()
    assert.equal(h.events.filter(e => e.type === 'run.started' && e.runId === 'run-a').length, 1, 'no second start for A')
    assert.equal(h.watcher.stats().pendingRuns, 0)
    h.t3.setProjection('thread-1', runsAfterA)
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-a', activeRunId: null, latestRunCompletedAt: iso(T0 + 4 * MIN) })))
    await h.watcher.idle()
    assert.deepEqual(h.finished().filter(e => e.runId === 'run-a').map(e => e.text), ['Antwort auf A'])
  })

  it('a run already reported from pending is not reported again when the shell names it once more', async () => {
    await startA(h)
    h.t3.setProjection('thread-1', runsAfterA)
    h.t3.emit(updated(runningB()))
    await h.watcher.idle()
    assert.equal(h.finished().length, 1)
    // An odd row that names A (terminal) again.
    h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-a', activeRunId: null, latestRunCompletedAt: iso(T0 + 4 * MIN) })))
    await h.watcher.idle()
    assert.equal(h.finished().filter(e => e.runId === 'run-a').length, 1)
  })

  it('gives up on a pending run that still works after the bound, and does not report it later', async () => {
    await startA(h)
    h.clock.set(T0 + 25 * 60 * MIN)
    h.t3.emit(updated(queuedB({ status: 'starting' })))
    await h.watcher.idle()
    assert.equal(h.watcher.stats().pendingRuns, 0)
    assert.equal(h.kv().pending, undefined)
    h.t3.setProjection('thread-1', runsAfterA)
    h.t3.emit(updated(runningB()))
    await h.watcher.idle()
    assert.deepEqual(h.finished(), [])
  })

  it('an end first seen long after it happened is old news, not a done card', async () => {
    await startA(h)
    h.clock.set(T0 + 25 * 60 * MIN)
    h.t3.setProjection('thread-1', runsAfterA)
    h.t3.emit(updated(runningB()))
    await h.watcher.idle()
    assert.deepEqual(h.finished(), [])
    assert.equal(h.watcher.stats().pendingRuns, 0)
    assert.equal(h.kv().pending, undefined)
  })
})

describe('watcher: a run resumed after a usage limit', { timeout: 15_000 }, () => {
  let h
  beforeEach(() => {
    h = harness()
  })
  afterEach(async () => {
    await h.watcher.stop()
    h.store.close()
  })

  it('reports its second end also when the shell has moved on to the next run by then', async () => {
    h.t3.emit(snapshot([sampleThread()]))
    await h.watcher.idle()
    h.t3.emit(updated(runningA()))
    await h.watcher.idle()
    h.clock.set(T0 + MIN)
    h.t3.setProjection('thread-1', { runs: [{ id: 'run-a', status: 'failed', requestedAt: iso(T0) }] })
    h.t3.emit(updated(sampleThread({ status: 'failed', latestRunId: 'run-a', activeRunId: null, lastErrorClass: 'usage_limit', latestRunCompletedAt: iso(T0 + MIN) })))
    await h.watcher.idle()
    assert.equal(h.finished().length, 1, 'the limit is reported')
    h.clock.set(T0 + 2 * MIN)
    h.t3.emit(updated(runningA({ updatedAt: iso(T0 + 2 * MIN) })))
    await h.watcher.idle()
    // A completes and B starts; T3's rows arrive as one: the shell already names B.
    h.clock.set(T0 + 5 * MIN)
    h.t3.setProjection('thread-1', {
      runs: [{ id: 'run-a', status: 'completed', requestedAt: iso(T0), completedAt: iso(T0 + 5 * MIN - 1000) }, { id: 'run-b', status: 'running', requestedAt: iso(T0 + 4 * MIN) }],
      messages: [{ role: 'assistant', runId: 'run-a', text: 'A fertig nach dem Limit', createdAt: iso(T0 + 5 * MIN - 1000) }],
    })
    h.t3.emit(updated(runningB({ activityRunStartedAt: iso(T0 + 5 * MIN) })))
    await h.watcher.idle()
    const fin = h.finished()
    assert.equal(fin.length, 2, 'the end after the resume is reported too')
    assert.equal(fin[1].runId, 'run-a')
    assert.equal(fin[1].outcome, 'completed')
    assert.equal(fin[1].text, 'A fertig nach dem Limit')
  })
})

describe('watcher: pending runs across a restart', { timeout: 15_000 }, () => {
  it('a run pending when the service stopped is reported once after the restart, as a late finish', async () => {
    const clock = fakeClock()
    const store = openStore(':memory:', { clock })
    try {
      const h1 = harness({ clock, store })
      await startA(h1)
      await h1.watcher.stop()
      assert.ok(store.kvGet('watch.runs')['thread-1'].pending['run-a'])

      clock.set(T0 + 10 * MIN)
      const again = async () => {
        const h = harness({ clock, store })
        h.t3.setProjection('thread-1', runsAfterA)
        h.t3.emit(snapshot([runningB()]))
        await h.watcher.idle()
        await h.watcher.stop()
        return h
      }
      const h2 = await again()
      const fin = h2.finished()
      assert.deepEqual(fin.map(e => [e.runId, e.text, e.late]), [['run-a', 'Antwort auf A', true]])
      assert.equal(store.kvGet('watch.runs')['thread-1'].pending, undefined)
      assert.equal(store.kvGet('watch.runs')['thread-1'].runId, 'run-b')
      const h3 = await again()
      assert.deepEqual(h3.finished(), [], 'reported once only')
    } finally {
      store.close()
    }
  })
})

describe('watcher: a replaced run that cannot be read', { timeout: 15_000 }, () => {
  it('is kept pending and read again later instead of being reported as "unknown"', async () => {
    const h = harness({ timing: { retryMs: 100, maxFetchAttempts: 2, staleRetryMs: 10 * MIN } })
    try {
      h.t3.emit(snapshot([sampleThread()]))
      await h.watcher.idle()
      h.t3.emit(updated(runningA()))
      await h.watcher.idle()
      h.t3.setProjection('thread-1', runsAfterA)
      h.t3.failNext(2)
      h.t3.emit(updated(runningB()))
      await h.clock.advance(500)
      await h.watcher.idle()
      assert.deepEqual(h.finished(), [], 'no "unknown" finish')
      assert.equal(h.watcher.stats().pendingRuns, 1)
      assert.equal(h.kv().pending['run-a'].startedAt, T0)
      // No further row arrives: the pending read is retried on its own.
      await h.clock.advance(10 * MIN)
      await h.watcher.idle()
      const fin = h.finished()
      assert.deepEqual(fin.map(e => [e.runId, e.outcome, e.text, e.durationMs]), [['run-a', 'completed', 'Antwort auf A', 4 * MIN]])
      assert.equal(h.watcher.stats().pendingRuns, 0)
    } finally {
      await h.watcher.stop()
      h.store.close()
    }
  })

  it('is given up, not reported as "unknown", when it stays unreadable past the bound', async () => {
    const h = harness({ timing: { retryMs: 100, maxFetchAttempts: 2, staleRetryMs: 10 * MIN, pendingRunMaxMs: 30 * MIN } })
    try {
      h.t3.emit(snapshot([sampleThread()]))
      await h.watcher.idle()
      h.t3.emit(updated(runningA()))
      await h.watcher.idle()
      h.t3.failNext(1000)
      h.t3.emit(updated(runningB()))
      await h.clock.advance(45 * MIN)
      await h.watcher.idle()
      assert.deepEqual(h.finished(), [])
      assert.equal(h.watcher.stats().pendingRuns, 0)
    } finally {
      await h.watcher.stop()
      h.store.close()
    }
  })
})

describe('watcher: background wakes', { timeout: 15_000 }, () => {
  it('a wake run the user steers a message into is reported when it ends (the flag follows the newest row)', async () => {
    const h = harness()
    try {
      h.t3.emit(snapshot([sampleThread()]))
      await h.watcher.idle()
      h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-w', latestRunBackgroundWake: true, activityRunStartedAt: iso(T0) })))
      await h.watcher.idle()
      h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-w', latestRunBackgroundWake: false, activityRunStartedAt: iso(T0), latestUserAuthoredMessageAt: iso(T0 + MIN) })))
      await h.watcher.idle()
      h.t3.setProjection('thread-1', { messages: [{ role: 'assistant', runId: 'run-w', text: 'Erledigt nach dem Hinweis.', createdAt: iso(T0 + 3 * MIN) }] })
      h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-w', latestRunBackgroundWake: false, latestRunCompletedAt: iso(T0 + 3 * MIN) })))
      await h.watcher.idle()
      assert.deepEqual(h.finished().map(e => [e.runId, e.text, e.durationMs]), [['run-w', 'Erledigt nach dem Hinweis.', 3 * MIN]])
    } finally {
      await h.watcher.stop()
      h.store.close()
    }
  })

  it('a wake run that stays a wake is still not reported', async () => {
    const h = harness()
    try {
      h.t3.emit(snapshot([sampleThread()]))
      await h.watcher.idle()
      h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-w', latestRunBackgroundWake: true })))
      await h.watcher.idle()
      h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-w', latestRunBackgroundWake: true, latestRunCompletedAt: iso(T0 + MIN) })))
      await h.watcher.idle()
      assert.deepEqual(h.finished(), [])
    } finally {
      await h.watcher.stop()
      h.store.close()
    }
  })
})

describe('watcher: messages the user wrote', { timeout: 15_000 }, () => {
  it('0.1.15 sends latestUserAuthoredMessageAt (recorded frame), and threadInfo prefers it, even when null', () => {
    const [frame] = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'telegram', 'recorded', 'shell-thread-updated.json'), 'utf8'))
    assert.ok('latestUserAuthoredMessageAt' in frame.thread, 'the recorded row carries the field')
    assert.equal(threadInfo(frame.thread).latestUserMessageAt, Date.parse(frame.thread.latestUserAuthoredMessageAt))
    const agent = iso(T0 + MIN)
    const user = iso(T0)
    assert.equal(threadInfo(sampleThread({ latestUserMessageAt: agent, latestUserAuthoredMessageAt: user })).latestUserMessageAt, T0)
    assert.equal(threadInfo(sampleThread({ latestUserMessageAt: agent, latestUserAuthoredMessageAt: null })).latestUserMessageAt, null)
    assert.equal(threadInfo(sampleThread({ latestUserMessageAt: agent })).latestUserMessageAt, T0 + MIN, 'older rows without the field')
  })

  it('a message an agent or MCP tool wrote into the thread is no user message', async () => {
    const h = harness()
    try {
      h.t3.emit(snapshot([sampleThread({ latestUserMessageAt: iso(T0), latestUserAuthoredMessageAt: iso(T0) })]))
      await h.watcher.idle()
      h.t3.emit(updated(sampleThread({ latestUserMessageAt: iso(T0 + MIN), latestUserAuthoredMessageAt: iso(T0) })))
      await h.watcher.idle()
      assert.equal(h.events.filter(e => e.type === 'user.message').length, 0)
      h.t3.emit(updated(sampleThread({ latestUserMessageAt: iso(T0 + 2 * MIN), latestUserAuthoredMessageAt: iso(T0 + 2 * MIN) })))
      await h.watcher.idle()
      assert.equal(h.events.filter(e => e.type === 'user.message').length, 1, 'a message the user typed still counts')
      assert.equal(h.watcher.thread('thread-1').latestUserMessageAt, T0 + 2 * MIN)
    } finally {
      await h.watcher.stop()
      h.store.close()
    }
  })
})

describe('watcher: the answer on a done card', { timeout: 15_000 }, () => {
  it('never takes the answer of another run', () => {
    const older = { role: 'assistant', runId: 'r0', text: 'answer of the older run', createdAt: iso(T0) }
    assert.equal(lastAssistantText({ messages: [older] }, 'r1'), null)
    // The turn items (same rule) fill in when messages have nothing of this run.
    const p = { messages: [older], turnItems: [{ type: 'assistant_message', runId: 'r1', text: 'from the turn items', createdAt: iso(T0 + 1000) }, { type: 'assistant_message', runId: 'r0', text: 'old item', createdAt: iso(T0 + 2000) }] }
    assert.equal(lastAssistantText(p, 'r1'), 'from the turn items')
    // Without a run id, or when no entry carries one, the newest counts.
    assert.equal(lastAssistantText({ messages: [older] }, null), 'answer of the older run')
    assert.equal(lastAssistantText({ messages: [{ role: 'assistant', text: 'no run id', createdAt: iso(T0) }] }, 'r1'), 'no run id')
  })

  it('a finish whose run has no answer yet shows none instead of the previous one', async () => {
    const h = harness()
    try {
      h.t3.emit(snapshot([sampleThread()]))
      await h.watcher.idle()
      h.t3.emit(updated(sampleThread({ status: 'running', latestRunId: 'run-2', activityRunStartedAt: iso(T0) })))
      await h.watcher.idle()
      h.t3.setProjection('thread-1', { messages: [{ role: 'assistant', runId: 'run-1', text: 'answer of run 1', createdAt: iso(T0 - MIN) }] })
      h.t3.emit(updated(sampleThread({ status: 'completed', latestRunId: 'run-2', latestRunCompletedAt: iso(T0 + MIN) })))
      await h.watcher.idle()
      const fin = h.finished()
      assert.equal(fin.length, 1)
      assert.equal(fin[0].textKnown, true)
      assert.equal(fin[0].text, null)
    } finally {
      await h.watcher.stop()
      h.store.close()
    }
  })
})

describe('watcher: a run that Cloud Sync brought from another PC', { timeout: 15_000 }, () => {
  const ended = (runId, extra = {}) => sampleThread({ status: 'completed', latestRunId: runId, activeRunId: null, latestRunRequestedAt: iso(T0 - MIN), latestRunCompletedAt: iso(T0), ...extra })

  it('is known and not reported, and the next one that ends here is', async () => {
    const muted = new Set(['thread-1 run-laptop'])
    const h = harness({ isMuted: (threadId, runId) => muted.has(`${threadId} ${runId}`) })
    h.t3.emit(snapshot([ended('run-before')]))
    await h.watcher.idle()
    h.t3.emit(updated(ended('run-laptop')))
    // Whatever happens to the thread later shows the same run again.
    muted.clear()
    h.t3.emit(updated(ended('run-laptop', { title: 'Umbenannt' })))
    await h.watcher.idle()
    assert.deepEqual(h.finished(), [])
    assert.equal(h.kv().runId, 'run-laptop')

    h.t3.emit(updated(ended('run-here')))
    await h.watcher.idle()
    assert.deepEqual(h.finished().map(e => e.runId), ['run-here'])
    await h.watcher.stop()
    h.store.close()
  })

  it('is not reported after a restart either, when the server no longer knows where it came from', async () => {
    const clock = fakeClock()
    const store = openStore(':memory:', { clock })
    const restart = async thread => {
      const h = harness({ clock, store })
      h.t3.emit(snapshot([thread]))
      await h.watcher.idle()
      await h.watcher.stop()
      return h.finished().map(e => [e.runId, e.late])
    }
    await restart(ended('run-before'))
    assert.deepEqual(await restart(ended('run-laptop', { lastVisitedAt: iso(T0) })), [])
    // One that nobody has seen is news.
    assert.deepEqual(await restart(ended('run-here', { lastVisitedAt: iso(T0 - MIN) })), [['run-here', true]])
    store.close()
  })
})
