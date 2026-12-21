// Telegram routing cascade (void/features/telegram/lib/router.mjs): the worked cases of plan 5.10,
// the Phase-1 acceptance items 3-6, the fixed rules and the word lists.
//   node --test void/tests/telegram-router.test.mjs
import './lib/isolate.mjs'
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  route, routeToThread, yesNo, isPlanAccept, matchOption, similarity, parseCommand, parsePrefix,
  findFooterHandle, parseCallbackData, classifySoftQuestion, extractContent, requestClass,
  pendingStep, undoOption, conversationPartner, HOLD_MS, PARK_TTL_MS, PARK_NUDGE_MS, UNDO_WINDOW_MS,
} from '../features/telegram/lib/router.mjs'

// ─── Fixtures ────────────────────────────────────────────────────────────────────────────────

const NOW = Date.UTC(2026, 11, 8, 14, 30)
const MIN = 60_000
const OWNER = { user_id: 4242, chat_id: 4242 }
const BOT = 777
const CHAT = { id: OWNER.chat_id, type: 'private' }
const ME = { id: OWNER.user_id, is_bot: false, first_name: 'V' }
const BOT_USER = { id: BOT, is_bot: true, first_name: 'Void Code' }
const sec = ms => Math.floor(ms / 1000)

const THREADS = {
  K7: { thread_id: 't-k7', handle: 'K7', project_id: 'p-shop', project_title: 'Webshop', title_cache: 'Login-Refactor', provider: 'claude', status: 'waiting', last_activity_at: NOW - 3 * MIN },
  Q4: { thread_id: 't-q4', handle: 'Q4', project_id: 'p-back', project_title: 'Backend', title_cache: 'Migration v3', provider: 'codex', status: 'waiting', last_activity_at: NOW - 9 * MIN },
  M3: { thread_id: 't-m3', handle: 'M3', project_id: 'p-docs', project_title: 'Doku-Site', title_cache: 'Suche reparieren', provider: 'gemini', status: 'completed', last_activity_at: NOW - 20 * MIN },
  P2: { thread_id: 't-p2', handle: 'P2', project_id: 'p-back', project_title: 'Backend', title_cache: 'API-Docs', provider: 'opencode', status: 'running', can_steer: false, last_activity_at: NOW - 1 * MIN },
}

const OPTIONS = [
  { label: 'Ja, alle sofort (empfohlen)' },
  { label: 'Nur inaktive, älter als 30 Tage' },
  { label: 'Nein, beibehalten' },
]

function question(id, thread, over = {}) {
  return {
    id, thread_id: thread, source: 'runtime', kind: 'user_input', state: 'open',
    created_at: NOW - 3 * MIN, card_message_id: 500, step_index: 0,
    steps_json: JSON.stringify([{ id: 'q1', question: 'Sollen die alten Session-Tokens ungültig werden?', options: OPTIONS }]),
    ...over,
  }
}
function approval(id, thread, over = {}) {
  return {
    id, thread_id: thread, source: 'runtime', kind: 'command', state: 'open',
    created_at: NOW - 9 * MIN, card_message_id: 510, allowed_decisions_json: '["accept","decline"]', redacted: 0, ...over,
  }
}

/** A snapshot with sensible defaults; requests in `all` are findable by id, open ones are "open". */
function snap({ requests = [], sent = [], threads = Object.values(THREADS), pending = [], inbound = {}, ...rest } = {}) {
  const byId = new Map(requests.map(r => [r.id, r]))
  const sentIdx = new Map(sent.map(s => [s.message_id, s]))
  return {
    now: NOW, owner: OWNER, botId: BOT, onlineSince: NOW - 60 * MIN,
    openRequests: requests.filter(r => !['resolved', 'expired', 'cancelled', 'superseded', 'undeliverable'].includes(r.state)),
    requestById: id => byId.get(id) ?? null,
    sentIndex: sentIdx,
    handles: threads,
    pendingInputs: pending,
    inboundIndex: mid => inbound[mid] ?? null,
    recentInbound: [],
    focus: null,
    lastLoud: null,
    ...rest,
  }
}

let nextMid = 1000
function msg(text, over = {}) {
  const m = { message_id: nextMid++, date: sec(NOW - 2_000), chat: CHAT, from: ME, ...over }
  if (text != null) m.text = text
  return { update_id: nextMid, message: m }
}
/** A reply (swipe) to message `mid`; `from` decides whether it was ours, the user's, etc. */
function reply(text, mid, { from = BOT_USER, replyText = '', replyDate = sec(NOW - 5 * MIN), ...over } = {}) {
  return msg(text, { reply_to_message: { message_id: mid, date: replyDate, chat: CHAT, from, text: replyText }, ...over })
}
function tap(data, mid, { from = ME, chat = CHAT } = {}) {
  return { update_id: nextMid++, callback_query: { id: 'cb' + nextMid, from, data, message: { message_id: mid, date: sec(NOW - MIN), chat, from: BOT_USER } } }
}
const card = (mid, requestId, thread, kind = 'card') => ({ message_id: mid, thread_id: thread, request_id: requestId, kind })

// ─── Plan 5.10: the worked cases ─────────────────────────────────────────────────────────────

