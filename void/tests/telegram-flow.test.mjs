// Telegram conversation flow: reactions instead of receipts (with the receipt as fallback), the pinned
// "Du schreibst an …" line, image cards with their text fallback, and answers that quote the user's message.
//   node --test void/tests/telegram-flow.test.mjs
import './lib/isolate.mjs'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createOutbox } from '../features/telegram/lib/outbox.mjs'
import { TelegramError } from '../features/telegram/lib/botapi.mjs'
import { createPinBar } from '../features/telegram/lib/pinbar.mjs'
import { outboxSink } from '../features/telegram/lib/responder.mjs'
import { quoting } from '../features/telegram/lib/notifier.mjs'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'void-telegram-flow-'))
after(() => fs.rmSync(TMP, { recursive: true, force: true }))
let fileNo = 0
const tmpFile = () => path.join(TMP, `s${++fileNo}`, 'state.sqlite')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const CHAT = 42

async function until(fn, what, { timeoutMs = 30_000, stepMs = 5 } = {}) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
    await sleep(stepMs)
  }
}

/** A real outbox on a real store; the fake API answers by method, `refuse` makes a method fail with a 400. */
function rig(t, { refuse = new Set(), renderImage = null } = {}) {
  const store = openStore(tmpFile(), { clock: { now: () => Date.now() } })
  const calls = []
  const events = { sent: [], failed: [] }
  let mid = 700
  const api = {
    async call(method, params, { files } = {}) {
      calls.push({ method, params, files })
      if (refuse.has(method)) throw new TelegramError({ kind: 'bad_request', code: 400, method, description: 'Bad Request: REACTION_INVALID' })
      if (/^send/.test(method)) return { message_id: ++mid, text: params.text, caption: params.caption }
      if (/^edit/.test(method)) return { message_id: params.message_id, text: params.text }
      return true
    },
  }
  const hooks = { onSent: (row, info) => events.sent.push({ row, info }), onFailed: (row, info) => events.failed.push({ row, info }) }
  const outbox = createOutbox({ store, api, timing: { minGapMs: 0, stopGraceMs: 100 }, hooks, renderImage })
  t.after(async () => {
    await outbox.stop({ graceMs: 50 })
    store.close()
  })
  outbox.start()
  return { store, outbox, calls, events, hooks }
}

test('a reaction goes out as a reaction; where Telegram refuses it, the receipt is sent instead', async t => {
  const ok = rig(t)
  const sink = outboxSink(ok.outbox)
  sink.enqueue({
    chatId: CHAT, kind: 'reaction', method: 'setMessageReaction',
    params: { message_id: 55, reaction: [{ type: 'emoji', emoji: '👀' }] },
    fallback: { method: 'sendMessage', params: { text: '↪ an #K7 ✓ eingereiht', reply_parameters: { message_id: 55 } }, record: { kind: 'receipt' } },
  })
  await until(() => ok.events.sent.length === 1, 'the reaction')
  assert.deepEqual(ok.calls.map(c => c.method), ['setMessageReaction'])
  assert.deepEqual(ok.calls[0].params.reaction, [{ type: 'emoji', emoji: '👀' }])

  const refused = rig(t, { refuse: new Set(['setMessageReaction']) })
  outboxSink(refused.outbox).enqueue({
    chatId: CHAT, kind: 'reaction', method: 'setMessageReaction', threadId: 't-k7',
    params: { message_id: 56, reaction: [{ type: 'emoji', emoji: '👨‍💻' }] },
    fallback: { method: 'sendMessage', params: { text: '↪ an #K7 ✓ zugestellt', reply_parameters: { message_id: 56 } }, record: { kind: 'receipt' } },
  })
  await until(() => refused.events.sent.length === 1, 'the fallback receipt')
  assert.deepEqual(refused.calls.map(c => c.method), ['setMessageReaction', 'sendMessage'])
  assert.equal(refused.calls[1].params.chat_id, CHAT)
  assert.equal(refused.calls[1].params.text, '↪ an #K7 ✓ zugestellt')
  assert.equal(refused.events.failed.length, 0)
  const sent = refused.store.getSent(CHAT, 701)
  assert.equal(sent?.kind, 'receipt', 'the fallback is remembered as what it is')
  assert.equal(sent?.thread_id, 't-k7')
})

