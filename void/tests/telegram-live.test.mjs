// Live cards (D1, D2): one silent card per running thread while the user is away, edited at most every 15 s,
// deleted when the thread needs the user, finishes, or the user is back at the PC.

import './lib/isolate.mjs'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createLiveCards, currentSteps, LIVE_TIMING, LIVE_KV } from '../features/telegram/lib/livecards.mjs'
import { decodeCallback } from '../features/telegram/lib/render.mjs'

const OWNER = 4242
const T0 = Date.UTC(2026, 11, 16, 12, 0, 0)
const SEC = 1000
const MIN = 60 * SEC
const tick = () => new Promise(r => setImmediate(r))

function setup({ settings = {}, involved = () => true, plans, viaTelegram } = {}) {
  let t = T0
  const clock = { now: () => t }
  const store = openStore(':memory:', { clock })
  store.setOwner({ user_id: OWNER, chat_id: OWNER, name: 'V', paired_via: 'qr' })
  let where = 'away'
  const views = new Map()
  const live = createLiveCards({
    store, clock,
    owner: () => store.getOwner(),
    settings: () => ({ liveCards: true, mode: 'away', lang: 'de', view: 'flat', mutedUntil: null, ...settings }),
    presence: () => where,
    threads: () => [...views.values()],
    plans,
    threadRef: (id, link) => ({ provider: 'claudeAgent', title: link?.title_cache ?? id, project: 'Webshop', handle: link?.handle ?? null }),
    involved,
    viaTelegram,
    put: row => store.enqueue(row),
  })
  const run = (id, fields = {}) => {
    store.ensureThreadLink(id, { provider: 'claudeAgent', title_cache: `Thread ${id}` })
    views.set(id, { id, live: true, status: 'running', runId: `run-${id}`, runStartedAt: t, openKeys: [], ...fields })
  }
  const rows = () => {
    const out = []
    for (let id = 1; id < 300; id++) {
      const r = store.getOutbox(id)
      if (r) out.push(r)
    }
    return out
  }
  const queued = () => rows().filter(r => r.state === 'queued')
  let mid = 900
  /** Sends a queued live row like the outbox and reports it. */
  const deliver = row => {
    assert.ok(store.claimOutbox(row.id))
    const m = row.payload_json.method === 'sendMessage' ? ++mid : null
    store.completeOutbox(row.id, m ? [m] : null)
    live.onSent(row, { messageIds: m ? [m] : [] })
    return m
  }
  return {
    store, live, views, run, rows, queued, deliver,
    advance: ms => { t += ms },
    now: () => t,
    here: () => { where = 'here' },
    away: () => { where = 'away' },
  }
}

