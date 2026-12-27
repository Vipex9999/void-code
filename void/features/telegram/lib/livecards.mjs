// Live cards (D1, D2): while the user is away, a running thread has one silent card in the chat that is edited as
// the run goes on (runtime, and the agent's task list where it keeps one). Edits never ring. When the thread needs
// the user or finishes, the card is deleted and the normal card goes out below it, so it rings once and the chat
// shows what runs now rather than a trail of messages. Back at the PC, the cards go away.
//
// Only threads whose finish would reach the phone get one (the notifier's involvement), at most five, and not for
// short runs. Live cards never count as the conversation partner (the router reads only 'card' messages).

import { liveCard } from './render.mjs'
import { stepsOfRun } from './runfacts.mjs'
import { PRIORITY } from './store.mjs'

export const LIVE_TIMING = Object.freeze({
  editEveryMs: 15_000, // at most one edit per card in this time
  startAfterMs: 20_000, // a run shorter than this gets no card
  plansEveryMs: 15_000, // the task list is read at most this often per thread
  sendStaleMs: 120_000, // a send that never reported back is given up after this
  retryAfterMs: 60_000, // after a failed send, wait this long before the next try
  max: 5,
})
export const LIVE_KV = 'live:cards'

/**
 * The task list a live card shows: the newest todo list of the run (or, if it has none, an unfinished one of an
 * earlier run, as T3's own task view does). Steps are { text, status: 'pending'|'running'|'completed' }.
 * @param {{ plans?: object[], runs?: object[] }|null} projection
 * @param {string|null} runId
 */
export function currentSteps(projection, runId) {
  const ordinal = new Map((projection?.runs ?? []).map(r => [String(r?.id), Number(r?.ordinal) || 0]))
  const lists = (projection?.plans ?? []).filter(p => p?.kind === 'todo_list' && p.status !== 'superseded' && Array.isArray(p.steps) && p.steps.length)
  const ofRun = lists.filter(p => runId && String(p.runId) === String(runId))
  const pool = ofRun.length ? ofRun : lists.filter(p => p.steps.some(s => s?.status !== 'completed'))
  let best = null
  for (const p of pool) if (!best || (ordinal.get(String(p.runId)) ?? -1) >= (ordinal.get(String(best.runId)) ?? -1)) best = p
  if (!best) return null
  return best.steps.map(s => ({
    text: String(s?.text ?? ''),
    status: s?.status === 'completed' ? 'completed' : s?.status === 'running' ? 'running' : 'pending',
  }))
}

/**
 * @param {object} deps
 * @param {any} deps.store
 * @param {{ now(): number }} deps.clock
 * @param {(level: string, msg: string) => void} [deps.log]
 * @param {() => ({ chat_id: number }|null)} deps.owner
 * @param {() => object} deps.settings                resolved notifier settings (liveCards, mode, lang, view, mutedUntil)
 * @param {(at: number) => string} deps.presence      'here' | 'away' | 'unknown'
 * @param {() => object[]} deps.threads               watcher views (id, live, status, subagent, archived, deleted, runId, runStartedAt, openKeys)
 * @param {(threadId: string) => Promise<object>} [deps.plans]  the thread's projection with plans and runs
 * @param {(threadId: string, link: object|null) => object} deps.threadRef
 * @param {(view: object, durationMs: number) => boolean} deps.involved  whether this run's finish would reach the phone
 * @param {(view: object) => boolean} [deps.viaTelegram]  the thread's conversation runs over Telegram: its card comes
 *   while the PC still counts the user as here, as its answers and questions do
 * @param {(row: object) => any} deps.put             enqueues an outbox row (store.enqueue)
 * @param {Partial<typeof LIVE_TIMING>} [deps.timing]
 */
