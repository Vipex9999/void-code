// Telegram's local state (void/features/telegram/lib/store.mjs): schema and migrations, transactions,
// "save, then acknowledge", handles, first-answer-wins, the outbox's never-resend rule and retention.
//   node --test void/tests/telegram-store.test.mjs
import './lib/isolate.mjs'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  openStore,
  normalizeHandle,
  describeUpdate,
  HANDLE_ALPHABET,
  HANDLE_RESERVE_MS,
  RETENTION,
  MIGRATIONS,
  StoreError,
  _columns,
} from '../features/telegram/lib/store.mjs'

const DAY = 24 * 60 * 60_000
const T0 = 1_780_000_000_000

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'void-telegram-store-'))
after(() => fs.rmSync(TMP, { recursive: true, force: true }))
let fileNo = 0
const tmpFile = () => path.join(TMP, `s${++fileNo}`, 'state.sqlite')

function fakeClock(start = T0) {
  return { t: start, now() { return this.t }, advance(ms) { this.t += ms } }
}

/** A store on a real file (WAL only exists there) with a fake clock; closed after the test. */
function fresh(t, options = {}) {
  const clock = options.clock ?? fakeClock()
  const file = options.file ?? tmpFile()
  const store = openStore(file, { clock, ...options })
  t.after(() => store.close())
  return { store, clock, file }
}

const msg = (updateId, text, extra = {}) => ({
  update_id: updateId,
  message: { message_id: 100 + updateId, date: 1, chat: { id: 42, type: 'private' }, from: { id: 42 }, text, ...extra },
})

// ---- schema ----

test('a new file gets the whole schema, in WAL mode, and its columns match what the store (de)serialises', t => {
  const { store, file } = fresh(t)
  assert.equal(store.schemaVersion(), MIGRATIONS.length)
  const raw = new DatabaseSync(file, { readOnly: true })
  t.after(() => raw.close())
  assert.equal(raw.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
  for (const [table, columns] of Object.entries(_columns)) {
    const actual = raw.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name).sort()
    assert.deepEqual(actual, Object.keys(columns).sort(), table)
  }
  const tables = raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map(r => r.name).sort()
  assert.deepEqual(tables, Object.keys(_columns).sort())
})

test('reopening keeps the data and does not run migrations again', t => {
  const file = tmpFile()
  const a = openStore(file, { clock: fakeClock() })
  a.kvSet('lock', { on: true })
  a.close()
  let ran = 0
  const counting = MIGRATIONS.map(m => db => {
    ran++
    m(db)
  })
  const b = openStore(file, { clock: fakeClock(), migrations: counting })
  t.after(() => b.close())
  assert.equal(ran, 0)
  assert.deepEqual(b.kvGet('lock'), { on: true })
})