describe('live cards', () => {
  test('a run of 20 s while away gets one silent card with the runtime and [■ Stopp] [📋 Übersicht]', () => {
    const h = setup()
    h.run('t-1')
    h.live.update(h.now())
    assert.equal(h.queued().length, 0, 'not for a run that just started')
    h.advance(LIVE_TIMING.startAfterMs)
    h.live.update(h.now())
    const [row] = h.queued()
    assert.equal(row.kind, 'live')
    assert.equal(row.payload_json.method, 'sendMessage')
    assert.equal(row.payload_json.params.disable_notification, true)
    assert.equal(row.loud, false)
    assert.equal(row.payload_json.record.kind, 'live')
    assert.match(row.payload_json.params.text, /^▶ <b>Thread t-1<\/b> · unter 1 min\n🟠 Claude · Webshop · #[A-Z0-9]{2}$/)
    const buttons = row.payload_json.params.reply_markup.inline_keyboard.flat().map(b => decodeCallback(b.callback_data))
    const handle = h.store.getThreadLink('t-1').handle
    assert.deepEqual(buttons.map(b => b.choice), [`s${handle}`, 'show'])
    h.live.update(h.now())
    assert.equal(h.queued().length, 1, 'one card, not one per tick')
  })

  test('nothing at the PC, with the setting off, while muted, for a thread that waits, or one whose finish would not reach the phone', () => {
    for (const [why, opts, fields, act] of [
      ['here', {}, {}, h => h.here()],
      ['off', { settings: { liveCards: false } }, {}, null],
      ['muted', { settings: { mutedUntil: T0 + 60 * MIN } }, {}, null],
      ['waiting', {}, { status: 'waiting' }, null],
      ['open request', {}, { openKeys: ['runtime:q'] }, null],
      ['subagent', {}, { subagent: true }, null],
      ['not involved', { involved: () => false }, {}, null],
    ]) {
      const h = setup(opts)
      h.run('t-1', fields)
      act?.(h)
      h.advance(MIN)
      h.live.update(h.now())
      assert.equal(h.queued().length, 0, why)
    }
  })

  test('a run started from Telegram gets its card while the PC still counts the user as here; others do not', () => {
    const h = setup({ viaTelegram: v => v.id === 't-phone' })
    h.here()
    h.run('t-phone')
    h.run('t-desk')
    h.advance(MIN)
    h.live.update(h.now())
    assert.deepEqual(h.queued().map(r => r.thread_id), ['t-phone'])
    const broken = setup({ viaTelegram: () => { throw new Error('boom') } })
    broken.here()
    broken.run('t-1')
    broken.advance(MIN)
    broken.live.update(broken.now())
    assert.equal(broken.queued().length, 0, 'a failing check counts as not from Telegram')
  })

  test('the card is edited when it changes, at most every 15 s, and an edit never rings', () => {
    const h = setup()
    h.run('t-1')
    h.advance(30 * SEC)
    h.live.update(h.now())
    const mid = h.deliver(h.queued()[0])
    h.advance(31 * SEC) // the runtime now reads "1 min"
    h.live.update(h.now())
    const [edit] = h.queued()
    assert.equal(edit.payload_json.method, 'editMessageText')
    assert.equal(edit.payload_json.params.message_id, mid)
    assert.equal(edit.payload_json.params.disable_notification, undefined)
    assert.match(edit.payload_json.params.text, /^▶ <b>Thread t-1<\/b> · 1 min\n/)
    h.deliver(edit)
    h.advance(5 * SEC)
    h.live.update(h.now())
    assert.equal(h.queued().length, 0, 'nothing changed')
  })

  test('the task list comes from T3 (Claude\'s tasks, Codex\' plan) and shows the current step', async () => {
    const steps = [
      { id: 'a', text: 'Middleware umbauen', status: 'completed' },
      { id: 'b', text: 'Tests anpassen', status: 'running' },
      { id: 'c', text: 'Doku', status: 'pending' },
    ]
    let calls = 0
    const h = setup({ plans: async () => (calls++, { plans: [{ kind: 'todo_list', runId: 'run-t-1', status: 'active', steps }], runs: [{ id: 'run-t-1', ordinal: 1 }] }) })
    h.run('t-1')
    h.advance(30 * SEC)
    h.live.update(h.now())
    await tick()
    h.deliver(h.queued()[0])
    h.advance(16 * SEC)
    h.live.update(h.now())
    const [edit] = h.queued()
    assert.match(edit.payload_json.params.text, /▰▰▱▱▱ Schritt 2 von 3/)
    assert.match(edit.payload_json.params.text, /✓ Middleware umbauen\n▸ <b>Tests anpassen<\/b>\n◦ Doku/)
    await tick()
    assert.equal(calls, 2, 'read again after 15 s, not on every tick')
    assert.deepEqual(h.live.progress('t-1'), { done: 1, total: 3 }, 'the overview picture can show it too')
    assert.equal(h.live.progress('t-2'), null)
  })

  test('the overview counts the tasks of this run, not what Claude\'s list has done since yesterday', async () => {
    const old = { id: 'task-1', text: 'Gestern', status: 'completed' }
    const projections = [
      { runs: [{ id: 'run-0', ordinal: 1 }, { id: 'run-t-1', ordinal: 2 }], plans: [{ kind: 'todo_list', runId: 'run-0', steps: [old] }, { kind: 'todo_list', runId: 'run-t-1', steps: [old, { id: 'task-2', text: 'Heute', status: 'running' }] }] },
      { runs: [{ id: 'run-0', ordinal: 1 }, { id: 'run-t-1', ordinal: 2 }], plans: [{ kind: 'todo_list', runId: 'run-0', steps: [{ id: 'task-1', text: 'Liegen geblieben', status: 'pending' }] }] },
    ]
    for (const [i, expected] of [{ done: 0, total: 1 }, null].entries()) {
      const h = setup({ plans: async () => projections[i] })
      h.run('t-1')
      h.advance(30 * SEC)
      h.live.update(h.now())
      await tick()
      assert.deepEqual(h.live.progress('t-1'), expected)
    }
  })

  test('tasks go out with their secrets hidden, and stay on the PC with "Inhalt bleibt am PC", for the thread or for all', async () => {
    const steps = [{ id: 'a', text: 'Passwort: blaueWiese eintragen', status: 'running' }, { id: 'b', text: 'Doku', status: 'pending' }]
    const plans = async () => ({ plans: [{ kind: 'todo_list', runId: 'run-t-1', status: 'active', steps }], runs: [{ id: 'run-t-1', ordinal: 1 }] })
    const textWith = async (settings, detail) => {
      const h = setup({ plans, settings })
      h.run('t-1')
      if (detail) h.store.updateThreadLink('t-1', { detail })
      h.advance(30 * SEC)
      h.live.update(h.now())
      await tick()
      h.deliver(h.queued()[0])
      h.advance(16 * SEC)
      h.live.update(h.now())
      return h.queued()[0].payload_json.params.text
    }
    assert.match(await textWith({ detail: 'summary' }), /▸ <b>Passwort: •••• eintragen<\/b>\n◦ Doku/)
    for (const [settings, detail] of [[{ detail: 'hint' }, null], [{ detail: 'summary' }, 'hint']]) {
      const text = await textWith(settings, detail)
      assert.match(text, /Schritt 1 von 2/)
      assert.ok(!/eintragen|Doku/.test(text), text)
    }
    assert.match(await textWith({ detail: 'hint' }, 'full'), /Doku/)
  })

  test('D2: retired before the thread\'s next card; a card not sent yet is cancelled, one in flight deleted on arrival', () => {
    const h = setup()
    h.run('t-1')
    h.run('t-2')
    h.run('t-3')
    h.advance(30 * SEC)
    h.live.update(h.now())
    const [r1, r2, r3] = h.queued()
    const mid1 = h.deliver(r1)
    assert.ok(h.store.claimOutbox(r2.id), 'r2 is in flight')
    assert.equal(h.live.retire('t-1'), true)
    const del = h.queued().find(r => r.payload_json.method === 'deleteMessage')
    assert.equal(del.payload_json.params.message_id, mid1)
    assert.equal(del.kind, 'live')
    h.live.retire('t-3')
    assert.equal(h.store.getOutbox(r3.id).state, 'cancelled', 'never sent at all')
    h.live.retire('t-2')
    h.store.completeOutbox(r2.id, [777])
    h.live.onSent(r2, { messageIds: [777] })
    assert.ok(h.queued().some(r => r.payload_json.method === 'deleteMessage' && r.payload_json.params.message_id === 777))
    assert.equal(h.live.retire('t-1'), false, 'nothing left to retire')
  })

  test('back at the PC every card goes; a new run of the thread gets a new card', () => {
    const h = setup()
    h.run('t-1')
    h.advance(30 * SEC)
    h.live.update(h.now())
    const mid = h.deliver(h.queued()[0])
    h.views.get('t-1').runId = 'run-2'
    h.live.update(h.now())
    const q = h.queued()
    assert.ok(q.some(r => r.payload_json.method === 'deleteMessage' && r.payload_json.params.message_id === mid))
    const fresh = q.find(r => r.payload_json.method === 'sendMessage')
    assert.ok(fresh, 'the new run has its own card')
    const mid2 = h.deliver(fresh)
    h.here()
    h.live.update(h.now())
    assert.ok(h.queued().some(r => r.payload_json.method === 'deleteMessage' && r.payload_json.params.message_id === mid2))
    assert.deepEqual(h.live.cards(), [])
  })

  test('at most five, newest runs first', () => {
    const h = setup()
    for (let i = 1; i <= 7; i++) {
      h.run(`t-${i}`)
      h.advance(SEC)
    }
    h.advance(30 * SEC)
    h.live.update(h.now())
    assert.deepEqual(h.live.cards().map(c => c.threadId).sort(), ['t-3', 't-4', 't-5', 't-6', 't-7'])
  })

  test('a card that cannot be edited is replaced; a failed send waits a minute before the next try', () => {
    const h = setup()
    h.run('t-1')
    h.advance(30 * SEC)
    h.live.update(h.now())
    const mid = h.deliver(h.queued()[0])
    h.advance(31 * SEC)
    h.live.update(h.now())
    const [edit] = h.queued()
    h.store.claimOutbox(edit.id)
    h.live.onFailed(edit)
    assert.ok(h.queued().some(r => r.payload_json.method === 'deleteMessage' && r.payload_json.params.message_id === mid))
    h.live.update(h.now())
    const send = h.queued().find(r => r.payload_json.method === 'sendMessage')
    assert.ok(send, 'sent again')
    h.store.claimOutbox(send.id)
    h.live.onFailed(send)
    h.live.update(h.now())
    assert.ok(!h.queued().some(r => r.payload_json.method === 'sendMessage'), 'not right away')
    h.advance(LIVE_TIMING.retryAfterMs)
    h.live.update(h.now())
    assert.ok(h.queued().some(r => r.payload_json.method === 'sendMessage'))
  })

  test('cards a previous start left behind are deleted on start', () => {
    const h = setup()
    h.store.kvSet(LIVE_KV, [{ threadId: 't-9', chatId: OWNER, mid: 55 }])
    h.live.start()
    assert.ok(h.queued().some(r => r.payload_json.method === 'deleteMessage' && r.payload_json.params.message_id === 55))
    assert.equal(h.store.kvGet(LIVE_KV, null), null)
  })

  test('currentSteps: the run\'s own todo list, else an unfinished one of an earlier run', () => {
    const runs = [{ id: 'r1', ordinal: 1 }, { id: 'r2', ordinal: 2 }]
    const done = { kind: 'todo_list', runId: 'r1', status: 'completed', steps: [{ text: 'a', status: 'completed' }] }
    const open = { kind: 'todo_list', runId: 'r1', status: 'active', steps: [{ text: 'b', status: 'in_progress' }] }
    const mine = { kind: 'todo_list', runId: 'r2', status: 'active', steps: [{ text: 'c', status: 'running' }] }
    assert.deepEqual(currentSteps({ plans: [open, mine], runs }, 'r2'), [{ text: 'c', status: 'running' }])
    assert.deepEqual(currentSteps({ plans: [done, open], runs }, 'r2'), [{ text: 'b', status: 'pending' }])
    assert.equal(currentSteps({ plans: [done], runs }, 'r2'), null)
    assert.equal(currentSteps({ plans: [{ kind: 'proposed_plan', markdown: 'x' }] }, 'r2'), null)
    assert.equal(currentSteps(null, 'r2'), null)
  })
})
