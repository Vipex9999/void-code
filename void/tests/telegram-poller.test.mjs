// Telegram extension: the getUpdates loop (lib/poller.mjs) and the send queue (lib/outbox.mjs), against the
// in-process fake Bot API and a real store file. Includes plan acceptance 7 (a second poller ends in a conflict
// without a 409 loop) and 8 (a crash between saving and acknowledging loses nothing and duplicates nothing).
//   node --test void/tests/telegram-poller.test.mjs
import './lib/isolate.mjs'
import { test, describe, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBotApi, TelegramError } from '../features/telegram/lib/botapi.mjs'
import { openStore, PRIORITY } from '../features/telegram/lib/store.mjs'
import { createPoller, ALLOWED_UPDATES, DEFAULT_TIMING as POLL_TIMING } from '../features/telegram/lib/poller.mjs'
import { createOutbox, DEFAULT_TIMING as OUT_TIMING, OUTBOX_KINDS } from '../features/telegram/lib/outbox.mjs'
import { layoutLong } from '../features/telegram/lib/render.mjs'
import { startFakeBotApi, FAKE_TOKEN } from './fixtures/telegram/fake-bot-api.mjs'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-poller-'))
const OWNER = 4242
const sleep = ms => new Promise(r => setTimeout(r, ms))

/** Waits until fn() is truthy (returns its value) or fails with `what`. */
async function until(fn, what, { timeoutMs = 4000, stepMs = 10 } = {}) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await sleep(stepMs)
  }
}

// Fast timings: the fake answers a long poll after at most 250 ms, so a healthy round is ~250 ms.
const POLL_FAST = {
  backoffMs: [40, 80, 160],
  watchdogMs: 1500,
  watchdogCheckMs: 50,
  conflictRetryMs: [60, 120],
  conflictProbeFirstMs: 400,
  conflictProbeEveryMs: 700,
}
const OUT_FAST = { minGapMs: 120, backoffMs: [40, 80, 160], stopGraceMs: 300 }

/** @type {Awaited<ReturnType<typeof startFakeBotApi>>} */
let fake
let n = 0
/** Everything a test starts, stopped/closed after it even when it fails. */
let cleanup = []
let logLines = []

before(async () => {
  fake = await startFakeBotApi({ longPollMaxMs: 250 })
})
after(async () => {
  await fake.close()
  fs.rmSync(TMP, { recursive: true, force: true })
})
let testNo = 0
let token = FAKE_TOKEN
beforeEach(() => {
  // Each test gets its own update ids: a long poll of the test before (cut by its stop()) can still reach the fake
  // after this reset on a slow machine, and its offset must not acknowledge this test's updates.
  fake.reset({ firstUpdateId: 1000 * ++testNo })
  // And its own token, so that such a request is refused instead of using up what this test injected.
  token = fake.token = `${FAKE_TOKEN}${testNo}`
  logLines = []
})
afterEach(async () => {
  for (const fn of cleanup.reverse()) {
    try {
      await fn()
    } catch {}
  }
  cleanup = []
})

const newFile = () => path.join(TMP, `state-${++n}.sqlite`)
function store(file = newFile()) {
  const s = openStore(file)
  cleanup.push(() => s.close())
  return s
}
const api = (extra = {}) => createBotApi({ token: fake.token, baseUrl: fake.baseUrl, log: line => logLines.push(line), ...extra })
const log = line => logLines.push(line)

/** A poller plus a consumer that behaves like intake: records each row and marks it handled. */
function poller(s, opts = {}) {
  const delivered = []
  const states = []
  const p = createPoller({
    store: s,
    api: opts.api ?? api(),
    log,
    timing: { ...POLL_FAST, ...opts.timing },
    skipBacklog: opts.skipBacklog ?? false,
    onUpdates: opts.onUpdates ?? ((rows, meta) => {
      for (const row of rows) {
        delivered.push({ id: row.update_id, replay: meta.replay })
        s.transitionInbound(row.update_id, 'new', 'routed')
      }
    }),
    onState: e => states.push(e),
  })
  cleanup.push(() => p.stop())
  return Object.assign(p, { delivered, states })
}

function outbox(s, opts = {}) {
  const events = { sent: [], failed: [], topicGone: [], state: [] }
  const o = createOutbox({
    store: s,
    api: opts.api ?? api(),
    log,
    timing: { ...OUT_FAST, ...opts.timing },
    recover: opts.recover,
    hooks: {
      onSent: (row, info) => events.sent.push({ row, info }),
      onFailed: (row, info) => events.failed.push({ row, info }),
      onTopicGone: row => events.topicGone.push(row),
      onState: st => events.state.push(st),
    },
  })
  cleanup.push(() => o.stop({ graceMs: 50 }))
  return Object.assign(o, { events })
}

const push = text => fake.pushMessage({ chatId: OWNER, text }).update_id
const ids = list => list.map(d => d.id)
// Without those of the test before: they come with its token.
const getUpdatesCalls = () => fake.callsOf('getUpdates').filter(c => c.status !== 401)
const conflicts409 = () => fake.callsOf('getUpdates').filter(c => c.status === 409).length

// ================================================================== poller