test('a later migration is applied on open; a failing one rolls back completely and names itself', t => {
  const file = tmpFile()
  openStore(file).close()
  const next = [...MIGRATIONS, db => db.exec('ALTER TABLE kv ADD COLUMN note TEXT')]
  const upgraded = openStore(file, { migrations: next })
  assert.equal(upgraded.schemaVersion(), MIGRATIONS.length + 1)
  upgraded.close()

  const file2 = tmpFile()
  openStore(file2).close()
  const broken = [...MIGRATIONS, db => db.exec('CREATE TABLE half (x); SELECT * FROM no_such_table')]
  assert.throws(() => openStore(file2, { migrations: broken }), err => err instanceof StoreError && err.code === 'migration_failed' && err.message.includes(`${MIGRATIONS.length} -> ${MIGRATIONS.length + 1}`))
  const raw = new DatabaseSync(file2, { readOnly: true })
  t.after(() => raw.close())
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length)
  assert.equal(raw.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE name = 'half'`).get().n, 0, 'no half-applied table')
})

test('a file written by a newer build is refused, not downgraded', () => {
  const file = tmpFile()
  openStore(file).close()
  const raw = new DatabaseSync(file)
  raw.exec(`PRAGMA user_version = ${MIGRATIONS.length + 5}`)
  raw.close()
  assert.throws(() => openStore(file), err => err instanceof StoreError && err.code === 'schema_too_new')
  // ...and the file is left as it was.
  const check = new DatabaseSync(file, { readOnly: true })
  assert.equal(check.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length + 5)
  check.close()
})

test('an unreadable file is moved aside and a fresh store starts; with recovery off it throws', t => {
  const file = tmpFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'this is definitely not a sqlite database, just some junk text '.repeat(200))
  assert.throws(() => openStore(file, { recoverCorrupt: false }), err => err instanceof StoreError && err.code === 'open_failed')
  const warnings = []
  const clock = fakeClock()
  const store = openStore(file, { clock, log: { warn: m => warnings.push(m) } })
  t.after(() => store.close())
  assert.equal(store.getOwner(), null)
  assert.equal(store.getPollState().offset, 0)
  assert.ok(fs.existsSync(`${file}.corrupt-${T0}`), 'the broken file is kept for diagnosis')
  assert.equal(warnings.length, 1)
})

test(':memory: works for other modules\' tests', t => {
  const store = openStore(':memory:')
  t.after(() => store.close())
  store.kvSet('a', 1)
  assert.equal(store.kvGet('a'), 1)
})

test('unknown columns, managed columns and wrong types are rejected instead of silently dropped', t => {
  const { store } = fresh(t)
  assert.throws(() => store.setPollState({ ofset: 3 }), /no column "ofset"/)
  assert.throws(() => store.setPollState({ offset: 3 }), /setOffset/)
  assert.throws(() => store.ensureThreadLink('T1', { handle: 'K7' }), /managed by the store/)
  assert.throws(() => store.updateThreadLink('T1', { title: 'x' }), /no column "title"/)
  assert.throws(() => store.recordSent({ chat_id: 1, message_id: 1, kind: 'card', created_at: 'yesterday' }), /needs a number/)
  assert.throws(() => store.recordSent({ chat_id: 1, message_id: 1, kind: 'welcome' }), /unknown kind/)
  assert.throws(() => store.addPendingInput({ kind: 'focus', chat_id: 1 }), /unknown kind/)
  assert.throws(() => store.enqueue({ chat_id: 1, kind: 'send', payload_json: {}, state: 'sent' }), /managed/)
})

// ---- transactions ----

test('tx commits, rolls back on throw, nests as savepoints and refuses async functions', t => {
  const { store } = fresh(t)
  store.tx(() => store.kvSet('a', 1))
  assert.equal(store.kvGet('a'), 1)

  assert.throws(() => store.tx(() => {
    store.kvSet('b', 2)
    throw new Error('boom')
  }), /boom/)
  assert.equal(store.kvGet('b'), null)

  store.tx(() => {
    store.kvSet('outer', 1)
    assert.throws(() => store.tx(() => {
      store.kvSet('inner', 1)
      throw new Error('inner fails')
    }))
    store.kvSet('after', 1)
  })
  assert.equal(store.kvGet('outer'), 1)
  assert.equal(store.kvGet('inner'), null, 'only the inner savepoint was rolled back')
  assert.equal(store.kvGet('after'), 1)

  assert.throws(() => store.tx(async () => store.kvSet('async', 1)), /synchronous/)
  assert.equal(store.kvGet('async'), null, 'the synchronous part of an async fn is rolled back too')
  // The store is still usable (no transaction left open).
  store.tx(() => store.kvSet('c', 3))
  assert.equal(store.kvGet('c'), 3)
})

test('a second connection waits for the write lock, then gives up after the busy timeout', t => {
  const { store, file } = fresh(t)
  const other = openStore(file, { busyTimeoutMs: 150 })
  t.after(() => other.close())
  const started = Date.now()
  store.tx(() => {
    store.kvSet('held', 1)
    assert.throws(() => other.kvSet('blocked', 1), /locked|busy/i)
  })
  assert.ok(Date.now() - started >= 120, 'it waited instead of failing at once')
  other.kvSet('later', 1)
  assert.equal(store.kvGet('later'), 1)
})

// ---- save, then acknowledge ----

test('saveUpdates stores a batch and moves the offset past it in one step; redelivered updates are not stored twice', t => {
  const { store, file } = fresh(t)
  const first = store.saveUpdates([msg(11, 'b'), msg(10, 'a')])
  assert.equal(first.offset, 12)
  assert.deepEqual(first.fresh.map(r => r.update_id), [10, 11], 'oldest first')
  assert.equal(first.fresh[0].state, 'new')
  assert.equal(first.fresh[0].payload_json.message.text, 'a')

  // Telegram redelivers 11 (our acknowledgement had not reached it) plus a new one.
  const second = store.saveUpdates([msg(11, 'b'), msg(12, 'c')])
  assert.deepEqual(second.fresh.map(r => r.update_id), [12])
  assert.deepEqual(second.duplicates, [11])
  assert.equal(second.offset, 13)

  // A restart continues from the stored offset with the unprocessed rows still there.
  store.close()
  const again = openStore(file)
  t.after(() => again.close())
  assert.equal(again.getPollState().offset, 13)
  assert.deepEqual(again.listInbound().map(r => r.update_id), [10, 11, 12])
})

test('if storing a batch fails half-way, neither rows nor offset change (Telegram will redeliver all of it)', t => {
  const { store } = fresh(t)
  store.saveUpdates([msg(1, 'x')])
  const poisoned = { update_id: 3, message: { message_id: 9, chat: { id: 42 }, big: 1n } } // BigInt: JSON cannot store it
  assert.throws(() => store.saveUpdates([msg(2, 'y'), poisoned]))
  assert.equal(store.getPollState().offset, 2)
  assert.equal(store.getInbound(2), null)
})

test('the offset never moves backwards unless forced; empty batches change nothing', t => {
  const { store } = fresh(t)
  store.saveUpdates([msg(50, 'x')])
  assert.equal(store.setOffset(10), 51)
  assert.equal(store.saveUpdates([]).offset, 51)
  assert.equal(store.setOffset(-1, { force: true }), -1)
})

test('inbound rows carry who, where and what they reply to; state changes are compare-and-set', t => {
  const { store } = fresh(t)
  store.saveUpdates([
    msg(1, 'hi', { reply_to_message: { message_id: 77 } }),
    { update_id: 2, callback_query: { id: 'cb', from: { id: 42 }, message: { message_id: 55, chat: { id: 42 } }, data: 'v1|q|1|2' } },
    { update_id: 3, edited_message: { message_id: 101, chat: { id: 42 }, from: { id: 42 }, text: 'hi!' } },
    msg(4, 'in a topic', { is_topic_message: true, message_thread_id: 9 }),
  ])
  const reply = store.getInbound(1)
  assert.deepEqual([reply.kind, reply.from_id, reply.chat_id, reply.message_id, reply.reply_to_mid, reply.topic_id], ['message', 42, 42, 101, 77, null])
  const tap = store.getInbound(2)
  assert.deepEqual([tap.kind, tap.from_id, tap.chat_id, tap.message_id, tap.reply_to_mid], ['callback_query', 42, 42, 55, null])
  assert.equal(store.inboundByMessage(42, 101).update_id, 3, 'the edit shadows the original message')
  assert.equal(store.getInbound(4).topic_id, 9)

  assert.equal(store.transitionInbound(1, 'new', 'routed', { route_level: '3', target_thread: 'T1', batch_id: 'b1' }), true)
  assert.equal(store.transitionInbound(1, 'new', 'routed'), false, 'a second worker does not process it again')
  assert.deepEqual(store.inboundByBatch('b1').map(r => r.update_id), [1])
  assert.deepEqual(store.listInbound().map(r => r.update_id), [2, 3, 4])
})

test('describeUpdate copes with every update shape without throwing', () => {
  assert.deepEqual(describeUpdate({ update_id: 1, my_chat_member: { chat: { id: 5 }, from: { id: 6 } } }), {
    kind: 'my_chat_member', from_id: 6, chat_id: 5, message_id: null, topic_id: null, reply_to_mid: null,
  })
  assert.equal(describeUpdate({ update_id: 1 }).kind, 'unknown')
  assert.equal(describeUpdate({ update_id: 1, message: { chat: { id: 'x' } } }).chat_id, null)
})

// ---- owner and bot ----

test('owner: one at most, replaced by a new pairing, checked on user and chat', t => {
  const { store } = fresh(t)
  assert.equal(store.getOwner(), null)
  assert.equal(store.isOwner(42, 42), false)
  store.setOwner({ user_id: 42, chat_id: 42, username: 'me', paired_via: 'qr' })
  assert.equal(store.getOwner().paired_at, T0)
  assert.equal(store.isOwner(42, 42), true)
  assert.equal(store.isOwner(42, -100), false, 'right person, wrong chat (a group) is not the owner')
  assert.equal(store.isOwner(43, 42), false)
  store.setOwner({ user_id: 7, chat_id: 7, paired_via: 'import' })
  assert.equal(store.getOwner().user_id, 7)
  assert.throws(() => store.setOwner({ user_id: '7', chat_id: 7, paired_via: 'qr' }), /integers/)
  assert.equal(store.clearOwner(), true)
  assert.equal(store.getOwner(), null)
})

test('switching to a different bot drops everything that belonged to the old one', t => {
  const { store } = fresh(t)
  assert.equal(store.switchBot({ bot_id: 1, username: 'old_bot', pc_name: 'PC' }).changed, false)
  store.setOwner({ user_id: 42, chat_id: 42, paired_via: 'qr' })
  store.saveUpdates([msg(500, 'x')])
  store.recordSent({ chat_id: 42, message_id: 9, kind: 'card' })
  store.enqueue({ chat_id: 42, kind: 'send', payload_json: { text: 'x' } })
  store.ensureThreadLink('T1')
  store.updateThreadLink('T1', { topic_id: 5, topic_state: 'active' })

  assert.equal(store.switchBot({ bot_id: 1, username: 'old_bot_renamed' }).changed, false, 'same bot, new name')
  assert.equal(store.getPollState().offset, 501)

  const { changed, bot } = store.switchBot({ bot_id: 2, username: 'new_bot' })
  assert.equal(changed, true)
  assert.deepEqual([bot.bot_id, bot.username, bot.pc_name], [2, 'new_bot', 'PC'])
  assert.equal(store.getPollState().offset, 0)
  assert.equal(store.getSent(42, 9), null)
  assert.equal(store.listInbound().length, 0)
  assert.equal(store.nextOutbox(), null)
  assert.equal(store.getThreadLink('T1').topic_id, null)
  assert.ok(store.getThreadLink('T1').handle, 'handles survive: they are ours, not the bot\'s')
  assert.equal(store.getOwner().user_id, 42, 'the owner is the caller\'s decision')
})

// ---- handles ----

test('handles: two characters from the unambiguous alphabet, unique, case-insensitive lookup', t => {
  const { store } = fresh(t)
  const handles = new Set()
  for (let i = 0; i < 60; i++) {
    const link = store.ensureThreadLink(`T${i}`, { title_cache: `Thread ${i}`, provider: 'claude' })
    assert.match(link.handle, new RegExp(`^[${HANDLE_ALPHABET}]{2}$`))
    handles.add(link.handle)
  }
  assert.equal(handles.size, 60)
  const k = store.getThreadLink('T5').handle
  assert.equal(store.threadByHandle(`#${k.toLowerCase()}`).thread_id, 'T5')
  assert.equal(store.threadByHandle(` ${k} `).thread_id, 'T5')
  assert.equal(store.ensureThreadLink('T5', { title_cache: 'renamed' }).handle, k, 'a thread keeps its handle')
  assert.equal(store.getThreadLink('T5').title_cache, 'renamed')
  for (const bad of ['#K0', 'KI', 'K', '#KKKK', '', null, 7]) assert.equal(normalizeHandle(bad), null, String(bad))
})