describe('plan 5.10 worked cases', () => {
  test('User tippt „2" auf der Karte von #K7 → Stufe 1 → Option 2 (button choice for that request, no hold)', () => {
    const q = question('C1', 't-k7')
    const r = route(tap('v1|q|C1|2', 500), snap({ requests: [q], sent: [card(500, 'C1', 't-k7')] }))
    assert.equal(r.level, '1')
    assert.deepEqual(r.target, { kind: 'request', threadId: 't-k7', requestId: 'C1', choice: { type: 'button', cardKind: 'q', value: '2' } })
    assert.equal(r.holdMs, 0)
  })

  test('User wischt „mach erst die Tests" auf die offene Karte #K7 → Stufe 3 → freie Antwort', () => {
    const q = question('C1', 't-k7')
    const r = route(reply('mach erst die Tests', 500), snap({ requests: [q], sent: [card(500, 'C1', 't-k7')] }))
    assert.equal(r.level, '3')
    assert.equal(r.target.kind, 'request')
    assert.equal(r.target.requestId, 'C1')
    assert.deepEqual(r.target.choice, { type: 'text', stepIndex: 0, questionId: 'q1', text: 'mach erst die Tests' })
    assert.equal(r.holdMs, 0)
  })

  test('User wischt „2" auf Karte #K7, die am PC schon beantwortet ist → Rückfrage, nichts geht raus', () => {
    const q = question('C1', 't-k7', { state: 'resolved', resolved_by: 'desktop', resolved_at: NOW - 2 * MIN })
    const r = route(reply('2', 500), snap({ requests: [q], sent: [card(500, 'C1', 't-k7')] }))
    assert.equal(r.target.kind, 'confirm')
    assert.equal(r.target.reason, 'answered_elsewhere')
    assert.equal(r.target.threadId, 't-k7')
    assert.deepEqual(r.target.options, ['send', 'discard'])
    assert.equal(r.target.choice, undefined)
  })

  test('User wischt auf ein abgelaufenes telegram_ask → Rückfrage „Frage ist abgelaufen"', () => {
    const ask = question('C2', 't-m3', { source: 'mcp_ask', kind: 'telegram_ask', steps_json: null, expires_at: NOW - MIN })
    const r = route(reply('ok mach so', 520), snap({ requests: [ask], sent: [card(520, 'C2', 't-m3')] }))
    assert.equal(r.target.kind, 'confirm')
    assert.equal(r.target.reason, 'expired')
  })

  test('User antwortet auf eine Frage, deren Lauf beendet ist (Anfrage abgebrochen) → Rückfrage', () => {
    const q = question('C1', 't-k7', { state: 'cancelled' })
    const r = route(reply('Nur inaktive', 500), snap({ requests: [q], sent: [card(500, 'C1', 't-k7')] }))
    assert.equal(r.target.kind, 'confirm')
    assert.equal(r.target.reason, 'run_ended')
  })

  test('User wischt auf eine Fertig-Karte → Stufe 3 → neue Nachricht an den Thread (gewollt)', () => {
    const r = route(reply('jetzt noch die Doku', 530), snap({ sent: [card(530, null, 't-m3')] }))
    assert.equal(r.level, '3')
    assert.deepEqual(r.target, { kind: 'thread', threadId: 't-m3', delivery: 'start' })
    assert.equal(r.holdMs, 0)
    assert.equal(r.content.text, 'jetzt noch die Doku')
  })

  test('Flache Ansicht, nur #K7 fragt, User schreibt „erst tests" → Stufe 7 → 5 s → gesendet (acceptance 3)', () => {
    const q = question('C1', 't-k7')
    const r = route(msg('erst tests'), snap({ requests: [q] }))
    assert.equal(r.level, '7')
    assert.equal(r.target.kind, 'request')
    assert.equal(r.target.threadId, 't-k7')
    assert.equal(r.target.requestId, 'C1')
    assert.equal(r.target.choice.type, 'text')
    assert.equal(r.holdMs, HOLD_MS)
    assert.deepEqual(r.receipt, { style: 'hold', reason: 'only_open_question', threadId: 't-k7', requestId: 'C1' })
  })

  test('Zwei Karten offen; „✏️ Eigene Antwort" bei der älteren, dazwischen neue Karte → Stufe 2 mit 5 s Bedenkzeit', () => {
    const older = question('C1', 't-k7', { card_message_id: 500, created_at: NOW - 6 * MIN })
    const newer = question('C3', 't-m3', { card_message_id: 540, created_at: NOW - MIN })
    const capture = { id: 'pi1', kind: 'capture', state: 'armed', request_id: 'C1', force_reply_mid: 535, expires_at: NOW + 8 * MIN, mode: 'answer' }
    const s = snap({ requests: [older, newer], sent: [card(500, 'C1', 't-k7'), card(540, 'C3', 't-m3'), card(535, 'C1', 't-k7', 'force_reply')], pending: [capture] })
    const r = route(reply('lieber nur die inaktiven', 535), s)
    assert.equal(r.level, '2')
    assert.equal(r.target.requestId, 'C1')
    assert.equal(r.target.pendingInputId, 'pi1')
    assert.equal(r.holdMs, HOLD_MS)
    assert.equal(r.receipt.reason, 'not_newest_card')

    // Without the newer card in between, level 2 sends at once.
    const s2 = snap({ requests: [older], sent: [card(500, 'C1', 't-k7'), card(535, 'C1', 't-k7', 'force_reply')], pending: [capture] })
    const r2 = route(reply('lieber nur die inaktiven', 535), s2)
    assert.equal(r2.level, '2')
    assert.equal(r2.holdMs, 0)
    assert.equal(r2.receipt, undefined)
    // "Eigene Antwort" is the user's own words: "2" there is text, not option 2.
    const r3 = route(reply('2', 535), s2)
    assert.equal(r3.target.choice.type, 'text')
  })

  test('#K7 Frage und #Q4 Freigabe offen, User schreibt „ja" → Karte #Q4 erneut, „ja" geht nicht an #K7', () => {
    const s = snap({ requests: [question('C1', 't-k7'), approval('A1', 't-q4')] })
    const r = route(msg('ja'), s)
    assert.equal(r.target.kind, 'reshow')
    assert.equal(r.target.requestId, 'A1')
    assert.equal(r.target.threadId, 't-q4')
    assert.notEqual(r.target.threadId, 't-k7')
  })

  test('#K7 Frage und #M3 Frage offen, „im Shop nimm B" → Auswahl, beide vorne', () => {
    const s = snap({ requests: [question('C1', 't-k7'), question('C3', 't-m3', { created_at: NOW - MIN, card_message_id: 540 })] })
    const r = route(msg('im Shop nimm B'), s)
    assert.equal(r.level, '10')
    assert.equal(r.target.kind, 'picker')
    assert.equal(r.target.reason, 'ambiguous')
    assert.deepEqual(new Set(r.target.candidates.slice(0, 2).map(c => c.threadId)), new Set(['t-k7', 't-m3']))
    assert.deepEqual(r.target.candidates.slice(0, 2).map(c => c.badge), ['❓', '❓'])
  })

  test('Agent fragte vor 40 min „Soll ich noch etwas anpassen?" → keine weiche Frage → Auswahl', () => {
    assert.equal(classifySoftQuestion('Fertig, alle Tests grün.\n\nSoll ich noch etwas anpassen?').soft, false)
    // No soft request exists then; the free text is parked without a preselection.
    const r = route(msg('mach noch die Farben'), snap())
    assert.equal(r.target.kind, 'picker')
    assert.equal(r.target.reason, 'none')
    assert.equal(r.target.preselect, null)
  })

  test('nur eine Freigabe offen, freier Text → Auswahl, aber nicht „gerade wartet kein Thread“', () => {
    // An approval never takes free text (no level 7 candidate), yet a thread does wait for the user.
    const r = route(msg('mach noch die Farben'), snap({ requests: [approval('A1', 't-k7')] }))
    assert.equal(r.target.kind, 'picker')
    assert.equal(r.target.reason, 'ambiguous')
    // A secret prompt alone is the user's business at the PC and does not count.
    const s = route(msg('mach noch die Farben'), snap({ requests: [approval('S1', 't-k7', { kind: 'secret', source: 'secret' })] }))
    assert.equal(s.target.reason, 'none')
  })

  test('Agent fragte vor 40 min „Welches Format: A oder B?" → weiche Frage, aber älter als 30 min → Auswahl, #K7 vorgewählt', () => {
    assert.equal(classifySoftQuestion('Ich habe beide Varianten gebaut.\n\nWelches Format: A oder B?').soft, true)
    const soft = { id: 'S1', thread_id: 't-k7', source: 'soft', kind: 'soft', state: 'open', created_at: NOW - 40 * MIN, card_message_id: 560 }
    const r = route(msg('B'), snap({ requests: [soft], lastLoud: { message_id: 560, thread_id: 't-k7', request_id: 'S1', at: NOW - 40 * MIN } }))
    assert.equal(r.target.kind, 'picker')
    assert.equal(r.target.preselect, 't-k7')
    // The same question 10 min ago, still the newest loud message → level 7 with think time.
    const fresh = { ...soft, created_at: NOW - 10 * MIN }
    const r2 = route(msg('B'), snap({ requests: [fresh], lastLoud: { message_id: 560, thread_id: 't-k7', request_id: 'S1', at: NOW - 10 * MIN } }))
    assert.equal(r2.level, '7')
    assert.deepEqual(r2.target, { kind: 'thread', threadId: 't-k7', delivery: 'queue', requestId: 'S1' })
    assert.equal(r2.receipt.reason, 'only_soft_question')
    // ...but not when a newer loud message came from another thread.
    const r3 = route(msg('B'), snap({ requests: [fresh], lastLoud: { message_id: 600, thread_id: 't-m3', request_id: null, at: NOW - 2 * MIN } }))
    assert.equal(r3.target.kind, 'picker')
  })

  test('Screenshot in General „da ist der Fehler" → Stufe 7 (eine Frage) oder Auswahl; kommt als Datei an', () => {
    const photo = { photo: [{ file_id: 'small', file_unique_id: 's' }, { file_id: 'big', file_unique_id: 'b', file_size: 9000 }], caption: 'da ist der Fehler' }
    const one = route(msg(null, photo), snap({ requests: [question('C1', 't-k7')] }))
    assert.equal(one.level, '7')
    assert.equal(one.target.choice.type, 'text')
    assert.equal(one.content.media[0].file_id, 'big')
    assert.equal(one.content.text, 'da ist der Fehler')
    const none = route(msg(null, photo), snap())
    assert.equal(none.target.kind, 'picker')
    assert.equal(none.content.media.length, 1)
  })

  test('Sticker oder Standort in Phase 1 → ehrliche Antwort bzw. Textblock, nie stumm', () => {
    const st = route(msg(null, { sticker: { file_id: 'x', emoji: '😀' } }), snap())
    assert.deepEqual([st.target.kind, st.target.reason, st.target.what], ['ignore', 'unsupported', 'sticker'])
    const loc = route(msg(null, { location: { latitude: 52.52, longitude: 13.405 } }), snap({ requests: [question('C1', 't-k7')] }))
    assert.equal(loc.target.kind, 'request')
    assert.match(loc.content.text, /52\.52, 13\.405/)
  })

  test('Antwort auf eine 4 Monate alte Karte → Stufe 3b über #K7; archiviert → Rückfrage', () => {
    const old = sec(NOW - 120 * 24 * 60 * MIN)
    const u = () => reply('kannst du das nochmal prüfen', 90, { replyText: '🟠 Claude · Webshop › Login-Refactor\n✅ Fertig\n#K7', replyDate: old })
    const r = route(u(), snap({ threads: [{ ...THREADS.K7, status: 'completed' }] }))
    assert.equal(r.level, '3b')
    assert.equal(r.target.kind, 'thread')
    assert.equal(r.target.threadId, 't-k7')
    assert.equal(r.receipt.style, 'arrow')
    const archived = route(u(), snap({ threads: [{ ...THREADS.K7, archived: true }] }))
    assert.equal(archived.target.kind, 'confirm')
    assert.equal(archived.target.reason, 'archived')
    assert.deepEqual(archived.target.options, ['restore_send', 'new_thread', 'discard'])
  })

  test('PC war 3 h aus, 2 Texte warten → Sammel-Auswahl (never inferred, even with a single open question)', () => {
    const s = snap({ requests: [question('C1', 't-k7')], onlineSince: NOW - 20_000 })
    for (const minutesAgo of [180, 170]) {
      const r = route(msg('erst tests', { date: sec(NOW - minutesAgo * MIN) }), s)
      assert.equal(r.target.kind, 'picker')
      assert.equal(r.target.reason, 'backlog')
      assert.equal(r.target.collective, true)
    }
    // Older than 10 min even without an outage: same rule.
    const r = route(msg('erst tests', { date: sec(NOW - 11 * MIN) }), snap({ requests: [question('C1', 't-k7')], onlineSince: null }))
    assert.equal(r.target.reason, 'backlog')
  })

  test('User antwortet auf eine Quittung → Ziel-Thread der Quittung', () => {
    const r = route(reply('und die Admin-Sessions auch', 570), snap({ sent: [{ message_id: 570, thread_id: 't-p2', request_id: 'C9', kind: 'receipt' }] }))
    assert.equal(r.level, '3')
    assert.deepEqual(r.target, { kind: 'thread', threadId: 't-p2', delivery: 'queue' })
  })
})

