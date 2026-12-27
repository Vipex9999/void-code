// Telegram: lib/responder.mjs (routed decisions → T3 commands, receipts, holds, picker, asks) and lib/commands.mjs
// (bot commands in German and English, plan acceptance 15). The router decides, these modules act, so every test
// goes update → route() → responder.handle() and then looks at what T3 received and what the outbox would send.
// The last tests run the same path against the fake T3 server (real t3client) and the fake Bot API (real botapi).
//   node --test void/tests/telegram-responder.test.mjs
import './lib/isolate.mjs'
import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openStore } from '../features/telegram/lib/store.mjs'
import { route, HOLD_MS, UNDO_WINDOW_MS, PARK_NUDGE_MS } from '../features/telegram/lib/router.mjs'
import { T3Error, createT3Client } from '../features/telegram/lib/t3client.mjs'
import { createBotApi } from '../features/telegram/lib/botapi.mjs'
import { createOutbox } from '../features/telegram/lib/outbox.mjs'
import { encodeCallback, decodeCallback, CB } from '../features/telegram/lib/render.mjs'
import { createPairing, createMemoryPairingRepo } from '../features/telegram/lib/pairing.mjs'
import {
  createResponder, chooseDelivery, buildAnswers, answerLabels, composeAgentText, mergeContents, toRouterPending,
  toRouterRequest, storeOutbox, outboxSink, applySentLink, linkKey, HOLD_LATE_MS,
} from '../features/telegram/lib/responder.mjs'
import { createCommands, parseMute, pairingReply, KV } from '../features/telegram/lib/commands.mjs'
import { createRequests } from '../features/telegram/lib/requests.mjs'
import { createNotifier } from '../features/telegram/lib/notifier.mjs'
import { requestKey } from '../features/telegram/lib/watcher.mjs'
import { startFakeBotApi } from './fixtures/telegram/fake-bot-api.mjs'
import { createFakeT3 } from './fixtures/telegram/fake-t3.mjs'

// ─── fixtures ────────────────────────────────────────────────────────────────────────────────────────────────────

const NOW = Date.UTC(2026, 11, 8, 14, 30)
const MIN = 60_000
const OWNER = 4242
const BOT = 777
const CHAT = { id: OWNER, type: 'private' }
const ME = { id: OWNER, is_bot: false, first_name: 'V' }
const BOT_USER = { id: BOT, is_bot: true, first_name: 'Void Code' }
const sec = ms => Math.floor(ms / 1000)

const OPTIONS = [
  { label: 'Ja, alle sofort (empfohlen)', value: 'all' },
  { label: 'Nur inaktive, älter als 30 Tage' },
  { label: 'Nein, beibehalten' },
]

const CLAUDE_CAPS = { supportsActiveSteering: true, supportsQueuedMessages: true, supportsInterrupt: true, supportsSteeringByInterruptRestart: true }
// ACP (Gemini & co.): cannot steer a live turn, only interrupt-and-restart; K13 wants a queue then, not a restart.
const ACP_CAPS = { supportsActiveSteering: false, supportsQueuedMessages: true, supportsInterrupt: true, supportsSteeringByInterruptRestart: true }

function running(threadId, caps, { runStatus = 'running', userMessageId = 'm-0', extraRuns = [] } = {}) {
  return {
    thread: { id: threadId },
    runs: [{ id: 'run-1', status: runStatus, providerThreadId: 'pt-1', userMessageId }, ...extraRuns],
    providerThreads: [{ id: 'pt-1', providerSessionId: 'ps-1' }],
    providerSessions: [{ id: 'ps-1', capabilities: { turns: caps } }],
    providerTurns: [],
  }
}
const idle = threadId => ({ thread: { id: threadId }, runs: [{ id: 'run-0', status: 'completed' }], providerThreads: [], providerSessions: [], providerTurns: [] })

/** A clock whose timers fire only when the test advances it. */
function makeClock(start) {
  let now = start
  let seq = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = ++seq
      timers.set(id, { at: now + Math.max(0, ms), fn })
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    advance(ms) {
      now += ms
      for (;;) {
        const due = [...timers].filter(([, x]) => x.at <= now).sort((a, b) => a[1].at - b[1].at)
        if (!due.length) break
        for (const [id, x] of due) {
          timers.delete(id)
          x.fn()
        }
      }
    },
    timers,
  }
}

/** A T3 stand-in that records commands; rules make matching commands fail like T3 would. */
function fakeT3() {
  const rules = []
  const t3 = {
    state: 'ready',
    dispatched: [],
    projections: new Map(),
    fail(match, error, { once = false } = {}) {
      rules.push({ match, error, once })
    },
    async dispatch(cmd) {
      t3.dispatched.push(structuredClone(cmd))
      const rule = rules.find(r => r.match(cmd))
      if (rule) {
        if (rule.once) rules.splice(rules.indexOf(rule), 1)
        throw typeof rule.error === 'function' ? rule.error(cmd) : rule.error
      }
      return { sequence: t3.dispatched.length }
    },
    async getThreadProjection(threadId) {
      const p = t3.projections.get(threadId)
      if (!p) throw new T3Error('rejected', `Thread ${threadId} was not found.`)
      return structuredClone(p)
    },
    of: type => t3.dispatched.filter(c => c.type === type),
  }
  return t3
}

const rejected = (message, detail) => new T3Error('rejected', message, { detail: detail ?? message })

/**
 * An outbox that "sends" at once: every item gets the next message id, sent_msg rows and link columns are written
 * the way the real outbox must do it. Tests read `items` to see what would reach Telegram.
 */
function instantOutbox(store) {
  let mid = 9000
  const items = []
  return {
    items,
    enqueue(item) {
      const out = { ...item }
      if (item.method === 'sendMessage' || item.method === 'sendDocument') out.mid = ++mid
      items.push(out)
      if (out.mid && item.record) store.recordSent({ chat_id: item.chatId, message_id: out.mid, ...item.record })
      if (out.mid && item.link) {
        if (item.link.table === 'request') store.updateRequest(item.link.id, { [item.link.field]: out.mid })
        else store.updatePendingInput(item.link.id, { [item.link.field]: out.mid })
      }
      return { id: items.length, deduped: false }
    },
    of: method => items.filter(i => i.method === method),
    texts: () => items.filter(i => i.method === 'sendMessage' || i.method === 'editMessageText').map(i => i.params.text),
    last: method => items.filter(i => i.method === method).at(-1),
  }
}

function setup({ lang = 'de', pinRequired = false, withPairing = false } = {}) {
  const clock = makeClock(NOW)
  const store = openStore(':memory:', { clock })
  store.setOwner({ user_id: OWNER, chat_id: OWNER, name: 'V', paired_via: 'qr' })
  store.setBot({ bot_id: BOT, username: 'void_test_bot' })
  const t3 = fakeT3()
  const outbox = instantOutbox(store)
  const live = {}
  const inbound = new Map()
  let commands
  const pairing = withPairing ? createPairing({ repo: createMemoryPairingRepo(), clock }) : undefined
  const responder = createResponder({
    store, t3, outbox, clock, lang, getSnapshot: () => snapshot(), live: id => live[id] ?? null,
    commands: { handle: (...a) => commands.handle(...a) }, pinRequired: () => pinRequired,
  })
  commands = createCommands({
    store, t3, responder, outbox, clock, lang, pairing, live: id => live[id] ?? null,
    status: () => ({ pcName: 'Werkbank', presence: 'away', mode: 'away', quiet: { from: '22:00', to: '07:00' } }),
  })

  function thread(id, fields = {}, liveFields = {}) {
    const link = store.ensureThreadLink(id, { provider: 'claudeAgent', project_name: 'Webshop', title_cache: `Thread ${id}`, ...fields })
    live[id] = { status: 'idle', last_activity_at: clock.now(), ...liveFields }
    return link
  }

  let nextMid = 100
  let nextUpdate = 1
  let nextCb = 1
  let cardMid = 500

  function openRequest(threadId, row, { card = true } = {}) {
    const { request } = store.openRequest({ thread_id: threadId, source: 'runtime', t3_request_id: `rq-${nextUpdate}-${cardMid}`, ...row })
    const mid = card ? ++cardMid : null
    store.transitionRequest(request.id, 'created', 'open', { card_message_id: mid })
    if (mid) store.recordSent({ chat_id: OWNER, message_id: mid, kind: 'card', thread_id: threadId, request_id: request.id, loud: true })
    return store.getRequest(request.id)
  }
  const question = (threadId, questions = [{ id: 'q1', header: 'Tokens', question: 'Sollen die alten Tokens ungültig werden?', options: OPTIONS }], extra = {}) =>
    openRequest(threadId, { kind: 'user_input', steps_json: questions, text_answerable: true, ...extra })
  const approval = (threadId, extra = {}) =>
    openRequest(threadId, { kind: 'command', steps_json: { command: 'npm run db:migrate', cwd: 'D:/work', supportsFeedback: true }, allowed_decisions_json: ['accept', 'decline'], ...extra })
  const plan = (threadId, extra = {}) =>
    openRequest(threadId, { source: 'plan', kind: 'plan', t3_request_id: 'plan-1', steps_json: { markdown: '1. A\n2. B' }, ...extra })

  function snapshot() {
    return {
      now: clock.now(),
      owner: { user_id: OWNER, chat_id: OWNER },
      botId: BOT,
      locked: !!store.kvGet(KV.locked, null),
      pinRequired,
      openRequests: store.listOpenRequests().map(toRouterRequest),
      requestById: id => toRouterRequest(store.getRequest(id)),
      sentIndex: mid => store.getSent(OWNER, mid),
      handles: store.listThreadLinks().map(l => ({ ...l, project_title: l.project_name, ...(live[l.thread_id] ?? {}) })),
      pendingInputs: store.listPendingInputs({ chatId: OWNER }).map(toRouterPending),
      inboundIndex: mid => inbound.get(mid) ?? null,
      recentInbound: [],
      focus: store.focusHint(OWNER),
      lastLoud: null,
      recentCards: store.recentSent(OWNER, { kinds: ['card'], since: clock.now() - 30 * MIN })
        .filter(r => r.thread_id).map(r => ({ message_id: r.message_id, thread_id: r.thread_id, at: r.created_at })),
    }
  }

  const botMsg = (mid, text = '…') => ({ message_id: mid, date: sec(clock.now() - MIN), chat: CHAT, from: BOT_USER, text })
  function say(text, { replyTo = null, date = null, forward = null } = {}) {
    const mid = nextMid++
    const message = { message_id: mid, date: sec(date ?? clock.now()), chat: CHAT, from: ME, text }
    if (replyTo != null) message.reply_to_message = typeof replyTo === 'number' ? botMsg(replyTo) : replyTo
    if (forward) message.forward_origin = { type: 'hidden_user', sender_user_name: forward, date: sec(clock.now()) }
    return { update_id: nextUpdate++, message }
  }
  const tap = (mid, kind, cardId, choice) => ({
    update_id: nextUpdate++,
    callback_query: { id: `cb${nextCb++}`, from: ME, message: { message_id: mid, date: sec(clock.now() - MIN), chat: CHAT, text: '…' }, chat_instance: 'x', data: encodeCallback(kind, String(cardId), choice) },
  })

  async function send(update) {
    const r = route(update, snapshot())
    const out = await responder.handle(r, update)
    if (update.message) inbound.set(update.message.message_id, { target_thread: r.target.threadId ?? null })
    return { r, out }
  }
  async function advance(ms) {
    clock.advance(ms)
    await responder.idle()
    await responder.idle()
  }

  return { clock, store, t3, outbox, live, responder, commands, thread, question, approval, plan, openRequest, snapshot, say, tap, send, advance, botMsg, pairing }
}

