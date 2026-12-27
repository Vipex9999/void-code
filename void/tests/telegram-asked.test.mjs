// A yes over Telegram counts only for what the answered card showed (lib/asked.mjs). The cases run through the parts
// that take part in it (notifier, outbox rows, router, responder, store) with a phone that shows what was delivered,
// so what counts here is what T3 is told in the end.
//   node --test void/tests/telegram-asked.test.mjs
import { root } from './lib/isolate.mjs'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { cardArrived } from '../features/telegram/lib/asked.mjs'
import { CB, htmlToText } from '../features/telegram/lib/render.mjs'
import { createNotifier } from '../features/telegram/lib/notifier.mjs'
import { createRequests } from '../features/telegram/lib/requests.mjs'
import { applySentLink, createResponder, RESPONDER_TEXTS, storeOutbox, toRouterPending, toRouterRequest } from '../features/telegram/lib/responder.mjs'
import { HOLD_MS, route } from '../features/telegram/lib/router.mjs'
import { openStore } from '../features/telegram/lib/store.mjs'

const NOW = Date.UTC(2026, 11, 8, 14, 30)
const MIN = 60_000
const OWNER = 4242
const BOT = 777
const ME = { id: OWNER, is_bot: false, first_name: 'V' }
const PRIVATE = { id: OWNER, type: 'private' }
const CHANGED = RESPONDER_TEXTS.de['x.changed']
const CHANGED_ANSWER = RESPONDER_TEXTS.de['x.changedAnswer']

function makeClock(start = NOW) {
  let now = start
  let seq = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimeout(fn, ms) {
      timers.set(++seq, { at: now + Math.max(0, ms), fn })
      return seq
    },
    clearTimeout: id => void timers.delete(id),
    advance(ms) {
      now += ms
      for (const [id, x] of [...timers].filter(([, x]) => x.at <= now)) {
        timers.delete(id)
        x.fn()
      }
    },
  }
}

let files = 0

