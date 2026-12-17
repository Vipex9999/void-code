// The pinned line at the top of the chat: "✍️ 🟠 Login-Refactor · Webshop", then "Hierhin gehen deine Nachrichten."
// (proposal A4; the thread first, so the one-line pin bar shows it).
//
// Whatever the user just writes goes to the conversation partner (router: conversationPartner). This line shows who
// that is, so a message never lands somewhere unexpected. It is one message, sent silently and pinned once
// (Telegram shows "… hat eine Nachricht angeheftet" that one time); afterwards it is only edited, and edits never
// ring. If the user deleted it, the next edit fails and the line is sent and pinned again. A cleared chat (or an
// unpinned line) gives no such signal: every few minutes Telegram is asked what is pinned (getChat), and when nothing
// is, the line is sent and pinned again. Something else the user pinned is left alone.
//
// State in kv `pinbar:<chatId>`: { mid, text, sentAt } (mid null while the first send is under way).

import { pinBar } from './render.mjs'

export const PINBAR_TIMING = Object.freeze({
  /** Several triggers in a row (a card, a reaction, a receipt) make one refresh. */
  settleMs: 1_500,
  /** The partner expires after 30 min without anything happening: looked at this often. */
  everyMs: 60_000,
  /** A first send that never reported back is tried again after this long. */
  sendStaleMs: 2 * 60_000,
  /** How often Telegram is asked whether the line is still pinned (a cleared chat removes it without a word). */
  checkEveryMs: 5 * 60_000,
})

const keyOf = chatId => `pinbar:${chatId}`

/**
 * @param {object} deps
 * @param {any} deps.store
 * @param {{ enqueue(item: object): any }} deps.outbox  responder-style sink (method, params, kind, dedupeKey, …)
 * @param {{ now(): number, setTimeout: Function, clearTimeout: Function }} deps.clock
 * @param {() => string} deps.lang
 * @param {() => ({ threadId: string }|null)} deps.partner   the conversation partner now
 * @param {(threadId: string) => object} deps.refOf          ThreadRef of a thread
 * @param {() => boolean} [deps.enabled]
 * @param {(chatId: number) => Promise<number|null|undefined>} [deps.pinnedId]  the id of the message pinned in the chat
 *   now (getChat), null when nothing is pinned, undefined when Telegram could not be asked
 * @param {Partial<typeof PINBAR_TIMING>} [deps.timing]
 */