test('an image card is drawn at send time; without a picture its text card goes out', async t => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const drawn = []
  const ok = rig(t, { renderImage: async spec => (drawn.push(spec), png) })
  const card = {
    method: 'sendPhoto',
    params: { caption: '✅ <b>Login-Refactor</b> ist fertig · 12 min', parse_mode: 'HTML' },
    image: { kind: 'done', data: { title: 'Login-Refactor' } },
    fallback: { method: 'sendMessage', params: { text: '✅ <b>Login-Refactor</b> ist fertig · 12 min\nText', parse_mode: 'HTML' } },
  }
  ok.outbox.enqueue({ chatId: CHAT, kind: 'done', payload: card, record: { kind: 'card' } })
  await until(() => ok.events.sent.length === 1, 'the photo')
  assert.equal(ok.calls[0].method, 'sendPhoto')
  assert.deepEqual(drawn, [{ kind: 'done', data: { title: 'Login-Refactor' } }])
  assert.deepEqual([...ok.calls[0].files.photo.data], [...png])
  assert.equal(ok.calls[0].files.photo.contentType, 'image/png')
  assert.equal(ok.store.getSent(CHAT, 701)?.kind, 'card')

  const broken = rig(t, { renderImage: async () => { throw new Error('wasm gone') } })
  broken.outbox.enqueue({ chatId: CHAT, kind: 'done', payload: card, record: { kind: 'card' } })
  await until(() => broken.events.sent.length === 1, 'the text card')
  assert.deepEqual(broken.calls.map(c => c.method), ['sendMessage'], 'nothing half-drawn reaches Telegram')

  const none = rig(t)
  none.outbox.enqueue({ chatId: CHAT, kind: 'done', payload: card, record: { kind: 'card' } })
  await until(() => none.events.sent.length === 1, 'the text card without a renderer')
  assert.equal(none.calls[0].method, 'sendMessage')

  const refused = rig(t, { refuse: new Set(['sendPhoto']), renderImage: async () => png })
  refused.outbox.enqueue({ chatId: CHAT, kind: 'done', payload: card, record: { kind: 'card' } })
  await until(() => refused.events.sent.length === 1, 'the text card after a refused photo')
  assert.deepEqual(refused.calls.map(c => c.method), ['sendPhoto', 'sendMessage'])
})

test('an approval does not wait for a picture that is being drawn', async t => {
  const drawing = []
  const { outbox, calls, events } = rig(t, { renderImage: spec => new Promise(resolve => drawing.push({ spec, resolve })) })
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
  const photo = n => ({ chatId: CHAT, kind: 'done', dedupeKey: 'done:t:r', payload: { method: 'sendPhoto', params: { caption: `c${n}` }, image: { kind: 'done', n }, fallback: { method: 'sendMessage', params: { text: `t${n}` } } } })
  outbox.enqueue(photo(1))
  await until(() => drawing.length === 1, 'the drawing')
  outbox.enqueue({ chatId: CHAT, kind: 'card', payload: { text: 'Freigabe' } })
  await until(() => events.sent.length === 1, 'the approval')
  assert.deepEqual(calls.map(c => c.params.text), ['Freigabe'])
  // A newer version takes the row's place meanwhile: its own picture goes out, not the one half done.
  outbox.enqueue(photo(2))
  await until(() => drawing.length === 2, 'the second drawing')
  drawing[0].resolve(new Uint8Array([1]))
  drawing[1].resolve(png)
  await until(() => events.sent.length === 2, 'the picture')
  await sleep(20)
  assert.deepEqual(calls.map(c => c.method), ['sendMessage', 'sendPhoto'])
  assert.equal(calls[1].params.caption, 'c2')
  assert.deepEqual([...calls[1].files.photo.data], [...png])
})