describe('poller', () => {
  test('defaults follow the plan (6.5)', () => {
    assert.deepEqual([...ALLOWED_UPDATES], ['message', 'edited_message', 'callback_query', 'my_chat_member'])
    assert.deepEqual([...POLL_TIMING.backoffMs], [1000, 2000, 5000, 10000, 30000])
    assert.equal(POLL_TIMING.watchdogMs, 150_000)
    assert.equal(POLL_TIMING.conflictProbeFirstMs, 60_000)
    assert.equal(POLL_TIMING.conflictProbeEveryMs, 600_000)
    assert.ok(POLL_TIMING.longPollS * 1000 + 15_000 < POLL_TIMING.watchdogMs, 'a healthy long poll never trips the watchdog')
  })

  test('saves each batch before the next getUpdates acknowledges it, then delivers in order', async () => {
    const s = store()
    const pushed = [push('eins'), push('zwei'), push('drei')]
    const seenAtDelivery = []
    const p = poller(s, {
      onUpdates: rows => {
        // At delivery the rows and the offset are committed, but Telegram has not been told yet.
        seenAtDelivery.push({ stored: rows.every(r => s.getInbound(r.update_id)), offset: s.getPollState().offset, confirmed: fake.confirmedUpTo })
        for (const r of rows) p.delivered.push({ id: r.update_id })
      },
    })
    p.start()
    await until(() => p.delivered.length === 3, 'three deliveries')
    assert.deepEqual(ids(p.delivered), pushed)
    assert.equal(seenAtDelivery[0].stored, true)
    assert.equal(seenAtDelivery[0].offset, pushed[2] + 1)
    assert.ok(seenAtDelivery[0].confirmed < pushed[0], 'acknowledged only after saving')
    await until(() => fake.confirmedUpTo === pushed[2], 'Telegram acknowledges with the next getUpdates')
    const first = getUpdatesCalls()[0].params
    assert.deepEqual(first.allowed_updates, [...ALLOWED_UPDATES])
    assert.equal(first.timeout, POLL_TIMING.longPollS)
    assert.equal(p.state, 'polling')
    const ps = s.getPollState()
    assert.equal(ps.state, 'polling')
    assert.equal(ps.poller_info.pid, process.pid)
    assert.ok(ps.last_roundtrip_at > 0)
    assert.equal(s.getInbound(pushed[1]).payload_json.message.text, 'zwei')
  })

  test('first poll for a bot skips the backlog with offset=-1, including the newest old update (K16)', async () => {
    const s = store()
    const old = [push('/stopp'), push('alter Befehl'), push('noch einer')]
    const p = poller(s, { skipBacklog: true })
    p.start()
    await until(() => s.getPollState().offset === old[2] + 1, 'offset past the backlog')
    const adoptCall = getUpdatesCalls()[0]
    assert.equal(adoptCall.params.offset, -1)
    assert.equal(adoptCall.params.timeout, 0)
    const fresh = push('neu')
    await until(() => p.delivered.length === 1, 'the new message')
    assert.deepEqual(ids(p.delivered), [fresh])
    for (const id of old) assert.equal(s.getInbound(id), null, 'old updates are never stored')
    assert.ok(s.listEvents({ limit: 1000 }).some(e => e.action === 'poller.backlog_skipped'))
  })

  test('adopting an empty bot stores offset 1, so a restart keeps what arrived while it was off', async () => {
    const file = newFile()
    const s1 = store(file)
    const p1 = poller(s1, { skipBacklog: true })
    p1.start()
    await until(() => s1.getPollState().offset === 1, 'offset 1 after an empty adoption')
    await p1.stop()
    const whileOff = push('während Void Code aus war')
    const s2 = store(file)
    const p2 = poller(s2, { skipBacklog: true })
    p2.start()
    await until(() => p2.delivered.length === 1, 'the message from the downtime')
    assert.deepEqual(ids(p2.delivered), [whileOff])
    assert.ok(!getUpdatesCalls().slice(1).some(c => c.params.offset === -1), 'no second adoption')
  })

  test('acceptance 8a: crash before the save commits -> Telegram redelivers, stored and delivered once', async () => {
    const file = newFile()
    const s1 = store(file)
    const pushed = [push('a'), push('b')]
    let pA
    const crashing = {
      ...s1,
      saveUpdates() {
        pA.stop() // the process dies here: nothing after this line runs
        throw new Error('process killed')
      },
    }
    pA = poller(crashing)
    pA.start()
    await until(() => !pA.running, 'the crash')
    assert.equal(pA.delivered.length, 0)
    assert.equal(s1.getInbound(pushed[0]), null)
    assert.ok(fake.confirmedUpTo < pushed[0], 'nothing acknowledged')
    s1.close()

    const s2 = store(file)
    const pB = poller(s2)
    pB.start()
    await until(() => pB.delivered.length === 2, 'redelivery')
    await until(() => fake.confirmedUpTo === pushed[1], 'acknowledged after the save')
    await sleep(300)
    assert.deepEqual(ids(pB.delivered), pushed, 'every update exactly once')
  })

  test('acceptance 8b: crash after the save, before ack and before handling -> replayed once, not redelivered', async () => {
    const file = newFile()
    const s1 = store(file)
    const pushed = [push('a'), push('b'), push('c')]
    let pA
    const crashing = {
      ...s1,
      saveUpdates(updates) {
        const result = s1.saveUpdates(updates)
        pA.stop() // committed, then the process dies before onUpdates and before the next getUpdates
        throw new Error('process killed')
      },
    }
    pA = poller(crashing)
    pA.start()
    await until(() => !pA.running, 'the crash')
    assert.equal(pA.delivered.length, 0)
    assert.equal(s1.getPollState().offset, pushed[2] + 1)
    assert.ok(fake.confirmedUpTo < pushed[0], 'Telegram still holds the batch')
    s1.close()

    const s2 = store(file)
    const pB = poller(s2)
    pB.start()
    await until(() => pB.delivered.length === 3, 'replay of the stored rows')
    assert.deepEqual(pB.delivered, pushed.map(id => ({ id, replay: true })))
    await until(() => fake.confirmedUpTo === pushed[2], 'the stored offset acknowledges the batch')
    const later = push('d')
    await until(() => pB.delivered.length === 4, 'the next message')
    assert.deepEqual(ids(pB.delivered), [...pushed, later], 'nothing lost, nothing twice')
  })

  test('acceptance 8c: an update Telegram sends again after it was stored is not delivered again', async () => {
    const file = newFile()
    const s1 = store(file)
    const pushed = [push('a'), push('b')]
    const pA = poller(s1)
    pA.start()
    await until(() => pA.delivered.length === 2, 'first delivery')
    await pA.stop()
    // Worst case: the offset is lost (an older state file restored) while the rows are kept.
    s1.setOffset(pushed[0], { force: true })
    fake.queue.unshift(...pushed.map(id => ({ update_id: id, message: { message_id: 900 + id, chat: { id: OWNER, type: 'private' }, from: { id: OWNER, is_bot: false, first_name: 'U' }, date: 0, text: 'again' } })))
    fake.confirmedUpTo = 0
    const pB = poller(s1)
    pB.start()
    const extra = push('c')
    await until(() => pB.delivered.length === 1, 'the new message')
    await until(() => fake.confirmedUpTo >= extra, 'redelivered batch acknowledged')
    assert.deepEqual(ids(pB.delivered), [extra], 'the redelivered updates are duplicates')
    assert.equal(s1.getInbound(pushed[0]).payload_json.message.text, 'a', 'the stored copy is kept')
  })

  test('rows that were stored but not handled are replayed once at start', async () => {
    const s = store()
    s.saveUpdates([{ update_id: 5, message: { message_id: 1, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, date: 0, text: 'x' } }])
    s.saveUpdates([{ update_id: 6, message: { message_id: 2, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, date: 0, text: 'y' } }])
    s.transitionInbound(5, 'new', 'routed')
    const p = poller(s)
    p.start()
    await until(() => p.delivered.length === 1, 'replay')
    assert.deepEqual(p.delivered, [{ id: 6, replay: true }])
    await sleep(300)
    assert.equal(p.delivered.length, 1)
  })

  test('acceptance 7: a second poller ends in one conflict, without a 409 loop', async () => {
    const sA = store()
    const sB = store()
    const a = poller(sA)
    a.start()
    const m1 = push('vor dem Konflikt')
    await until(() => a.delivered.length === 1, 'A works alone')
    assert.deepEqual(ids(a.delivered), [m1])

    const b = poller(sB)
    b.start()
    const settled = await until(() => {
      const st = [a.state, b.state].sort().join(',')
      return st === 'conflict,polling' ? true : null
    }, 'one poller in conflict, the other polling', { timeoutMs: 5000 })
    assert.ok(settled)
    const [active, stopped] = a.state === 'polling' ? [a, b] : [b, a]
    assert.equal(stopped.states.filter(e => e.state === 'conflict').length, 1, 'one conflict event (probes are quiet)')
    assert.equal((stopped === a ? sA : sB).getPollState().state, 'conflict')
    assert.equal(stopped.status().reason, 'other_poller')
    assert.ok((stopped === a ? sA : sB).getPollState().conflict_since > 0)

    // Steady state: probes come every 700 ms; each costs at most its own 409 and one tolerated 409 of the active
    // poller. A loop would produce a 409 every ~100 ms.
    const before409 = conflicts409()
    const activeEventsBefore = active.states.length
    const window = 2200
    await sleep(window)
    const during = conflicts409() - before409
    const probes = Math.ceil(window / POLL_FAST.conflictProbeEveryMs) + 1
    assert.ok(during <= probes * 2, `${during} 409s in ${window} ms is a loop`)
    assert.equal(active.state, 'polling')
    assert.ok(active.states.slice(activeEventsBefore).every(e => e.state === 'polling'), 'the active poller never stops')
    assert.equal(stopped.state, 'conflict')
    assert.equal(stopped.states.filter(e => e.state === 'conflict').length, 1)

    const m2 = push('während des Konflikts')
    await until(() => active.delivered.some(d => d.id === m2), 'the active poller gets new messages')

    // The other program goes away: the next quiet probe succeeds and polling resumes.
    await active.stop()
    await until(() => stopped.state === 'polling', 'the stopped poller takes over after a probe', { timeoutMs: 3000 })
    const m3 = push('nach dem Konflikt')
    await until(() => stopped.delivered.some(d => d.id === m3), 'the former standby gets messages')
    assert.equal((stopped === a ? sA : sB).getPollState().conflict_since, null)
  })

  test('a single foreign getUpdates is tolerated: no conflict', async () => {
    const s = store()
    const p = poller(s)
    p.start()
    await until(() => p.state === 'polling' && getUpdatesCalls().length >= 2, 'polling')
    // One probe from somewhere else, like a stopped Void Code on another PC does every 10 min.
    await fetch(`${fake.baseUrl}/bot${fake.token}/getUpdates`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"timeout":0}' })
    await until(() => conflicts409() >= 1, 'the poller was cut off once')
    await sleep(500)
    assert.equal(p.state, 'polling')
    assert.ok(!p.states.some(e => e.state === 'conflict'))
  })

  test('a webhook is a conflict at once; after it is removed, kick() polls again', async () => {
    const s = store()
    await api().call('setWebhook', { url: 'https://example.invalid/hook' })
    const p = poller(s, { timing: { conflictProbeFirstMs: 60_000 } })
    p.start()
    await until(() => p.state === 'conflict', 'conflict')
    assert.equal(p.status().reason, 'webhook')
    assert.equal(conflicts409(), 1, 'no retries against a webhook')
    await api().call('deleteWebhook', {})
    p.kick('webhook removed')
    await until(() => p.state === 'polling', 'polling after kick')
    const m = push('hallo')
    await until(() => p.delivered.length === 1, 'delivery')
    assert.deepEqual(ids(p.delivered), [m])
  })

  test('401 stops polling for good (token invalid) until kick()', async () => {
    const s = store()
    const p = poller(s)
    p.start()
    await until(() => p.state === 'polling', 'polling')
    fake.revokeToken()
    await until(() => p.state === 'unauthorized', 'unauthorized', { timeoutMs: 3000 })
    assert.equal(s.getPollState().state, 'unauthorized')
    const calls = fake.calls.length
    await sleep(400)
    assert.equal(fake.calls.length, calls, 'nothing is retried with a refused token')
    fake.token = token
    p.kick('token checked again')
    await until(() => p.state === 'polling', 'polling again')
  })

  test('network failures back off 40/80/160 ms, mark the outage, and recover', async () => {
    const s = store()
    const real = api()
    const times = []
    let failures = 4
    const flaky = {
      botId: real.botId,
      async call(method, params, opts) {
        if (method === 'getUpdates') {
          times.push(Date.now())
          if (failures-- > 0) throw new TelegramError({ kind: 'network', method, causeCode: 'ECONNREFUSED', description: 'connect ECONNREFUSED' })
        }
        return real.call(method, params, opts)
      },
    }
    const p = poller(s, { api: flaky })
    p.start()
    await until(() => p.state === 'disturbed', 'disturbed')
    assert.ok(s.getPollState().outage_since > 0)
    assert.equal(s.getPollState().state, 'disturbed')
    await until(() => p.state === 'polling', 'recovered')
    const gaps = times.slice(1, 5).map((t, i) => t - times[i])
    assert.ok(gaps[0] >= 35 && gaps[1] >= 75 && gaps[2] >= 155 && gaps[3] >= 155, `backoff gaps ${gaps}`)
    assert.equal(s.getPollState().outage_since, null)
    assert.equal(p.states.filter(e => e.state === 'disturbed').length, 1, 'one event per outage, not one per attempt')
  })

  test('watchdog: a long poll that never returns is cut and the loop restarts', async () => {
    const s = store()
    fake.inject({ method: 'getUpdates', hang: true, times: 1 })
    const p = poller(s, { timing: { watchdogMs: 300 } })
    p.start()
    await until(() => getUpdatesCalls().length >= 2, 'a new getUpdates after the hang', { timeoutMs: 3000 })
    const m = push('nach dem Hänger')
    await until(() => p.delivered.length === 1, 'delivery')
    assert.deepEqual(ids(p.delivered), [m])
    // The event is written by the loop that restarts, which a slow machine may run only after the delivery.
    await until(() => s.listEvents({ limit: 1000 }).some(e => e.action === 'poller.watchdog'), 'the restart is logged')
  })

  test('429 on getUpdates waits retry_after', async () => {
    const s = store()
    fake.inject({ method: 'getUpdates', times: 1, error_code: 429, description: 'Too Many Requests: retry after 1', retry_after: 1 })
    const p = poller(s)
    p.start()
    await until(() => getUpdatesCalls().length >= 2, 'second getUpdates', { timeoutMs: 3000 })
    const [first, second] = getUpdatesCalls()
    assert.ok(second.at - first.at >= 950, `waited ${second.at - first.at} ms`)
    assert.equal(p.states.find(e => e.state === 'disturbed')?.reason, 'flood')
  })

  test('a token for a different bot than the store does not poll', async () => {
    const s = store()
    s.setBot({ bot_id: 999, username: 'other_bot' })
    const p = poller(s)
    p.start()
    await until(() => p.state === 'bot_mismatch', 'bot_mismatch')
    await sleep(200)
    assert.equal(getUpdatesCalls().length, 0)
  })

  test('a batch that arrives after the store switched bots is dropped, not stored as the new bot\'s', async () => {
    const s = store()
    const p = poller(s)
    p.start()
    await until(() => p.state === 'polling', 'polling')
    const before = getUpdatesCalls().length
    await until(() => getUpdatesCalls().length > before, 'a long poll in flight')
    // A new token in the panel switched the store to another bot while the old bot's long poll still runs.
    s.switchBot({ bot_id: 999, username: 'other_bot' })
    push('for the old bot')
    await until(() => p.state === 'bot_mismatch', 'bot_mismatch')
    assert.equal(s.listInbound({ state: 'new' }).length, 0)
    assert.equal(p.delivered.length, 0)
    // The offset stays where switchBot put it, so the new bot's first poll adopts (K16) instead of skipping ahead.
    assert.equal(s.getPollState().offset, 0)
  })

  test('a failing update handler does not stop polling; the rows stay new', async () => {
    const s = store()
    const p = poller(s, { onUpdates: () => { throw new Error('intake broke') } })
    p.start()
    const m = push('x')
    await until(() => s.getInbound(m), 'stored')
    const m2 = push('y')
    await until(() => s.getInbound(m2), 'still polling')
    assert.equal(s.getInbound(m).state, 'new')
    assert.ok(logLines.some(l => /intake broke/.test(l)))
  })

  test('the token never appears in logs, errors or poll_state', async () => {
    const s = store()
    const p = poller(s)
    p.start()
    await until(() => p.state === 'polling', 'polling')
    fake.revokeToken()
    await until(() => p.state === 'unauthorized', 'unauthorized', { timeoutMs: 3000 })
    await p.stop()
    const everything = [...logLines, JSON.stringify(s.getPollState()), JSON.stringify(p.status()), JSON.stringify(p.states)].join('\n')
    assert.ok(!everything.includes(token))
    assert.ok(!everything.includes(FAKE_TOKEN.split(':')[1]))
    assert.equal(s.getPollState().state, 'off')
  })

  test('stop() ends the long poll at once and leaves the offset', async () => {
    const s = store()
    // A long poll that lasts: only a cut one ends within this test.
    fake.longPollMaxMs = 25_000
    cleanup.push(() => (fake.longPollMaxMs = 250))
    let poll = null
    const real = api()
    const call = (method, ...rest) => {
      const answer = real.call(method, ...rest)
      if (method === 'getUpdates') {
        const mine = (poll = { end: null })
        answer.then(() => (mine.end = 'answered'), () => (mine.end = 'cut'))
      }
      return answer
    }
    const p = poller(s, { api: { ...real, call } })
    p.start()
    const m = push('x')
    await until(() => p.delivered.length === 1, 'delivery')
    await until(() => fake.poll, 'the next long poll waiting at Telegram')
    await p.stop()
    assert.equal(poll.end, 'cut', 'stop does not wait for the long poll')
    assert.equal(s.getPollState().offset, m + 1)
    assert.equal(p.state, 'off')
  })
})