// ─── Phase-1 acceptance 4-6 ─────────────────────────────────────────────────────────────────

describe('acceptance', () => {
  test('4: two open questions + unclear text → picker, the text is kept, a follow-up joins the same bundle', () => {
    const s = snap({ requests: [question('C1', 't-k7'), question('C3', 't-m3', { card_message_id: 540 })] })
    const text = 'Nimm lieber Variante 2 und lass Admin-Sessions in Ruhe'
    const r = route(msg(text), s)
    assert.equal(r.target.kind, 'picker')
    assert.equal(r.content.text, text)
    const parked = { id: 'pk1', kind: 'parked', state: 'parked', expires_at: NOW + PARK_TTL_MS - MIN, created_at: NOW - MIN, updated_at: NOW - MIN, picker_mid: 900, message_ids: [r.content.messageId] }
    const follow = route(msg('und bitte mit Tests'), { ...s, pendingInputs: [parked] })
    assert.equal(follow.target.kind, 'picker')
    assert.equal(follow.target.pendingInputId, 'pk1')
    assert.equal(follow.content.text, 'und bitte mit Tests')
  })

  test('5: "ja" without replying to the card never approves', () => {
    const a = approval('A1', 't-q4')
    const base = { requests: [a], sent: [card(510, 'A1', 't-q4'), card(580, null, 't-q4'), { message_id: 581, thread_id: 't-q4', kind: 'receipt' }] }
    const forwarded = { forward_origin: { type: 'user', sender_user: { first_name: 'Eve' } } }
    const updates = [
      msg('ja'), msg('Ja!'), msg('ok'), msg('yes'), msg('👍'), msg('ja, mach'),
      msg('#Q4 ja'), msg('@backend ja'),
      reply('ja', 580), // a reply to another message of the same thread
      reply('ja', 581, { from: BOT_USER }),
      msg('ja', forwarded), reply('ja', 510, forwarded), // forwarded text is data, not the user's decision
      reply(null, 510, { voice: { file_id: 'v1', duration: 1 } }), // voice never approves
      reply(null, 510, { voice: { file_id: 'v2', duration: 1, void_handled: true }, void_transcript: 'ja' }), // not even transcribed (7.1)
      reply('ja?', 510),
      reply('ja, aber erst nach dem Backup', 510),
    ]
    const threads = [THREADS.Q4, { ...THREADS.P2, project_title: 'Infra', project_id: 'p-infra' }]
    for (const u of updates) {
      const r = route(u, snap({ ...base, threads }))
      const approves = r.target.kind === 'request' && r.target.choice?.type === 'decision' && r.target.choice.decision === 'accept'
      assert.equal(approves, false, `approved by ${JSON.stringify(u.message.text ?? u.message.voice)}`)
    }
    // The bare "ja" brings the card back with buttons.
    assert.equal(route(msg('ja'), snap({ ...base, threads })).target.kind, 'reshow')
    assert.equal(route(msg('#Q4 ja'), snap({ ...base, threads })).target.kind, 'reshow')
  })

  test('5: only a self-chosen reply to exactly that card may approve, and then only after 5 s', () => {
    const a = approval('A1', 't-q4')
    const r = route(reply('ja', 510), snap({ requests: [a], sent: [card(510, 'A1', 't-q4')] }))
    assert.equal(r.level, '3')
    assert.deepEqual(r.target.choice, { type: 'decision', decision: 'accept' })
    assert.equal(r.holdMs, HOLD_MS)
    assert.equal(r.receipt.reason, 'approval_text')
    const no = route(reply('nein', 510), snap({ requests: [a], sent: [card(510, 'A1', 't-q4')] }))
    assert.deepEqual(no.target.choice, { type: 'decision', decision: 'decline' })
    assert.equal(no.holdMs, HOLD_MS)
  })

  test('5: redacted command, accept not offered or PIN on → a typed "ja" on the card still only reshows', () => {
    for (const over of [{ redacted: 1 }, { allowed_decisions_json: '["decline"]' }]) {
      const a = approval('A1', 't-q4', over)
      const r = route(reply('ja', 510), snap({ requests: [a], sent: [card(510, 'A1', 't-q4')] }))
      assert.equal(r.target.kind, 'reshow')
      assert.equal(r.target.reason, 'decide_at_pc')
    }
    const a = approval('A1', 't-q4')
    const pin = route(reply('ja', 510), snap({ requests: [a], sent: [card(510, 'A1', 't-q4')], pinRequired: true }))
    assert.equal(pin.target.kind, 'reshow')
    // Declining stays possible on a redacted card.
    const dec = route(reply('nein', 510), snap({ requests: [approval('A1', 't-q4', { redacted: 1 })], sent: [card(510, 'A1', 't-q4')] }))
    assert.equal(dec.target.choice.decision, 'decline')
  })

  test('5: a ForceReply after "Ablehnen + Notiz" declines with the note; "ja" there is a note, not an approval', () => {
    const a = approval('A1', 't-q4')
    const capture = { id: 'pi2', kind: 'capture', state: 'armed', request_id: 'A1', force_reply_mid: 585, expires_at: NOW + 5 * MIN, mode: 'deny_note' }
    const s = snap({ requests: [a], sent: [card(510, 'A1', 't-q4'), card(585, 'A1', 't-q4', 'force_reply')], pending: [capture] })
    const r = route(reply('Bitte pnpm statt npm', 585), s)
    assert.deepEqual(r.target.choice, { type: 'decision', decision: 'decline', note: 'Bitte pnpm statt npm' })
    const ja = route(reply('ja', 585), s)
    assert.equal(ja.target.choice.decision, 'decline')
  })

  test('6: a swipe reply on a card answered at the PC asks, never sends (any wording, any request kind)', () => {
    const closed = [
      question('C1', 't-k7', { state: 'resolved', resolved_by: 'desktop' }),
      approval('C1', 't-k7', { state: 'resolved', resolved_by: 'desktop', card_message_id: 500 }),
      { id: 'C1', thread_id: 't-k7', source: 'plan', kind: 'plan', state: 'resolved', resolved_by: 'desktop', created_at: NOW - MIN, card_message_id: 500 },
    ]
    for (const req of closed) {
      for (const text of ['2', 'ja', 'Nur inaktive, älter als 30 Tage', 'mach erst die Tests']) {
        const r = route(reply(text, 500), snap({ requests: [req], sent: [card(500, 'C1', 't-k7')] }))
        assert.equal(r.target.kind, 'confirm', `${req.kind}: ${text}`)
        assert.equal(r.target.reason, 'answered_elsewhere')
        assert.equal(r.holdMs, 0)
      }
    }
    // A tap on such a card only produces the "already answered" toast.
    const tapped = route(tap('v1|q|C1|1', 500), snap({ requests: [closed[0]], sent: [card(500, 'C1', 't-k7')] }))
    assert.deepEqual([tapped.target.kind, tapped.target.reason], ['ignore', 'already_resolved'])
  })
})