export function createPinBar({ store, outbox, clock, lang, partner, refOf, enabled = () => true, pinnedId = null, timing = {} }) {
  const T = { ...PINBAR_TIMING, ...timing }
  let timer = null
  let ticker = null
  let checkedAt = null
  let checking = false

  const owner = () => {
    try { return store.getOwner() ?? null } catch { return null }
  }

  /** The line as it should read now. */
  function wanted() {
    let p = null
    try { p = partner() } catch { p = null }
    return pinBar({ lang: lang(), thread: p?.threadId ? refOf(p.threadId) : null })
  }

  /** Brings the pinned line up to date now. Cheap when nothing changed. */
  function refresh() {
    if (!enabled()) return { action: 'off' }
    const o = owner()
    if (!o?.chat_id) return { action: 'no_owner' }
    const chatId = o.chat_id
    const st = store.kvGet(keyOf(chatId), null) ?? {}
    const msg = wanted()
    const now = clock.now()
    if (!st.mid) {
      // The first send is under way: wait for it (onSent) unless it got lost.
      if (st.sentAt && now - st.sentAt < T.sendStaleMs) return { action: 'sending' }
      store.kvSet(keyOf(chatId), { mid: null, text: msg.text, sentAt: now })
      outbox.enqueue({
        chatId, kind: 'pin', method: 'sendMessage', dedupeKey: `pinbar:send:${chatId}`,
        params: { text: msg.text, parse_mode: 'HTML', disable_notification: true, reply_markup: msg.reply_markup },
        record: { kind: 'pin', loud: false },
      })
      return { action: 'send' }
    }
    if (st.text === msg.text) return { action: 'same' }
    store.kvSet(keyOf(chatId), { ...st, text: msg.text })
    outbox.enqueue({
      chatId, kind: 'pin', method: 'editMessageText', dedupeKey: `edit:${chatId}:${st.mid}`,
      params: { message_id: st.mid, text: msg.text, parse_mode: 'HTML', reply_markup: msg.reply_markup },
    })
    return { action: 'edit' }
  }

  /** Something happened that may change the partner: refresh a moment later, once for a burst of triggers. */
  function poke() {
    if (timer != null) return
    timer = clock.setTimeout(() => {
      timer = null
      try { refresh() } catch {}
    }, T.settleMs)
  }

  /** Outbox onSent: the first send reports its id, which is then pinned without a sound. */
  function onSent(row, info) {
    if (row?.kind !== 'pin') return false
    const method = row.payload_json?.method ?? ''
    if (!/^send/.test(method)) return true
    const mid = (info?.messageIds ?? []).at(-1)
    if (!Number.isSafeInteger(mid)) return true
    const st = store.kvGet(keyOf(row.chat_id), null) ?? {}
    store.kvSet(keyOf(row.chat_id), { ...st, mid, sentAt: clock.now() })
    outbox.enqueue({
      chatId: row.chat_id, kind: 'pin', method: 'pinChatMessage', dedupeKey: `pinbar:pin:${row.chat_id}`,
      params: { message_id: mid, disable_notification: true },
    })
    // The partner may have changed while the line was on its way.
    poke()
    return true
  }

  /**
   * Is the line still pinned? Asks Telegram (pinnedId); when nothing is pinned any more, the old line is removed (if it
   * is still there, unpinned) and a new one sent and pinned. Returns what it found.
   */
  async function check() {
    if (!pinnedId || checking || !enabled()) return { action: 'skip' }
    const o = owner()
    if (!o?.chat_id) return { action: 'skip' }
    const chatId = o.chat_id
    const st = store.kvGet(keyOf(chatId), null) ?? {}
    // Nothing to look for yet, or the line was only just sent and pinned.
    if (!Number.isSafeInteger(st.mid) || (st.sentAt && clock.now() - st.sentAt < T.sendStaleMs)) return { action: 'skip' }
    checking = true
    let pinned
    try {
      pinned = await pinnedId(chatId)
    } catch {
      pinned = undefined
    } finally {
      checking = false
    }
    checkedAt = clock.now()
    if (pinned === undefined) return { action: 'unknown' }
    if (pinned === st.mid) return { action: 'pinned' }
    if (pinned !== null) return { action: 'other' } // the user pinned something else: not ours to undo
    // A message that is not in the chat any more cannot be deleted; that failure is harmless (onFailed).
    outbox.enqueue({ chatId, kind: 'pin', method: 'deleteMessage', params: { message_id: st.mid }, dedupeKey: `del:${chatId}:${st.mid}` })
    store.kvDelete(keyOf(chatId))
    refresh()
    return { action: 'repin' }
  }

  /**
   * The line anew, whatever Telegram says (/start): the old one goes, a new one is sent and pinned. For a chat the user
   * cleared only on their side, where Telegram still reports the old line as pinned.
   */
  function repin() {
    if (!enabled()) return { action: 'off' }
    const o = owner()
    if (!o?.chat_id) return { action: 'no_owner' }
    const chatId = o.chat_id
    const st = store.kvGet(keyOf(chatId), null) ?? {}
    if (Number.isSafeInteger(st.mid)) {
      outbox.enqueue({ chatId, kind: 'pin', method: 'deleteMessage', params: { message_id: st.mid }, dedupeKey: `del:${chatId}:${st.mid}` })
    }
    store.kvDelete(keyOf(chatId))
    return refresh()
  }

  /** Outbox onFailed: a line that is gone (deleted by the user) is sent again; a failed first send is retried later. */
  function onFailed(row) {
    if (row?.kind !== 'pin') return false
    const method = row.payload_json?.method ?? ''
    if (method === 'pinChatMessage' || method === 'deleteMessage') return true
    store.kvDelete(keyOf(row.chat_id))
    if (/^edit/.test(method)) poke()
    return true
  }

  /** The user paired a new chat or switched Telegram off: forget the old line (it belongs to another chat). */
  function forget(chatId) {
    if (chatId != null) store.kvDelete(keyOf(chatId))
  }

  /** The line is not wanted any more (the tab view says whom one writes to): delete it, which also unpins it. */
  function retire(chatId) {
    if (chatId == null) return false
    const st = store.kvGet(keyOf(chatId), null)
    store.kvDelete(keyOf(chatId))
    if (!Number.isSafeInteger(st?.mid)) return false
    outbox.enqueue({ chatId, kind: 'pin', method: 'deleteMessage', params: { message_id: st.mid }, dedupeKey: `del:${chatId}:${st.mid}` })
    return true
  }

  function start() {
    if (ticker != null) return
    const tick = () => {
      ticker = clock.setTimeout(tick, T.everyMs)
      try { refresh() } catch {}
      if (checkedAt == null || clock.now() - checkedAt >= T.checkEveryMs) check().catch(() => {})
    }
    ticker = clock.setTimeout(tick, T.settleMs)
  }

  function stop() {
    if (timer != null) clock.clearTimeout(timer)
    if (ticker != null) clock.clearTimeout(ticker)
    timer = null
    ticker = null
  }

  return { refresh, poke, check, repin, onSent, onFailed, forget, retire, start, stop }
}