test('a released handle stays reserved for 30 days, comes back with its thread, and is free again afterwards', t => {
  // randomInt(n) = 0 picks the first free handle, so reuse is observable.
  const { store, clock } = fresh(t, { randomInt: () => 0 })
  const first = store.ensureThreadLink('A').handle
  assert.equal(first, 'AA')
  assert.equal(store.releaseThread('A'), true)
  assert.equal(store.releaseThread('A'), false, 'releasing twice does not extend the reservation')
  assert.equal(store.threadByHandle('AA').handle_reserved_until, T0 + HANDLE_RESERVE_MS, 'old cards still resolve to the deleted thread')
  assert.equal(store.listThreadLinks().length, 0)
  assert.equal(store.listThreadLinks({ includeReleased: true }).length, 1)

  clock.advance(HANDLE_RESERVE_MS - 1)
  assert.equal(store.ensureThreadLink('B').handle, 'AB', 'still reserved one ms before the end')

  // Restored from the trash within the window: same handle, live again.
  const back = store.ensureThreadLink('A')
  assert.deepEqual([back.handle, back.handle_reserved_until], ['AA', null])

  store.releaseThread('A')
  clock.advance(HANDLE_RESERVE_MS)
  assert.equal(store.ensureThreadLink('C').handle, 'AA', 'reservation over: the handle is given out again')
  assert.equal(store.getThreadLink('A'), null)
})