// ─── pure helpers ────────────────────────────────────────────────────────────────────────────────────────────────

describe('pure helpers', () => {
  test('K13: steer only where the provider steers a live turn, else queue; idle starts', () => {
    assert.equal(chooseDelivery(idle('t')), 'start')
    assert.equal(chooseDelivery(running('t', CLAUDE_CAPS)), 'steer')
    // T3's own "steer" would interrupt and restart an ACP turn; a phone message must not do that.
    assert.equal(chooseDelivery(running('t', ACP_CAPS)), 'queue')
    assert.equal(chooseDelivery(running('t', CLAUDE_CAPS, { runStatus: 'preparing' })), 'steer')
    // Without provider slices the watcher's hint decides; without any projection too.
    const bare = { runs: [{ id: 'r', status: 'running' }] }
    assert.equal(chooseDelivery(bare, 'steer'), 'steer')
    assert.equal(chooseDelivery(bare, 'start'), 'queue')
    assert.equal(chooseDelivery(null, 'queue'), 'queue')
    assert.equal(chooseDelivery(undefined), 'start')
  })

  test('answers are keyed by question id: value before label, string[] for multi, free text', () => {
    const qs = [
      { id: 'q1', options: OPTIONS },
      { id: 'q2', multiSelect: true, options: [{ label: 'Staging' }, { label: 'Prod', value: 'production' }, { label: 'Lokal' }] },
      { id: 'q3', options: [] },
      { id: 'q4', options: OPTIONS },
    ]
    const steps = [{ option: 0 }, { options: [0, 1] }, { text: 'mach erst die Tests' }, undefined]
    assert.deepEqual(buildAnswers(qs, steps), { q1: 'all', q2: ['Staging', 'production'], q3: 'mach erst die Tests' })
    assert.deepEqual(answerLabels(qs, steps), ['Ja, alle sofort (empfohlen)', 'Staging, Prod', 'mach erst die Tests'])
    // An index that does not exist is dropped instead of sending a wrong answer.
    assert.deepEqual(buildAnswers([{ id: 'x', options: OPTIONS }], [{ option: 7 }]), {})
  })

  test('agent text: hint, forwarded and quoted parts framed as data, one line per saved file', () => {
    const text = composeAgentText({
      lang: 'de',
      contents: [
        { text: 'schau dir das an', forwarded: { from: 'Bob' }, quote: 'Zeile 3' },
        { text: '', media: [{ type: 'photo' }] },
        { text: '', media: [{ type: 'voice' }], voice: true },
      ],
      files: [[], [{ type: 'photo', path: 'C:/inbox/K7/a.jpg' }], [{ type: 'voice', path: 'C:/inbox/K7/v.ogg', duration: 12 }]],
    })
    const lines = text.split('\n')
    assert.equal(lines[0], '[per Telegram, unterwegs – bitte kurz antworten]')
    assert.match(text, /\[Weitergeleitet von Bob\]\n\[Bezug: „Zeile 3“\]\nschau dir das an/)
    assert.match(text, /\[Foto vom Nutzer: C:\/inbox\/K7\/a\.jpg\]/)
    assert.match(text, /\[Sprachnachricht: C:\/inbox\/K7\/v\.ogg, .+ – nicht transkribiert\]/)
    assert.equal(composeAgentText({ lang: 'de', contents: [{ text: '  ' }] }), '', 'nothing to say gives nothing, not a bare hint')
    assert.equal(composeAgentText({ lang: 'en', contents: [{ text: 'hi' }], hint: false }), 'hi')
  })

  test('router views of store rows: active states, flat extras, string pending ids, done → resolved', () => {
    const p = toRouterPending({ id: 7, kind: 'hold', state: 'active', request_id: 3, candidates_json: { hold_mode: 'decision', message_ids: [5], restarted: true, candidates: [{ threadId: 't' }] } })
    assert.equal(p.id, '7')
    assert.equal(p.state, 'holding')
    assert.equal(p.hold_mode, 'decision')
    assert.deepEqual(p.message_ids, [5])
    assert.equal(p.request_id, 3)
    assert.equal(toRouterPending({ id: 1, kind: 'capture', state: 'used', candidates_json: null }).state, 'used')
    const r = toRouterRequest({ id: 4, state: 'done', resolved_by: 'pc' })
    assert.deepEqual([r.id, r.state, r.resolved_by], [4, 'resolved', 'desktop'])
    assert.equal(mergeContents([{ text: 'a', media: [] }, { text: 'b', media: [{ type: 'photo' }] }]).text, 'a\n\nb')
  })

  test('outbox contract: payload as lib/outbox.mjs reads it; links survive in the dedupe key', () => {
    const store = openStore(':memory:')
    const { id } = storeOutbox(store).enqueue({
      chatId: 1, kind: 'receipt', priority: 2, method: 'sendMessage', params: { text: 'x' }, dedupeKey: 'k',
      record: { kind: 'receipt', thread_id: 't' }, link: { table: 'pending_input', id: 9, field: 'receipt_mid' },
    })
    const row = store.getOutbox(id)
    assert.deepEqual(row.payload_json, { method: 'sendMessage', params: { text: 'x' }, record: { kind: 'receipt' } })
    assert.equal(row.dedupe_key, 'ln:pending_input:9:receipt_mid', 'a link replaces the plain dedupe key')
    assert.equal(row.thread_id, 't')
    assert.equal(row.priority, 2)
    // onSent writes the message id where the link points; edits and foreign keys write nothing.
    const t = 't'
    store.ensureThreadLink(t, { provider: 'codex' })
    const { request } = store.openRequest({ thread_id: t, source: 'runtime', kind: 'command', t3_request_id: 'x' })
    const sendRow = { dedupe_key: linkKey({ table: 'request', id: request.id, field: 'card_message_id' }), payload_json: { method: 'sendMessage' } }
    assert.equal(applySentLink(store, sendRow, { messageIds: [321] }), true)
    assert.equal(store.getRequest(request.id).card_message_id, 321)
    assert.equal(applySentLink(store, { ...sendRow, payload_json: { method: 'editMessageText' } }, { messageIds: [5] }), false)
    assert.equal(applySentLink(store, { dedupe_key: 'ln:request:1:state', payload_json: { method: 'sendMessage' } }, { messageIds: [5] }), false)
    assert.equal(applySentLink(store, { dedupe_key: 'edit:1:2', payload_json: { method: 'sendMessage' } }, { messageIds: [5] }), false)
    assert.throws(() => linkKey({ table: 'request', id: 1, field: 'state' }), TypeError)
    store.close()
  })
})

// ─── answering requests by button (level 1) ──────────────────────────────────────────────────────────────────────