// ─── Other cascade rules ─────────────────────────────────────────────────────────────────────

describe('gate and preprocessing', () => {
  test('only the owner in the private chat passes; strangers, groups and unpaired bots do not', () => {
    const q = question('C1', 't-k7')
    const stranger = route(msg('hi', { from: { id: 1, is_bot: false }, chat: { id: 1, type: 'private' } }), snap({ requests: [q] }))
    assert.equal(stranger.target.kind, 'stranger')
    assert.equal(stranger.target.reason, 'not_owner')
    // The owner's user id in someone else's chat is not enough.
    const otherChat = route(msg('hi', { chat: { id: 99, type: 'private' } }), snap({ requests: [q] }))
    assert.equal(otherChat.target.kind, 'stranger')
    const group = route(msg('hi', { chat: { id: -100, type: 'supergroup' } }), snap())
    assert.deepEqual([group.target.kind, group.target.reason], ['ignore', 'group'])
    const unpaired = route(msg('/start p_abc'), snap({ owner: null }))
    assert.deepEqual([unpaired.target.kind, unpaired.target.reason], ['stranger', 'unpaired'])
    const cb = route(tap('v1|q|C1|1', 500, { from: { id: 1 } }), snap({ requests: [q], sent: [card(500, 'C1', 't-k7')] }))
    assert.equal(cb.target.kind, 'stranger')
  })

  test('/sperren: every input from the owner is ignored, including taps', () => {
    const q = question('C1', 't-k7')
    const s = snap({ requests: [q], sent: [card(500, 'C1', 't-k7')], locked: true })
    assert.equal(route(msg('erst tests'), s).target.reason, 'locked')
    assert.equal(route(tap('v1|q|C1|1', 500), s).target.reason, 'locked')
    assert.equal(route(msg('/status'), s).target.reason, 'locked')
  })

  test('same text twice within 5 s is dropped as a double send; later or different text is not', () => {
    const first = msg('erst tests')
    const s = snap({ requests: [question('C1', 't-k7')] })
    s.recentInbound = [{ message_id: first.message.message_id, text: 'erst tests', date: first.message.date * 1000 }]
    assert.equal(route(msg('Erst Tests!'), s).target.reason, 'duplicate')
    assert.notEqual(route(msg('erst tests', { date: first.message.date + 10 }), s).target.reason, 'duplicate')
    assert.notEqual(route(msg('dann deploy'), s).target.reason, 'duplicate')
    // The stored copy of the message itself is not its own duplicate.
    assert.notEqual(route(first, s).target.reason, 'duplicate')
  })

  test('every update type gets a decision, none throws (5.1 rule 8)', () => {
    const s = snap({ requests: [question('C1', 't-k7')] })
    const shapes = [
      { text: 'hallo' }, { photo: [{ file_id: 'p' }] }, { document: { file_id: 'd', file_name: 'log.txt' } },
      { voice: { file_id: 'v', duration: 3 } }, { video: { file_id: 'vi' } }, { audio: { file_id: 'a' } },
      { video_note: { file_id: 'vn' } }, { animation: { file_id: 'an' } }, { sticker: { file_id: 's' } },
      { location: { latitude: 1, longitude: 2 } }, { venue: { title: 'Café', address: 'Hauptstr. 1', location: { latitude: 1, longitude: 2 } } },
      { contact: { first_name: 'Ana', phone_number: '+49' } }, { poll: { id: 'x' } }, { dice: { emoji: '🎲', value: 3 } },
      { pinned_message: { message_id: 1 } }, {},
    ]
    for (const shape of shapes) {
      const r = route(msg(null, shape), s)
      assert.ok(r && r.target && typeof r.target.kind === 'string', JSON.stringify(shape))
    }
    const voice = route(msg(null, { voice: { file_id: 'v', duration: 3 } }), s)
    assert.equal(voice.content.voice, true)
    for (const u of [{ update_id: 1, channel_post: {} }, { update_id: 2, inline_query: {} }, { update_id: 3, my_chat_member: { chat: CHAT, from: ME, new_chat_member: { status: 'kicked' } } }]) {
      assert.equal(route(u, s).target.kind, 'ignore')
    }
    assert.equal(route({ update_id: 4, my_chat_member: { chat: CHAT, from: ME, new_chat_member: { status: 'kicked' } } }, s).target.status, 'kicked')
  })

  test('edits: during a hold the content is replaced; after sending nothing re-runs, the user is asked', () => {
    const m = msg('erst tests')
    const hold = { id: 'h1', kind: 'hold', state: 'holding', commit_at: NOW + 3_000, receipt_mid: 950, target_thread: 't-k7', message_ids: [m.message.message_id] }
    const edited = { update_id: 99, edited_message: { ...m.message, text: 'erst die tests', edit_date: sec(NOW) } }
    const r = route(edited, snap({ pending: [hold] }))
    assert.deepEqual([r.target.kind, r.target.pendingInputId, r.target.edit], ['hold', 'h1', true])
    assert.equal(r.content.text, 'erst die tests')
    const after = route(edited, snap({ inbound: { [m.message.message_id]: { target_thread: 't-k7', state: 'delivered' } } }))
    assert.deepEqual([after.target.kind, after.target.reason, after.target.threadId], ['confirm', 'edited_after_send', 't-k7'])
  })
})