test('when all 961 two-character handles are taken, a third character is used instead of failing', t => {
  const { store } = fresh(t, { randomInt: max => max - 1 })
  const size = HANDLE_ALPHABET.length ** 2
  store.tx(() => {
    for (let i = 0; i < size; i++) store.ensureThreadLink(`T${i}`)
  })
  const two = new Set(store.listThreadLinks().map(l => l.handle))
  assert.equal(two.size, size)
  const extra = store.ensureThreadLink('one-more')
  assert.equal(extra.handle.length, 3)
  assert.equal(store.threadByHandle(extra.handle).thread_id, 'one-more')
})

// ---- requests ----

test('requests: the same T3 request is not created twice, ids are never reused, first answer wins', t => {
  const { store, clock } = fresh(t)
  const a = store.openRequest({ thread_id: 'T1', source: 't3', t3_request_id: 'r1', kind: 'approval', state: 'open', allowed_decisions_json: ['accept', 'decline'] })
  assert.equal(a.created, true)
  assert.deepEqual(a.request.allowed_decisions_json, ['accept', 'decline'])
  assert.equal(a.request.blocking, true)
  assert.equal(a.request.text_answerable, false)
  const again = store.openRequest({ thread_id: 'T1', source: 't3', t3_request_id: 'r1', kind: 'approval' })
  assert.deepEqual([again.created, again.request.id], [false, a.request.id])

  // Telegram and the PC race: exactly one claim succeeds.
  assert.ok(store.claimRequest(a.request.id))
  assert.equal(store.claimRequest(a.request.id), null)
  assert.equal(store.transitionRequest(a.request.id, 'open', 'done', { resolved_by: 'pc' }), null, 'the PC lost: already claimed')
  const done = store.transitionRequest(String(a.request.id), 'claiming', 'done', { resolved_by: 'telegram', resolved_at: clock.now(), resolution_json: { decision: 'accept' } })
  assert.deepEqual([done.state, done.resolved_by, done.resolution_json.decision], ['done', 'telegram', 'accept'])

  // After retention the row is gone, but a new request never gets its id: an old card's tap cannot hit it.
  clock.advance(RETENTION.request + 1)
  store.cleanup()
  assert.equal(store.getRequest(a.request.id), null)
  const b = store.openRequest({ thread_id: 'T1', source: 't3', t3_request_id: 'r2', kind: 'question' })
  assert.ok(b.request.id > a.request.id)
})