describe('buttons on request cards', () => {
  test('option tap answers T3 once, with a deterministic commandId; the card becomes "✓ Beantwortet"', async () => {
    const h = setup()
    h.thread('t-k7')
    const q = h.question('t-k7')
    const u = h.tap(q.card_message_id, CB.question, q.id, '0:o2')
    const { out } = await h.send(u)
    assert.equal(out.action, 'answered')
    const [cmd] = h.t3.of('runtime-request.respond')
    assert.deepEqual(cmd.answers, { q1: 'Nur inaktive, älter als 30 Tage' })
    assert.equal(cmd.requestId, q.t3_request_id)
    assert.equal(cmd.commandId, `tg:${BOT}.cb:${u.callback_query.id}`)
    const req = h.store.getRequest(q.id)
    assert.equal(req.state, 'done')
    assert.equal(req.resolved_by, 'telegram')
    const edit = h.outbox.last('editMessageText')
    assert.equal(edit.params.message_id, q.card_message_id)
    assert.match(edit.params.text, /^✓ <b>Thread t-k7<\/b>\nBeantwortet: „Nur inaktive, älter als 30 Tage“ · \d\d:\d\d\n\n/)
    assert.equal(edit.params.reply_markup, undefined, 'the closed card has no buttons left')
    assert.equal(h.outbox.of('answerCallbackQuery').length, 1, 'exactly one callback answer')

    // A second tap on the same card (double tap, or a replayed update) never answers again.
    const again = await h.send(h.tap(q.card_message_id, CB.question, q.id, '0:o1'))
    assert.equal(again.r.target.reason, 'already_resolved')
    assert.equal(h.t3.of('runtime-request.respond').length, 1)
  })

  test('the PC was faster: T3 says "resolved" → closed at the PC, no failure, no retry', async () => {
    const h = setup()
    h.thread('t-q4')
    const a = h.approval('t-q4')
    h.t3.fail(c => c.type === 'runtime-request.respond', rejected(`Runtime request ${a.t3_request_id} is resolved.`))
    const { out } = await h.send(h.tap(a.card_message_id, CB.approval, a.id, 'accept'))
    assert.equal(out.action, 'closed_elsewhere')
    const req = h.store.getRequest(a.id)
    assert.equal(req.state, 'done')
    assert.equal(req.resolved_by, 'pc')
    assert.match(h.outbox.last('editMessageText').params.text, /Am PC entschieden/)
    assert.equal(h.outbox.last('answerCallbackQuery').params.text, 'Schon erledigt.')
  })

  test('T3 unreachable: the claim is released so the next tap can answer; the user is told', async () => {
    const h = setup()
    h.thread('t-q4')
    const a = h.approval('t-q4')
    h.t3.fail(c => c.type === 'runtime-request.respond', new T3Error('offline', 'no connection'), { once: true })
    const first = await h.send(h.tap(a.card_message_id, CB.approval, a.id, 'decline'))
    assert.equal(first.out.action, 'failed')
    assert.equal(h.store.getRequest(a.id).state, 'open')
    assert.match(h.outbox.last('answerCallbackQuery').params.text, /nicht erreichbar/)
    const second = await h.send(h.tap(a.card_message_id, CB.approval, a.id, 'decline'))
    assert.equal(second.out.action, 'decided')
    assert.equal(h.t3.of('runtime-request.respond').at(-1).decision, 'decline')
  })

  test('approval "accept" is refused when the card could not offer it (redacted, not allowed, PIN on)', async () => {
    for (const [extra, pin] of [[{ redacted: true }, false], [{ allowed_decisions_json: ['decline'] }, false], [{}, true]]) {
      const h = setup({ pinRequired: pin })
      h.thread('t-q4')
      const a = h.approval('t-q4', extra)
      const { out } = await h.send(h.tap(a.card_message_id, CB.approval, a.id, 'accept'))
      assert.equal(out.action, 'refused', JSON.stringify(extra))
      assert.equal(h.t3.dispatched.length, 0)
      assert.equal(h.store.getRequest(a.id).state, 'open')
    }
  })

  test('a cut approval shown again (tap in /threads) still offers "Mehr zeigen", and never "Erlauben"', async () => {
    const h = setup()
    const link = h.thread('t-q4')
    const command = `echo ${'x'.repeat(2500)} ende`
    // As the notifier leaves it: the card was cut, so the request is marked; the texts had no secrets.
    h.approval('t-q4', { redacted: true, steps_json: { requestKind: 'command', command, supportsFeedback: true, redacted: false } })
    await h.send(h.say('/threads'))
    await h.send(h.tap(h.outbox.last('sendMessage').mid, CB.overview, 'ov', `h${link.handle}`))
    const choices = msg => msg.params.reply_markup.inline_keyboard.flat().map(b => decodeCallback(b.callback_data).choice)
    const card = h.outbox.last('sendMessage')
    assert.deepEqual(choices(card), ['decline', 'more', 'stop'])
    assert.match(card.params.text, /Zu lang/)
    const { out } = await h.send(h.tap(card.mid, CB.approval, h.store.listOpenRequests()[0].id, 'more'))
    assert.equal(out.action, 'details')
    const [details, after] = h.outbox.of('sendMessage').slice(-2)
    assert.match(details.params.text, / ende<\/pre>/)
    assert.deepEqual(choices(after), ['decline', 'stop'])
    assert.match(after.params.text, /Erlauben geht hier nur am PC\./)
    assert.doesNotMatch(after.params.text, /Geheimnisse/)
  })

  test('"decline" on a request that only offers cancel sends cancel', async () => {
    const h = setup()
    h.thread('t-q4')
    const a = h.approval('t-q4', { allowed_decisions_json: ['accept', 'cancel'] })
    await h.send(h.tap(a.card_message_id, CB.approval, a.id, 'decline'))
    assert.equal(h.t3.of('runtime-request.respond')[0].decision, 'cancel')
  })

  test('Ablehnen + Notiz: ForceReply, then the typed text is the feedback; unsupported feedback falls back', async () => {
    const h = setup()
    h.thread('t-q4')
    const a = h.approval('t-q4')
    const { out } = await h.send(h.tap(a.card_message_id, CB.approval, a.id, 'note'))
    assert.equal(out.action, 'capture')
    const prompt = h.outbox.last('sendMessage')
    assert.equal(prompt.params.reply_markup.force_reply, true)
    assert.equal(h.store.getSent(OWNER, prompt.mid).kind, 'force_reply')
    // The provider turns out not to take feedback: decline plainly, then the note follows as a queued message.
    h.t3.fail(c => c.type === 'runtime-request.respond' && c.feedback, rejected('Feedback requires a live provider session.'))
    const reply = await h.send(h.say('bitte mit pnpm', { replyTo: prompt.mid }))
    assert.equal(reply.r.level, '2')
    assert.equal(reply.out.action, 'decided')
    const responds = h.t3.of('runtime-request.respond')
    assert.equal(responds.length, 2)
    assert.equal(responds[0].feedback, 'bitte mit pnpm')
    assert.equal(responds[1].feedback, undefined)
    assert.match(responds[1].commandId, /:nofb$/)
    const note = h.t3.of('message.dispatch')[0]
    assert.equal(note.text, 'bitte mit pnpm')
    assert.deepEqual(note.dispatchMode, { type: 'queue_after_active' })
    assert.equal(h.store.listPendingInputs({ kind: 'capture' }).length, 0, 'the capture is used up')
  })

  test('multi-step question: answers are collected per step and sent once at the end', async () => {
    const h = setup()
    h.thread('t-k7')
    const q = h.question('t-k7', [
      { id: 'q1', question: 'Tokens?', options: OPTIONS },
      { id: 'q2', question: 'Welche Umgebungen?', multiSelect: true, options: [{ label: 'Staging' }, { label: 'Produktion' }, { label: 'Lokal' }] },
    ])
    let res = await h.send(h.tap(q.card_message_id, CB.question, q.id, '0:o1'))
    assert.equal(res.out.action, 'step')
    assert.equal(h.t3.dispatched.length, 0, 'nothing goes to T3 before the last step')
    assert.match(h.outbox.last('editMessageText').params.text, /^❓ <b>Thread t-k7<\/b> · 2 von 2\n/)
    // A late tap on step 0's card is recognised as stale.
    res = await h.send(h.tap(q.card_message_id, CB.question, q.id, '0:o3'))
    assert.equal(res.out.action, 'stale')
    await h.send(h.tap(q.card_message_id, CB.question, q.id, '1:t1'))
    await h.send(h.tap(q.card_message_id, CB.question, q.id, '1:t3'))
    await h.send(h.tap(q.card_message_id, CB.question, q.id, '1:t3'))
    await h.send(h.tap(q.card_message_id, CB.question, q.id, '1:t2'))
    res = await h.send(h.tap(q.card_message_id, CB.question, q.id, '1:next'))
    assert.equal(res.out.action, 'answered')
    assert.deepEqual(h.t3.of('runtime-request.respond')[0].answers, { q1: 'all', q2: ['Staging', 'Produktion'] })
  })

  test('multi-select below minSelections is not sent', async () => {
    const h = setup()
    h.thread('t-k7')
    const q = h.question('t-k7', [{ id: 'q1', question: 'Wähle', multiSelect: true, minSelections: 2, options: OPTIONS }])
    await h.send(h.tap(q.card_message_id, CB.question, q.id, '0:t1'))
    const res = await h.send(h.tap(q.card_message_id, CB.question, q.id, '0:next'))
    assert.equal(res.out.action, 'too_few')
    assert.equal(h.t3.dispatched.length, 0)
    assert.match(h.outbox.last('answerCallbackQuery').params.text, /mindestens 2/)
  })

  test('plan: accept = interaction mode default, then a start message with sourcePlanRef', async () => {
    const h = setup()
    h.thread('t-p2', {}, { status: 'completed' })
    const p = h.plan('t-p2')
    const u = h.tap(p.card_message_id, CB.plan, p.id, 'accept')
    await h.send(u)
    const [mode, send] = h.t3.dispatched
    assert.deepEqual([mode.type, mode.interactionMode, mode.commandId], ['thread.interaction-mode.set', 'default', `tg:${BOT}.cb:${u.callback_query.id}:mode`])
    assert.equal(send.type, 'message.dispatch')
    assert.deepEqual(send.sourcePlanRef, { threadId: 't-p2', planId: 'plan-1' })
    assert.deepEqual(send.dispatchMode, { type: 'start_immediately' })
    assert.equal(send.createdBy, 'user')
    assert.equal(send.creationSource, 'mobile')
    assert.equal(h.store.getRequest(p.id).state, 'done')
    assert.match(h.outbox.last('editMessageText').params.text, /Wird umgesetzt/)
  })

  test('plan: "Ändern" asks for text; the text is sent as a message and the plan card closes', async () => {
    const h = setup()
    h.thread('t-p2', {}, { status: 'completed' })
    h.t3.projections.set('t-p2', idle('t-p2'))
    const p = h.plan('t-p2')
    await h.send(h.tap(p.card_message_id, CB.plan, p.id, 'revise'))
    const prompt = h.outbox.last('sendMessage')
    const { r, out } = await h.send(h.say('Schritt 2 weglassen', { replyTo: prompt.mid }))
    assert.equal(r.target.choice.type, 'plan_revise')
    assert.equal(out.action, 'plan_revised')
    const msg = h.t3.of('message.dispatch')[0]
    assert.match(msg.text, /Schritt 2 weglassen$/)
    assert.equal(msg.sourcePlanRef, undefined)
    assert.equal(h.t3.of('thread.interaction-mode.set').length, 0, 'revising stays in plan mode')
  })

  test('■ Stopp stops the thread; servers without thread.stop get run.interrupt on the live run', async () => {
    const h = setup()
    h.thread('t-q4', {}, { status: 'running' })
    const a = h.approval('t-q4')
    await h.send(h.tap(a.card_message_id, CB.approval, a.id, 'stop'))
    assert.equal(h.t3.of('thread.stop').length, 1)

    const h2 = setup()
    h2.thread('t-q4', {}, { status: 'running' })
    h2.t3.projections.set('t-q4', running('t-q4', CLAUDE_CAPS))
    h2.t3.fail(c => c.type === 'thread.stop', rejected('Unknown command type thread.stop'))
    const a2 = h2.approval('t-q4')
    const { out } = await h2.send(h2.tap(a2.card_message_id, CB.approval, a2.id, 'stop'))
    assert.equal(out.action, 'stopped')
    const [interrupt] = h2.t3.of('run.interrupt')
    assert.deepEqual([interrupt.runId, interrupt.holdQueue], ['run-1', true])
  })

  test('"Rest am PC" closes only the card; nothing is sent to T3', async () => {
    const h = setup()
    h.thread('t-k7')
    const q = h.question('t-k7', [{ id: 'a', question: 'A?', options: OPTIONS }, { id: 'b', question: 'B?', options: OPTIONS }])
    const { out } = await h.send(h.tap(q.card_message_id, CB.question, q.id, '0:pc'))
    assert.equal(out.action, 'rest_pc')
    assert.equal(h.t3.dispatched.length, 0)
    assert.match(h.outbox.last('editMessageText').params.text, /Rest wird am PC beantwortet/)
  })
})

// ─── holds, receipts, picker (levels 2-10) ───────────────────────────────────────────────────────────────────────