// ================================================================== outbox

describe('outbox', () => {
  const card = (text, extra = {}) => ({ text, parse_mode: 'HTML', disable_notification: false, ...extra })

  test('defaults: 1 s per chat, priorities follow the plan', () => {
    assert.equal(OUT_TIMING.minGapMs, 1000)
    assert.equal(OUTBOX_KINDS.callback.priority, PRIORITY.callback)
    assert.ok(OUTBOX_KINDS.callback.priority < OUTBOX_KINDS.card.priority)
    assert.equal(OUTBOX_KINDS.final.priority, OUTBOX_KINDS.card.priority)
    assert.ok(OUTBOX_KINDS.card.priority < OUTBOX_KINDS.receipt.priority)
    assert.ok(OUTBOX_KINDS.receipt.priority < OUTBOX_KINDS.done.priority)
    assert.ok(OUTBOX_KINDS.done.priority < OUTBOX_KINDS.info.priority)
  })

  test('sends by priority: callback answer, card, receipt, done, info', async () => {
    const s = store()
    const cb = fake.pushCallback({ chatId: OWNER, messageId: 1, data: 'v1|q|1|o1' }).callback_query.id
    // The order in which the outbox starts its calls. A callback answer and the first message go out side by side (the
    // answer has its own lane and nobody waits for it), so which of the two the server reads first is up to the network.
    const started = []
    const real = api()
    const o = outbox(s, { api: { ...real, call: (method, ...rest) => (started.push(method), real.call(method, ...rest)) } })
    o.enqueue({ chatId: OWNER, kind: 'info', payload: card('info') })
    o.enqueue({ chatId: OWNER, kind: 'done', payload: card('done') })
    o.enqueue({ chatId: OWNER, kind: 'receipt', payload: card('receipt') })
    o.enqueue({ chatId: OWNER, kind: 'card', payload: card('card') })
    o.answerCallback(OWNER, cb, { text: 'ok' })
    o.start()
    await until(() => fake.sent(OWNER).length === 4, 'four messages')
    assert.deepEqual(started, ['answerCallbackQuery', ...Array(4).fill('sendMessage')])
    assert.deepEqual(fake.sent(OWNER).map(m => m.plain), ['card', 'receipt', 'done', 'info'])
    assert.deepEqual(await until(() => fake.callbackAnswer(cb), 'the callback answer'), { text: 'ok', show_alert: false, url: null, cache_time: 0 })
  })

  test('paces one chat to minGapMs, but a callback answer does not wait', async () => {
    const s = store()
    const cb = fake.pushCallback({ chatId: OWNER, messageId: 1, data: 'x' }).callback_query.id
    // When the outbox starts its calls, not when they arrive: that is what it paces, whatever the network does. The
    // user taps while the first message is on its way.
    const started = []
    const real = api()
    const call = (method, ...rest) => {
      if (started.push({ method, at: Date.now() }) === 1) queueMicrotask(() => o.answerCallback(OWNER, cb))
      return real.call(method, ...rest)
    }
    const o = outbox(s, { timing: { minGapMs: 300 }, api: { ...real, call } })
    o.start()
    for (const t of ['1', '2', '3']) o.enqueue({ chatId: OWNER, kind: 'info', payload: card(t) })
    await until(() => fake.sent(OWNER).length === 3, 'all sends')
    assert.ok(await until(() => fake.callbackAnswer(cb), 'callback answered'))
    assert.deepEqual(started.map(c => c.method), ['sendMessage', 'answerCallbackQuery', 'sendMessage', 'sendMessage'], 'callback answer is not paced')
    const at = started.filter(c => c.method === 'sendMessage').map(c => c.at)
    assert.ok(at[1] - at[0] >= 290 && at[2] - at[1] >= 290, `gaps ${at[1] - at[0]}, ${at[2] - at[1]}`)
  })

  test('records each sent message in sent_msg with kind, excerpt, ids and loudness', async () => {
    const s = store()
    const o = outbox(s)
    o.start()
    o.enqueue({ chatId: OWNER, kind: 'card', payload: card('<b>Frage</b> an dich', { reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'v1|q|7|o1' }]] } }), threadId: 'thread-1', requestId: 7 })
    o.enqueue({ chatId: OWNER, kind: 'receipt', payload: card('↪ an #K7', { disable_notification: true }), threadId: 'thread-1' })
    await until(() => o.events.sent.length === 2, 'two sent')
    const [m1, m2] = fake.sent(OWNER)
    const r1 = s.getSent(OWNER, m1.message_id)
    assert.equal(r1.kind, 'card')
    assert.equal(r1.thread_id, 'thread-1')
    assert.equal(r1.request_id, 7)
    assert.equal(r1.excerpt, 'Frage an dich')
    assert.equal(r1.loud, true)
    assert.equal(r1.topic_id, null)
    const r2 = s.getSent(OWNER, m2.message_id)
    assert.equal(r2.kind, 'receipt')
    assert.equal(r2.loud, false)
    assert.deepEqual(o.events.sent[0].info.messageIds, [m1.message_id])
    const row = s.getOutbox(o.events.sent[0].row.id)
    assert.equal(row.state, 'sent')
    assert.deepEqual(row.result_mids_json, [m1.message_id])
  })

  test('a long answer goes out as ordered parts with one part_group; a very long one as a document', async () => {
    const s = store()
    const body = Array.from({ length: 300 }, (_, i) => `Zeile ${i} mit etwas Text.`).join('\n')
    const sends = layoutLong({ lang: 'de', head: '<b>Antwort</b>', body, foot: '#K7', reply_markup: { inline_keyboard: [[{ text: 'Antworten', callback_data: 'v1|f|K7|reply' }]] } })
    assert.ok(sends.length >= 2, 'several parts')
    const o = outbox(s)
    const { ids: rowIds, group } = o.enqueue({ chatId: OWNER, kind: 'done', payload: sends, threadId: 't' })
    assert.equal(rowIds.length, sends.length)
    o.start()
    await until(() => o.events.sent.length === sends.length, 'all parts')
    const out = fake.sent(OWNER)
    assert.deepEqual(out.map(m => m.text), sends.map(x => x.params.text), 'in order, unchanged')
    const rows = s.listSentGroup(group)
    assert.deepEqual(rows.map(r => r.message_id), out.map(m => m.message_id))
    assert.ok(rows.every(r => r.thread_id === 't' && r.kind === 'card'))
    assert.ok(out.at(-1).reply_markup, 'buttons on the last part')

    const huge = Array.from({ length: 900 }, (_, i) => `Zeile ${i} mit etwas Text.`).join('\n')
    const [doc] = layoutLong({ lang: 'de', head: '<b>Antwort</b>', body: huge, foot: '#K7', fullText: huge, filename: 'antwort.md' })
    assert.equal(doc.method, 'sendDocument')
    o.enqueue({ chatId: OWNER, kind: 'done', payload: doc, threadId: 't' })
    await until(() => fake.callsOf('sendDocument').some(c => c.status === 200), 'document sent')
    const call = fake.callsOf('sendDocument')[0]
    assert.equal(call.files.document.filename, 'antwort.md')
    assert.equal(call.files.document.data.toString('utf8'), huge)
    await until(() => o.events.sent.length === sends.length + 1, 'document recorded')
    const docMsg = fake.sent(OWNER).at(-1)
    assert.equal(s.getSent(OWNER, docMsg.message_id).kind, 'card')
  })

  test('dedupe: a newer queued overview replaces the older one; intermediate edits collapse to the newest', async () => {
    const s = store()
    const o = outbox(s)
    o.enqueue({ chatId: OWNER, kind: 'overview', payload: card('Übersicht 1'), dedupeKey: 'overview' })
    const second = o.enqueue({ chatId: OWNER, kind: 'overview', payload: card('Übersicht 2'), dedupeKey: 'overview' })
    assert.equal(second.deduped, true)
    o.start()
    await until(() => fake.sent(OWNER).length === 1, 'one overview')
    await o.whenIdle()
    assert.equal(fake.sent(OWNER)[0].plain, 'Übersicht 2')
    const mid = fake.sent(OWNER)[0].message_id
    await o.stop()
    const o2 = outbox(s)
    for (const t of ['⏳ 3', '⏳ 2', '⏳ 1']) o2.editText(OWNER, mid, card(t), { kind: 'receipt' })
    o2.editText(OWNER, mid, card('✓ zugestellt'))
    o2.start()
    await until(() => fake.callsOf('editMessageText').length >= 1, 'edit')
    await o2.whenIdle()
    await sleep(200)
    assert.deepEqual(fake.callsOf('editMessageText').map(c => c.params.text), ['✓ zugestellt'])
  })

  test('"message is not modified" counts as success; an edit of a deleted message fails once, quietly', async () => {
    const s = store()
    const o = outbox(s)
    o.start()
    o.enqueue({ chatId: OWNER, kind: 'card', payload: card('gleich') })
    await until(() => fake.sent(OWNER).length === 1, 'sent')
    const mid = fake.sent(OWNER)[0].message_id
    const same = o.editText(OWNER, mid, card('gleich'))
    await until(() => s.getOutbox(same.ids[0]).state !== 'queued' && s.getOutbox(same.ids[0]).state !== 'sending', 'settled')
    assert.equal(s.getOutbox(same.ids[0]).state, 'sent')
    const gone = o.editText(OWNER, 99999, card('weg'))
    await until(() => o.events.failed.length === 1, 'failed')
    assert.equal(o.events.failed[0].info.reason, 'gone')
    assert.equal(s.getOutbox(gone.ids[0]).state, 'failed')
    await sleep(300)
    assert.equal(fake.callsOf('editMessageText').filter(c => c.params.message_id === 99999).length, 1, 'not retried')
  })

  test('editCard changes a text and a picture alike; an unchanged or deleted one is not tried the other way', async () => {
    const s = store()
    const o = outbox(s)
    o.start()
    o.enqueue({ chatId: OWNER, kind: 'overview', payload: { ...card('Übersicht'), reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'v1|o|ov|show' }]] } } })
    o.enqueue({ chatId: OWNER, kind: 'overview', payload: { method: 'sendPhoto', params: { caption: 'Übersicht', reply_markup: { inline_keyboard: [[{ text: 'A', callback_data: 'v1|o|ov|show' }]] } }, file: { field: 'photo', filename: 'a.png', data: 'png' } } })
    await until(() => fake.sent(OWNER).length === 2, 'both sent')
    const mids = fake.sent(OWNER).map(m => m.message_id)
    const settled = async ids => {
      await until(() => !['queued', 'sending'].includes(s.getOutbox(ids[0]).state), 'settled')
      return s.getOutbox(ids[0]).state
    }
    for (const mid of mids) {
      assert.equal(await settled(o.editCard(OWNER, mid, card('<b>Offline</b>'), { kind: 'overview' }).ids), 'sent')
      const m = fake.sent(OWNER).find(x => x.message_id === mid)
      assert.equal(m.plain, 'Offline')
      assert.equal(m.reply_markup, null, 'the buttons go')
    }
    const calls = () => [fake.callsOf('editMessageCaption').length, fake.callsOf('editMessageText').length]
    assert.deepEqual(calls(), [2, 1])
    assert.equal(await settled(o.editCard(OWNER, mids[1], card('<b>Offline</b>')).ids), 'sent', 'nothing changed counts as done')
    assert.equal(await settled(o.editCard(OWNER, 99999, card('weg')).ids), 'failed')
    assert.deepEqual(calls(), [4, 1])
  })

  test('429: the row waits retry_after and is sent exactly once', async () => {
    const s = store()
    fake.flood(1, { times: 1 })
    const o = outbox(s)
    o.start()
    o.enqueue({ chatId: OWNER, kind: 'card', payload: card('nach dem Flood') })
    await until(() => fake.sent(OWNER).length === 1, 'sent after the window', { timeoutMs: 4000 })
    const tries = fake.callsOf('sendMessage')
    assert.equal(tries.length, 2)
    assert.ok(tries[1].at - tries[0].at >= 950, 'waited retry_after')
    assert.equal(s.getPollState().flood_until, null, 'a 1 s window is not persisted')
  })

  test('a 429 window over 5 s is persisted and a restart inside it does not send', async () => {
    const s = store()
    fake.flood(7, { times: 1 })
    const o = outbox(s)
    o.start()
    o.enqueue({ chatId: OWNER, kind: 'card', payload: card('a') })
    await until(() => s.getPollState().flood_until, 'persisted window')
    const until7 = s.getPollState().flood_until
    assert.ok(until7 - Date.now() > 5000)
    assert.ok(o.floodUntil() >= until7 - 5)
    await o.stop()
    const o2 = outbox(s)
    o2.start()
    o2.enqueue({ chatId: OWNER, kind: 'card', payload: card('b') })
    await sleep(400)
    assert.equal(fake.callsOf('sendMessage').length, 1, 'nothing sent inside the window')
    assert.equal(o2.status().floodUntil, until7)
  })

  test('a send that may have arrived (answer lost, 502) is marked unclear and never sent again', async () => {
    const s = store()
    fake.inject({ method: 'sendMessage', lose: true, times: 1 })
    fake.inject({ method: 'sendMessage', status: 502, times: 1 })
    const o = outbox(s)
    o.start()
    const a = o.enqueue({ chatId: OWNER, kind: 'card', payload: card('verloren') })
    const b = o.enqueue({ chatId: OWNER, kind: 'card', payload: card('502') })
    const c = o.enqueue({ chatId: OWNER, kind: 'card', payload: card('normal') })
    await until(() => o.events.failed.length === 2 && o.events.sent.length === 1, 'settled')
    assert.equal(s.getOutbox(a.ids[0]).state, 'unclear')
    assert.equal(s.getOutbox(b.ids[0]).state, 'unclear')
    assert.equal(s.getOutbox(c.ids[0]).state, 'sent')
    assert.ok(o.events.failed.every(f => f.info.unclear && f.info.reason === 'unclear'))
    await sleep(400)
    assert.equal(fake.callsOf('sendMessage').length, 3, 'no second attempt')
    assert.equal(fake.sent(OWNER).filter(m => m.plain === 'verloren').length, 1, 'it did arrive once')
  })

  test('crash recovery: a row left in sending becomes unclear and is never sent; queued rows still go', async () => {
    const file = newFile()
    const s1 = store(file)
    const inflight = s1.enqueue({ chat_id: OWNER, kind: 'card', payload_json: { method: 'sendMessage', params: { text: 'war unterwegs' }, record: { kind: 'card' } }, priority: 1 })
    s1.claimOutbox(inflight.id)
    s1.enqueue({ chat_id: OWNER, kind: 'info', payload_json: { method: 'sendMessage', params: { text: 'wartete' }, record: { kind: 'info' } }, priority: 4 })
    s1.close()
    const s2 = store(file)
    const o = outbox(s2)
    o.start()
    await until(() => fake.sent(OWNER).length === 1, 'the queued one')
    await o.whenIdle()
    assert.deepEqual(fake.sent(OWNER).map(m => m.plain), ['wartete'])
    assert.equal(s2.getOutbox(inflight.id).state, 'unclear')
    assert.equal(o.events.failed[0].info.reason, 'interrupted')
  })

  test('network errors that certainly sent nothing are retried with backoff; the queue waits meanwhile', async () => {
    const s = store()
    const real = api()
    let failures = 2
    const times = []
    const flaky = {
      async call(method, params, opts) {
        if (method === 'sendMessage') {
          times.push(Date.now())
          if (failures-- > 0) throw new TelegramError({ kind: 'network', method, causeCode: 'ECONNREFUSED', description: 'connect ECONNREFUSED' })
        }
        return real.call(method, params, opts)
      },
    }
    const o = outbox(s, { api: flaky })
    o.start()
    o.enqueue({ chatId: OWNER, kind: 'card', payload: card('eins') })
    o.enqueue({ chatId: OWNER, kind: 'card', payload: card('zwei') })
    await until(() => fake.sent(OWNER).length === 2, 'both sent')
    assert.deepEqual(fake.sent(OWNER).map(m => m.plain), ['eins', 'zwei'], 'order kept')
    assert.equal(times.length, 4, 'one attempt per backoff step, not one per row')
    assert.ok(times[1] - times[0] >= 35 && times[2] - times[1] >= 75)
  })

  test('fallbacks for 400s that posted nothing: missing reply target, bad HTML, deleted topic', async () => {
    const s = store()
    fake.addTopic(OWNER, 'alt')
    const o = outbox(s)
    o.start()
    o.enqueue({ chatId: OWNER, kind: 'receipt', payload: card('Antwort', { reply_parameters: { message_id: 4711 } }) })
    o.enqueue({ chatId: OWNER, kind: 'info', payload: card('<b>kaputt &amp; offen') })
    o.enqueue({ chatId: OWNER, kind: 'card', topicId: 777, payload: card('im Thema') })
    await until(() => o.events.sent.length === 3, 'all three sent')
    const byText = Object.fromEntries(fake.sent(OWNER).map(m => [m.plain, m]))
    assert.ok(byText.Antwort, 'sent without the reply')
    assert.ok(byText['kaputt & offen'], 'sent as plain text')
    assert.equal(byText['kaputt & offen'].params.parse_mode, undefined)
    assert.ok(byText['im Thema'] && byText['im Thema'].message_thread_id == null, 'sent flat')
    assert.equal(o.events.topicGone.length, 1)
    assert.deepEqual(o.events.sent.map(e => e.info.fallback).sort(), ['flat', 'no_reply', 'plain'])
    assert.equal(s.getSent(OWNER, byText['im Thema'].message_id).topic_id, null)
  })

  test('a topic that exists gets message_thread_id from the row; sent_msg keeps it', async () => {
    const s = store()
    const topic = fake.addTopic(OWNER, 'K7')
    const o = outbox(s)
    o.start()
    o.enqueue({ chatId: OWNER, kind: 'card', topicId: topic, payload: card('hier') })
    await until(() => o.events.sent.length === 1, 'sent')
    const m = fake.sent(OWNER)[0]
    assert.equal(m.message_thread_id, topic)
    assert.equal(s.getSent(OWNER, m.message_id).topic_id, topic)
  })

  test('blocked by the user: failed, not retried', async () => {
    const s = store()
    fake.blockChat(OWNER)
    const o = outbox(s)
    o.start()
    const r = o.enqueue({ chatId: OWNER, kind: 'card', payload: card('x') })
    await until(() => o.events.failed.length === 1, 'failed')
    assert.equal(o.events.failed[0].info.reason, 'blocked')
    assert.equal(s.getOutbox(r.ids[0]).state, 'failed')
  })

  test('a refused token pauses sending without losing the row; resume() sends it', async () => {
    const s = store()
    const o = outbox(s)
    fake.revokeToken()
    o.start()
    const r = o.enqueue({ chatId: OWNER, kind: 'card', payload: card('wartet') })
    await until(() => o.status().paused === 'unauthorized', 'paused')
    assert.equal(s.getOutbox(r.ids[0]).state, 'queued')
    await sleep(200)
    assert.equal(fake.callsOf('sendMessage').length, 1)
    fake.token = token
    o.resume()
    await until(() => fake.sent(OWNER).length === 1, 'sent after resume')
  })

  test('a late callback answer completes quietly; rows older than maxAge are dropped', async () => {
    const s = store()
    const cb = fake.pushCallback({ chatId: OWNER, messageId: 1, data: 'x' }).callback_query.id
    fake.expireCallback(cb)
    const o = outbox(s, { timing: { maxAgeMs: 50 } })
    const old = o.enqueue({ chatId: OWNER, kind: 'info', payload: card('veraltet') })
    const ans = o.answerCallback(OWNER, cb)
    await sleep(80)
    o.start()
    await until(() => s.getOutbox(old.ids[0]).state === 'failed' && s.getOutbox(ans.ids[0]).state === 'sent', 'settled')
    assert.equal(fake.callsOf('sendMessage').length, 0)
    assert.ok(o.events.failed.some(f => f.info.reason === 'expired'))
  })

  test('enqueue inside a transaction that rolls back sends nothing', async () => {
    const s = store()
    const o = outbox(s)
    o.start()
    assert.throws(() => s.tx(() => {
      o.enqueue({ chatId: OWNER, kind: 'card', payload: card('nie') })
      throw new Error('rollback')
    }), /rollback/)
    await sleep(200)
    assert.equal(fake.callsOf('sendMessage').length, 0)
    assert.equal(s.countOutbox('queued'), 0)
  })

  test('rejects bad entries before anything is stored', () => {
    const s = store()
    const o = outbox(s)
    assert.throws(() => o.enqueue({ chatId: OWNER, kind: 'shout', payload: card('x') }), /unknown kind/)
    assert.throws(() => o.enqueue({ chatId: 'owner', kind: 'card', payload: card('x') }), /chatId/)
    assert.throws(() => o.enqueue({ chatId: OWNER, kind: 'card', payload: { foo: 1 } }), /neither method nor text/)
    assert.throws(() => o.enqueue({ chatId: OWNER, kind: 'card', payload: card('x'), record: { kind: 'nope' } }), /sent kind/)
    assert.equal(s.countOutbox(['queued', 'sending', 'sent']), 0)
  })
})