test('open requests come oldest first; the newest open card in the chat is known', t => {
  const { store, clock } = fresh(t)
  const q1 = store.openRequest({ thread_id: 'T1', source: 't3', t3_request_id: 'a', kind: 'question', state: 'open' }).request
  clock.advance(1000)
  const q2 = store.openRequest({ thread_id: 'T1', source: 't3', t3_request_id: 'b', kind: 'question', state: 'open' }).request
  clock.advance(1000)
  const q3 = store.openRequest({ thread_id: 'T2', source: 'telegram_ask', kind: 'question', state: 'open' }).request
  assert.deepEqual(store.listOpenRequests().map(r => r.id), [q1.id, q2.id, q3.id])
  assert.deepEqual(store.listOpenRequests({ threadId: 'T1' }).map(r => r.id), [q1.id, q2.id])

  store.recordSent({ chat_id: 42, message_id: 10, kind: 'card', thread_id: 'T1', request_id: q1.id, loud: true })
  store.recordSent({ chat_id: 42, message_id: 11, kind: 'card', thread_id: 'T1', request_id: q2.id, loud: true })
  store.recordSent({ chat_id: 42, message_id: 12, kind: 'receipt', thread_id: 'T1' })
  assert.equal(store.latestOpenCard(42).message_id, 11)
  store.transitionRequest(q2.id, 'open', 'done', { resolved_by: 'pc' })
  assert.equal(store.latestOpenCard(42).message_id, 10, 'a card answered at the PC is no longer the newest open one')
  assert.deepEqual(store.listOpenRequests().map(r => r.id), [q1.id, q3.id])

  store.updateRequest(q1.id, { expires_at: T0 + 5000 })
  assert.deepEqual(store.listRequests({ state: 'open', expiresBefore: T0 + 5000 }).map(r => r.id), [q1.id])
})

// ---- sent_msg ----

test('sent messages: upsert by (chat, message), newest loud message without receipts, groups', t => {
  const { store } = fresh(t)
  store.recordSent({ chat_id: 42, message_id: 1, kind: 'card', thread_id: 'T1', loud: true, part_group: 'g', excerpt: 'Frage…' })
  store.recordSent({ chat_id: 42, message_id: 2, kind: 'card', thread_id: 'T1', loud: true, part_group: 'g' })
  store.recordSent({ chat_id: 42, message_id: 3, kind: 'receipt', thread_id: 'T2', loud: true })
  store.recordSent({ chat_id: 42, message_id: 4, kind: 'info' })
  store.recordSent({ chat_id: 99, message_id: 9, kind: 'card', loud: true })
  assert.equal(store.latestSent(42).message_id, 4)
  assert.equal(store.latestSent(42, { loud: true }).message_id, 3)
  assert.equal(store.latestSent(42, { loud: true, excludeKinds: ['receipt', 'echo'] }).message_id, 2)
  assert.deepEqual(store.listSentGroup('g').map(r => r.message_id), [1, 2])

  // A ForceReply message is remembered as such, so the router can tell "Telegram set the reply" from "user swiped".
  store.recordSent({ chat_id: 42, message_id: 4, kind: 'force_reply', request_id: 7 })
  const row = store.getSent(42, 4)
  assert.deepEqual([row.kind, row.request_id, row.loud, row.created_at], ['force_reply', 7, false, T0])
  assert.deepEqual(store.listSentForRequest(7).map(r => r.message_id), [4])
  assert.equal(store.deleteSent(42, 4), true)
  assert.equal(store.getSent(42, 4), null)
})

// ---- pending_input ----