describe('commands (level 6)', () => {
  test('de and en aliases map to the same command; unknown commands never reach an agent', () => {
    const pairs = [['/hilfe', 'help', 'de'], ['/help', 'help', 'en'], ['/stopp', 'stop', 'de'], ['/stop', 'stop', 'en'],
      ['/stumm 1h', 'mute', 'de'], ['/mute 1h', 'mute', 'en'], ['/sperren', 'lock', 'de'], ['/lock', 'lock', 'en'],
      ['/status', 'status', null], ['/threads', 'threads', null], ['/start p_x', 'start', null], ['/neu', 'new', 'de'], ['/new', 'new', 'en']]
    const s = snap({ requests: [question('C1', 't-k7')] })
    for (const [text, name, lang] of pairs) {
      const r = route(msg(text), s)
      assert.equal(r.level, '6', text)
      assert.equal(r.target.command.name, name, text)
      assert.equal(r.target.command.lang, lang, text)
    }
    const unknown = route(msg('/foo bar'), s)
    assert.equal(unknown.target.kind, 'command')
    assert.equal(unknown.target.command.name, 'unknown')
    assert.equal(route(msg('/STOPP@VoidCodeBot'), s).target.command.name, 'stop')
    assert.equal(parseCommand('/mute 2h').args, '2h')
  })

  test('a command as a reply applies to that thread, and a command cancels an armed capture', () => {
    const q = question('C1', 't-k7')
    const capture = { id: 'pi1', kind: 'capture', state: 'armed', request_id: 'C1', force_reply_mid: 535, expires_at: NOW + 5 * MIN }
    const s = snap({ requests: [q], sent: [card(500, 'C1', 't-k7')], pending: [capture] })
    const r = route(reply('/stopp', 500), s)
    assert.equal(r.target.kind, 'command')
    assert.equal(r.target.threadId, 't-k7')
    assert.equal(r.target.cancelCaptureId, 'pi1')
    assert.equal(route(msg('/stop Q4'), s).target.threadId, 't-q4')
    assert.equal(route(msg('/stop #P2'), s).target.threadId, 't-p2')
  })

  test('paths and forwarded text are not commands', () => {
    assert.equal(parseCommand('/usr/bin ist voll'), null)
    const fwd = route(msg('/stop', { forward_origin: { type: 'hidden_user', sender_user_name: 'X' } }), snap())
    assert.notEqual(fwd.target.kind, 'command')
  })
})

describe('prefixes (level 5)', () => {
  test('#K7 sends to that thread without hold, strips the prefix and answers its open question', () => {
    const s = snap({ requests: [question('C1', 't-k7'), question('C3', 't-m3', { card_message_id: 540 })] })
    const r = route(msg('#K7 2'), s)
    assert.equal(r.level, '5')
    assert.deepEqual(r.target.choice, { type: 'option', stepIndex: 0, questionId: 'q1', index: 1 })
    assert.equal(r.holdMs, 0)
    assert.equal(r.receipt.style, 'arrow')
    const free = route(msg('#m3: mach erst die Tests'), s)
    assert.equal(free.target.threadId, 't-m3')
    assert.equal(free.content.text, 'mach erst die Tests')
  })

  test('#K7 to a thread with nothing open starts or steers it', () => {
    assert.deepEqual(route(msg('#M3 noch die Doku'), snap()).target, { kind: 'thread', threadId: 't-m3', delivery: 'start' })
    assert.equal(route(msg('#P2 auch Tests'), snap()).target.delivery, 'queue')
    assert.equal(route(msg('#P2 auch Tests'), snap({ threads: [{ ...THREADS.P2, can_steer: true }] })).target.delivery, 'steer')
  })

  test('@project: one thread → it; several → picker for that project; no such project → ordinary text', () => {
    const one = route(msg('@webshop mach weiter'), snap())
    assert.equal(one.target.threadId, 't-k7')
    const several = route(msg('@backend mach weiter'), snap())
    assert.equal(several.target.kind, 'picker')
    assert.equal(several.target.reason, 'project')
    assert.deepEqual(several.target.candidates.map(c => c.threadId).sort(), ['t-p2', 't-q4'])
    assert.equal(several.target.preselect, 't-p2')
    assert.equal(several.content.text, 'mach weiter')
    const mention = route(msg('@anna hat das gesagt'), snap({ requests: [question('C1', 't-k7')] }))
    assert.equal(mention.level, '7')
    assert.equal(mention.content.text, '@anna hat das gesagt')
  })

  test('an unknown but valid-looking handle parks instead of guessing; a deleted thread is never offered', () => {
    const r = route(msg('#ZZ mach das'), snap({ requests: [question('C1', 't-k7')] }))
    assert.deepEqual([r.target.kind, r.target.reason], ['picker', 'unknown_handle'])
    const del = route(msg('#M3 hallo'), snap({ threads: [{ ...THREADS.M3, deleted: true }, THREADS.K7] }))
    assert.equal(del.target.kind, 'picker')
    assert.ok(!del.target.candidates.some(c => c.threadId === 't-m3'))
  })
})

describe('replies (levels 3, 3b, 3c)', () => {
  test('3c: a reply to the user\'s own earlier message goes where that one went', () => {
    const r = route(reply('und noch die Admin-Sessions', 300, { from: ME }), snap({ inbound: { 300: { target_thread: 't-m3', state: 'delivered' } } }))
    assert.equal(r.level, '3c')
    assert.equal(r.target.threadId, 't-m3')
  })

  test('3b/3c never pick an option of a question the quoted message was not about', () => {
    const s = snap({ requests: [question('C1', 't-k7')], inbound: { 300: { target_thread: 't-k7' } } })
    const r = route(reply('2', 300, { from: ME }), s)
    assert.deepEqual([r.target.kind, r.target.reason], ['reshow', 'which_answer'])
    const free = route(reply('bitte erst die Tests', 300, { from: ME }), s)
    assert.equal(free.target.choice.type, 'text')
  })

  test('3b with a handle re-used since the card was sent → picker, not the new owner of the handle', () => {
    const t = { ...THREADS.K7, handle_assigned_at: NOW - 10 * 24 * 60 * MIN }
    const r = route(reply('nochmal', 91, { replyText: '✅ Fertig\n#K7', replyDate: sec(NOW - 100 * 24 * 60 * MIN) }), snap({ threads: [t] }))
    assert.deepEqual([r.target.kind, r.target.reason], ['picker', 'stale_handle'])
  })

  test('a reply to the overview or to an unknown foreign message is no routing signal', () => {
    const s = snap({ requests: [question('C1', 't-k7')], sent: [{ message_id: 700, kind: 'overview', thread_id: null }] })
    assert.equal(route(reply('erst tests', 700), s).level, '7')
    assert.equal(route(reply('erst tests', 701, { from: { id: 5, is_bot: false } }), s).level, '7')
  })

  test('reply to a non-card message while the thread has an approval: free text asks, "ja" reshows', () => {
    const s = snap({ requests: [approval('A1', 't-q4')], sent: [card(510, 'A1', 't-q4'), card(580, null, 't-q4')] })
    const text = route(reply('nimm lieber pnpm', 580), s)
    assert.deepEqual([text.target.kind, text.target.reason], ['confirm', 'approval_pending'])
    assert.deepEqual(text.target.options, ['deny_with_note', 'send_after', 'discard'])
    assert.equal(route(reply('ja', 580), s).target.kind, 'reshow')
    // Free text on the approval card itself asks the same question.
    assert.equal(route(reply('nimm lieber pnpm', 510), s).target.reason, 'approval_pending')
  })

  test('a reply to a deleted thread\'s message parks without that thread', () => {
    const r = route(reply('hallo', 530), snap({ sent: [card(530, null, 't-m3')], threads: [{ ...THREADS.M3, deleted: true }, THREADS.K7] }))
    assert.deepEqual([r.target.kind, r.target.reason], ['picker', 'deleted'])
    assert.ok(!r.target.candidates.some(c => c.threadId === 't-m3'))
  })
})

