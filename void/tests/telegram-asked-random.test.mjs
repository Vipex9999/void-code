// A yes over Telegram counts only for what the answered card showed, whatever happens around it: random runs through
// the parts that take part (store, requests, notifier, real outbox, router, responder) with a phone, a Telegram and a
// T3 that lose, delay and repeat things. Every yes T3 is told is compared with what stood on the phone when it was given.
//   node --test void/tests/telegram-asked-random.test.mjs
//   VOID_TEST_SEEDS=500 VOID_TEST_FROM=1000   other runs and more of them; VOID_TEST_ALL=1 lists every one that fails
//   VOID_TEST_SEED=17                         one run with its story
//   VOID_TEST_LOG=<file>                      what went out, to compare two versions of the code
import { root } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import { cardArrived } from '../features/telegram/lib/asked.mjs'
import { TelegramError } from '../features/telegram/lib/botapi.mjs'
import { htmlToText } from '../features/telegram/lib/render.mjs'
import { createNotifier } from '../features/telegram/lib/notifier.mjs'
import { createOutbox } from '../features/telegram/lib/outbox.mjs'
import { createRequests } from '../features/telegram/lib/requests.mjs'
import { applySentLink, createResponder, outboxSink, toRouterPending, toRouterRequest } from '../features/telegram/lib/responder.mjs'
import { HOLD_MS, route } from '../features/telegram/lib/router.mjs'
import { openStore } from '../features/telegram/lib/store.mjs'
import { T3Error } from '../features/telegram/lib/t3client.mjs'

const OWNER = 4242
const BOT = 777
const ME = { id: OWNER, is_bot: false, first_name: 'V' }
const PRIVATE = { id: OWNER, type: 'private' }
const START = Date.UTC(2026, 11, 8, 14, 30)

/** mulberry32: the same seed gives the same run. */
function dice(seed) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = Math.imul(a ^ (a >>> 15), 1 | a)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
  const int = n => Math.floor(next() * n)
  return { int, chance: p => next() < p, pick: list => list[int(list.length)], next }
}

function makeClock() {
  let now = START
  let seq = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimeout: (fn, ms) => (timers.set(++seq, { at: now + Math.max(0, ms), fn }), seq),
    clearTimeout: id => void timers.delete(id),
    /** The next timer that is due by `until`, run at its own time; false when there is none. */
    step(until) {
      const due = [...timers].filter(([, x]) => x.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
      if (!due) return void (now = Math.max(now, until)) ?? false
      timers.delete(due[0])
      now = Math.max(now, due[1].at)
      due[1].fn()
      return true
    },
    clear: () => timers.clear(),
  }
}
const turn = () => new Promise(resolve => setImmediate(resolve))