test('pending input: a hold commits once, expired entries are invisible, lookups by message id', t => {
  const { store, clock } = fresh(t)
  const hold = store.addPendingInput({ kind: 'hold', chat_id: 42, batch_id: 'b1', target_thread: 'T1', commit_at: T0 + 5000, receipt_mid: 300 })
  const capture = store.addPendingInput({ kind: 'capture', chat_id: 42, request_id: 3, force_reply_mid: 301, expires_at: T0 + 10 * 60_000 })
  const parked = store.addPendingInput({ kind: 'parked', chat_id: 42, picker_mid: 302, candidates_json: ['T1', 'T2'], expires_at: T0 + DAY })
  assert.deepEqual(parked.candidates_json, ['T1', 'T2'])
  assert.equal(store.pendingInputByMessage(42, 301).id, capture.id)
  assert.equal(store.pendingInputByMessage(42, 302).id, parked.id)
  assert.equal(store.pendingInputByMessage(7, 302), null, 'another chat never matches')

  assert.deepEqual(store.dueHolds(), [])
  clock.advance(5000)
  assert.deepEqual(store.dueHolds().map(h => h.id), [hold.id])
  // The timer and a tap on [Verwerfen] race: one wins.
  assert.ok(store.transitionPendingInput(hold.id, 'active', 'committed'))
  assert.equal(store.transitionPendingInput(hold.id, 'active', 'discarded'), null)
  assert.deepEqual(store.dueHolds(), [])

  clock.advance(10 * 60_000)
  assert.deepEqual(store.listPendingInputs({ chatId: 42 }).map(p => p.id), [parked.id], 'the capture expired')
  assert.equal(store.pendingInputByMessage(42, 301), null)
  assert.deepEqual(store.expiredPendingInputs().map(p => p.id), [capture.id])
  assert.equal(store.listPendingInputs({ includeExpired: true, kind: 'capture' }).length, 1)
})

// ---- outbox ----

test('outbox: most important first, not before its time, dedupe replaces only queued rows', t => {
  const { store, clock } = fresh(t)
  const info = store.enqueue({ chat_id: 42, kind: 'send', payload_json: { text: 'info' } })
  const card = store.enqueue({ chat_id: 42, kind: 'send', payload_json: { text: 'card' }, priority: 1, loud: true })
  const later = store.enqueue({ chat_id: 42, kind: 'send', payload_json: { text: 'later' }, priority: 0, not_before: T0 + 60_000 })
  assert.equal(store.nextOutbox().id, card.id)
  assert.equal(store.nextOutboxAt(), T0)

  const o1 = store.enqueue({ chat_id: 42, kind: 'edit', payload_json: { text: 'overview v1' }, dedupe_key: 'overview' })
  const o2 = store.enqueue({ chat_id: 42, kind: 'edit', payload_json: { text: 'overview v2' }, dedupe_key: 'overview' })
  assert.deepEqual([o2.id, o2.deduped], [o1.id, true])
  assert.equal(store.getOutbox(o1.id).payload_json.text, 'overview v2')

  // Drain what is due now.
  const order = []
  for (let row; (row = store.nextOutbox()); ) {
    assert.ok(store.claimOutbox(row.id))
    assert.equal(store.claimOutbox(row.id), null, 'claimed once')
    order.push(row.payload_json.text)
    if (row.id === o1.id) {
      // While the overview is being sent, a newer one must not be merged into the in-flight row.
      const o3 = store.enqueue({ chat_id: 42, kind: 'edit', payload_json: { text: 'overview v3' }, dedupe_key: 'overview' })
      assert.equal(o3.deduped, false)
    }
    store.completeOutbox(row.id, [1000 + row.id])
  }
  assert.deepEqual(order, ['card', 'info', 'overview v2', 'overview v3'])
  assert.equal(store.getOutbox(card.id).state, 'sent')
  assert.deepEqual(store.getOutbox(card.id).result_mids_json, [1000 + card.id])
  assert.equal(store.getOutbox(info.id).attempts, 1)

  assert.equal(store.nextOutboxAt(), T0 + 60_000)
  clock.advance(60_000)
  assert.equal(store.nextOutbox().id, later.id)
})