describe('inside a thread (5.7)', () => {
  test('two open questions in one thread: free text answers the oldest, the receipt says which', () => {
    const a = question('C1', 't-k7', { created_at: NOW - 8 * MIN })
    const b = question('C5', 't-k7', { created_at: NOW - 2 * MIN, card_message_id: 545 })
    const r = route(msg('erst tests'), snap({ requests: [b, a] }))
    assert.equal(r.level, '7')
    assert.equal(r.target.requestId, 'C1')
    assert.deepEqual(r.receipt, { style: 'hold', reason: 'oldest_question', threadId: 't-k7', requestId: 'C1' })
  })

  test('multi-step card: the answer is for the current step', () => {
    const steps = [
      { id: 'q1', question: 'Tokens?', options: OPTIONS },
      { id: 'q2', question: 'Welche Umgebungen?', multiSelect: true, options: [{ label: 'Staging' }, { label: 'Produktion' }, { label: 'Lokal' }] },
    ]
    const q = question('C1', 't-k7', { steps_json: steps, step_index: 1 })
    const s = snap({ requests: [q], sent: [card(500, 'C1', 't-k7')] })
    assert.deepEqual(route(reply('1 und 3', 500), s).target.choice, { type: 'options', stepIndex: 1, questionId: 'q2', indexes: [0, 2] })
    assert.deepEqual(route(reply('produktion', 500), s).target.choice, { type: 'options', stepIndex: 1, questionId: 'q2', indexes: [1] })
  })

  test('option-only question: other text or an out-of-range number brings the card back', () => {
    const steps = [{ id: 'q1', question: 'Welche?', options: OPTIONS, allowCustomAnswer: false }]
    const s = snap({ requests: [question('C1', 't-k7', { steps_json: steps })], sent: [card(500, 'C1', 't-k7')] })
    assert.deepEqual([route(reply('weiß nicht', 500), s).target.kind, route(reply('weiß nicht', 500), s).target.reason], ['reshow', 'needs_option'])
    assert.equal(route(reply('7', 500), snap({ requests: [question('C1', 't-k7')], sent: [card(500, 'C1', 't-k7')] })).target.reason, 'needs_option')
    assert.equal(route(reply('die zweite', 500), s).target.choice.index, 1)
  })

  test('plans: "umsetzen" on the card accepts after 5 s, other text revises, an unaddressed "ja" reshows', () => {
    const plan = { id: 'P1', thread_id: 't-m3', source: 'plan', kind: 'plan', state: 'open', created_at: NOW - 4 * MIN, card_message_id: 590 }
    const s = snap({ requests: [plan], sent: [card(590, 'P1', 't-m3')] })
    const acc = route(reply('ja, umsetzen', 590), s)
    assert.deepEqual(acc.target.choice, { type: 'plan_accept' })
    assert.equal(acc.holdMs, HOLD_MS)
    assert.deepEqual(route(reply('Schritt 3 weglassen', 590), s).target.choice, { type: 'plan_revise', text: 'Schritt 3 weglassen' })
    assert.equal(route(msg('ja'), s).target.kind, 'reshow')
    assert.equal(route(msg('#M3 umsetzen'), s).target.kind, 'reshow')
    assert.deepEqual(route(msg('#M3 Schritt 3 weglassen'), s).target.choice.type, 'plan_revise')
  })

  test('a secret requested at the PC: nothing typed in Telegram is relayed to that thread', () => {
    const r = route(msg('#K7 hunter2'), snap({ threads: [{ ...THREADS.K7, user_only_pending: true }] }))
    assert.deepEqual([r.target.kind, r.target.reason], ['ignore', 'secret_at_pc'])
  })

  test('routeToThread after a picker pick applies the same rules (K6 included)', () => {
    const s = snap({ requests: [question('C1', 't-k7'), approval('A1', 't-q4')] })
    const content = route(msg('im Shop nimm B'), snap()).content
    assert.equal(routeToThread(s, 't-k7', content).target.choice.type, 'text')
    const ja = route(msg('ja'), snap()).content
    assert.equal(routeToThread(s, 't-q4', ja).target.kind, 'reshow')
  })
})