export function createLiveCards(deps) {
  const { store, clock, owner, settings, presence, threads, threadRef, involved, put } = deps
  const T = { ...LIVE_TIMING, ...deps.timing }
  const now = () => clock.now()
  const viaTelegram = v => {
    try {
      return deps.viaTelegram?.(v) === true
    } catch {
      return false
    }
  }
  const say = (level, msg) => {
    try {
      deps.log?.(level, msg)
    } catch {}
  }
  /** threadId → { threadId, runId, chatId, mid, text, sentAt, editedAt, sendKey } */
  const cards = new Map()
  /** sendKey → { chatId } of cards retired before their send reported back: deleted as soon as it does */
  const retiring = new Map()
  /** threadId → { runId, steps, own, at, busy }: steps as the card shows them, own the ones of this run alone */
  const plansCache = new Map()
  /** threadId → time of the last failed send */
  const failedAt = new Map()

  function persist() {
    try {
      const list = [...cards.values()].filter(c => c.mid).map(c => ({ threadId: c.threadId, chatId: c.chatId, mid: c.mid }))
      store.kvSet(LIVE_KV, list.length ? list : null)
    } catch (err) {
      say('warn', `live cards: could not remember the cards (${err?.message ?? err})`)
    }
  }

  function remove(chatId, mid) {
    put({
      chat_id: chatId, topic_id: null, kind: 'live', priority: PRIORITY.info, loud: false,
      payload_json: { method: 'deleteMessage', params: { message_id: mid } },
      dedupe_key: `del:${chatId}:${mid}`, thread_id: null, request_id: null, not_before: null,
    })
  }

  /** Deletes the thread's live card (or makes sure it is deleted once its send reports back). */
  function retire(threadId) {
    const c = cards.get(String(threadId))
    if (!c) return false
    cards.delete(c.threadId)
    if (c.mid) remove(c.chatId, c.mid)
    else {
      let cancelled = 0
      try {
        cancelled = store.cancelOutbox({ dedupe_key: c.sendKey })
      } catch {}
      if (!cancelled) retiring.set(c.sendKey, { chatId: c.chatId })
    }
    persist()
    return true
  }

  function retireAll() {
    for (const id of [...cards.keys()]) retire(id)
  }

  function fetchPlans(view, at) {
    if (typeof deps.plans !== 'function') return
    const cached = plansCache.get(view.id)
    if (cached?.busy || (cached && cached.runId === view.runId && at - cached.at < T.plansEveryMs)) return
    const entry = { runId: view.runId, steps: cached?.runId === view.runId ? cached.steps : null, own: cached?.runId === view.runId ? cached.own : null, at, busy: true }
    plansCache.set(view.id, entry)
    Promise.resolve()
      .then(() => deps.plans(view.id))
      .then(p => {
        entry.steps = currentSteps(p, view.runId)
        entry.own = stepsOfRun(p, view.runId)
      })
      .catch(() => {})
      .finally(() => {
        entry.busy = false
      })
  }

  /** What should have a card now: running threads of this run, newest first. */
  function wanted(at) {
    const o = owner()
    const s = settings()
    if (!o || !s.liveCards) return { o, s, list: [] }
    if (Number(s.mutedUntil) > at) return { o, s, list: [] }
    const away = presence(at) === 'away'
    const list = []
    for (const v of threads() ?? []) {
      if (!v?.id || !v.live || v.subagent || v.archived || v.deleted) continue
      // A run started from the phone counts as away, also while the PC still sees the user (the app open, a key
      // pressed a minute ago): the user follows it on Telegram.
      if (!away && !viaTelegram(v)) continue
      // A thread that waits for the user has its request card; the live card would only repeat it.
      if (v.status === 'waiting' || v.openKeys?.length) continue
      const started = Number(v.runStartedAt)
      if (!Number.isFinite(started) || at - started < T.startAfterMs) continue
      const link = store.getThreadLink(v.id)
      if (s.mode === 'followed' && link?.follow !== true) continue
      if (Number(link?.muted_until) > at) continue
      if (!involved(v, at - started)) continue
      list.push({ view: v, started, link })
    }
    list.sort((a, b) => b.started - a.started)
    return { o, s, list: list.slice(0, T.max) }
  }

  /** Brings the cards in line with what runs: called by the notifier's tick (every few seconds). */
  function update(at = now()) {
    const { o, s, list } = wanted(at)
    const keep = new Map(list.map(x => [x.view.id, x]))
    for (const [id, c] of [...cards]) {
      const w = keep.get(id)
      if (!w || String(w.view.runId ?? '') !== String(c.runId ?? '') || c.chatId !== o?.chat_id) retire(id)
    }
    for (const w of list) {
      const v = w.view
      fetchPlans(v, at)
      // "Inhalt bleibt am PC" keeps the tasks there too: the card then says how far the run is, not at what.
      const detail = ['full', 'summary', 'hint'].includes(w.link?.detail) ? w.link.detail : s.detail
      const msg = liveCard({ lang: s.lang, thread: threadRef(v.id, w.link ?? null), startedAt: w.started, now: at, steps: plansCache.get(v.id)?.steps ?? null, stepTexts: detail !== 'hint', view: s.view })
      const c = cards.get(v.id)
      if (!c) {
        if (at - (failedAt.get(v.id) ?? -Infinity) < T.retryAfterMs) continue
        const sendKey = `live:${v.id}:${v.runId ?? ''}:${at}`
        cards.set(v.id, { threadId: v.id, runId: v.runId ?? null, chatId: o.chat_id, mid: null, text: msg.text, sentAt: at, editedAt: at, sendKey })
        put({
          chat_id: o.chat_id, topic_id: w.link?.topic_id ?? null, kind: 'live', priority: PRIORITY.info, loud: false,
          payload_json: { method: 'sendMessage', params: { ...msg, disable_notification: true }, record: { kind: 'live', thread_id: v.id, request_id: null, excerpt: 'live', loud: false } },
          dedupe_key: sendKey, thread_id: v.id, request_id: null, not_before: null,
        })
        continue
      }
      if (!c.mid) {
        // The outbox never reported back (it was stopped, or failed without a word): start over.
        if (at - c.sentAt > T.sendStaleMs) {
          cards.delete(v.id)
          retiring.set(c.sendKey, { chatId: c.chatId })
        }
        continue
      }
      if (msg.text === c.text || at - c.editedAt < T.editEveryMs) continue
      c.text = msg.text
      c.editedAt = at
      const params = { message_id: c.mid, text: msg.text, parse_mode: 'HTML' }
      if (msg.reply_markup) params.reply_markup = msg.reply_markup
      put({
        chat_id: c.chatId, topic_id: w.link?.topic_id ?? null, kind: 'live', priority: PRIORITY.info, loud: false,
        payload_json: { method: 'editMessageText', params },
        dedupe_key: `edit:${c.chatId}:${c.mid}`, thread_id: v.id, request_id: null, not_before: null,
      })
    }
    for (const id of [...plansCache.keys()]) if (!keep.has(id)) plansCache.delete(id)
  }

  /**
   * The outbox sent a 'live' row. @returns {boolean} whether it was one of ours
   * @param {{ kind?: string, dedupe_key?: string, chat_id?: number, payload_json?: object }} row
   * @param {{ messageIds?: number[] }} info
   */
  function onSent(row, info) {
    if (row?.kind !== 'live' || row.payload_json?.method !== 'sendMessage') return false
    const mid = info?.messageIds?.[0]
    const key = row.dedupe_key
    const late = retiring.get(key)
    if (late) {
      retiring.delete(key)
      if (Number.isSafeInteger(mid)) remove(late.chatId, mid)
      return true
    }
    const c = [...cards.values()].find(x => x.sendKey === key)
    if (c && Number.isSafeInteger(mid)) {
      c.mid = mid
      persist()
    } else if (Number.isSafeInteger(mid)) remove(row.chat_id, mid) // a card nobody wants any more
    return true
  }

  /** The outbox gave up on a 'live' row. @returns {boolean} whether it was one of ours */
  function onFailed(row) {
    if (row?.kind !== 'live') return false
    const method = row.payload_json?.method
    if (method === 'sendMessage') {
      const c = [...cards.values()].find(x => x.sendKey === row.dedupe_key)
      retiring.delete(row.dedupe_key)
      if (c) {
        cards.delete(c.threadId)
        failedAt.set(c.threadId, now())
      }
    } else if (method === 'editMessageText') {
      // Gone (deleted by the user) or not editable: send a new one on the next tick.
      const mid = row.payload_json?.params?.message_id
      const c = [...cards.values()].find(x => x.mid === mid)
      if (c) {
        cards.delete(c.threadId)
        remove(c.chatId, c.mid)
        persist()
      }
    }
    return true
  }

  /** Cards a previous run of the service left behind are out of date: delete them. */
  function start() {
    let old = null
    try {
      old = store.kvGet(LIVE_KV, null)
    } catch {}
    if (Array.isArray(old)) for (const c of old) if (Number.isSafeInteger(c?.mid) && c.chatId != null) remove(c.chatId, c.mid)
    try {
      store.kvSet(LIVE_KV, null)
    } catch {}
  }

  /** How far this run is with its own tasks, or null when it has none; an earlier run's list says nothing about it. */
  function progress(threadId) {
    const steps = plansCache.get(String(threadId))?.own
    return steps?.length ? { done: steps.filter(s => s.status === 'completed').length, total: steps.length } : null
  }

  return { update, retire, retireAll, onSent, onFailed, start, progress, has: id => cards.has(String(id)), cards: () => [...cards.values()] }
}