test('outbox: retries wait, final failures stop, and sends interrupted by a crash are never repeated', t => {
  const { store, file } = fresh(t)
  const a = store.enqueue({ chat_id: 42, kind: 'send', payload_json: { text: 'a' }, request_id: 1 })
  const b = store.enqueue({ chat_id: 42, kind: 'send', payload_json: { text: 'b' } })
  const c = store.enqueue({ chat_id: 42, kind: 'send', payload_json: { text: 'c' } })

  store.claimOutbox(a.id)
  assert.equal(store.retryOutbox(a.id, { nextAt: T0 + 30_000, error: '429' }), true)
  assert.equal(store.nextOutbox().id, b.id, 'a waits for its 429 window')
  assert.equal(store.nextOutbox({ at: T0 + 30_000 }).id, a.id)

  store.claimOutbox(b.id)
  assert.equal(store.failOutbox(b.id, { error: 'chat not found' }), true)
  assert.equal(store.getOutbox(b.id).state, 'failed')

  // c is in flight when the process dies.
  store.claimOutbox(c.id)
  store.close()
  const reopened = openStore(file, { clock: fakeClock() })
  t.after(() => reopened.close())
  const inFlight = reopened.recoverOutbox()
  assert.deepEqual(inFlight.map(r => [r.id, r.state]), [[c.id, 'unclear']])
  assert.equal(reopened.getOutbox(c.id).state, 'unclear')
  assert.equal(reopened.nextOutbox({ at: T0 + 30_000 }).id, a.id, 'c is never offered again')
  assert.equal(reopened.retryOutbox(c.id, { nextAt: T0 }), false, 'an unclear row cannot be put back in the queue')

  // A request answered at the PC cancels its card if it has not left yet.
  assert.equal(reopened.cancelOutbox({ request_id: 1 }), 1)
  assert.equal(reopened.countOutbox('queued'), 0)
  assert.throws(() => reopened.cancelOutbox({}), /filter/)
})

// ---- pairing and strangers ----

test('pairing: a nonce or code works once and only before it expires', t => {
  const { store, clock } = fresh(t)
  store.addPairing({ nonce_hash: 'n1', code_hash: 'c1', expires_at: T0 + 10 * 60_000 })
  assert.equal(store.consumePairingNonce('nope'), null)
  const used = store.consumePairingNonce('n1')
  assert.equal(used.used_at, T0)
  assert.equal(store.consumePairingNonce('n1'), null, 'a second /start with the same link does not pair')
  assert.equal(store.consumePairingCode('c1'), null, 'the code of a used offer is dead too')

  store.addPairing({ nonce_hash: 'n2', code_hash: 'c2', expires_at: T0 + 10 * 60_000 })
  clock.advance(10 * 60_000)
  assert.equal(store.consumePairingCode('c2'), null, 'expired at exactly its expiry time')
  assert.equal(store.consumePairingCode(''), null)
  assert.equal(store.clearPairings(), 2)
})

test('pairing attempts are counted per sender and overall; strangers are grouped for the wizard', t => {
  const { store, clock } = fresh(t)
  for (let i = 0; i < 5; i++) store.recordPairAttempt({ from_id: 666, username: 'mallory', ok: false, via: 'code' })
  clock.advance(1000)
  store.recordPairAttempt({ from_id: 42, ok: false })
  store.recordPairAttempt({ from_id: 42, ok: true })
  assert.equal(store.countPairAttempts({ since: T0, fromId: 666, ok: false }), 5)
  assert.equal(store.countPairAttempts({ since: T0 }), 7)
  assert.equal(store.countPairAttempts({ since: T0 + 1000 }), 2)
  assert.equal(store.lastPairFailure({ fromId: 42 }), T0 + 1000)
  assert.equal(store.lastPairFailure({ fromId: 1 }), null)
  assert.deepEqual(store.strangerPairFailures({ since: 0, exceptFromId: 42 }), [{ from_id: 666, username: 'mallory', count: 5, last_at: T0 }])
})

test('a stranger triggers at most one hint per 24 h', t => {
  const { store, clock } = fresh(t)
  assert.deepEqual(store.noteStranger({ from_id: 666, username: 'm' }), { from_id: 666, count: 1, first_seen: T0, notify: true })
  clock.advance(DAY - 1)
  assert.equal(store.noteStranger({ from_id: 666 }).notify, false)
  clock.advance(1)
  const third = store.noteStranger({ from_id: 666 })
  assert.deepEqual([third.count, third.notify], [3, true])
  assert.equal(store.listStrangers()[0].username, 'm', 'a missing username does not erase the known one')
})

// ---- route feedback, events, kv ----

test('route feedback measures picker rate and corrections', t => {
  const { store } = fresh(t)
  store.recordRoute({ update_id: 1, level: 3, final: 'T1' })
  store.recordRoute({ update_id: 2, level: '7', final: 'T1' })
  store.recordRoute({ update_id: 3, level: '10', picker_shown: true })
  assert.equal(store.markRouteCorrected(2, 'T2'), true)
  assert.deepEqual(store.routeStats(), { total: 3, picker: 1, corrected: 1, byLevel: { 3: 1, 7: 1, 10: 1 } })
})

test('events: newest first, filterable, and a failing log write never throws into the caller', t => {
  const { store, clock } = fresh(t)
  store.logEvent({ action: 'poll.conflict', channel: 'poller', detail: { code: 409 } })
  clock.advance(1)
  store.logEvent({ action: 'request.answered', thread_id: 'T1', actor: 'telegram' })
  assert.deepEqual(store.listEvents().map(e => e.action), ['request.answered', 'poll.conflict'])
  assert.deepEqual(store.listEvents({ threadId: 'T1' }).length, 1)
  assert.deepEqual(store.listEvents({ since: T0 })[1].detail, { code: 409 })
  assert.equal(store.logEvent({ action: 'x', detail: { n: 1n } }), false)
  assert.throws(() => store.logEvent({}), /action/)
})