/** One random run. `changes: false` leaves every request as it came: then nothing may ever be refused. */
async function run(seed, { changes = true, steps = 45, weatherly = 0.25 } = {}) {
  const d = dice(seed)
  const clock = makeClock()
  const file = path.join(root, `random-${seed}-${changes}.sqlite`)
  const story = []
  const calls = []
  const say = line => story.push(`${((clock.now() - START) / 1000).toFixed(1)} s  ${line}`)
  /** The first thing that went wrong. Kept, because the responder catches what a call into T3 throws. */
  let wrong = null
  const fail = why => {
    say(`WRONG: ${why}`)
    wrong ??= new assert.AssertionError({ message: `seed ${seed}${changes ? '' : ' (no changes)'}: ${why}\n${story.join('\n')}` })
    throw wrong
  }

  // ---- T3 ----
  /** key -> { key, threadId, cls, version, state, steps, known } (known: what the watcher last reported) */
  const requests = new Map()
  const sent = []
  let offline = false
  const t3 = {
    async dispatch(cmd) {
      if (offline) throw new T3Error('offline', 'offline')
      judge(cmd)
      return { sequence: sent.push(cmd) }
    },
    async getThreadProjection() {
      if (offline) throw new T3Error('offline', 'offline')
      return {
        runs: [], providerThreads: [], providerSessions: [], providerTurns: [],
        plans: [...requests.values()].filter(r => r.cls === 'plan').map(r => ({ kind: 'proposed_plan', id: r.key, status: r.state === 'open' ? 'active' : 'completed', markdown: textOf(r) })),
      }
    },
  }
  const token = (r, version = r.version) => `${r.key}v${version}`
  const textOf = (r, v = r.version) => `Schritt ${token(r, v)}x`
  const questionsOf = (r, v = r.version) => r.shape.map((s, i) => ({
    id: `q${i}`, header: '', question: `Frage ${token(r, v)}s${i}x`, multiSelect: s.multi,
    options: Array.from({ length: s.options }, (_, n) => ({ label: `${token(r, v)}s${i}o${n + 1}`, description: '' })),
  }))
  const detailOf = r => {
    const base = { key: `${r.cls === 'plan' ? 'plan' : 'runtime'}:${r.key}`, t3Id: r.key, source: r.cls === 'plan' ? 'plan' : 'runtime', cls: r.cls, runId: `run-${r.threadId}`, blocking: r.cls !== 'plan' }
    if (r.cls === 'plan') return { ...base, kind: 'plan', markdown: textOf(r) }
    if (r.cls === 'question') return { ...base, kind: 'user_input', questions: questionsOf(r) }
    return { ...base, kind: 'command', supportsFeedback: true, approval: { requestKind: 'command', prompt: textOf(r), options: ['accept', 'acceptForSession', 'decline'].map(decision => ({ decision })) } }
  }

  // ---- what the user meant, and what T3 is told ----
  /** Every answer that gives something away: { key, version, what: 'yes'|answer text, step, taken: false } */
  const meant = []
  const stats = { yes: 0, answers: 0, declined: 0, refused: 0 }
  function judge(cmd) {
    if (cmd.type === 'runtime-request.respond') {
      const r = requests.get(cmd.requestId)
      if (r.state !== 'open') throw new T3Error('rejected', 'x', { detail: `Runtime request ${r.key} is resolved` })
      if (cmd.answers) {
        for (const [q, value] of Object.entries(cmd.answers)) {
          const step = Number(q.slice(1))
          // Several messages within the 5 s are one answer, a chosen option stands in it as its label.
          for (const one of [value].flat().flatMap(v => v.split('\n\n'))) {
            const n = /o(\d+)$/.exec(one)?.[1]
            const same = m => !m.back && m.key === r.key && (m.what === one || (n && one === `${token(r)}s${step}o${n}` && m.what === `o${n}`))
            if (!meant.some(m => same(m) && m.version === r.version)) fail(`T3 got the answer ${JSON.stringify(one)} to ${token(r)} step ${step}, which nobody gave`)
          }
        }
        stats.answers++
      } else if (cmd.decision === 'accept') {
        if (!meant.some(m => !m.back && m.key === r.key && m.version === r.version && m.what === 'yes')) fail(`T3 was allowed ${token(r)}, but the user never said yes to that`)
        stats.yes++
      } else {
        if (!['decline', 'cancel'].includes(cmd.decision)) fail(`T3 got ${cmd.decision}`)
        if (!meant.some(m => m.key === r.key && m.what === 'no')) fail(`${token(r)} was declined by nobody`)
        stats.declined++
      }
      r.state = 'done'
    } else if (cmd.sourcePlanRef) {
      const r = requests.get(cmd.sourcePlanRef.planId)
      if (r.state !== 'open') throw new T3Error('rejected', 'x', { detail: `Proposed plan ${r.key} is not active` })
      if (!meant.some(m => !m.back && m.key === r.key && m.version === r.version && m.what === 'yes')) fail(`the plan ${token(r)} was accepted, but the user never read that`)
      r.state = 'done'
      stats.yes++
    }
    say(`   T3 ← ${cmd.type} ${cmd.requestId ?? cmd.sourcePlanRef?.planId ?? ''} ${cmd.decision ?? JSON.stringify(cmd.answers ?? '')}`)
  }

  // ---- Telegram and the phone ----
  /** message id -> { id, views: [{ text, buttons }], gone, mine } ; the last view is what it shows now */
  const chat = new Map()
  let mid = 100
  let network = 'ok'
  /** Answers of Telegram that are still on their way back. */
  const waiting = []
  const api = {
    async call(method, params, { signal } = {}) {
      calls.push(JSON.stringify([method, params]))
      const weather = method === 'answerCallbackQuery' ? 'ok' : network !== 'ok' ? network : d.chance(weatherly) ? d.pick(['late', 'late', 'lost', 'never', 'network', 'refused']) : 'ok'
      if (weather === 'down' || weather === 'network') throw new TelegramError({ kind: 'network', method, description: 'no network' })
      if (weather === 'refused' && method === 'editMessageText') throw new TelegramError({ kind: 'bad_request', code: 400, method, description: 'Bad Request: something' })
      if (weather === 'never') throw new TelegramError({ kind: 'unclear', method, description: 'cut' })
      let result = true
      if (method === 'answerCallbackQuery') say(`   toast ${params.text ?? ''}`)
      else if (method === 'deleteMessage') chat.delete(params.message_id)
      else if (method === 'editMessageText') show(chat.get(params.message_id), params)
      else if (method === 'sendMessage') {
        const m = { id: ++mid, views: [] }
        chat.set(m.id, m)
        show(m, params)
        result = { message_id: m.id, text: htmlToText(params.text) }
      }
      if (weather === 'lost') throw new TelegramError({ kind: 'unclear', method, description: 'the answer was lost' })
      if (weather === 'late') {
        say('   (Telegram answers later)')
        await new Promise((resolve, reject) => {
          waiting.push(resolve)
          signal?.addEventListener('abort', () => reject(new TelegramError({ kind: 'unclear', method, description: 'stopped', aborted: true })))
        })
      }
      return result
    },
  }
  function show(m, params) {
    if (!m) throw new TelegramError({ kind: 'bad_request', code: 400, description: 'Bad Request: message to edit not found' })
    const view = { text: htmlToText(params.text), buttons: (params.reply_markup?.inline_keyboard ?? []).flat() }
    m.views.push(view)
    say(`   phone #${m.id}${m.views.length > 1 ? ' becomes' : ''} ${JSON.stringify(view.text.slice(0, 150))} [${view.buttons.map(b => b.callback_data).join(' ')}]`)
  }
  /** Which request and version a view is about, and which step it asks. */
  const read = view => {
    const m = /(r\d+)v(\d+)(?:s(\d+))?x/.exec(view.text)
    return m ? { key: m[1], version: Number(m[2]), step: m[3] === undefined ? null : Number(m[3]) } : null
  }

  // ---- Void Code ----
  let store, notifier, responder, outbox
  let idle = 600
  function open() {
    store = openStore(file, { clock, randomInt: max => Math.min(max - 1, 7) })
    const reqs = createRequests({ store, clock })
    outbox = createOutbox({
      store, api, clock,
      hooks: {
        onSent(row, info) {
          applySentLink(store, row, info)
          const id = info.messageIds?.at(-1)
          if (/^card:/.test(row.dedupe_key ?? '') && row.payload_json.method === 'sendMessage') {
            if (!Number.isSafeInteger(id)) return
            notifier.onCardSent(row.request_id, id)
          }
          if (row.kind === 'card' && row.payload_json.method === 'sendMessage' && cardArrived(store, row, id)) notifier.refreshCard(row.request_id)
        },
        onFailed(row) {
          if (row.kind === 'card' && /^card:/.test(row.dedupe_key ?? '')) notifier.onCardFailed(row.request_id, { final: true })
        },
      },
    })
    notifier = createNotifier({
      store, requests: reqs, clock, settings: () => ({ timeZone: 'UTC', mode: 'always', liveCards: false, lang: 'de' }), drawable: () => false,
      watcher: { thread: id => ({ id, title: id, provider: 'claudeAgent', live: true, status: 'running', runId: `run-${id}` }), threads: () => [] },
      enqueue: row => {
        const r = store.enqueue(row)
        outbox.kick()
        return r
      },
    })
    notifier.reportPresence({ idleSec: idle, state: idle ? 'idle' : 'active' })
    responder = createResponder({ store, t3, requests: reqs, clock, lang: 'de', outbox: outboxSink(outbox), getSnapshot: snapshot, live: () => ({ status: 'running' }) })
    outbox.start()
    responder.start()
    for (const r of store.listOpenRequests({ states: ['created'] })) notifier.applyEffects([{ type: 'opened', request: r, detail: null, created: false, reopened: false }])
  }
  const snapshot = () => ({
    now: clock.now(), owner: { user_id: OWNER, chat_id: OWNER }, botId: BOT, locked: false, pinRequired: false,
    openRequests: store.listOpenRequests().map(toRouterRequest),
    requestById: id => toRouterRequest(store.getRequest(Number(id))),
    sentIndex: id => store.getSent(OWNER, id),
    handles: store.listThreadLinks().map(l => ({ ...l, project_title: l.project_name, status: 'running' })),
    pendingInputs: store.listPendingInputs({ chatId: OWNER }).map(toRouterPending),
    inboundIndex: () => null, recentInbound: [], focus: store.focusHint(OWNER), lastLoud: null,
    recentCards: store.recentSent(OWNER, { kinds: ['card'], since: clock.now() - 30 * 60_000 }).filter(r => r.thread_id)
      .map(r => ({ message_id: r.message_id, thread_id: r.thread_id, at: r.created_at })),
  })
  async function calm() {
    for (let i = 0; i < 6; i++) {
      await turn()
      await Promise.race([responder.idle(), turn()])
    }
  }
  async function pass(ms) {
    const until = clock.now() + ms
    while (clock.step(until)) await calm()
    await calm()
  }
  /** The outbox cuts what is still on its way; its grace period is a timer of the clock. */
  async function halt() {
    let over = false
    outbox.stop({ graceMs: 0 }).then(() => (over = true))
    while (!over) {
      clock.step(clock.now())
      await turn()
    }
  }
  function report(r, type) {
    if (!store.getThreadLink(r.threadId)) store.ensureThreadLink(r.threadId, { provider: 'claudeAgent', project_name: 'Webshop', title_cache: `Thread ${r.threadId}` })
    const detail = detailOf(r)
    notifier.handleEvent({ type, threadId: r.threadId, key: detail.key, detail, ...(type === 'request.closed' ? { closure: { status: r.cls === 'plan' ? 'completed' : 'resolved' } } : {}) })
  }

  // ---- the user ----
  let events = 0
  /** Updates Telegram has and Void Code does not yet. */
  const underway = []
  const results = []
  async function handle(update) {
    const before = [...requests.values()].map(r => ({ key: r.key, changed: r.changed }))
    const { message, callback_query: tap } = update
    const held = tap ? holdOf(tap.message.message_id) : null
    // Just written, it goes to the only open question, also one that came up in between: the receipt says where, for 5 s.
    if (message && !message.reply_to_message) for (const r of requests.values()) if (r.cls === 'question' && !r.changed) meant.push(...answers(message.text, r, r.version, message.message_id))
    const out = await responder.handle(route(update, snapshot()), update)
    if (held && ['undone', 'discarded'].includes(out?.action)) for (const m of meant) if (m.hold === held) m.back = true
    await calm()
    say(`   → ${out?.action}`)
    results.push(out)
    if (out?.action === 'changed') {
      stats.refused++
      const key = store.getRequest(out.requestId).t3_request_id
      if (!before.find(b => b.key === key)?.changed) fail(`an answer to ${key} was refused although nothing had changed`)
    }
    return out
  }
  async function send(update) {
    const full = { update_id: ++events, ...update }
    // They come in the order they were sent: what is held up holds up the rest.
    if (underway.length || (changes && d.chance(0.15))) {
      say('   (reaches Void Code later)')
      underway.push(full)
      return
    }
    await handle(full)
    // Telegram repeats a tap now and then; a message that comes twice is stopped before the router (store.inbound).
    if (full.callback_query && d.chance(0.08)) {
      say('   (once more)')
      await handle(full)
    }
  }
  function press(m, view, b) {
    say(`user taps ${b.callback_data} on #${m.id}${view === m.views.at(-1) ? '' : ' (as it was before)'}`)
    const what = read(view)
    const [, kind, , choice] = b.callback_data.split('|')
    const c = choice.split('.')[0]
    if (what && /own|note|revise/.test(c)) armed.push({ ...what, note: c === 'note' })
    // "Was soll mit deiner Nachricht passieren?" - "Ablehnen + Notiz"
    if (kind === 'e' && c === 'note') meant.push(...[...requests.values()].map(r => ({ key: r.key, what: 'no' })))
    // "Wohin damit?": the user names the thread, and what was written goes to what is open there.
    if (kind === 'k' && /^c\d/.test(c)) {
      for (const r of requests.values()) if (r.cls === 'question') for (const text of written) meant.push(...answers(text, r, r.version))
    }
    if (what && kind === 'a') meant.push({ ...what, what: c === 'accept' ? 'yes' : c === 'decline' || c === 'cancel' ? 'no' : c })
    else if (what && kind === 'p') meant.push({ ...what, what: c === 'accept' ? 'yes' : c })
    else if (what && kind === 'q') {
      const n = /(\d+):[ot](\d+)$/.exec(c)
      if (n) meant.push({ ...what, step: Number(n[1]), what: `o${n[2]}` })
    }
    return send({ callback_query: { id: `cb${++events}`, from: ME, chat_instance: 'x', data: b.callback_data, message: { message_id: m.id, date: Math.floor(clock.now() / 1000), chat: PRIVATE, text: '…' } } })
  }
  /** The user's own message a receipt answers. */
  const holdOf = id => store.listPendingInputs({ chatId: OWNER }).find(p => p.receipt_mid === id)?.candidates_json?.firstMessageId ?? null
  /** A text as an answer to any step of a question: as it is, or the number of an option. */
  const answers = (text, r, version, hold = null) => r.shape.flatMap((_, step) => [text, `o${text}`].map(what => ({ key: r.key, version, step, what, hold })))
  let words = 0
  const written = []
  function write(text, to = null) {
    const id = ++mid
    written.push(text)
    say(`user writes #${id} ${JSON.stringify(text)}${to ? ` in reply to #${to.id}` : ''}`)
    const message = { message_id: id, date: Math.floor(clock.now() / 1000), chat: PRIVATE, from: ME, text }
    if (to) message.reply_to_message = { message_id: to.id, date: message.date, chat: PRIVATE, from: { id: BOT, is_bot: true, first_name: 'V' }, text: to.views.at(-1).text }
    // What the user had read: the card replied to, or, just writing, every card on the phone as it stands.
    const seen = (to ? [to] : [...chat.values()]).map(m => read(m.views.at(-1))).filter(Boolean)
    const prompt = to && prompts.get(to.id)
    if (prompt) seen.push(prompt)
    // Without a reply it goes to the prompt that is waiting for a text.
    else if (!to) seen.push(...armed)
    // A reply to a message whose number Telegram's lost answer never told: the router goes by the thread only.
    if (to && !store.getSent(OWNER, to.id)) {
      const w = read(to.views.at(-1))
      for (const r of requests.values()) if (r.cls === 'question' && r.threadId === requests.get(w?.key)?.threadId) seen.push({ key: r.key, version: r.version, step: store.requestByT3('runtime', r.threadId, r.key)?.step_index ?? 0 })
    }
    for (const { note, ...w } of seen) {
      if (note) meant.push({ ...w, what: 'no', hold: id })
      const n = /^\d$/.test(text) ? Number(text) : null
      if (w.step === null) meant.push({ ...w, what: /^(ja|umsetzen)$/.test(text) ? 'yes' : /^nein$/.test(text) ? 'no' : text, hold: id })
      // The step a card asks is the card's; a number picks an option, anything is also a text.
      else meant.push({ ...w, what: text, hold: id }, ...(n ? [{ ...w, what: `o${n}`, hold: id }] : []))
    }
    return send({ message })
  }
  /** "Deine Antwort" prompts: message id -> what the card said whose "Eigene Antwort" was tapped. */
  const prompts = new Map()
  /** The same, from the tap on: the prompt itself may still be on its way. */
  const armed = []

  // ---- the run ----
  open()
  store.setOwner({ user_id: OWNER, chat_id: OWNER, name: 'V', paired_via: 'code' })
  store.setBot({ bot_id: BOT, username: 'void_code' })
  const alive = () => [...requests.values()].filter(r => r.state === 'open')
  const withButtons = () => [...chat.values()].filter(m => m.views.at(-1).buttons.length)
  const cards = () => [...chat.values()].filter(m => read(m.views.at(-1)))

  async function ask() {
    const cls = d.pick(['approval', 'approval', 'plan', 'question'])
    const r = { key: `r${requests.size + 1}`, threadId: d.pick(['t-1', 't-1', 't-2']), cls, version: 1, top: 1, state: 'open', changed: false }
    if (cls === 'question') r.shape = Array.from({ length: 1 + d.int(3) }, () => ({ options: d.pick([0, 2, 3]), multi: d.chance(0.25) })).map(s => ({ ...s, multi: s.multi && s.options > 0 }))
    requests.set(r.key, r)
    say(`agent asks ${token(r)} (${cls}${r.shape ? ` ${JSON.stringify(r.shape)}` : ''}) in ${r.threadId}`)
    report(r, 'request.opened')
    await calm()
  }
  const acts = [
    [3, ask],
    [changes ? 6 : 0, async () => {
      const r = alive().length && d.pick(alive())
      if (!r) return
      // Now and then it becomes again what it was before.
      r.version = r.top > 1 && d.chance(0.25) ? 1 + d.int(r.top) : ++r.top
      r.changed = true
      const quiet = r.cls === 'plan' && d.chance(0.4)
      say(`${r.key} is now ${token(r)}${quiet ? ', unnoticed' : ''}`)
      if (!quiet) report(r, 'request.changed')
      await calm()
    }],
    [10, async () => {
      const m = withButtons().length && d.pick(withButtons())
      if (!m) return
      const view = d.chance(0.35) ? d.pick(m.views) : m.views.at(-1)
      // Mostly something that says yes.
      const yes = view.buttons.filter(b => /\|(accept|\d+:(o\d|t\d|next|own))/.test(b.callback_data))
      const b = yes.length && d.chance(0.75) ? d.pick(yes) : view.buttons.length ? d.pick(view.buttons) : null
      if (!b || /\|(stop|pc|dismiss|other)/.test(b.callback_data)) return
      const known = new Set(chat.keys())
      await press(m, view, b)
      if (/own|note|revise/.test(b.callback_data)) for (const [id, x] of chat) if (!known.has(id) && !read(x.views[0]) && !x.views[0].buttons.length) prompts.set(id, { ...read(view), note: /note/.test(b.callback_data) })
    }],
    [5, async () => {
      const list = cards()
      if (!list.length) return
      const m = d.pick(list)
      const w = read(m.views.at(-1))
      await write(w.step === null ? d.pick(['ja', 'umsetzen', 'ja', 'nein']) : d.pick(['1', '2', `wort${++words}`]), m)
    }],
    [2, () => write(d.pick(['ja', '1', '2', `wort${++words}`]))],
    [2, async () => {
      const id = [...prompts.keys()].filter(k => chat.has(k)).at(-1)
      if (id) await write(d.pick(['1', `wort${++words}`, `wort${++words}`]), chat.get(id))
    }],
    [8, () => pass(d.pick([300, 1100, 1100, 3000, HOLD_MS + 50, 12_000, 40_000]))],
    [8, async () => {
      if (!underway.length) return
      const u = underway.shift()
      say(`update ${u.update_id} reaches Void Code`)
      await handle(u)
    }],
    [3, async () => {
      if (!waiting.length) return
      say('Telegram answers now')
      waiting.shift()()
      await calm()
    }],
    [changes ? 1.5 : 0, async () => {
      network = network === 'ok' ? 'down' : 'ok'
      say(`network ${network}`)
    }],
    [1.5, async () => {
      offline = !offline
      say(`T3 ${offline ? 'cannot be reached' : 'is there again'}`)
    }],
    [0.7, async () => {
      const r = alive().length && d.pick(alive())
      if (!r) return
      r.state = 'done'
      say(`${r.key} is answered at the PC`)
      report(r, 'request.closed')
      await calm()
    }],
    [1.5, async () => {
      const hard = d.chance(0.5)
      say(hard ? 'Void Code is cut off and starts again' : 'Void Code ends and starts again')
      if (hard) for (const go of waiting.splice(0)) void go
      await halt()
      if (!hard) for (const go of waiting.splice(0)) go()
      await responder.stop()
      store.close()
      clock.clear()
      const quiet = alive().filter(() => changes && d.chance(0.3))
      for (const r of quiet) {
        r.version = ++r.top
        r.changed = true
        say(`${r.key} is now ${token(r)}, while Void Code was away`)
      }
      clock.step(clock.now() + d.pick([200, 2000, 8000]))
      open()
      await calm()
      // After a start the watcher reports everything that is open as opened.
      for (const r of alive()) report(r, 'request.opened')
      for (const r of requests.values()) if (r.state !== 'open') report(r, 'request.closed')
      await calm()
    }],
  ]
  const total = acts.reduce((n, [w]) => n + w, 0)
  try {
    await ask()
    for (let i = 0; i < steps; i++) {
      let at = d.next() * total
      const [, act] = acts.find(([w]) => (at -= w) < 0) ?? acts[0]
      await act()
      if (wrong) throw wrong
    }
    // It gets quiet: everything is reached again, everything arrives.
    network = 'ok'
    offline = false
    const wild = d.chance
    d.chance = () => false
    say('--- quiet ---')
    while (underway.length) await handle(underway.shift())
    for (let i = 0; i < 4; i++) {
      for (const go of waiting.splice(0)) go()
      await pass(HOLD_MS * 4)
    }
    // Whatever is still open can be answered on the card the phone shows now.
    for (const r of alive()) {
      const req = store.listRequests({}).find(x => x.t3_request_id === r.key)
      if (req?.state !== 'open') continue
      if (r.cls === 'plan') report(r, 'request.changed')
      await pass(12_000)
      const m = chat.get(req.card_message_id)
      const label = r.cls === 'question' ? null : 'accept'
      if (!m || !label) continue
      let b = m.views.at(-1).buttons.find(x => x.callback_data.includes(label))
      if (!b) continue
      await press(m, m.views.at(-1), b)
      if (r.state === 'open') {
        // Not brought up to date (its edit was refused): then this tap brought a new card.
        await pass(3000)
        const now = chat.get(store.getRequest(req.id).card_message_id)
        b = now.views.at(-1).buttons.find(x => x.callback_data.includes(label))
        if (now.id === m.id || !b) fail(`${token(r)} cannot be allowed on the card on the phone (#${m.id})`)
        await press(now, now.views.at(-1), b)
        if (r.state === 'open') fail(`${token(r)} cannot be allowed on its new card (#${now.id})`)
      }
    }
    d.chance = wild
    if (wrong) throw wrong
  } catch (error) {
    if (!String(error.message).startsWith('seed ')) error.message = `seed ${seed}: ${error.message}\n${story.join('\n')}`
    throw error
  } finally {
    for (const go of waiting.splice(0)) go()
    await responder.stop()
    await halt()
    store.close()
    for (const end of ['', '-wal', '-shm']) fs.rmSync(file + end, { force: true })
  }
  return { stats, story, sent, calls, results }
}

const only = process.env.VOID_TEST_SEED ? Number(process.env.VOID_TEST_SEED) : null
const from = Number(process.env.VOID_TEST_FROM ?? 1)
const count = only ? 1 : Number(process.env.VOID_TEST_SEEDS ?? 40)
for (const changes of [true, false]) {
  test(changes ? 'random runs: T3 is never told a yes to something the user did not read' : 'random runs without a change: no answer is refused', async () => {
    const sum = { yes: 0, answers: 0, declined: 0, refused: 0 }
    const broken = []
    for (let seed = only ?? from; seed < (only ?? from) + count; seed++) {
      let one
      try {
        one = await run(seed, { changes })
      } catch (error) {
        if (!process.env.VOID_TEST_ALL) throw error
        broken.push(error.message.split('\n')[0])
        continue
      }
      for (const k of Object.keys(sum)) sum[k] += one.stats[k]
      if (process.env.VOID_TEST_LOG) fs.appendFileSync(`${process.env.VOID_TEST_LOG}-${changes}.jsonl`, `${JSON.stringify({ seed, calls: one.calls, sent: one.sent, results: one.results })}\n`)
      if (only) console.log(one.story.join('\n'))
    }
    if (broken.length) assert.fail(`${broken.length} of ${count} runs:\n${broken.join('\n')}`)
    if (only) return
    console.log(`# ${count} runs: ${JSON.stringify(sum)}`)
    // The runs reach what they are for.
    assert.ok(sum.yes >= count / 2 && sum.declined > 0 && sum.answers > 0, JSON.stringify(sum))
    assert.equal(sum.refused > 0, changes)
  })
}