describe('holds, picker and level-1 taps', () => {
  test('an unaddressed follow-up joins a running text hold (timer restarts once), never a decision hold', () => {
    const q = question('C1', 't-k7')
    const hold = { id: 'h1', kind: 'hold', state: 'holding', commit_at: NOW + 2_000, receipt_mid: 950, target_thread: 't-k7', hold_mode: 'text' }
    const r = route(msg('und dann deploy'), snap({ requests: [q], pending: [hold] }))
    assert.deepEqual([r.target.kind, r.target.pendingInputId, r.target.restartTimer], ['hold', 'h1', true])
    assert.equal(route(msg('und dann deploy'), snap({ requests: [q], pending: [{ ...hold, restarted: true }] })).target.restartTimer, false)
    const decision = route(msg('und dann deploy'), snap({ requests: [q], pending: [{ ...hold, hold_mode: 'decision' }] }))
    assert.notEqual(decision.target.kind, 'hold')
    // A "ja" while an approval is open is not swallowed by the hold either.
    const ja = route(msg('ja'), snap({ requests: [q, approval('A1', 't-q4')], pending: [hold] }))
    assert.equal(ja.target.kind, 'reshow')
  })

  test('"Immer fragen": the single-candidate case goes to the picker with that thread preselected', () => {
    const r = route(msg('erst tests'), snap({ requests: [question('C1', 't-k7')], alwaysAsk: true }))
    assert.deepEqual([r.target.kind, r.target.reason, r.target.preselect], ['picker', 'always_ask', 't-k7'])
  })

  test('picker order: focus, then open requests (newest first), then activity; archived and deleted never', () => {
    const threads = [...Object.values(THREADS), { thread_id: 't-x', handle: 'X9', status: 'idle', archived: true }]
    const s = snap({
      threads,
      alwaysAsk: true, // with a conversation partner free text only reaches the picker when the user wants to be asked
      // A plan and an approval: neither is a level-7 candidate, so free text is parked.
      requests: [{ id: 'P1', thread_id: 't-k7', source: 'plan', kind: 'plan', state: 'open', created_at: NOW - 5 * MIN }, approval('A1', 't-q4', { created_at: NOW - MIN })],
      focus: { thread_id: 't-m3', set_at: NOW - 5 * MIN },
    })
    const r = route(msg('irgendwas'), s)
    assert.deepEqual(r.target.candidates.map(c => c.threadId), ['t-m3', 't-q4', 't-k7', 't-p2'])
    assert.deepEqual(r.target.candidates.map(c => c.badge), ['✓', '🔐', '📋', '▶'])
    assert.equal(r.target.preselect, 't-m3')
    // Focus decays after 30 min.
    const stale = route(msg('irgendwas'), { ...s, focus: { thread_id: 't-m3', set_at: NOW - 31 * MIN } })
    assert.equal(stale.target.candidates[0].threadId, 't-q4')
  })

  test('taps: only from the card\'s own message; unknown data fails closed; receipts and pickers route to their bundle', () => {
    const q = question('C1', 't-k7')
    const s = snap({
      requests: [q], sent: [card(500, 'C1', 't-k7'), card(530, null, 't-m3')],
      pending: [
        { id: 'h1', kind: 'hold', state: 'holding', commit_at: NOW + 2_000, receipt_mid: 950 },
        { id: 'pk1', kind: 'parked', state: 'parked', picker_mid: 960, expires_at: NOW + PARK_TTL_MS },
        { id: 'pk0', kind: 'parked', state: 'picked', picker_mid: 961, expires_at: NOW + PARK_TTL_MS },
      ],
    })
    assert.equal(route(tap('v1|q|C1|2', 501), s).target.reason, 'stale_card') // wrong message
    assert.equal(route(tap('garbage', 500), s).target.reason, 'stale_card')
    assert.equal(route(tap('v2|q|C1|2', 500), s).target.reason, 'stale_card')
    assert.deepEqual(route(tap('v1|h|h1|other', 950), s).target, { kind: 'hold', pendingInputId: 'h1', choice: { type: 'button', cardKind: 'h', value: 'other' } })
    assert.equal(route(tap('v1|pk|pk1|t-k7', 960), s).target.kind, 'picker')
    assert.equal(route(tap('v1|pk|pk0|t-k7', 961), s).target.reason, 'stale_card') // already picked
    const fertig = route(tap('v1|done|M3|reply', 530), s)
    assert.deepEqual([fertig.target.kind, fertig.target.command.name, fertig.target.threadId], ['command', 'callback', 't-m3'])
  })

  test('pendingStep: hold → commit / park / discard; park → pick / nudge / expire; late timers are stale', () => {
    const hold = { id: 'h1', kind: 'hold', state: 'holding', commit_at: NOW + HOLD_MS, message_ids: [1] }
    assert.equal(pendingStep(hold, { type: 'timer' }, NOW).effect, 'wait')
    const joined = pendingStep(hold, { type: 'message', messageId: 2 }, NOW + 1_000)
    assert.equal(joined.effect, 'joined')
    assert.equal(joined.pending.commit_at, NOW + 1_000 + HOLD_MS)
    assert.deepEqual(joined.pending.message_ids, [1, 2])
    const again = pendingStep(joined.pending, { type: 'message', messageId: 3 }, NOW + 2_000)
    assert.equal(again.pending.commit_at, NOW + 1_000 + HOLD_MS, 'restarts only once')
    const done = pendingStep(again.pending, { type: 'timer' }, NOW + 1_000 + HOLD_MS)
    assert.equal(done.effect, 'commit')
    assert.equal(pendingStep(done.pending, { type: 'timer' }, NOW + 10_000).effect, 'stale', 'never commits twice')
    assert.equal(pendingStep(done.pending, { type: 'discard' }, NOW + 10_000).effect, 'stale')

    const parked = pendingStep(hold, { type: 'other' }, NOW)
    assert.equal(parked.effect, 'show_picker')
    assert.equal(parked.pending.kind, 'parked')
    assert.equal(parked.pending.expires_at, NOW + PARK_TTL_MS)
    assert.equal(pendingStep(parked.pending, { type: 'timer' }, NOW + MIN).effect, 'wait')
    const nudged = pendingStep(parked.pending, { type: 'timer' }, NOW + PARK_NUDGE_MS)
    assert.equal(nudged.effect, 'nudge')
    assert.equal(pendingStep(nudged.pending, { type: 'timer' }, NOW + PARK_NUDGE_MS + MIN).effect, 'wait', 'one nudge only')
    assert.equal(pendingStep(nudged.pending, { type: 'timer' }, NOW + PARK_TTL_MS + 1).effect, 'expired')
    const picked = pendingStep(nudged.pending, { type: 'pick', threadId: 't-k7' }, NOW + 20 * MIN)
    assert.deepEqual([picked.effect, picked.pending.state, picked.pending.target_thread], ['deliver', 'picked', 't-k7'])
    assert.equal(pendingStep(hold, { type: 'discard' }, NOW).pending.state, 'discarded')

    const cap = { id: 'c', kind: 'capture', state: 'armed', expires_at: NOW + MIN }
    assert.equal(pendingStep(cap, { type: 'command' }, NOW).pending.state, 'cancelled')
    assert.equal(pendingStep(cap, { type: 'timer' }, NOW + 2 * MIN).effect, 'expired')
  })

  test('undoOption: recall only while queued and within 2 min', () => {
    assert.equal(undoOption({ deliveredAt: NOW, queued: true }, NOW + MIN), 'recall')
    assert.equal(undoOption({ deliveredAt: NOW, queued: false }, NOW + MIN), 'ignore_note')
    assert.equal(undoOption({ deliveredAt: NOW, queued: true }, NOW + UNDO_WINDOW_MS + 1), null)
  })
})

// ─── Word lists and matchers ─────────────────────────────────────────────────────────────────