test('kv holds JSON values; focus fades after 15 minutes', t => {
  const { store, clock } = fresh(t)
  assert.equal(store.kvGet('missing', 'fallback'), 'fallback')
  store.kvSet('quiet', { from: '22:00', to: '07:00' })
  assert.deepEqual(store.kvGet('quiet'), { from: '22:00', to: '07:00' })
  store.kvSet('quiet', null)
  assert.equal(store.kvGet('quiet'), null)
  store.kvSet('zero', 0)
  assert.equal(store.kvGet('zero', 5), 0, 'falsy values are values, not "missing"')

  store.setFocus(42, 'T1')
  const setAt = clock.now()
  clock.advance(30 * 60_000 - 1)
  assert.equal(store.getFocus(42), 'T1')
  assert.deepEqual(store.focusHint(42), { thread_id: 'T1', set_at: setAt })
  clock.advance(1)
  assert.equal(store.getFocus(42), null)
  assert.equal(store.focusHint(42), null)
})

// ---- retention ----

test('cleanup removes only what has outlived its use', t => {
  const { store, clock } = fresh(t)
  store.saveUpdates([msg(1, 'old')])
  store.recordSent({ chat_id: 42, message_id: 1, kind: 'card' })
  const openReq = store.openRequest({ thread_id: 'T1', source: 't3', kind: 'question', state: 'open' }).request
  const closedReq = store.openRequest({ thread_id: 'T1', source: 't3', kind: 'question', state: 'expired' }).request
  const queued = store.enqueue({ chat_id: 42, kind: 'send', payload_json: {}, not_before: T0 + 365 * DAY })
  const sent = store.enqueue({ chat_id: 42, kind: 'send', payload_json: {} })
  store.claimOutbox(sent.id)
  store.completeOutbox(sent.id, [1])
  store.addPendingInput({ kind: 'parked', chat_id: 42, expires_at: T0 + DAY })
  store.addPairing({ nonce_hash: 'n', expires_at: T0 + 60_000 })
  store.recordPairAttempt({ from_id: 1, ok: false })
  store.noteStranger({ from_id: 1 })
  store.logEvent({ action: 'a' })
  store.recordRoute({ update_id: 1, level: 3 })
  store.ensureThreadLink('live')
  store.ensureThreadLink('gone')
  store.releaseThread('gone')

  // Day 6: nothing is old enough yet except the expired pairing offer (1 day after expiry).
  clock.advance(6 * DAY)
  assert.deepEqual(
    Object.fromEntries(Object.entries(store.cleanup()).filter(([, n]) => n)),
    { pairing: 1, pending_input: 1 },
  )
  // Day 8: inbound (7 d), the sent outbox row (7 d) and attempts (7 d) go.
  clock.advance(2 * DAY)
  const day8 = store.cleanup()
  assert.deepEqual([day8.inbound, day8.outbox, day8.pair_attempts, day8.sent_msg], [1, 1, 1, 0])
  assert.ok(store.getOutbox(queued.id), 'a queued row is never dropped by age')
  // Day 31: events (30 d) and the released handle (30 d).
  clock.advance(23 * DAY)
  const day31 = store.cleanup()
  assert.deepEqual([day31.events, day31.thread_link], [1, 1])
  assert.ok(store.getThreadLink('live'))
  // Day 91: sent_msg, closed requests, route feedback and strangers (90 d); open requests stay.
  clock.advance(60 * DAY)
  const day91 = store.cleanup()
  assert.deepEqual([day91.sent_msg, day91.request, day91.route_feedback, day91.strangers], [1, 1, 1, 1])
  assert.ok(store.getRequest(openReq.id))
  assert.equal(store.getRequest(closedReq.id), null)
  store.optimize()
})

test('cleanup caps the events table at its newest rows', t => {
  const { store } = fresh(t)
  const extra = 25
  store.tx(() => {
    for (let i = 0; i < RETENTION.eventsMaxRows + extra; i++) store.logEvent({ action: `e${i}` })
  })
  assert.equal(store.cleanup().events, extra)
  const rows = store.listEvents({ limit: 1 })
  assert.equal(rows[0].action, `e${RETENTION.eventsMaxRows + extra - 1}`)
})

test('a closed store refuses further transactions', () => {
  const store = openStore(':memory:')
  store.close()
  store.close()
  assert.throws(() => store.tx(() => 1), err => err instanceof StoreError && err.code === 'closed')
})