describe('holds and the picker', () => {
  test('acceptance 3: one open question + free text → receipt, 5 s, then the answer goes to that question', async () => {
    const h = setup()
    h.thread('t-k7')
    const q = h.question('t-k7')
    const u = h.say('erst die tests')
    const { r, out } = await h.send(u)
    assert.equal(r.level, '7')
    assert.equal(out.action, 'hold')
    const receipt = h.outbox.last('sendMessage')
    assert.match(receipt.params.text, /einzige offene Frage · in 5 s/)
    assert.equal(receipt.params.reply_parameters.message_id, u.message.message_id)
    assert.equal(receipt.params.disable_notification, true)
    await h.advance(HOLD_MS - 1)
    assert.equal(h.t3.dispatched.length, 0, 'nothing before the 5 s are over')
    await h.advance(1)
    const [cmd] = h.t3.of('runtime-request.respond')
    assert.deepEqual(cmd.answers, { q1: 'erst die tests' })
    assert.equal(cmd.commandId, `tg:${BOT}.h:${out.pendingInputId}`)
    assert.equal(h.store.getRequest(q.id).state, 'done')
    // Nothing stays in the chat: the receipt goes, the message gets a reaction (the old receipt only where a
    // reaction is refused).
    assert.ok(h.outbox.of('deleteMessage').some(d => d.params.message_id === receipt.mid), 'the 5 s receipt goes away')
    const react = h.outbox.last('setMessageReaction')
    assert.equal(react.params.message_id, u.message.message_id)
    assert.deepEqual(react.params.reaction, [{ type: 'emoji', emoji: '👨‍💻' }])
    assert.match(react.fallback.params.text, /✓ zugestellt/)
    assert.equal(react.fallback.params.reply_parameters.message_id, u.message.message_id)
    assert.equal(react.fallback.params.reply_markup, undefined, 'a fallback receipt is not linked, so it has no buttons')
  })

  test('a follow-up message joins the hold and restarts the timer once; both texts arrive together', async () => {
    const h = setup()
    h.thread('t-k7')
    h.question('t-k7')
    await h.send(h.say('erst die tests'))
    await h.advance(4000)
    const second = await h.send(h.say('und dann deploy'))
    assert.equal(second.out.action, 'joined')
    await h.advance(4000)
    assert.equal(h.t3.dispatched.length, 0, 'the timer restarted with the second message')
    const third = await h.send(h.say('danke'))
    assert.equal(third.out.action, 'joined')
    await h.advance(1000)
    const [cmd] = h.t3.of('runtime-request.respond')
    assert.equal(cmd.answers.q1, 'erst die tests\n\nund dann deploy\n\ndanke', 'the timer restarts only once')
  })

  test('"Verwerfen" and "Anderer Thread" on the receipt; a pick sends at once to the chosen thread', async () => {
    const h = setup()
    h.thread('t-k7')
    h.thread('t-m3', { title_cache: 'Suche' })
    h.t3.projections.set('t-m3', idle('t-m3'))
    h.question('t-k7')
    // Verwerfen
    const first = await h.send(h.say('falsch'))
    await h.send(h.tap(h.store.getPendingInput(first.out.pendingInputId).receipt_mid, CB.receipt, first.out.pendingInputId, 'discard'))
    await h.advance(HOLD_MS * 2)
    assert.equal(h.t3.dispatched.length, 0)
    assert.match(h.outbox.last('editMessageText').params.text, /Verworfen/)
    // Anderer Thread → picker → c<i>
    const second = await h.send(h.say('nimm Variante B'))
    const pid = second.out.pendingInputId
    const receiptMid = h.store.getPendingInput(pid).receipt_mid
    const other = await h.send(h.tap(receiptMid, CB.receipt, pid, 'other'))
    assert.equal(other.out.action, 'parked')
    const pickerEdit = h.outbox.last('editMessageText')
    assert.equal(pickerEdit.params.message_id, receiptMid, 'the receipt turns into the picker')
    const buttons = pickerEdit.params.reply_markup.inline_keyboard.flat().map(b => ({ text: b.text, data: decodeCallback(b.callback_data) }))
    const m3 = buttons.find(b => /Suche/.test(b.text))
    assert.ok(m3, 'the picker lists the other thread')
    await h.advance(HOLD_MS * 2)
    assert.equal(h.t3.dispatched.length, 0, 'a parked text never goes out on a timer')
    const pick = await h.send(h.tap(receiptMid, CB.picker, pid, m3.data.choice))
    assert.equal(pick.out.action, 'sent')
    const [msg] = h.t3.of('message.dispatch')
    assert.equal(msg.threadId, 't-m3')
    assert.match(msg.text, /nimm Variante B$/)
    assert.equal(msg.commandId, `tg:${BOT}.p:${pid}`)
    assert.equal(h.store.routeStats().corrected, 1, 'route_feedback counts the correction')
  })

  test('acceptance 4: two open questions and unclear text → picker, the text is kept and answers after the pick', async () => {
    const h = setup()
    h.thread('t-k7')
    h.thread('t-m3', { provider: 'gemini' })
    h.question('t-k7')
    const q2 = h.question('t-m3', [{ id: 'f', question: 'Welches Format?', options: [] }])
    const { r, out } = await h.send(h.say('im Shop nimm B'))
    assert.equal(r.target.kind, 'picker')
    assert.equal(out.action, 'picker')
    const row = h.store.getPendingInput(out.pendingInputId)
    assert.equal(row.candidates_json.contents[0].text, 'im Shop nimm B', 'the text is kept')
    assert.equal(h.t3.dispatched.length, 0)
    const picker = h.outbox.last('sendMessage')
    const idx = picker.params.reply_markup.inline_keyboard.flat().findIndex(b => /Thread t-m3/.test(b.text))
    await h.send(h.tap(picker.mid, CB.picker, out.pendingInputId, `c${idx}`))
    const [cmd] = h.t3.of('runtime-request.respond')
    assert.equal(cmd.requestId, q2.t3_request_id)
    assert.deepEqual(cmd.answers, { f: 'im Shop nimm B' })
  })

  test('acceptance 5: "ja" without a reply never approves; the approval card comes again', async () => {
    const h = setup()
    h.thread('t-k7')
    h.thread('t-q4', { provider: 'codex' })
    h.question('t-k7')
    const a = h.approval('t-q4')
    const { r, out } = await h.send(h.say('ja'))
    assert.equal(r.target.kind, 'reshow')
    assert.equal(out.action, 'reshow')
    assert.equal(h.t3.dispatched.length, 0)
    const card = h.outbox.last('sendMessage')
    assert.ok(card.params.reply_markup.inline_keyboard.flat().some(b => decodeCallback(b.callback_data)?.choice === 'accept'), 'the card has its buttons')
    assert.equal(h.store.getRequest(a.id).card_message_id, card.mid, 'taps on the new card count')
  })

  test('a typed "ja" as swipe reply on the approval card: 5 s with undo, then accept; undo sends nothing', async () => {
    const h = setup()
    h.thread('t-q4', { provider: 'codex' })
    const a = h.approval('t-q4')
    const first = await h.send(h.say('ja', { replyTo: a.card_message_id }))
    assert.equal(first.out.action, 'hold')
    assert.match(h.outbox.last('sendMessage').params.text, /Erlauben für .* in 5 s/)
    const receipt = h.store.getPendingInput(first.out.pendingInputId).receipt_mid
    await h.send(h.tap(receipt, CB.receipt, first.out.pendingInputId, 'undo'))
    await h.advance(HOLD_MS)
    assert.equal(h.t3.dispatched.length, 0, 'undo within 5 s: nothing sent')
    assert.match(h.outbox.last('editMessageText').params.text, /Rückgängig/)

    const second = await h.send(h.say('ja', { replyTo: a.card_message_id }))
    // A message right after a decision hold never joins it.
    const extra = await h.send(h.say('und noch was'))
    assert.notEqual(extra.out.pendingInputId, second.out.pendingInputId)
    await h.advance(HOLD_MS)
    const responds = h.t3.of('runtime-request.respond')
    assert.equal(responds.length, 1)
    assert.equal(responds[0].decision, 'accept')
    assert.match(h.outbox.of('editMessageText').map(e => e.params.text).join('\n'), /Erlaubt für/)
  })

  test('acceptance 6: a swipe reply on a card answered at the PC asks first and never sends by itself', async () => {
    const h = setup()
    h.thread('t-k7')
    h.t3.projections.set('t-k7', idle('t-k7'))
    const q = h.question('t-k7')
    h.store.transitionRequest(q.id, 'open', 'done', { resolved_by: 'pc', resolved_at: NOW, resolution_json: { labels: ['Nur inaktive'] } })
    const { r, out } = await h.send(h.say('2', { replyTo: q.card_message_id }))
    assert.equal(r.target.kind, 'confirm')
    assert.equal(out.action, 'ask')
    await h.advance(10 * MIN)
    assert.equal(h.t3.dispatched.length, 0, 'nothing goes out without a tap')
    const askMsg = h.outbox.last('sendMessage')
    assert.match(askMsg.params.text, /schon am PC beantwortet \(„Nur inaktive“/)
    assert.match(askMsg.params.text, /Trotzdem als neue Nachricht/)
    // [Senden] sends it as a NEW message to the thread, not as an answer to the closed request.
    const send = await h.send(h.tap(askMsg.mid, CB.closed, out.pendingInputId, 'send'))
    assert.equal(send.out.action, 'sent')
    assert.equal(h.t3.of('runtime-request.respond').length, 0)
    assert.match(h.t3.of('message.dispatch')[0].text, /\n2$/)
  })

  test('the request closes at the PC during the 5 s: the receipt turns into the ask, nothing is sent', async () => {
    const h = setup()
    h.thread('t-k7')
    const q = h.question('t-k7')
    const { out } = await h.send(h.say('nimm die zweite Variante bitte'))
    const receiptMid = h.store.getPendingInput(out.pendingInputId).receipt_mid
    h.store.transitionRequest(q.id, 'open', 'done', { resolved_by: 'pc', resolved_at: NOW })
    await h.advance(HOLD_MS)
    assert.equal(h.t3.dispatched.length, 0)
    const edit = h.outbox.last('editMessageText')
    assert.equal(edit.params.message_id, receiptMid)
    assert.match(edit.params.text, /schon am PC beantwortet/)
    const ask = h.store.listPendingInputs({ kind: 'hold' }).find(p => p.candidates_json.ask === 'closed')
    assert.equal(ask.picker_mid, receiptMid, 'buttons on the edited receipt reach the ask')
  })

  test('a hold overdue after a restart is parked with a picker instead of being sent', async () => {
    const h = setup()
    h.thread('t-k7')
    h.question('t-k7')
    const { out } = await h.send(h.say('erst die tests'))
    await h.responder.stop()
    h.clock.advance(HOLD_MS + HOLD_LATE_MS + 1000) // Void Code was down
    h.responder.start()
    await h.advance(0)
    assert.equal(h.t3.dispatched.length, 0)
    const row = h.store.getPendingInput(out.pendingInputId)
    assert.equal(row.kind, 'parked')
    assert.match(h.outbox.last('editMessageText').params.text, /Für welchen Thread/)
    await h.responder.stop()
  })

  test('a parked text gets one silent nudge after 10 min; expired asks close', async () => {
    const h = setup()
    h.thread('t-k7')
    h.thread('t-m3')
    h.question('t-k7')
    h.question('t-m3')
    const { out } = await h.send(h.say('unklar'))
    await h.advance(PARK_NUDGE_MS)
    await h.responder.tick()
    const nudge = h.outbox.last('sendMessage')
    assert.match(nudge.params.text, /wartet noch/)
    assert.equal(nudge.params.disable_notification, true)
    assert.equal(h.store.getPendingInput(out.pendingInputId).picker_mid, nudge.mid)
    await h.responder.tick()
    assert.equal(h.outbox.of('sendMessage').filter(i => /wartet noch/.test(i.params.text)).length, 1, 'only one nudge')
  })
})

// ─── messages into threads (K13, recall) ─────────────────────────────────────────────────────────────────────────

describe('messages into threads', () => {
  test('a tagged message steers a running Claude thread, queues on ACP, starts an idle one', async () => {
    const h = setup()
    const k7 = h.thread('t-k7', {}, { status: 'running', can_steer: true })
    const m3 = h.thread('t-m3', { provider: 'gemini' }, { status: 'running', can_steer: true })
    const p2 = h.thread('t-p2')
    h.t3.projections.set('t-k7', running('t-k7', CLAUDE_CAPS))
    h.t3.projections.set('t-m3', running('t-m3', ACP_CAPS))
    h.t3.projections.set('t-p2', idle('t-p2'))
    await h.send(h.say(`#${k7.handle} nimm lieber B`))
    await h.send(h.say(`#${m3.handle} nimm lieber B`))
    await h.send(h.say(`#${p2.handle} nimm lieber B`))
    const [steer, queue, start] = h.t3.of('message.dispatch')
    assert.deepEqual([steer.deliveryIntent, steer.dispatchMode.type], ['steer', 'start_immediately'])
    assert.deepEqual([queue.deliveryIntent, queue.dispatchMode.type], [undefined, 'queue_after_active'])
    assert.deepEqual([start.deliveryIntent, start.dispatchMode.type], [undefined, 'start_immediately'])
    for (const m of [steer, queue, start]) {
      assert.equal(m.createdBy, 'user')
      assert.equal(m.creationSource, 'mobile')
      assert.equal(m.text, '[per Telegram, unterwegs – bitte kurz antworten]\nnimm lieber B', 'the tag is removed')
      assert.equal(m.messageId, m.commandId)
    }
    const reactions = h.outbox.of('setMessageReaction').map(i => i.params.reaction[0].emoji)
    assert.deepEqual(reactions, ['👨‍💻', '👀', '👨‍💻'], 'a tag gets a reaction: the agent reads it now, or it waits in the queue')
    assert.equal(h.outbox.of('sendMessage').filter(i => /^→ /.test(i.params.text)).length, 0, 'no "→ #K7" message any more')
    assert.match(h.outbox.last('setMessageReaction').fallback.params.text, /^→ /, 'unless the reaction is refused')
  })

  test('a steer that T3 refuses (Stop reached the run) is queued under its own commandId', async () => {
    const h = setup()
    const k7 = h.thread('t-k7', {}, { status: 'running', can_steer: true })
    h.t3.projections.set('t-k7', running('t-k7', CLAUDE_CAPS))
    h.t3.fail(c => c.type === 'message.dispatch' && c.deliveryIntent === 'steer', rejected('Run run-1 is stopping'))
    const { out } = await h.send(h.say(`#${k7.handle} doch nicht`))
    assert.equal(out.mode, 'queue')
    const [first, second] = h.t3.of('message.dispatch')
    assert.equal(second.commandId, `${first.commandId}:q`)
    assert.equal(second.dispatchMode.type, 'queue_after_active')
  })

  test('a queued message gets 👀 and can be taken back for 2 min (queued-run.cancel), not later', async () => {
    const h = setup()
    h.thread('t-m3', { provider: 'gemini' }, { status: 'running', can_steer: false })
    h.t3.projections.set('t-m3', running('t-m3', ACP_CAPS))
    // A question answered at the PC first, so ids of requests and pending rows collide (both 1, 2, …): the receipt
    // tap must still find its pending row. Then a plain message goes to the thread whose card is newest.
    const answered = h.question('t-m3', [{ id: 'f', question: '?', options: [] }])
    h.store.transitionRequest(answered.id, 'open', 'done', { resolved_by: 'pc' })
    h.openRequest('t-m3', { source: 'soft', kind: 'soft' })
    const { out } = await h.send(h.say('noch eine Idee'))
    assert.equal(out.action, 'hold', 'the thread that spoke last is the conversation partner')
    const receiptMid = h.store.getPendingInput(out.pendingInputId).receipt_mid
    await h.advance(HOLD_MS)
    const msg = h.t3.of('message.dispatch')[0]
    assert.equal(msg.dispatchMode.type, 'queue_after_active')
    // The receipt goes away and the message gets 👀 (it waits in the queue).
    assert.ok(h.outbox.of('deleteMessage').some(d => d.params.message_id === receiptMid))
    assert.deepEqual(h.outbox.last('setMessageReaction').params.reaction, [{ type: 'emoji', emoji: '👀' }])
    // A receipt from before (still in the chat) can take the message back.
    h.t3.projections.set('t-m3', running('t-m3', ACP_CAPS, { extraRuns: [{ id: 'run-2', status: 'queued', userMessageId: msg.messageId }] }))
    const res = await h.send(h.tap(receiptMid, CB.receipt, out.pendingInputId, 'recall'))
    assert.equal(res.out.action, 'recalled')
    const [cancel] = h.t3.of('queued-run.cancel')
    assert.deepEqual([cancel.threadId, cancel.runId], ['t-m3', 'run-2'])
    // Too late after 2 min.
    const h2 = setup()
    h2.thread('t-m3', { provider: 'gemini' }, { status: 'running' })
    h2.t3.projections.set('t-m3', running('t-m3', ACP_CAPS))
    h2.openRequest('t-m3', { source: 'soft', kind: 'soft' })
    const o2 = (await h2.send(h2.say('idee'))).out
    const mid2 = h2.store.getPendingInput(o2.pendingInputId).receipt_mid
    await h2.advance(HOLD_MS)
    await h2.advance(UNDO_WINDOW_MS + 1)
    const late = await h2.send(h2.tap(mid2, CB.receipt, o2.pendingInputId, 'recall'))
    assert.equal(late.out.action, 'too_late')
    assert.equal(h2.t3.of('queued-run.cancel').length, 0)
  })

  test('a failed send offers [Erneut]; the retry reuses nothing T3 rejected and delivers', async () => {
    const h = setup()
    h.thread('t-k7')
    h.thread('t-m3')
    h.t3.projections.set('t-m3', idle('t-m3'))
    h.question('t-k7')
    h.question('t-m3')
    const { out } = await h.send(h.say('unklar'))
    const mid = h.store.getPendingInput(out.pendingInputId).picker_mid
    const idx = h.outbox.last('sendMessage').params.reply_markup.inline_keyboard.flat().findIndex(b => /t-m3/.test(b.text))
    h.store.listOpenRequests({ threadId: 't-m3' }).forEach(r => h.store.transitionRequest(r.id, 'open', 'done', { resolved_by: 'pc' }))
    h.t3.fail(c => c.type === 'message.dispatch', new T3Error('timeout', 'no answer', { maybeDelivered: true }), { once: true })
    const pick = await h.send(h.tap(mid, CB.picker, out.pendingInputId, `c${idx}`))
    assert.equal(pick.out.action, 'failed')
    const failed = h.outbox.last('editMessageText')
    assert.match(failed.params.text, /Konnte nicht an .* zustellen/)
    const retry = failed.params.reply_markup.inline_keyboard.flat().find(b => decodeCallback(b.callback_data).choice === 'retry')
    assert.ok(retry)
    const again = await h.send(h.tap(mid, CB.receipt, out.pendingInputId, 'retry'))
    assert.equal(again.out.action, 'sent')
    const sends = h.t3.of('message.dispatch')
    assert.equal(sends.length, 2)
    assert.notEqual(sends[0].commandId, sends[1].commandId)
  })

  test('a message while a secret is requested is never relayed', async () => {
    const h = setup()
    const k7 = h.thread('t-k7', {}, { status: 'waiting', user_only_pending: true })
    const { out } = await h.send(h.say(`#${k7.handle} hunter2`))
    assert.equal(out.action, 'secret_at_pc')
    assert.equal(h.t3.dispatched.length, 0)
    assert.match(h.outbox.last('sendMessage').params.text, /Geheimnis\. Bitte gib es am PC ein/)
  })

  test('media: saved files arrive as paths; an untranscribed voice note says why', async () => {
    const h = setup()
    const k7 = h.thread('t-k7')
    h.t3.projections.set('t-k7', idle('t-k7'))
    const saved = []
    const responder = createResponder({
      store: h.store, t3: h.t3, outbox: h.outbox, clock: h.clock, getSnapshot: h.snapshot,
      media: { async save(content, { threadId }) { saved.push(threadId); return content.media.map(m => ({ type: m.type, path: `C:/inbox/${m.type}.bin`, duration: m.duration })) } },
    })
    void k7
    // A voice note sent as reply to a message of the thread (level 3).
    h.store.recordSent({ chat_id: OWNER, message_id: 800, kind: 'info', thread_id: 't-k7', loud: true })
    const u = h.say('', { replyTo: 800 })
    delete u.message.text
    u.message.voice = { file_id: 'v1', duration: 4 }
    const r = route(u, h.snapshot())
    assert.equal(r.target.threadId, 't-k7')
    await responder.handle(r, u)
    assert.deepEqual(saved, ['t-k7'])
    assert.match(h.t3.of('message.dispatch')[0].text, /\[Sprachnachricht: C:\/inbox\/voice\.bin, .* – nicht transkribiert\]/)
    assert.ok(h.outbox.texts().some(t => /Sprachnachricht gespeichert/.test(t)))
    assert.equal(h.store.getThreadLink('t-k7').last_voice_at, NOW, 'the user spoke: the answer may come as a voice (7.2)')
  })

  test('a transcribed voice note reaches the thread as marked spoken text; a typed message clears "spoke last"', async () => {
    const h = setup()
    h.thread('t-k7')
    h.t3.projections.set('t-k7', idle('t-k7'))
    const responder = createResponder({
      store: h.store, t3: h.t3, outbox: h.outbox, clock: h.clock, getSnapshot: h.snapshot,
      media: { async save(content) { return content.media.map(m => ({ type: m.type, path: 'C:/inbox/K7/voice.oga', duration: m.duration })) } },
    })
    h.store.recordSent({ chat_id: OWNER, message_id: 800, kind: 'info', thread_id: 't-k7', loud: true })
    const u = h.say('', { replyTo: 800 })
    delete u.message.text
    // What the service's listen() leaves on the message once T3 heard it.
    u.message.voice = { file_id: 'v1', duration: 4, void_path: 'C:/inbox/voice/a.oga', void_handled: true }
    u.message.void_transcript = 'Bitte auch die Doku anpassen'
    await responder.handle(route(u, h.snapshot()), u)
    const text = h.t3.of('message.dispatch')[0].text
    assert.match(text, /\[Sprachnachricht, transkribiert\] „Bitte auch die Doku anpassen“\n\(Audio: C:\/inbox\/K7\/voice\.oga\)$/)
    assert.equal(text.match(/Bitte auch die Doku anpassen/g).length, 1, 'the transcript once, not again as plain text')
    assert.ok(!h.outbox.texts().some(t => /Sprachnachricht gespeichert/.test(t)), 'the user already saw what was understood')
    assert.equal(h.store.getThreadLink('t-k7').last_voice_at, NOW)
    h.clock.advance(MIN)
    const typed = h.say('und die Tests', { replyTo: 800 })
    await responder.handle(route(typed, h.snapshot()), typed)
    assert.equal(h.store.getThreadLink('t-k7').last_voice_at, null, 'typed last: the answer comes as text only')
  })

  test('agent text for a transcribed voice note, German and English', () => {
    const contents = [{ text: 'Mach weiter', transcript: 'Mach weiter', voice: true, media: [{ type: 'voice' }] }]
    const files = [[{ type: 'voice', path: 'C:/inbox/K7/v.oga', duration: 3 }]]
    assert.equal(composeAgentText({ lang: 'de', contents, files, hint: false }), '[Sprachnachricht, transkribiert] „Mach weiter“\n(Audio: C:/inbox/K7/v.oga)')
    assert.equal(composeAgentText({ lang: 'en', contents, files, hint: false }), '[Voice message, transcribed] “Mach weiter”\n(audio: C:/inbox/K7/v.oga)')
    // A caption that differs from the transcript stays.
    assert.match(composeAgentText({ lang: 'de', contents: [{ ...contents[0], text: 'Notiz dazu' }], files, hint: false }), /„Mach weiter“\nNotiz dazu\n\(Audio/)
  })

  test('locked: inputs are ignored and "Gesperrt" is said at most once a minute', async () => {
    const h = setup()
    h.store.kvSet(KV.locked, { at: NOW })
    await h.send(h.say('hallo'))
    await h.send(h.say('hallo?'))
    assert.equal(h.outbox.texts().filter(t => /Gesperrt/.test(t)).length, 1)
    await h.advance(MIN)
    await h.send(h.say('hallo??'))
    assert.equal(h.outbox.texts().filter(t => /Gesperrt/.test(t)).length, 2)
    assert.equal(h.t3.dispatched.length, 0)
  })
})

// ─── commands (acceptance 15) ────────────────────────────────────────────────────────────────────────────────────

describe('commands', () => {
  test('acceptance 15: every command works with its German and its English name', async () => {
    const pairs = [['/hilfe', '/help'], ['/status', '/status'], ['/threads', '/threads'], ['/stopp', '/stop'], ['/stumm', '/mute'], ['/sperren', '/lock'], ['/start', '/start']]
    for (const lang of ['de', 'en']) {
      const results = {}
      for (const [de, en] of pairs) {
        for (const word of [de, en, `${en}@void_test_bot`]) {
          const h = setup({ lang })
          h.thread('t-k7', {}, { status: 'running' })
          const { r, out } = await h.send(h.say(word))
          assert.equal(r.target.kind, 'command', word)
          const text = h.outbox.texts().join('\n')
          results[word] = { action: out.action, text }
          assert.notEqual(out.action, 'unknown', `${word} is known`)
          assert.ok(text.length > 0, `${word} answers (${lang})`)
        }
        assert.equal(results[de].action, results[en].action, `${de} and ${en} do the same`)
      }
      // Answers follow the bot language, not the alias used.
      assert.match(results['/help'].text, lang === 'de' ? /Antworte direkt/ : /Reply to a message/)
      assert.match(results['/hilfe'].text, lang === 'de' ? /Antworte direkt/ : /Reply to a message/)
    }
  })

  test('unknown commands and /neu get the short hint and never reach an agent', async () => {
    for (const word of ['/foo', '/neu Webshop', '/new']) {
      const h = setup()
      h.thread('t-k7')
      h.question('t-k7')
      const { out } = await h.send(h.say(word))
      assert.equal(out.action, 'unknown')
      assert.equal(h.t3.dispatched.length, 0)
      assert.match(h.outbox.texts().at(-1), /Kenne ich nicht · \/hilfe/)
    }
    const h = setup({ lang: 'en' })
    await h.send(h.say('/whatever'))
    assert.match(h.outbox.texts().at(-1), /Don’t know that one · \/help/)
  })

  test('/stumm: 1 h default, morgen, aus, per thread; bad arguments show the usage', async () => {
    const h = setup()
    const k7 = h.thread('t-k7')
    await h.send(h.say('/stumm'))
    assert.equal(h.store.kvGet(KV.muted), NOW + 60 * MIN)
    await h.send(h.say('/mute 30m'))
    assert.equal(h.store.kvGet(KV.muted), NOW + 30 * MIN)
    await h.send(h.say('/stumm aus'))
    assert.equal(h.store.kvGet(KV.muted), null)
    assert.match(h.outbox.texts().at(-1), /Wieder laut/)
    await h.send(h.say(`/stumm #${k7.handle} 2h`))
    assert.equal(h.store.getThreadLink('t-k7').muted_until, NOW + 120 * MIN)
    assert.equal(h.store.kvGet(KV.muted), null, 'a thread mute leaves the global one alone')
    await h.send(h.say('/stumm bald'))
    assert.match(h.outbox.texts().at(-1), /So geht’s/)
    // Reply context: /stumm as a reply to the thread's card mutes that thread.
    const q = h.question('t-k7')
    await h.send(h.say('/stumm aus', { replyTo: q.card_message_id }))
    assert.equal(h.store.getThreadLink('t-k7').muted_until, null)
  })

  test('parseMute', () => {
    const at = new Date(2026, 11, 8, 23, 15).getTime()
    const morning = parseMute('morgen', at)
    assert.equal(new Date(morning.until).getHours(), 7)
    assert.ok(morning.until > at && morning.until - at < 9 * 3_600_000)
    const early = new Date(2026, 11, 9, 3, 0).getTime()
    assert.equal(parseMute('tomorrow', early).until, new Date(2026, 11, 9, 7, 0).getTime(), 'at 3 am "morgen" is this morning')
    assert.equal(parseMute('2 std', 0).until, 2 * 3_600_000)
    assert.equal(parseMute('90 min', 0).until, 90 * MIN)
    assert.equal(parseMute('999h', 0).until, 7 * 24 * 3_600_000, 'capped at a week')
    assert.deepEqual(parseMute('OFF', 0), { kind: 'off' })
    assert.equal(parseMute('0h', 0), null)
    assert.equal(parseMute('irgendwann', 0), null)
  })

  test('/sperren locks; afterwards everything is ignored, also buttons', async () => {
    const h = setup()
    h.thread('t-q4')
    const a = h.approval('t-q4')
    const { out } = await h.send(h.say('/sperren'))
    assert.equal(out.action, 'locked')
    assert.ok(h.store.kvGet(KV.locked))
    const tapped = await h.send(h.tap(a.card_message_id, CB.approval, a.id, 'accept'))
    assert.equal(tapped.r.target.reason, 'locked')
    assert.equal(h.t3.dispatched.length, 0)
  })

  test('/stopp: as reply stops that thread; without context a picker of running threads, never a guess', async () => {
    const h = setup()
    h.thread('t-k7', {}, { status: 'running' })
    h.thread('t-m3', {}, { status: 'idle' })
    const q = h.question('t-k7')
    const reply = await h.send(h.say('/stopp', { replyTo: q.card_message_id }))
    assert.equal(reply.out.action, 'stopped')
    assert.equal(h.t3.of('thread.stop')[0].threadId, 't-k7')
    assert.match(h.outbox.texts().at(-1), /Stopp an .* geschickt/)

    const bare = await h.send(h.say('/stop'))
    assert.equal(bare.out.action, 'stop_picker')
    assert.equal(h.t3.of('thread.stop').length, 1, 'nothing stopped yet')
    const picker = h.outbox.last('sendMessage')
    assert.match(picker.params.text, /Welchen Thread soll ich stoppen/)
    const buttons = picker.params.reply_markup.inline_keyboard.flat()
    assert.equal(buttons.length, 2, 'only the running thread plus Verwerfen')
    // A typed message does not join the stop picker.
    const typed = await h.send(h.say('hallo'))
    assert.notEqual(typed.out.pendingInputId, bare.out.pendingInputId)
    await h.send(h.tap(picker.mid, CB.picker, bare.out.pendingInputId, 'c0'))
    assert.equal(h.t3.of('thread.stop').length, 2)
    assert.equal(h.t3.of('thread.stop')[1].threadId, 't-k7')

    const none = setup({ lang: 'en' })
    none.thread('t-x', {}, { status: 'completed' })
    const res = await none.send(none.say('/stop'))
    assert.equal(res.out.action, 'nothing_running')
    assert.match(none.outbox.texts().at(-1), /Nothing is running/)
  })

  test('/stopp #K7 and /stop K7 stop by tag; an unknown tag is said so', async () => {
    const h = setup()
    const k7 = h.thread('t-k7', {}, { status: 'running' })
    await h.send(h.say(`/stopp #${k7.handle}`))
    await h.send(h.say(`/stop ${k7.handle.toLowerCase()}`))
    assert.deepEqual(h.t3.of('thread.stop').map(c => c.threadId), ['t-k7', 't-k7'])
    await h.send(h.say('/stopp #ZZ'))
    assert.equal(h.t3.of('thread.stop').length, 2)
    assert.match(h.outbox.texts().at(-1), /Diesen Thread kenne ich nicht/)
  })

  test('/threads lists waiting and running threads with a button each; a tap re-sends the open card', async () => {
    const h = setup()
    const k7 = h.thread('t-k7', { title_cache: 'Login-Refactor' }, { status: 'waiting' })
    const p2 = h.thread('t-p2', { title_cache: 'API-Docs' }, { status: 'running' })
    h.thread('t-old', {}, { status: 'completed' })
    const q = h.question('t-k7')
    const { out } = await h.send(h.say('/threads'))
    assert.deepEqual([out.waiting, out.running], [1, 1])
    const msg = h.outbox.last('sendMessage')
    assert.equal(msg.params.text, '<b>1 wartet auf dich</b> · 1 arbeitet')
    assert.deepEqual(msg.params.reply_markup.inline_keyboard.map(row => row.map(b => b.text)), [['🟠 Login-Refactor · Frage'], ['🟠 API-Docs · Webshop']])
    const data = msg.params.reply_markup.inline_keyboard.flat().map(b => decodeCallback(b.callback_data).choice)
    assert.deepEqual(data, [`h${k7.handle}`, `h${p2.handle}`])
    assert.equal(h.store.getSent(OWNER, msg.mid).kind, 'overview')
    // Tap on #K7: its open card again, with buttons.
    const tapK7 = await h.send(h.tap(msg.mid, CB.overview, 'ov', `h${k7.handle}`))
    assert.equal(tapK7.out.action, 'card')
    assert.equal(h.store.getRequest(q.id).card_message_id, h.outbox.last('sendMessage').mid)
    // Tap on #P2 (nothing open): a ForceReply prompt to write to it.
    const tapP2 = await h.send(h.tap(msg.mid, CB.overview, 'ov', `h${p2.handle}`))
    assert.equal(tapP2.out.action, 'prompt')
    const prompt = h.outbox.last('sendMessage')
    assert.equal(prompt.params.reply_markup.force_reply, true)
    // Replying to that prompt routes to the thread (level 3).
    h.t3.projections.set('t-p2', idle('t-p2'))
    const reply = await h.send(h.say('weiter so', { replyTo: prompt.mid }))
    assert.equal(reply.r.level, '3')
    assert.equal(h.t3.of('message.dispatch')[0].threadId, 't-p2')
  })

  test('/threads: a thread that needs a secret waits for the user too; its button says so and never opens a prompt for it', async () => {
    const h = setup()
    const k7 = h.thread('t-k7', { title_cache: 'Login-Refactor' }, { status: 'waiting', user_only_pending: true })
    const p2 = h.thread('t-p2', { title_cache: 'API-Docs' }, { status: 'waiting', user_only_pending: true })
    const secret = h.openRequest('t-k7', { source: 'secret', kind: 'secret', t3_request_id: 'item-1' })
    const q = h.question('t-p2')
    h.openRequest('t-p2', { source: 'secret', kind: 'secret', t3_request_id: 'item-2' })
    const { out } = await h.send(h.say('/threads'))
    assert.deepEqual([out.waiting, out.running], [2, 0])
    const msg = h.outbox.last('sendMessage')
    assert.equal(msg.params.text, '<b>2 warten auf dich</b>')
    assert.deepEqual(msg.params.reply_markup.inline_keyboard.flat().map(b => b.text).sort(), ['🟠 API-Docs · Frage', '🟠 Login-Refactor · Geheimnis'], 'what can be answered here goes first')
    const tap = await h.send(h.tap(msg.mid, CB.overview, 'ov', `h${k7.handle}`))
    assert.deepEqual([tap.out.action, tap.out.requestId], ['card', Number(secret.id)])
    const notice = h.outbox.last('sendMessage')
    assert.match(notice.params.text, /Geheimnis\. Bitte gib es am PC ein/)
    assert.equal(notice.params.reply_markup, undefined, 'no prompt that asks for it here')
    const answered = await h.send(h.say('hunter2', { replyTo: notice.mid }))
    assert.equal(answered.out.action, 'secret_at_pc')
    assert.equal(h.t3.dispatched.length, 0)
    const other = await h.send(h.tap(msg.mid, CB.overview, 'ov', `h${p2.handle}`))
    assert.equal(other.out.requestId, Number(q.id))
  })

  test('[⇄ Wechseln] on the pinned line lists threads; a pick makes it the one written to, and the list goes', async () => {
    const h = setup()
    const k7 = h.thread('t-k7', { title_cache: 'Login-Refactor' })
    h.thread('t-q4', { title_cache: 'Migration v3', provider: 'codex' })
    h.thread('t-gone', { title_cache: 'Alt' }, { archived: true })
    h.store.recordSent({ chat_id: OWNER, message_id: 880, kind: 'pin', loud: false })
    const list = await h.send(h.tap(880, CB.overview, 'ov', 'switch'))
    assert.equal(list.out.action, 'switch_list')
    const msg = h.outbox.last('sendMessage')
    assert.match(msg.params.text, /An wen willst du schreiben\?/)
    const labels = msg.params.reply_markup.inline_keyboard.flat().map(b => b.text)
    assert.ok(labels.some(l => /Login-Refactor/.test(l)) && labels.some(l => /Migration v3/.test(l)))
    assert.ok(!labels.some(l => /Alt/.test(l)), 'archived threads are not offered')
    const pick = await h.send(h.tap(msg.mid, CB.overview, 'ov', `w${k7.handle}`))
    assert.equal(pick.out.action, 'switched')
    assert.equal(h.store.getFocus(OWNER), 't-k7')
    assert.ok(h.outbox.of('deleteMessage').some(d => d.params.message_id === msg.mid), 'the list goes away')
    // The next plain message goes there (after the 5 s).
    h.t3.projections.set('t-k7', idle('t-k7'))
    const next = await h.send(h.say('dann mach weiter'))
    assert.equal(next.out.action, 'hold')
    assert.equal(h.store.getPendingInput(next.out.pendingInputId).target_thread, 't-k7')
  })

  test('/status answers from local data and counts like /threads', async () => {
    const h = setup()
    h.thread('t-k7', {}, { status: 'waiting' })
    h.thread('t-p2', {}, { status: 'running' })
    h.thread('t-gone', {}, { status: 'running', archived: true })
    h.question('t-k7')
    h.question('t-gone')
    h.store.kvSet(KV.muted, NOW + 30 * MIN)
    await h.send(h.say('/status'))
    const text = h.outbox.texts().at(-1)
    assert.match(text, /^<b>Verbunden<\/b> · du bist weg\n1 wartet · 1 arbeitet\nRuhezeit 22:00–07:00\nStumm bis /)
    await h.send(h.say('/threads'))
    assert.equal(h.outbox.texts().at(-1), '<b>1 wartet auf dich</b> · 1 arbeitet')
    assert.equal(h.t3.dispatched.length, 0)
  })

  test('/start: paired owner gets a short hint; a pairing code during "Neu koppeln" goes to the pairing', async () => {
    const h = setup({ withPairing: true })
    const plain = await h.send(h.say('/start'))
    assert.equal(plain.out.action, 'start')
    assert.match(h.outbox.texts().at(-1), /Schon verbunden/)
    const offer = h.pairing.issue()
    const coded = await h.send(h.say(`/start ${offer.code}`))
    assert.deepEqual([coded.out.action, coded.out.outcome], ['pairing', 'claimed'])
    assert.match(h.outbox.texts().at(-1), /bestätige die Kopplung/)
    const link = await h.send(h.say('/start p_AAAAAAAAAAAAAAAAAAAAAA'))
    assert.equal(link.out.outcome, 'link_invalid')
    assert.match(h.outbox.texts().at(-1), /abgelaufen/)
  })

  test('pairingReply covers the outcomes and stays silent where it should', () => {
    for (const kind of ['claimed', 'need_code', 'link_invalid', 'wrong_code', 'locked', 'rate_limited']) {
      for (const lang of ['de', 'en']) assert.ok(pairingReply({ kind }, lang)?.text, `${kind}/${lang}`)
    }
    for (const kind of ['rejected', 'no_window', 'not_pairing']) assert.equal(pairingReply({ kind }, 'de'), null)
  })

  test('"💬 Antworten" on a done card opens a ForceReply to its thread', async () => {
    const h = setup()
    const k7 = h.thread('t-k7')
    h.store.recordSent({ chat_id: OWNER, message_id: 800, kind: 'info', thread_id: 't-k7', loud: true })
    const { out } = await h.send(h.tap(800, CB.finished, k7.handle, 'reply'))
    assert.equal(out.action, 'prompt')
    assert.equal(h.outbox.last('sendMessage').params.reply_markup.force_reply, true)
  })
})

// ─── against the fakes: real t3client, real botapi, outbox contract ──────────────────────────────────────────────

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FAKE_CLI = path.join(HERE, 'fixtures', 'telegram', 'fake-t3.mjs')

/** The real outbox (lib/outbox.mjs) against the fake Bot API, wired the way the service must wire it. */
function realOutbox(store, api) {
  const outbox = createOutbox({ store, api, timing: { minGapMs: 0 }, hooks: { onSent: (row, info) => applySentLink(store, row, info) } })
  outbox.start()
  return { outbox, sink: outboxSink(outbox), drain: () => outbox.whenIdle() }
}

describe('against the fake T3 and the fake Bot API', () => {
  let bot
  before(async () => {
    bot = await startFakeBotApi({ longPollMaxMs: 200 })
  })
  after(async () => {
    await bot?.close()
  })

  async function stack(t) {
    bot.reset()
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-resp-'))
    const fake = await createFakeT3({ home })
    const client = createT3Client({ paths: { t3: home, data: path.join(home, 'void', 'telegram') }, execPath: process.execPath, binPath: FAKE_CLI, timing: { backoffMinMs: 20, backoffMaxMs: 150, readyWaitMs: 8000, requestTimeoutMs: 8000, cliTimeoutMs: 20_000 } })
    client.start()
    const store = openStore(':memory:')
    store.setOwner({ user_id: OWNER, chat_id: OWNER, paired_via: 'qr' })
    store.setBot({ bot_id: BOT })
    const api = createBotApi({ token: bot.token, baseUrl: bot.baseUrl })
    const { outbox, sink, drain } = realOutbox(store, api)
    t.after(async () => {
      await outbox.stop()
      await client.stop()
      await fake.close()
      store.close()
      try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) } catch {}
    })
    return { fake, client, store, sink, drain }
  }

  test('an approval tap reaches T3 through the WebSocket; Telegram shows the card closed and the tap answered', async t => {
    const { fake, client, store, sink, drain } = await stack(t)
    store.ensureThreadLink('thread-1', { provider: 'codex', project_name: 'Backend', title_cache: 'Migration v3' })
    const { request } = store.openRequest({ thread_id: 'thread-1', source: 'runtime', kind: 'command', t3_request_id: 'req-9', steps_json: { command: 'npm run db:migrate', cwd: 'D:/work/backend' }, allowed_decisions_json: ['accept', 'decline'] })
    store.transitionRequest(request.id, 'created', 'open')
    const responder = createResponder({ store, t3: client, outbox: sink, getSnapshot: () => null })
    // The card goes out through the outbox contract like the notifier's would.
    responder.sendCard(request.id, OWNER)
    await drain()
    const card = store.getRequest(request.id).card_message_id
    assert.ok(card, 'the outbox wrote the card id back')
    const button = bot.message(OWNER, card).reply_markup.inline_keyboard.flat().find(b => decodeCallback(b.callback_data)?.choice === 'accept')
    const update = bot.pushCallback({ chatId: OWNER, messageId: card, data: button.callback_data })
    const snapshot = {
      now: Date.now(), owner: { user_id: OWNER, chat_id: OWNER }, botId: BOT,
      openRequests: store.listOpenRequests().map(toRouterRequest), requestById: id => toRouterRequest(store.getRequest(id)),
      sentIndex: mid => store.getSent(OWNER, mid), handles: store.listThreadLinks(), pendingInputs: [],
    }
    const out = await responder.handle(route(update, snapshot), update)
    assert.equal(out.action, 'decided')
    const cmd = fake.record.commands.find(c => c.type === 'runtime-request.respond')
    assert.deepEqual([cmd.requestId, cmd.decision, cmd.commandId], ['req-9', 'accept', `tg:${BOT}.cb:${update.callback_query.id}`])
    await drain()
    assert.match(bot.message(OWNER, card).text, /^✓ Migration v3\nErlaubt · \d\d:\d\d\n/)
    assert.equal(bot.message(OWNER, card).reply_markup, undefined)
    assert.ok(bot.callbackAnswer(update.callback_query.id), 'the callback query was answered')
  })

  test('every card, receipt, picker and ask the responder builds is accepted by the Bot API', async t => {
    const { store, sink, drain } = await stack(t)
    const clock = makeClock(Date.now())
    const t3 = fakeT3()
    t3.projections.set('t-a', idle('t-a'))
    store.ensureThreadLink('t-a', { provider: 'claudeAgent', project_name: 'Web<shop> & Co', title_cache: 'Login "Refactor"' })
    store.ensureThreadLink('t-b', { provider: 'gemini', project_name: 'Docs', title_cache: 'Suche' })
    const live = { 't-a': { status: 'idle' }, 't-b': { status: 'running' } }
    const open = (thread, row) => {
      const { request } = store.openRequest({ thread_id: thread, source: 'runtime', t3_request_id: `r${Math.random()}`, ...row })
      store.transitionRequest(request.id, 'created', 'open')
      return request.id
    }
    const snap = () => ({
      now: clock.now(), owner: { user_id: OWNER, chat_id: OWNER }, botId: BOT,
      openRequests: store.listOpenRequests().map(toRouterRequest), requestById: id => toRouterRequest(store.getRequest(id)),
      sentIndex: mid => store.getSent(OWNER, mid), handles: store.listThreadLinks().map(l => ({ ...l, project_title: l.project_name, ...live[l.thread_id] })),
      pendingInputs: store.listPendingInputs({ chatId: OWNER }).map(toRouterPending),
    })
    let commands
    const responder = createResponder({ store, t3, clock, outbox: sink, getSnapshot: snap, live: id => live[id], commands: { handle: (...a) => commands.handle(...a) } })
    commands = createCommands({ store, t3, responder, clock, outbox: sink, live: id => live[id], status: () => ({ pcName: 'PC <1>' }) })
    const q = open('t-a', { kind: 'user_input', steps_json: [{ id: 'q', question: 'A <b> & B?', options: OPTIONS }] })
    open('t-b', { kind: 'user_input', steps_json: [{ id: 'q', question: 'X?', options: [] }] })
    for (const id of [q, ...store.listOpenRequests().map(r => r.id)]) responder.sendCard(id, OWNER)
    await drain()
    const msg = (text, extra = {}) => {
      const m = bot.pushMessage({ chatId: OWNER, fromId: OWNER, text, ...extra })
      return m
    }
    // picker (two open questions), a tap on it, /threads, /status, /hilfe, /stopp picker, unknown command
    for (const text of ['A < B & "C"', '/threads', '/status', '/hilfe', '/stopp', '/xyz', '/stumm 1h']) {
      const u = msg(text)
      await responder.handle(route(u, snap()), u)
      await drain()
    }
    const failed = bot.calls.filter(c => c.done && c.response && c.response.ok === false)
    assert.deepEqual(failed.map(c => `${c.method}: ${c.response.description}`), [])
    assert.ok(bot.callsOf('sendMessage').length >= 8)
  })
})