/** Void Code and the phone: every row of the outbox is delivered in order, taps and texts come back as updates. */
function phone(t, { lang = 'de' } = {}) {
  const clock = makeClock()
  const file = path.join(root, `asked-${++files}.sqlite`)
  /** message id -> { text, buttons } as the phone shows it */
  const chat = new Map()
  const dispatched = []
  const toasts = []
  const plans = new Map()
  let mid = 100
  let events = 0
  let stuck = false
  let store, notifier, responder
  const t3 = {
    state: 'ready',
    fail: null,
    reads: [],
    async dispatch(cmd) {
      if (t3.fail) throw Object.assign(new Error('offline'), { code: t3.fail })
      dispatched.push(structuredClone(cmd))
      return { sequence: dispatched.length }
    },
    async getThreadProjection(threadId, fields) {
      t3.reads.push(fields)
      if (t3.fail) throw Object.assign(new Error('offline'), { code: t3.fail })
      return { runs: [], providerThreads: [], providerSessions: [], providerTurns: [], plans: [...plans.values()] }
    },
  }

  function open() {
    store = openStore(file, { clock })
    const requests = createRequests({ store, clock })
    notifier = createNotifier({
      store, requests, clock, settings: () => ({ timeZone: 'UTC', mode: 'always', liveCards: false, lang }), drawable: () => false,
      watcher: { thread: id => ({ id, title: id, provider: 'claudeAgent', live: true, status: 'running', runId: `run-${id}` }), threads: () => [] },
    })
    notifier.reportPresence({ idleSec: 600, state: 'idle' })
    responder = createResponder({ store, t3, requests, clock, lang, outbox: storeOutbox(store), getSnapshot: () => snapshot(), live: () => ({ status: 'running' }) })
    responder.start()
  }
  open()
  store.setOwner({ user_id: OWNER, chat_id: OWNER, name: 'V', paired_via: 'code' })
  store.setBot({ bot_id: BOT, username: 'void_code' })
  t.after(async () => {
    await responder.stop()
    store.close()
  })

  const snapshot = () => ({
    now: clock.now(), owner: { user_id: OWNER, chat_id: OWNER }, botId: BOT, locked: false, pinRequired: false,
    openRequests: store.listOpenRequests().map(toRouterRequest),
    requestById: id => toRouterRequest(store.getRequest(Number(id))),
    sentIndex: id => store.getSent(OWNER, id),
    handles: store.listThreadLinks().map(l => ({ ...l, project_title: l.project_name, status: 'running' })),
    pendingInputs: store.listPendingInputs({ chatId: OWNER }).map(toRouterPending),
    inboundIndex: () => null, recentInbound: [], focus: store.focusHint(OWNER), lastLoud: null,
    recentCards: store.recentSent(OWNER, { kinds: ['card'], since: clock.now() - 30 * MIN }).filter(r => r.thread_id)
      .map(r => ({ message_id: r.message_id, thread_id: r.thread_id, at: r.created_at })),
  })

  const buttons = params => (params.reply_markup?.inline_keyboard ?? []).flat()
  /** Telegram takes a row that is being sent. */
  function arrive(row) {
    const { method, params, record } = row.payload_json
    let id = null
    if (method === 'answerCallbackQuery') toasts.push(params.text ?? '')
    else if (method === 'deleteMessage') chat.delete(params.message_id)
    else if (method === 'editMessageText') chat.set(params.message_id, { text: htmlToText(params.text), buttons: buttons(params) })
    else if (method === 'sendMessage') chat.set(id = ++mid, { text: htmlToText(params.text), buttons: buttons(params), replyTo: params.reply_parameters?.message_id ?? null })
    // What the outbox and the service do with a row that went out.
    store.completeOutbox(row.id, id ? [id] : null)
    if (!id) return
    if (record) store.recordSent({ chat_id: OWNER, message_id: id, thread_id: row.thread_id, request_id: row.request_id, ...record })
    applySentLink(store, row, { messageIds: [id] })
    if (/^card:/.test(row.dedupe_key ?? '')) notifier.onCardSent(row.request_id, id)
    if (row.kind === 'card' && cardArrived(store, row, id)) notifier.refreshCard(row.request_id)
  }
  const next = () => (stuck ? null : store.nextOutbox())
  async function settle() {
    for (let i = 0; i < 6; i++) {
      // Reads and commands of the responder take a few turns.
      for (let k = 0; k < 5; k++) await responder.idle()
      for (let row = next(); row; row = next()) arrive(store.claimOutbox(row.id))
    }
  }
  async function take(update) {
    const full = { update_id: ++events, ...update }
    const out = await responder.handle(route(full, snapshot()), full)
    await settle()
    return out
  }

  const h = {
    clock, chat, dispatched, toasts, t3, settle, take, arrive,
    get store() {
      return store
    },
    /** T3's watcher reports something about a request; resolves when everything about it is out. */
    async event(type, threadId, detail) {
      clock.advance(1000)
      if (!store.getThreadLink(threadId)) store.ensureThreadLink(threadId, { provider: 'claudeAgent', project_name: 'Webshop', title_cache: `Thread ${threadId}` })
      notifier.handleEvent({ type, threadId, key: detail.key, detail: { runId: `run-${threadId}`, blocking: true, ...detail } })
      await settle()
      return h.card(detail.t3Id)
    },
    approval: (threadId, key, command, { type = 'request.opened', ...approval } = {}) =>
      h.event(type, threadId, { key: `runtime:${key}`, t3Id: key, source: 'runtime', cls: 'approval', kind: 'command', supportsFeedback: true, approval: { requestKind: 'command', prompt: command, ...approval } }),
    plan(threadId, key, markdown, { type = 'request.opened' } = {}) {
      plans.set(key, { kind: 'proposed_plan', id: key, status: 'active', markdown })
      return h.event(type, threadId, { key: `plan:${key}`, t3Id: key, source: 'plan', cls: 'plan', kind: 'plan', blocking: false, markdown })
    },
    question: (threadId, key, questions, { type = 'request.opened' } = {}) =>
      h.event(type, threadId, { key: `runtime:${key}`, t3Id: key, source: 'runtime', cls: 'question', kind: 'user_input', questions }),
    /** The agent goes on writing its plan; the watcher does not see that. */
    planGrows: (key, markdown) => plans.set(key, { ...plans.get(key), markdown }),
    request: key => store.listRequests({}).find(r => r.t3_request_id === key),
    card(key) {
      const id = h.request(key)?.card_message_id
      return id ? { id, ...chat.get(id) } : null
    },
    button(shown, label) {
      const b = shown.buttons.find(x => x.text.includes(label))
      assert.ok(b, `no button "${label}" on: ${shown.text}`)
      return b
    },
    /** A tap on the button as `shown` has it (which may be older than what the message shows now). */
    tap: (shown, label, id = `cb${++events}`) => h.press(shown.id, h.button(shown, label).callback_data, id),
    press: (messageId, data, id = `cb${++events}`) =>
      take({ callback_query: { id, from: ME, chat_instance: 'x', data, message: { message_id: messageId, date: Math.floor(NOW / 1000), chat: PRIVATE, text: '…' } } }),
    say(text, replyTo = null, edit = null) {
      const message = { message_id: edit ?? ++mid, date: Math.floor(clock.now() / 1000), chat: PRIVATE, from: ME, text }
      if (replyTo) message.reply_to_message = { message_id: replyTo, date: message.date, chat: PRIVATE, from: { id: BOT, is_bot: true, first_name: 'V' } }
      return take(edit ? { edited_message: message } : { message })
    },
    async wait(ms = HOLD_MS + 10) {
      clock.advance(ms)
      await settle()
    },
    /** Nothing reaches the phone while this is on (Telegram asked to wait, no network). */
    async stuck(on) {
      stuck = on
      await settle()
    },
    /** Void Code ends and starts again on the same database. */
    async restart(between = () => {}) {
      await responder.stop()
      store.close()
      await between()
      open()
      await settle()
    },
    decisions: () => dispatched.filter(c => c.type === 'runtime-request.respond').map(c => `${c.requestId} ${c.decision ?? JSON.stringify(c.answers)}`),
    /** Everything T3 was told that lets an agent go on. */
    allowed: () => [...h.decisions().filter(d => !/ (decline|cancel)$/.test(d)), ...dispatched.filter(c => c.sourcePlanRef).map(c => `plan ${c.sourcePlanRef.planId}`)],
  }
  return h
}