describe('word lists', () => {
  test('yesNo: whole-message yes/no in German and English', () => {
    for (const t of ['ja', 'Ja!', 'JA.', 'jo', 'jap', 'klar', 'okay', 'OK', 'passt', 'ja bitte', 'ja, mach', 'mach das', 'leg los', 'erlauben', 'yes', 'Yep', 'sure', 'go ahead', 'do it', '👍', '✅', '👍🏽', 'ja gerne', 'genau so']) {
      assert.equal(yesNo(t), 'yes', t)
    }
    for (const t of ['nein', 'Nein!', 'nö', 'nee', 'lieber nicht', 'auf keinen Fall', 'ablehnen', 'no', 'nope', 'deny', "don't", 'mach das nicht', '👎', '❌']) {
      assert.equal(yesNo(t), 'no', t)
    }
    for (const t of ['ja?', 'ja, aber erst nach dem Backup', 'ja nein', 'danke', 'gut', 'vielleicht', '', 'nicht jetzt', 'ja '.repeat(20), 'stopp', 'ok?']) {
      assert.equal(yesNo(t), null, t)
    }
  })

  test('isPlanAccept: yes words and "umsetzen"/"implement", never with a no', () => {
    for (const t of ['umsetzen', 'ja, umsetzen', 'Plan umsetzen', 'implement it', 'ok', 'los']) assert.equal(isPlanAccept(t), true, t)
    for (const t of ['nicht umsetzen', 'umsetzen?', 'Schritt 3 weglassen', 'nein']) assert.equal(isPlanAccept(t), false, t)
  })

  test('matchOption: numbers, ordinal words, fuzzy text ≥ 0.85, ambiguity and range', () => {
    const o = OPTIONS
    for (const [t, i] of [['2', 1], ['2.', 1], ['Nr. 2', 1], ['Option 2', 1], ['die zweite', 1], ['Die Zweite bitte', 1], ['zweitens', null], ['nimm die 3', 2],
      ['the second one', 1], ['second', 1], ['erste', 0], ['die letzte', 2], ['drei', 2], ['three', 2],
      ['Nur inaktive, älter als 30 Tage', 1], ['nur inaktive aelter als 30 tage', 1], ['Nur inaktiv, älter als 30 Tage', 1],
      ['ja alle sofort', 0], ['2 – nur inaktive', 1], ['2. aber ohne Admin', null], ['mach erst die Tests', null], ['1 und 3', null]]) {
      const m = matchOption(t, o)
      assert.equal(m?.kind === 'option' ? m.index : null, i, t)
    }
    assert.deepEqual(matchOption('4', o), { kind: 'out_of_range', number: 4 })
    assert.deepEqual(matchOption('0', o), { kind: 'out_of_range', number: 0 })
    assert.deepEqual(matchOption('1, 3', o, { multi: true }), { kind: 'options', indexes: [0, 2] })
    assert.deepEqual(matchOption('1 and 5', o, { multi: true }), { kind: 'out_of_range', number: 5 })
    // Two options that both look like the text: no clear choice.
    assert.equal(matchOption('Staging', [{ label: 'Staging' }, { label: 'Staging ' }, { label: 'Prod' }]), null)
    assert.deepEqual(matchOption('A', [{ label: 'A' }, { label: 'B' }]), { kind: 'option', index: 0 })
    assert.deepEqual(matchOption('b', [{ label: 'A' }, { label: 'B', value: 'opt-b' }]), { kind: 'option', index: 1 })
  })

  test('similarity is symmetric and bounded; long text against a short label stays below the threshold', () => {
    assert.equal(similarity('abc', 'abc'), 1)
    assert.equal(similarity('abc', ''), 0)
    assert.equal(similarity('kitten', 'sitting'), similarity('sitting', 'kitten'))
    assert.ok(similarity('kitten', 'sitting') > 0.5 && similarity('kitten', 'sitting') < 0.6)
    assert.ok(similarity('x'.repeat(2000), 'nur inaktive') < 0.85)
  })

  test('classifySoftQuestion: real questions yes, generic offers no (de/en)', () => {
    const yes = [
      'Welches Format: A oder B?',
      'Ich habe zwei Wege gefunden.\n\nSoll ich die Migration sofort ausführen oder erst die Tests?',
      'Should I also update the README?',
      'Bitte bestätige, ob ich pushen soll.',
      'Done.\n\nWhich of the two layouts do you prefer? Let me know if anything else is needed.',
    ]
    const no = [
      'Soll ich noch etwas anpassen?',
      'Fertig! Kann ich sonst noch helfen?',
      'Let me know if you need anything else.',
      'Is there anything else you would like me to change?',
      'Alles erledigt. Brauchst du noch etwas?',
      'Hast du Fragen?\n\nAlles erledigt, die Tests sind grün.',
      'Fertig, alle 38 Tests grün.',
      '',
    ]
    for (const t of yes) assert.equal(classifySoftQuestion(t).soft, true, t)
    for (const t of no) assert.equal(classifySoftQuestion(t).soft, false, t)
    assert.equal(classifySoftQuestion('Welches Format: A oder B? 🙂').question, 'Welches Format: A oder B?')
  })

  test('prefixes, footers and callback data', () => {
    assert.deepEqual(parsePrefix('#K7 mach weiter'), { type: 'handle', handle: 'K7', rest: 'mach weiter' })
    assert.deepEqual(parsePrefix('#k7: los'), { type: 'handle', handle: 'K7', rest: 'los' })
    assert.equal(parsePrefix('#1A test'), null) // 1 is not in the alphabet
    assert.equal(parsePrefix('#OK super'), null) // O is not in the alphabet
    assert.equal(parsePrefix('#K77 test'), null)
    assert.equal(parsePrefix('mach #K7'), null)
    assert.deepEqual(parsePrefix('@webshop los'), { type: 'project', alias: 'webshop', rest: 'los' })
    assert.equal(findFooterHandle('Frage …\n#K7'), 'K7')
    assert.equal(findFooterHandle('#Q4 und dann #K7'), 'K7')
    assert.equal(findFooterHandle('kein Kürzel'), null)
    assert.deepEqual(parseCallbackData('v1|q|C1|2'), { kind: 'q', cardId: 'C1', choice: '2' })
    assert.equal(parseCallbackData('v1|q|C1'), null)
    assert.equal(parseCallbackData('v1|q|C1|' + 'x'.repeat(70)), null)
    assert.equal(parseCallbackData(null), null)
  })

  test('extractContent frames forwarded text as data and keeps the quote', () => {
    const c = extractContent({ message_id: 1, date: 1, text: 'ja', forward_origin: { type: 'channel', chat: { title: 'News' } }, quote: { text: 'Sollen…' } })
    assert.equal(c.authored, false)
    assert.deepEqual(c.forwarded, { from: 'News' })
    assert.equal(c.quote, 'Sollen…')
  })

  test('requestClass covers every T3 request kind', () => {
    for (const kind of ['command', 'file-read', 'file-change', 'permission', 'mcp-elicitation', 'dynamic_tool_call', 'auth_refresh']) {
      assert.equal(requestClass({ kind, source: 'runtime' }), 'approval', kind)
    }
    assert.equal(requestClass({ kind: 'user_input', source: 'runtime' }), 'question')
    assert.equal(requestClass({ kind: 'user_input', user_only: true }), 'secret')
    assert.equal(requestClass({ source: 'plan' }), 'plan')
    assert.equal(requestClass({ source: 'soft' }), 'soft')
    assert.equal(requestClass({ source: 'mcp_ask', kind: 'telegram_ask' }), 'question')
  })
})

describe('the conversation partner: just writing goes to whoever spoke last', () => {
  const cardAt = (mid, thread, ago) => ({ message_id: mid, thread_id: thread, at: NOW - ago })

  test('free text goes to the thread of the newest card, with the 5 s hold, no picker', () => {
    const r = route(msg('nimm die Admin-Sessions bitte aus'), snap({ recentCards: [cardAt(600, 't-m3', 20 * MIN), cardAt(610, 't-k7', 4 * MIN)] }))
    assert.equal(r.level, '7')
    assert.deepEqual([r.target.kind, r.target.threadId, r.target.delivery], ['thread', 't-k7', 'queue'])
    assert.equal(r.holdMs, HOLD_MS)
    assert.deepEqual(r.receipt, { style: 'hold', reason: 'partner', threadId: 't-k7', requestId: null })
  })

  test('the thread the user wrote to last wins over an older card, a newer card wins over it', () => {
    const focus = { thread_id: 't-q4', set_at: NOW - 2 * MIN }
    assert.equal(route(msg('und noch was'), snap({ focus, recentCards: [cardAt(600, 't-k7', 6 * MIN)] })).target.threadId, 't-q4')
    assert.equal(route(msg('und noch was'), snap({ focus, recentCards: [cardAt(600, 't-k7', MIN)] })).target.threadId, 't-k7')
    assert.deepEqual(conversationPartner(snap({ focus })), { threadId: 't-q4', since: focus.set_at, via: 'focus', clash: [] })
  })

  test('two threads that spoke within 2 min: the picker asks, offering just those two', () => {
    const s = snap({ recentCards: [cardAt(600, 't-q4', 3 * MIN), cardAt(610, 't-k7', 2 * MIN), cardAt(590, 't-m3', 9 * MIN)] })
    const r = route(msg('passt so'), s)
    assert.deepEqual([r.target.kind, r.target.reason, r.target.preselect], ['picker', 'clash', 't-k7'])
    assert.deepEqual(r.target.candidates.map(c => c.threadId).sort(), ['t-k7', 't-q4'])
    // Writing to one of them settles it.
    const after = route(msg('passt so'), { ...s, focus: { thread_id: 't-k7', set_at: NOW - MIN } })
    assert.equal(after.target.threadId, 't-k7')
  })

  test('older than 30 min, archived or deleted: no partner, the old rules apply', () => {
    assert.equal(conversationPartner(snap({ recentCards: [cardAt(600, 't-k7', 31 * MIN)] })), null)
    const threads = [{ ...THREADS.K7, archived: true }, THREADS.Q4]
    assert.equal(conversationPartner(snap({ threads, recentCards: [cardAt(600, 't-k7', MIN)] })), null)
    assert.equal(route(msg('hallo'), snap({ recentCards: [cardAt(600, 't-k7', 31 * MIN)] })).target.reason, 'none')
  })

  test('the partner\'s open question takes the text as its answer; a "ja" with an approval open still only brings the card back', () => {
    const q = question('C1', 't-k7')
    const r = route(msg('erst die tests'), snap({ requests: [q], recentCards: [cardAt(500, 't-k7', 3 * MIN)] }))
    assert.deepEqual([r.target.kind, r.target.requestId], ['request', 'C1'])
    assert.equal(r.receipt.reason, 'only_open_question')
    const ja = route(msg('ja'), snap({ requests: [approval('A1', 't-q4')], recentCards: [cardAt(510, 't-k7', MIN)] }))
    assert.equal(ja.target.kind, 'reshow')
  })

  test('"Immer fragen" asks with the partner preselected', () => {
    const r = route(msg('weiter'), snap({ alwaysAsk: true, recentCards: [cardAt(600, 't-k7', MIN)] }))
    assert.deepEqual([r.target.kind, r.target.reason, r.target.preselect], ['picker', 'always_ask', 't-k7'])
  })
})
