// Telegram outbox: a retry of a row whose dedupe key got a newer queued row while it was in flight
// (store.retryOutbox + outbox settleFailed). Without care the retry hits the one-queued-row-per-key index, the
// error is swallowed and the row stays 'sending' until a restart marks it 'unclear'.
//   node --test void/tests/telegram-outbox-retry.test.mjs
import './lib/isolate.mjs'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createOutbox } from '../features/telegram/lib/outbox.mjs'
import { TelegramError } from '../features/telegram/lib/botapi.mjs'

const T0 = 1_780_000_000_000
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'void-telegram-outbox-retry-'))
after(() => fs.rmSync(TMP, { recursive: true, force: true }))
let fileNo = 0
const tmpFile = () => path.join(TMP, `s${++fileNo}`, 'state.sqlite')
const sleep = ms => new Promise(r => setTimeout(r, ms))

function fakeClock(start = T0) {
  return { t: start, now() { return this.t }, advance(ms) { this.t += ms } }
}

/** A store on a real file with a fake clock; closed after the test. */
function fresh(t, options = {}) {
  const clock = options.clock ?? fakeClock()
  const file = options.file ?? tmpFile()
  const store = openStore(file, { clock, ...options })
  t.after(() => store.close())
  return { store, clock, file }
}

async function until(fn, what, { timeoutMs = 30_000, stepMs = 10 } = {}) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await sleep(stepMs)
  }
}

const overview = (store, text) => store.enqueue({
  chat_id: 42,
  kind: 'edit',
  payload_json: { method: 'sendMessage', params: { text } },
  dedupe_key: 'overview',
})

test('store: a retry whose dedupe key has a newer queued row is cancelled as superseded, in one step', t => {
  const { store, file } = fresh(t)
  const a = overview(store, 'v1')
  assert.equal(store.claimOutbox(a.id).state, 'sending')
  const b = overview(store, 'v2')
  assert.equal(b.deduped, false, 'the in-flight row is not merged into')

  assert.equal(store.retryOutbox(a.id, { nextAt: T0 + 1000, error: 'network' }), 'superseded')
  const old = store.getOutbox(a.id)
  assert.equal(old.state, 'cancelled')
  assert.equal(old.error, 'superseded')
  assert.equal(store.getOutbox(b.id).state, 'queued')
  assert.equal(store.countOutbox('sending'), 0, 'nothing is left in flight for a restart to mark unclear')
  assert.equal(store.nextOutbox().id, b.id)
  assert.equal(store.retryOutbox(a.id, { nextAt: T0 }), false, 'a cancelled row is not retried again')

  // The replacement itself retries normally: no other queued row shares its key.
  store.claimOutbox(b.id)
  assert.equal(store.retryOutbox(b.id, { nextAt: T0 + 5000, error: '429' }), true)
  assert.equal(store.getOutbox(b.id).state, 'queued')
  assert.equal(store.getOutbox(b.id).next_at, T0 + 5000)

  // Nothing is in 'sending' across a restart, so no row turns 'unclear'.
  store.close()
  const reopened = openStore(file, { clock: fakeClock() })
  t.after(() => reopened.close())
  assert.deepEqual(reopened.recoverOutbox(), [])
})

test('store: rows without a dedupe key and rows whose key has no newer queued row retry as before', t => {
  const { store } = fresh(t)
  const plain = store.enqueue({ chat_id: 42, kind: 'send', payload_json: { text: 'x' } })
  store.claimOutbox(plain.id)
  assert.equal(store.retryOutbox(plain.id, { nextAt: T0 }), true)

  const keyed = overview(store, 'v1')
  store.claimOutbox(keyed.id)
  // A finished row with the same key does not count: only a queued one would collide.
  const other = overview(store, 'v0')
  store.claimOutbox(other.id)
  store.completeOutbox(other.id, [7])
  assert.equal(store.retryOutbox(keyed.id, { nextAt: T0 }), true)
  assert.equal(store.getOutbox(keyed.id).state, 'queued')
  assert.equal(store.retryOutbox(999_999, { nextAt: T0 }), false, 'an unknown row is not retried')
})

test('outbox: a network failure on a superseded row drops it quietly and the newer row is sent', async t => {
  const { store } = fresh(t, { clock: { now: () => Date.now() } })
  const logs = []
  const events = { sent: [], failed: [], superseded: [] }
  const calls = []
  let b = null
  const api = {
    async call(method, params) {
      calls.push(params.text)
      if (params.text === 'v1') {
        // While v1 is in flight a newer overview is queued (enqueue cannot merge into a sending row) ...
        b = overview(store, 'v2')
        // ... and then the call fails without reaching Telegram, so the outbox wants to retry v1.
        throw new TelegramError({ kind: 'network', method, description: 'socket hang up' })
      }
      return { message_id: 500 + calls.length, text: params.text }
    },
  }
  const a = overview(store, 'v1')
  const o = createOutbox({
    store,
    api,
    log: line => logs.push(line),
    timing: { minGapMs: 0, backoffMs: [20, 40, 80], stopGraceMs: 100 },
    hooks: {
      onSent: row => events.sent.push(row.id),
      onFailed: (row, info) => events.failed.push({ id: row.id, info }),
      onSuperseded: (row, info) => events.superseded.push({ id: row.id, info }),
    },
  })
  t.after(() => o.stop({ graceMs: 50 }))
  o.start()

  await until(() => events.sent.length === 1, 'the newer row is sent')
  assert.deepEqual(calls, ['v1', 'v2'], 'v1 is not sent again')
  assert.deepEqual(events.sent, [b.id])
  assert.equal(store.getOutbox(b.id).state, 'sent')
  const old = store.getOutbox(a.id)
  assert.equal(old.state, 'cancelled')
  assert.equal(old.error, 'superseded')
  assert.deepEqual(events.superseded, [{ id: a.id, info: { reason: 'superseded' } }])
  assert.deepEqual(events.failed, [], 'superseded is not a failure (a card would turn undeliverable)')
  assert.equal(store.countOutbox('sending'), 0)
  assert.ok(!logs.some(l => /store write failed/.test(l)), 'the retry no longer throws on the dedupe index')
  assert.ok(logs.some(l => /debug: outbox: .*#\d+ not retried: a newer row/.test(l)), logs.join('\n'))
})