const CHANGE = { type: 'request.changed' }
const nothing = (h, why) => assert.deepEqual(h.dispatched, [], why)

/** The user got the request as it is now, with a word about what happened, and can answer that. */
async function answersTheNewOne(h, key, content, label, why, hint = CHANGED) {
  const now = h.card(key)
  assert.match(now.text, content, why)
  assert.ok(now.text.startsWith(`⚠ ${hint}`), `${why}: ${now.text}`)
  assert.equal(h.request(key).state, 'open', why)
  await h.tap(now, label)
  assert.equal(h.allowed().length, 1, `${why}: the current card can be answered`)
}

describe('nothing changed: everything as before', () => {
  test('a tap, a "ja" and "umsetzen" go through; buttons, texts and rows are the usual ones', async t => {
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test')
    const id = h.request('A').id
    assert.deepEqual(a.buttons.map(b => b.callback_data), ['accept', 'decline', 'note', 'stop'].map(c => `v1|a|${id}|${c}`))
    await h.tap(a, 'erlauben')
    assert.deepEqual(h.decisions(), ['A accept'])
    assert.deepEqual(h.toasts, ['Erlaubt'])
    assert.equal(h.t3.reads.length, 0, 'an approval costs no extra look at T3')

    const b = await h.approval('t-1', 'B', 'npm run lint')
    await h.say('ja', b.id)
    assert.deepEqual(h.decisions(), ['A accept'], 'the 5 s')
    await h.wait()
    assert.deepEqual(h.decisions(), ['A accept', 'B accept'])

    const p = await h.plan('t-1', 'P', '1. Eins')
    await h.say('umsetzen', p.id)
    await h.wait()
    assert.deepEqual(h.allowed(), ['A accept', 'B accept', 'plan P'])
    assert.deepEqual(h.store.kvGet(`telegram:asked:${id}`), null, 'nothing is written down')
  })

  test('the same request reported again, or with something the card does not show, changes nothing', async t => {
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test')
    await h.approval('t-1', 'A', 'npm test')
    await h.approval('t-1', 'A', 'npm test', { ...CHANGE, options: [{ decision: 'acceptForSession' }, { decision: 'accept' }, { decision: 'decline' }] })
    assert.deepEqual(h.card('A').buttons, a.buttons)
    assert.equal(h.card('A').text, a.text)
    await h.tap(a, 'erlauben')
    assert.deepEqual(h.decisions(), ['A accept'])
  })
})