// ─── integration findings: edits, follow-ups, claims ─────────────────────────────────────────────────────────────

describe('edits during a hold, follow-ups, and claims shared with requests.mjs', () => {
  let nextEdit = 50_000
  const edited = (u, text) => ({ update_id: nextEdit++, edited_message: { ...u.message, text, edit_date: u.message.date + 2 } })

  test('"ja" on the approval card edited to "nein" within the 5 s: nothing is decided, the card comes back', async () => {
    const h = setup()
    h.thread('t-q4', { provider: 'codex' })
    const a = h.approval('t-q4')
    const u = h.say('ja', { replyTo: a.card_message_id })
    const first = await h.send(u)
    assert.equal(first.out.action, 'hold')
    const cardsBefore = h.outbox.of('sendMessage').filter(i => i.record?.kind === 'card').length
    const { r, out } = await h.send(edited(u, 'nein'))
    assert.equal(r.target.kind, 'hold')
    assert.equal(out.action, 'edit_cancelled')
    await h.advance(HOLD_MS * 2)
    assert.equal(h.t3.of('runtime-request.respond').length, 0, 'the correction never turns into an approval')
    const cards = h.outbox.of('sendMessage').filter(i => i.record?.kind === 'card')
    assert.equal(cards.length, cardsBefore + 1, 'the card is shown again so the user taps what they mean')
    assert.match(cards.at(-1).params.text, /npm run db:migrate/)
    assert.equal(h.store.getRequest(a.id).state, 'open')
  })

  test('"ja" edited to "Ja!" keeps the hold: still the same decision', async () => {
    const h = setup()
    h.thread('t-q4', { provider: 'codex' })
    const a = h.approval('t-q4')
    const u = h.say('ja', { replyTo: a.card_message_id })
    await h.send(u)
    const { out } = await h.send(edited(u, 'Ja!'))
    assert.equal(out.action, 'replaced')
    await h.advance(HOLD_MS)
    assert.equal(h.t3.of('runtime-request.respond')[0]?.decision, 'accept')
  })

  test('"2" edited to "3" during the hold answers option 3', async () => {
    const h = setup()
    h.thread('t-k7')
    h.question('t-k7')
    const u = h.say('2')
    const first = await h.send(u)
    assert.equal(first.out.action, 'hold')
    const { out } = await h.send(edited(u, '3'))
    assert.equal(out.action, 'replaced')
    await h.advance(HOLD_MS)
    const [cmd] = h.t3.of('runtime-request.respond')
    assert.deepEqual(cmd.answers, { q1: 'Nein, beibehalten' })
  })

  test('"2" and a follow-up text: the question gets the option and the text, nothing is lost', async () => {
    const h = setup()
    h.thread('t-k7')
    h.question('t-k7')
    await h.send(h.say('2'))
    const second = await h.send(h.say('und lass die Admin-Sessions in Ruhe'))
    assert.equal(second.out.action, 'joined')
    await h.advance(HOLD_MS * 2)
    const [cmd] = h.t3.of('runtime-request.respond')
    assert.equal(cmd.answers.q1, 'Nur inaktive, älter als 30 Tage\n\nund lass die Admin-Sessions in Ruhe')
  })

  test('a follow-up to an option of a question without free text: option answered, the text follows as a queued message', async () => {
    const h = setup()
    h.thread('t-k7')
    h.t3.projections.set('t-k7', idle('t-k7'))
    h.question('t-k7', [{ id: 'q1', header: 'Tokens', question: 'Welche?', options: OPTIONS, allowCustomAnswer: false }])
    await h.send(h.say('2'))
    await h.send(h.say('und lass die Admin-Sessions in Ruhe'))
    await h.advance(HOLD_MS * 2)
    const [cmd] = h.t3.of('runtime-request.respond')
    assert.deepEqual(cmd.answers, { q1: 'Nur inaktive, älter als 30 Tage' })
    const [msg] = h.t3.of('message.dispatch')
    assert.ok(msg, 'the extra text reaches the thread')
    assert.match(msg.text, /und lass die Admin-Sessions in Ruhe$/)
    assert.equal(msg.commandId, `${cmd.commandId}:more`)
  })

  test('a claim in flight survives the notifier\'s sweep; a closure T3 noted meanwhile wins over a transient failure', async () => {
    const h = setup()
    h.thread('t-k7')
    const q = h.question('t-k7')
    let fail
    const dispatch = h.t3.dispatch
    h.t3.dispatch = cmd => (cmd.type === 'runtime-request.respond' ? new Promise((_, reject) => (fail = reject)) : dispatch(cmd))
    const card = h.store.getRequest(q.id).card_message_id
    const pending = h.send(h.tap(card, CB.question, q.id, '0:o1'))
    await until(() => fail, 'the answer in flight')
    assert.equal(h.store.getRequest(q.id).state, 'claiming')
    // The notifier's tick runs the stale-claim sweep every 5 s; a claim of a few seconds is not stale.
    const requests = createRequests({ store: h.store, clock: h.clock })
    h.clock.advance(6000)
    createNotifier({ store: h.store, requests, clock: h.clock }).tick()
    assert.equal(h.store.getRequest(q.id).state, 'claiming', 'the claim stays while T3 has not answered')
    // T3 reports the request closed (answered at the PC) while our dispatch is still out.
    requests.apply({ type: 'request.closed', threadId: 't-k7', key: requestKey('runtime', q.t3_request_id), closure: { status: 'resolved' } })
    assert.equal(h.store.getRequest(q.id).state, 'claiming')
    fail(new T3Error('offline', 'T3 went away'))
    await pending
    const after = h.store.getRequest(q.id)
    assert.equal(after.state, 'done', 'not back to open: T3 closed it, so no phantom open request stays')
    assert.equal(after.resolved_by, 'pc')
  })
})

async function until(fn, what, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await new Promise(r => setTimeout(r, 5))
  }
}