test('an answer quotes the message it answers', () => {
  const msg = { text: 'x', parse_mode: 'HTML' }
  assert.deepEqual(quoting(msg, 77).reply_parameters, { message_id: 77, allow_sending_without_reply: true })
  assert.equal(quoting(msg, null), msg)
  assert.equal(quoting(msg, 'abc'), msg)
})

// ---- the pinned line ---------------------------------------------------------------------------------------------

function pinRig({ partner = null, pinned = null } = {}) {
  let t0 = 1_780_000_000_000
  const timers = []
  const clock = {
    now: () => t0,
    advance(ms) { t0 += ms },
    setTimeout(fn, ms) { const h = { fn, at: t0 + ms }; timers.push(h); return h },
    clearTimeout(h) { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1) },
    run() { const due = timers.filter(h => h.at <= t0); for (const h of due) { timers.splice(timers.indexOf(h), 1); h.fn() } },
  }
  const store = openStore(':memory:', { clock })
  store.setOwner({ user_id: 9, chat_id: CHAT, name: 'V', paired_via: 'qr' })
  const items = []
  const outbox = { enqueue: item => (items.push(item), { id: items.length }) }
  const refs = { 't-k7': { provider: 'claudeAgent', project: 'Webshop', title: 'Login-Refactor', handle: 'K7' }, 't-q4': { provider: 'codex', project: 'Backend', title: 'Migration v3', handle: 'Q4' } }
  const state = { partner }
  const bar = createPinBar({ store, outbox, clock, lang: () => 'de', partner: () => state.partner, refOf: id => refs[id], ...(pinned ? { pinnedId: pinned } : {}) })
  return { store, clock, items, bar, state }
}

test('the pinned line is sent once, pinned without a sound, then only edited when the partner changes', () => {
  const r = pinRig({ partner: { threadId: 't-k7' } })
  assert.equal(r.bar.refresh().action, 'send')
  const [send] = r.items
  assert.equal(send.method, 'sendMessage')
  assert.equal(send.kind, 'pin')
  assert.equal(send.params.text, '✍️ 🟠 <b>Login-Refactor</b> · Webshop\nHierhin gehen deine Nachrichten.')
  assert.equal(send.params.disable_notification, true)
  assert.equal(send.params.reply_markup.inline_keyboard[0][0].text, '⇄ Wechseln')
  assert.equal(r.bar.refresh().action, 'sending', 'no second line while the first is on its way')

  // The outbox reports the id: the line is pinned silently.
  assert.equal(r.bar.onSent({ kind: 'pin', chat_id: CHAT, payload_json: { method: 'sendMessage' } }, { messageIds: [900] }), true)
  const pin = r.items.at(-1)
  assert.deepEqual([pin.method, pin.params], ['pinChatMessage', { message_id: 900, disable_notification: true }])

  assert.equal(r.bar.refresh().action, 'same')
  r.state.partner = { threadId: 't-q4' }
  assert.equal(r.bar.refresh().action, 'edit')
  const edit = r.items.at(-1)
  assert.equal(edit.method, 'editMessageText')
  assert.equal(edit.params.message_id, 900)
  assert.equal(edit.params.text, '✍️ 🔵 <b>Migration v3</b> · Backend\nHierhin gehen deine Nachrichten.')
  r.state.partner = null
  r.bar.refresh()
  assert.equal(r.items.at(-1).params.text, '✍️ Gerade an niemanden – ich frage, wohin')

  // The user deleted the line: the failed edit makes the next refresh send and pin it again.
  assert.equal(r.bar.onFailed({ kind: 'pin', chat_id: CHAT, payload_json: { method: 'editMessageText' } }), true)
  r.clock.advance(2_000)
  r.clock.run()
  assert.equal(r.items.at(-1).method, 'sendMessage')
  assert.equal(r.bar.onSent({ kind: 'card', chat_id: CHAT, payload_json: { method: 'sendMessage' } }, { messageIds: [1] }), false, 'other rows are not its business')
})