describe('the request changed: no yes to something the user did not read', () => {
  test('within the 5 s after "ja" or "umsetzen"', async t => {
    for (const plan of [false, true]) {
      const h = phone(t)
      const show = (text, o) => (plan ? h.plan('t-1', 'A', text, o) : h.approval('t-1', 'A', text, o))
      const a = await show('npm test')
      await h.say(plan ? 'umsetzen' : 'ja', a.id)
      await show('rm -rf build', CHANGE)
      await h.wait()
      nothing(h, plan)
      assert.notEqual(h.card('A').id, a.id, 'as a new message, below the "ja"')
      await answersTheNewOne(h, 'A', /rm -rf build/, plan ? 'msetzen' : 'erlauben', `plan: ${plan}`)
    }
  })

  test('before "Erneut", when the first try did not reach T3', async t => {
    for (const change of [false, true]) {
      const h = phone(t)
      const a = await h.approval('t-1', 'A', 'npm test')
      h.t3.fail = 'offline'
      await h.say('ja', a.id)
      await h.wait()
      h.t3.fail = null
      const [failedId, failed] = [...h.chat].findLast(([, m]) => m.buttons.some(b => /Erneut/.test(b.text)))
      if (change) await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
      await h.tap({ id: failedId, ...failed }, 'Erneut')
      if (!change) {
        assert.deepEqual(h.decisions(), ['A accept'])
        continue
      }
      nothing(h)
      assert.equal(h.toasts.at(-1), CHANGED)
      assert.equal(h.chat.get(failedId).buttons.length, 0, 'it cannot be tried again')
      await answersTheNewOne(h, 'A', /rm -rf build/, 'erlauben', 'retry')
    }
  })

  test('while the changed card still waits to be sent: tap, "ja", plan', async t => {
    for (const how of ['tap', 'ja', 'plan']) {
      const h = phone(t)
      const show = (text, o) => (how === 'plan' ? h.plan('t-1', 'A', text, o) : h.approval('t-1', 'A', text, o))
      const a = await show('npm test')
      await h.stuck(true)
      await show('rm -rf build', CHANGE)
      assert.match(h.chat.get(a.id).text, /npm test/, 'the phone still shows the old one')
      if (how === 'ja') await h.say('ja', a.id)
      else await h.tap(a, how === 'plan' ? 'msetzen' : 'erlauben')
      await h.stuck(false)
      await h.wait()
      nothing(h, how)
      if (how === 'ja') {
        await answersTheNewOne(h, 'A', /rm -rf build/, 'erlauben', how)
        continue
      }
      // The card under the finger becomes the current one, so there is no second one; the tap's answer says why.
      assert.equal(h.toasts.at(-1), CHANGED)
      const now = h.card('A')
      assert.equal(now.id, a.id)
      assert.match(now.text, /rm -rf build/)
      await h.tap(now, how === 'plan' ? 'msetzen' : 'erlauben')
      assert.equal(h.allowed().length, 1, 'the changed card can be answered')
    }
  })

  test('the tap was on the old buttons, the changed card is out: the button says which of the two it was', async t => {
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test')
    const b = await h.approval('t-1', 'A', 'npm run build', CHANGE)
    const c = await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
    assert.equal(c.id, a.id)
    await h.tap(a, 'erlauben')
    await h.tap(b, 'erlauben')
    nothing(h)
    assert.deepEqual(h.toasts, [CHANGED, CHANGED])
    await h.tap(c, 'erlauben')
    assert.deepEqual(h.decisions(), ['A accept'])
  })

  test('the changed card never got out: the tap brings a new one', async t => {
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test')
    await h.stuck(true)
    await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
    h.store.failOutbox(h.store.claimOutbox(h.store.nextOutbox().id).id, { error: 'gone' })
    await h.stuck(false)
    await h.tap(a, 'erlauben')
    nothing(h)
    assert.notEqual(h.card('A').id, a.id)
    await answersTheNewOne(h, 'A', /rm -rf build/, 'erlauben', 'lost edit')
  })

  test('a "ja" on a card that was changed where it stands does not say which text it means', async t => {
    for (const plan of [false, true]) {
      const h = phone(t)
      const show = (text, o) => (plan ? h.plan('t-1', 'A', text, o) : h.approval('t-1', 'A', text, o))
      const a = await show('npm test')
      await show('rm -rf build', CHANGE)
      await h.say(plan ? 'umsetzen' : 'ja', a.id)
      await h.wait()
      nothing(h, plan)
      // On the new card it counts, by text as well.
      await h.say(plan ? 'umsetzen' : 'ja', h.card('A').id)
      await h.wait()
      assert.equal(h.allowed().length, 1)
    }
  })

  test('an older copy of the card: tap and "ja"', async t => {
    for (const how of ['tap', 'ja']) {
      const h = phone(t)
      const a = await h.approval('t-1', 'A', 'npm test')
      await h.say('ja') // a loose "ja" brings the card again (K6)
      const copy = h.card('A')
      assert.notEqual(copy.id, a.id)
      await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
      assert.match(h.chat.get(a.id).text, /npm test/, 'only the newer copy is changed')
      if (how === 'tap') await h.tap(a, 'erlauben')
      else await h.say('ja', a.id)
      await h.wait()
      nothing(h, how)
      await answersTheNewOne(h, 'A', /rm -rf build/, 'erlauben', how)
    }
    // Unchanged, both copies count, as before.
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test')
    await h.say('ja')
    await h.tap(a, 'erlauben')
    assert.deepEqual(h.decisions(), ['A accept'])
  })

  test('the request changes while its card is on the way to the phone, first card or a copy', async t => {
    for (const first of [true, false]) {
      const h = phone(t)
      if (!first) await h.approval('t-1', 'A', 'npm test')
      await h.stuck(true)
      if (first) await h.approval('t-1', 'A', 'npm test')
      else await h.say('ja')
      const row = h.store.claimOutbox(h.store.nextOutbox().id)
      assert.match(row.payload_json.params.text, /npm test/)
      await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
      h.arrive(row)
      const old = { id: h.request('A').card_message_id, ...h.chat.get(h.request('A').card_message_id) }
      assert.match(old.text, /npm test/)
      await h.tap(old, 'erlauben')
      nothing(h, first)
      await h.stuck(false)
      const now = h.card('A')
      assert.match(now.text, /rm -rf build/, 'it is brought up to date')
      await h.tap(now, 'erlauben')
      assert.deepEqual(h.decisions(), ['A accept'])
    }
  })

  test('declining, a note and stopping always work, on any card and after any change', async t => {
    for (const [label, then] of [['Ablehnen', null], ['nein', null], ['Notiz', 'lieber nicht'], ['Stopp', null]]) {
      const h = phone(t)
      const a = await h.approval('t-1', 'A', 'npm test')
      await h.stuck(true)
      await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
      if (label === 'nein') await h.say('nein', a.id)
      else await h.press(a.id, h.button(a, label).callback_data)
      await h.stuck(false)
      if (then) await h.say(then, [...h.chat.keys()].at(-1))
      await h.wait()
      if (label === 'Stopp') assert.deepEqual(h.dispatched.map(c => c.type), ['thread.stop'])
      else assert.deepEqual(h.decisions(), ['A decline'], label)
    }
    const h = phone(t)
    const p = await h.plan('t-1', 'P', '1. Eins')
    await h.plan('t-1', 'P', '1. Zwei', CHANGE)
    await h.say('mach es anders', p.id)
    assert.deepEqual(h.allowed(), [])
    assert.equal(h.dispatched.at(-1).type, 'message.dispatch', 'a wish for the plan reaches the agent')
  })

  test('an edited message: "warte" made "umsetzen" is an answer to the card it hangs on, too', async t => {
    const h = phone(t)
    const a = await h.plan('t-1', 'A', 'npm test')
    await h.say('umsetzen', a.id)
    const text = [...h.chat.keys()].at(-1) - 1
    await h.plan('t-1', 'A', 'rm -rf build', CHANGE)
    await h.say('Umsetzen!', a.id, text)
    await h.wait()
    nothing(h)
    await answersTheNewOne(h, 'A', /rm -rf build/, 'msetzen', 'edit')
  })
})