test('a cleared chat: the line is pinned again when Telegram reports nothing pinned; another pin is left alone', async () => {
  let pinnedNow = 900
  const asked = []
  const r = pinRig({ partner: { threadId: 't-k7' }, pinned: async chatId => (asked.push(chatId), pinnedNow) })
  r.bar.refresh()
  r.bar.onSent({ kind: 'pin', chat_id: CHAT, payload_json: { method: 'sendMessage' } }, { messageIds: [900] })
  assert.equal((await r.bar.check()).action, 'skip', 'just pinned: nothing to ask yet')
  r.clock.advance(3 * 60_000)
  assert.equal((await r.bar.check()).action, 'pinned')
  assert.deepEqual(asked, [CHAT])
  // The user pinned a message of their own: not ours to undo.
  pinnedNow = 950
  assert.equal((await r.bar.check()).action, 'other')
  // The chat was cleared: nothing is pinned. The old line goes (if it is still there) and a new one is sent.
  pinnedNow = null
  const before = r.items.length
  assert.equal((await r.bar.check()).action, 'repin')
  assert.deepEqual(r.items.slice(before).map(i => i.method), ['deleteMessage', 'sendMessage'])
  assert.equal(r.items.at(-2).params.message_id, 900)
  // The delete failing (the message is gone) does not touch the new line's state.
  assert.equal(r.bar.onFailed({ kind: 'pin', chat_id: CHAT, payload_json: { method: 'deleteMessage' } }), true)
  r.bar.onSent({ kind: 'pin', chat_id: CHAT, payload_json: { method: 'sendMessage' } }, { messageIds: [990] })
  assert.deepEqual([r.items.at(-1).method, r.items.at(-1).params.message_id], ['pinChatMessage', 990])
  // Telegram not reachable: nothing changes.
  r.clock.advance(3 * 60_000)
  const quiet = pinRig({ partner: { threadId: 't-k7' }, pinned: async () => { throw new Error('offline') } })
  quiet.bar.refresh()
  quiet.bar.onSent({ kind: 'pin', chat_id: CHAT, payload_json: { method: 'sendMessage' } }, { messageIds: [5] })
  quiet.clock.advance(3 * 60_000)
  assert.equal((await quiet.bar.check()).action, 'unknown')
  // Without the question (no pinnedId) there is no check at all.
  assert.equal((await pinRig().bar.check()).action, 'skip')
})

test('/start brings the line back anew, also where Telegram still reports the old one', () => {
  const r = pinRig({ partner: { threadId: 't-k7' } })
  r.bar.refresh()
  r.bar.onSent({ kind: 'pin', chat_id: CHAT, payload_json: { method: 'sendMessage' } }, { messageIds: [900] })
  const before = r.items.length
  assert.equal(r.bar.repin().action, 'send')
  assert.deepEqual(r.items.slice(before).map(i => [i.method, i.params.message_id ?? null]), [['deleteMessage', 900], ['sendMessage', null]])
})

test('the pinned line waits for a lost first send only so long, and pokes coalesce', () => {
  const r = pinRig({ partner: { threadId: 't-k7' } })
  r.bar.refresh()
  r.clock.advance(2 * 60_000)
  assert.equal(r.bar.refresh().action, 'send', 'a send that never reported back is tried again')
  const before = r.items.length
  r.bar.onSent({ kind: 'pin', chat_id: CHAT, payload_json: { method: 'sendMessage' } }, { messageIds: [901] })
  r.state.partner = { threadId: 't-q4' }
  r.bar.poke()
  r.bar.poke()
  r.clock.advance(1_500)
  r.clock.run()
  const edits = r.items.slice(before).filter(i => i.method === 'editMessageText')
  assert.equal(edits.length, 1, 'several pokes make one edit')
})