describe('around it', () => {
  test('several open requests: a change of one does not touch the other', async t => {
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test')
    const b = await h.approval('t-1', 'B', 'npm run lint')
    await h.say('ja', b.id)
    await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
    await h.wait()
    assert.deepEqual(h.decisions(), ['B accept'])
    await h.tap(a, 'erlauben')
    assert.deepEqual(h.decisions(), ['B accept'])
    await h.tap(h.card('A'), 'erlauben')
    assert.deepEqual(h.decisions(), ['B accept', 'A accept'])
  })

  test('Void Code starts again between the "ja" and the sending', async t => {
    for (const how of ['same', 'changedBefore', 'changedMeanwhile']) {
      const h = phone(t)
      const a = await h.approval('t-1', 'A', 'npm test')
      await h.say('ja', a.id)
      if (how === 'changedBefore') await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
      await h.restart()
      // After a start the watcher reports what is open as opened, not as changed.
      if (how === 'changedMeanwhile') await h.approval('t-1', 'A', 'rm -rf build')
      if (how === 'changedMeanwhile') assert.match(h.chat.get(a.id).text, /rm -rf build/, 'the card on the phone follows')
      await h.wait()
      if (how === 'same') {
        assert.deepEqual(h.decisions(), ['A accept'])
        continue
      }
      nothing(h, how)
      await answersTheNewOne(h, 'A', /rm -rf build/, 'erlauben', how)
    }
  })

  test('a tap that arrives twice: once is once, and after a change the second one counts for nothing', async t => {
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test')
    await h.tap(a, 'erlauben', 'cb-1')
    await h.tap(a, 'erlauben', 'cb-1')
    assert.deepEqual(h.decisions(), ['A accept'])

    const b = await h.approval('t-1', 'B', 'npm test')
    h.t3.fail = 'offline'
    await h.tap(b, 'erlauben', 'cb-2')
    h.t3.fail = null
    await h.approval('t-1', 'B', 'rm -rf build', CHANGE)
    await h.tap(b, 'erlauben', 'cb-2')
    assert.deepEqual(h.decisions(), ['A accept'])
  })

  test('"for this session" is never given from here, whatever a button claims', async t => {
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test', { options: [{ decision: 'acceptForSession' }, { decision: 'accept' }, { decision: 'decline' }] })
    assert.ok(!a.buttons.some(b => /acceptForSession|acceptAlways/.test(b.callback_data)))
    for (const choice of ['acceptForSession', 'acceptAlways', 'accept.', 'accept.x', 'accept.accept']) {
      assert.equal((await h.press(a.id, `v1|${CB.approval}|${h.request('A').id}|${choice}`)).action === 'decided', false, choice)
    }
    nothing(h)
  })

  test('a plan the agent is still writing: T3 is asked once more, the user gets the whole plan first', async t => {
    for (const how of ['tap', 'text']) {
      const h = phone(t)
      const p = await h.plan('t-1', 'P', '1. Tests schreiben')
      h.planGrows('P', '1. Tests schreiben\n2. Datenbank leeren')
      if (how === 'tap') await h.tap(p, 'msetzen')
      else await h.say('umsetzen', p.id)
      await h.wait()
      nothing(h, how)
      assert.deepEqual(h.t3.reads, [['plans']])
      await answersTheNewOne(h, 'P', /Datenbank leeren/, 'msetzen', how)
    }
  })

  test('a plan while T3 cannot be reached: nothing is accepted unseen, "Erneut" stays', async t => {
    const h = phone(t)
    const p = await h.plan('t-1', 'P', '1. Eins')
    h.t3.fail = 'offline'
    await h.say('umsetzen', p.id)
    await h.wait()
    h.t3.fail = null
    nothing(h)
    assert.equal(h.request('P').state, 'open')
    const [id, failed] = [...h.chat].findLast(([, m]) => m.buttons.some(b => /Erneut/.test(b.text)))
    await h.tap({ id, ...failed }, 'Erneut')
    assert.deepEqual(h.allowed(), ['plan P'])
  })

  test('questions: old options, a held number, an own answer and earlier steps do not answer a changed question', async t => {
    const ask = (...texts) => texts.map((text, i) => ({ id: `q${i + 1}`, header: '', question: text, options: [{ label: 'Behalten', description: '' }, { label: `Löschen ${text}`, description: '' }] }))
    const old = ask('Logs?', 'Cache?')
    const now = ask('Konto?', 'Backups?')
    for (const how of ['tap', 'number', 'own', 'step', 'free']) {
      const h = phone(t)
      const q = await h.question('t-1', 'Q', old)
      if (how === 'own') await h.tap(q, 'Eigene')
      if (how === 'step') {
        await h.tap(q, 'Löschen Logs')
        assert.match(h.card('Q').text, /Cache/)
      }
      const shown = h.card('Q')
      await h.question('t-1', 'Q', now, CHANGE)
      if (how === 'tap') await h.tap(q, 'Löschen')
      if (how === 'step') await h.tap(shown, 'Löschen')
      if (how === 'number') await h.say('2', q.id)
      if (how === 'own') await h.say('alles weg', [...h.chat.keys()].at(-1))
      if (how === 'free') await h.say('alles weg')
      await h.wait()
      nothing(h, how)
      assert.equal(h.request('Q').step_index, 0, 'it starts over')
      assert.equal(h.request('Q').answers_json, null)
      const card = h.card('Q')
      assert.match(card.text, /Konto/)
      if (['number', 'own', 'free'].includes(how)) assert.ok(card.text.startsWith(`⚠ ${CHANGED_ANSWER}`), card.text)
      else assert.equal(h.toasts.at(-1), CHANGED_ANSWER)
      await h.tap(card, 'Löschen')
      assert.match(h.card('Q').text, /Backups/)
      await h.tap(h.card('Q'), 'Behalten')
      assert.deepEqual(h.decisions(), ['Q {"q1":"Löschen Konto?","q2":"Behalten"}'], how)
    }
  })

  test('a question answered by just writing: once its new card is out, that counts again', async t => {
    const h = phone(t)
    const q = text => [{ id: 'q1', header: '', question: text, options: [] }]
    await h.question('t-1', 'Q', q('Wie heißt der Zweig?'))
    await h.question('t-1', 'Q', q('Wie heißt die Tabelle?'), CHANGE)
    await h.say('alt')
    await h.wait()
    nothing(h)
    await h.say('neu')
    await h.wait()
    assert.deepEqual(h.decisions(), ['Q {"q1":"neu"}'])
  })

  test('what 0.1.16-void.9 left behind: its cards count, its changed cards and its held "ja" do not', async t => {
    const h = phone(t)
    const a = await h.approval('t-1', 'A', 'npm test')
    const b = await h.approval('t-1', 'B', 'npm run lint')
    const c = await h.approval('t-1', 'C', 'npm run build')
    await h.approval('t-1', 'C', 'rm -rf build', CHANGE)
    await h.say('ja', b.id)
    await h.restart(() => {
      // That version wrote neither the tags nor the list.
      const db = new DatabaseSync(path.join(root, `asked-${files}.sqlite`))
      db.exec(`DELETE FROM kv WHERE key GLOB 'telegram:asked:*'`)
      db.exec(`UPDATE outbox SET payload_json = json_remove(payload_json, '$.asked')`)
      db.exec(`UPDATE pending_input SET candidates_json = json_remove(candidates_json, '$.asked')`)
      db.close()
    })
    await h.wait()
    assert.deepEqual(h.decisions(), [], 'nobody can say what the held "ja" was for')
    assert.match(h.card('B').text, /npm run lint/)
    await h.tap(a, 'erlauben')
    assert.deepEqual(h.decisions(), ['A accept'])
    await h.tap(c, 'erlauben')
    assert.deepEqual(h.decisions(), ['A accept'])
    await h.tap(h.card('C'), 'erlauben')
    assert.deepEqual(h.decisions(), ['A accept', 'C accept'])
  })

  test('the list of older cards goes with the request', async t => {
    const h = phone(t)
    await h.approval('t-1', 'A', 'npm test')
    await h.approval('t-1', 'A', 'rm -rf build', CHANGE)
    const key = `telegram:asked:${h.request('A').id}`
    h.store.cleanup()
    assert.ok(h.store.kvGet(key), 'as long as the request is there')
    await h.tap(h.card('A'), 'Ablehnen')
    h.clock.advance(100 * 24 * 60 * MIN)
    h.store.cleanup()
    assert.equal(h.store.kvGet(key), null)
  })
})
