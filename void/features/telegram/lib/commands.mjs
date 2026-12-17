// Telegram bot commands (plan 4.4): /start /hilfe|/help /status /threads /stopp|/stop /stumm|/mute /sperren|/lock,
// plus the buttons on messages that are not request cards (done cards, the overview).
//
// Both alias sets always work, whatever language the bot speaks (the router's parseCommand maps them to one name);
// the answer is in the bot's language, which follows the Void Code UI (plan 4.4). Unknown commands, and /neu which is
// not part of Phase 1, get the short hint "Kenne ich nicht · /hilfe" and never reach an agent. /status and /threads
// answer from local data only (no tokens, no T3 round trip beyond what the watcher already knows).
//
// State this module owns, in the store's kv table (the notifier and the snapshot read the same keys):
//   KV.locked  {at, by}      /sperren: every input is ignored until the PC unlocks (router snapshot.locked)
//   KV.muted   epoch ms      /stumm without a thread: everything silent until then (notifier)
// A muted thread uses thread_link.muted_until.
import { parseStart } from './pairing.mjs'
import { helpCard, statusCard, overviewCard, captionLength, CAPTION_LIMIT, showLabel, notice, forceReplyPrompt, formatTime, threadLabel, threadName, switchList, encodeCallback, CB, escapeHtml } from './render.mjs'
import { t, resolveLang, format } from './texts.mjs'
import { requestClass, parsePrefix } from './router.mjs'
import { createSender, storeOutbox, threadRef, toRouterRequest, rt } from './responder.mjs'
import { PRIORITY } from './store.mjs'

export const KV = Object.freeze({ locked: 'telegram:locked', muted: 'telegram:mutedUntil' })
/** /stumm without an argument mutes for this long. */
export const DEFAULT_MUTE_MS = 60 * 60_000
/** Longest mute a number can ask for ("/stumm 99h" is a typo more often than a wish). */
export const MAX_MUTE_MS = 7 * 24 * 60 * 60_000

const LIVE = new Set(['preparing', 'queued', 'starting', 'running', 'waiting'])
const noop = () => {}

/** Texts the command layer needs that texts.mjs does not have yet (de + en); they belong in texts.mjs eventually. */
export const COMMAND_TEXTS = Object.freeze({
  de: Object.freeze({
    'pair.needCode': 'Schick mir jetzt den Code, der in Void Code steht (z. B. KQ7M-4PXH).',
    'c.threadUnknown': 'Diesen Thread kenne ich nicht · /threads zeigt alle.',
  }),
  en: Object.freeze({
    'pair.needCode': 'Now send me the code shown in Void Code (e.g. KQ7M-4PXH).',
    'c.threadUnknown': 'I don’t know that thread · /threads shows all of them.',
  }),
})

function ct(lang, key, params) {
  const table = COMMAND_TEXTS[resolveLang(lang)]
  if (!Object.hasOwn(table, key)) throw new Error(`command texts: unknown key "${key}"`)
  return format(table[key], params)
}

function makeLog(log) {
  if (typeof log === 'function') return (level, message) => { try { log(level, message) } catch {} }
  if (log && typeof log === 'object') return (level, message) => { try { (log[level] ?? log.info ?? noop).call(log, message) } catch {} }
  return noop
}

/**
 * Reads "/stumm" arguments: '' → 1 h, '30m', '2h', '1 std', 'morgen'/'tomorrow' (until the next morning), 'aus'/'off'
 * (unmute). Anything else is null (the caller shows the usage line).
 * @param {string} args
 * @param {number} now epoch ms
 * @param {{ morningHour?: number }} [opts] the morning is local time on this PC (the server runs on the user's PC)
 * @returns {{kind:'off'} | {kind:'until', until:number} | null}
 */
export function parseMute(args, now, { morningHour = 7 } = {}) {
  const s = String(args ?? '').trim().toLowerCase()
  if (!s) return { kind: 'until', until: now + DEFAULT_MUTE_MS }
  if (/^(aus|off|an|on|ende|stop|stopp|unmute|laut)$/.test(s)) return { kind: 'off' }
  if (/^(morgen|tomorrow|bis morgen|until tomorrow)$/.test(s)) {
    const d = new Date(now)
    d.setHours(morningHour, 0, 0, 0)
    // Before the morning hour "morgen" still means this coming morning, not the one after.
    if (d.getTime() <= now) d.setDate(d.getDate() + 1)
    return { kind: 'until', until: d.getTime() }
  }
  const m = /^(\d{1,4})\s*(h|std|stunden?|hours?|hrs?|m|min|mins|minuten?|minutes?|d|tage?|days?)?$/.exec(s)
  if (!m) return null
  const n = Number(m[1])
  if (!n) return null
  const unit = m[2] ?? 'h'
  const ms = /^m/.test(unit) ? 60_000 : /^(d|tag|day)/.test(unit) ? 86_400_000 : 3_600_000
  return { kind: 'until', until: now + Math.min(n * ms, MAX_MUTE_MS) }
}

/**
 * What the bot says to a pairing outcome of lib/pairing.mjs (handleMessage). null = say nothing (the outcome is
 * not for this chat, or silence is the answer, e.g. a group or another bot).
 * @param {{kind:string}} outcome
 * @param {string} lang
 */
export function pairingReply(outcome, lang) {
  const l = resolveLang(lang)
  switch (outcome?.kind) {
    case 'claimed': return notice({ lang: l, key: 'pair.ok', icon: '✦' })
    case 'need_code': return { text: escapeHtml(ct(l, 'pair.needCode')), parse_mode: 'HTML', disable_notification: true }
    case 'link_invalid': return notice({ lang: l, key: 'pair.expired' })
    case 'wrong_code': return notice({ lang: l, key: 'pair.badCode' })
    case 'locked': return notice({ lang: l, key: 'pair.blocked' })
    case 'rate_limited': return notice({ lang: l, key: 'c.tooMany' })
    default: return null
  }
}

/**
 * @param {object} deps
 * @param {any} deps.store
 * @param {{ state?: string }} [deps.t3]                     only its state is read (/status)
 * @param {any} deps.responder                               lib/responder.mjs instance (stop, cards, stop picker)
 * @param {{ enqueue(item:any): any }} [deps.outbox]
 * @param {{ now(): number }} [deps.clock]
 * @param {Function|object} [deps.log]
 * @param {string|(() => string)} [deps.lang]
 * @param {any} [deps.pairing]                               lib/pairing.mjs instance (/start with a payload)
 * @param {(threadId: string) => ({status?:string, archived?:boolean, deleted?:boolean, last_activity_at?:number}|null)} [deps.live]
 * @param {() => object} [deps.status]                       {pcName, presence, mode, quiet, lastContact, doneToday, quietUntil}
 * @param {{ fullAnswer?(threadId:string, o:object): any }} [deps.cards]
 * @param {string|(() => string|undefined)} [deps.timeZone]
 * @param {number} [deps.morningHour]
 * @param {() => void} [deps.onFocus]                       the thread written to changed (pinned line)
 * @param {() => boolean} [deps.imageCards]                 /status and /threads as a picture (C2)
 */
export function createCommands(deps) {
  const { store, responder } = deps
  if (!store || !responder) throw new TypeError('createCommands needs store and responder')
  const say = makeLog(deps.log)
  const { sendMsg, toast, enqueue } = createSender(deps.outbox ?? storeOutbox(store), say)
  const clock = deps.clock ?? { now: () => Date.now() }
  const now = () => clock.now()
  const lang = () => resolveLang(typeof deps.lang === 'function' ? deps.lang() : deps.lang)
  const zone = () => {
    try { return typeof deps.timeZone === 'function' ? deps.timeZone() ?? undefined : deps.timeZone } catch { return undefined }
  }
  const refOf = threadId => threadRef(threadId ? store.getThreadLink(threadId) : null, threadId)
  const liveOf = threadId => {
    try { return deps.live?.(threadId) ?? null } catch { return null }
  }
  const statusInfo = () => {
    try { return deps.status?.() ?? {} } catch { return {} }
  }
  const reply = (ctx, msg, extra = {}) => sendMsg(ctx.chatId, msg, { replyTo: ctx.messageId, ...extra })
  const say1 = (ctx, key, params, icon) => reply(ctx, notice({ lang: lang(), key, params, icon }))

  /** Threads that run right now, most recently active first. */
  function runningThreads() {
    return store.listThreadLinks()
      .map(link => ({ link, live: liveOf(link.thread_id) }))
      .filter(x => x.live && LIVE.has(x.live.status) && !x.live.archived && !x.live.deleted)
      .sort((a, b) => (b.live.last_activity_at ?? 0) - (a.live.last_activity_at ?? 0))
      .map(x => x.link.thread_id)
  }

  /** Open requests that wait for the user, newest per thread, as the overview lists them. */
  function waitingList() {
    const byThread = new Map()
    for (const r of store.listOpenRequests({ states: ['open'] })) {
      const cls = requestClass(toRouterRequest(r))
      if (cls === 'secret') continue
      const live = liveOf(r.thread_id)
      if (live?.deleted || live?.archived) continue
      const prev = byThread.get(r.thread_id)
      if (!prev || prev.created_at < r.created_at) byThread.set(r.thread_id, { ...r, cls })
    }
    return [...byThread.values()].sort((a, b) => a.created_at - b.created_at)
  }

  /** What the overview shows: waiting threads (oldest request first), running ones, and the day's numbers. */
  function overviewData() {
    const info = statusInfo()
    const waiting = waitingList()
    // A thread that waits for the user is listed once, under "waits for you", not also as working.
    const waitingIds = new Set(waiting.map(r => r.thread_id))
    const running = runningThreads().filter(id => !waitingIds.has(id))
    const o = {
      lang: lang(), pcName: info.pcName, now: now(), timeZone: zone(), presence: info.presence,
      waiting: waiting.map(r => ({ thread: refOf(r.thread_id), kind: r.cls === 'soft' ? 'question' : r.cls, since: r.created_at })),
      working: running.length, workingThreads: running.map(refOf), doneToday: info.doneToday, quietUntil: info.quietUntil,
    }
    const shown = []
    for (const id of [...waiting.map(r => r.thread_id), ...running]) {
      const h = store.getThreadLink(id)?.handle
      if (h && !shown.some(s => s.h === h)) shown.push({ h, id })
    }
    const buttons = shown.slice(0, 8).map(({ h, id }) => ({ text: showLabel(refOf(id)), callback_data: encodeCallback(CB.overview, 'ov', `h${h}`) }))
    const rows = []
    for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2))
    return { o, rows, waiting, running }
  }

  /** The picture of the overview (C2): its spec for the outbox, which draws it when it sends. */
  function overviewImageSpec(o) {
    const slim = th => ({ provider: th?.provider ?? null, agent: th?.agent ?? null, title: th?.title ?? null, project: th?.project ?? null, handle: th?.handle ?? null })
    return {
      kind: 'overview', lang: o.lang, pcName: o.pcName ?? null, now: o.now, timeZone: o.timeZone ?? null, presence: o.presence ?? null,
      // All of them: the picture lists the first few and counts the rest.
      waiting: o.waiting.slice(0, 50).map(w => ({ thread: slim(w.thread), kind: w.kind, since: w.since ?? null })),
      workingThreads: o.workingThreads.slice(0, 50).map(slim),
      doneToday: o.doneToday ?? 0, quietUntil: o.quietUntil ?? null,
    }
  }

  /**
   * Sends a text card, or with image cards on the overview picture with `caption` under it and the text card as the
   * fallback (no renderer, no font, or a picture Telegram refuses). `pictureMarkup`: the picture's own buttons.
   */
  function replyWithPicture(ctx, msg, { caption, spec, kind, record, pictureMarkup }) {
    const imageOn = (() => {
      try { return deps.imageCards?.() === true } catch { return false }
    })()
    if (!imageOn || !caption || captionLength(caption) > CAPTION_LIMIT) return reply(ctx, msg, { kind, record })
    const text = { text: msg.text, parse_mode: msg.parse_mode ?? 'HTML', disable_notification: true }
    if (msg.reply_markup) text.reply_markup = msg.reply_markup
    if (ctx.messageId) text.reply_parameters = { message_id: ctx.messageId, allow_sending_without_reply: true }
    const params = { caption, parse_mode: 'HTML', disable_notification: true }
    const markup = pictureMarkup ?? text.reply_markup
    if (markup) params.reply_markup = markup
    if (text.reply_parameters) params.reply_parameters = text.reply_parameters
    return enqueue({
      chatId: ctx.chatId, kind, method: 'sendPhoto', params, image: spec, record,
      fallback: { method: 'sendMessage', params: text, ...(record ? { record: { kind: record.kind } } : {}) },
    })
  }

  /** /threads: the overview with one button per waiting or running thread (tap: show its card or write to it). */
  function overview(ctx) {
    const { o, rows, waiting, running } = overviewData()
    const msg = overviewCard(o)
    if (rows.length) msg.reply_markup = { inline_keyboard: rows }
    else delete msg.reply_markup
    const caption = escapeHtml(t(o.lang, 'img.caption', { time: formatTime(o.now, { timeZone: o.timeZone }) }))
    replyWithPicture(ctx, msg, { caption, spec: overviewImageSpec(o), kind: 'overview', record: { kind: 'overview', loud: false } })
    return { action: 'overview', waiting: waiting.length, running: running.length }
  }

  /** /status: the connection and settings; with image cards on, under the overview picture. */
  function status(ctx) {
    const info = statusInfo()
    const open = store.listOpenRequests({ states: ['open'] }).filter(r => requestClass(toRouterRequest(r)) !== 'soft').length
    const muted = Number(store.kvGet(KV.muted, 0)) || 0
    const card = {
      lang: lang(), pcName: info.pcName, t3State: deps.t3?.state ?? 'offline', presence: info.presence, mode: info.mode,
      quiet: info.quiet ?? null, openRequests: open, working: runningThreads().length,
      mutedUntil: muted > now() ? muted : null, locked: !!store.kvGet(KV.locked, null), lastContact: info.lastContact ?? null, timeZone: zone(),
    }
    const msg = statusCard(card)
    const { o, rows } = overviewData()
    const caption = statusCard({ ...card, compact: true }).text
    // The text card has no buttons (as before); the picture lists threads, so it offers them like /threads.
    replyWithPicture(ctx, msg, { caption, spec: overviewImageSpec(o), kind: 'info', record: null, pictureMarkup: rows.length ? { inline_keyboard: rows } : undefined })
    return { action: 'status', open }
  }

  async function start(ctx, command) {
    const msg = ctx.update?.message
    const text = msg?.text ?? `/start ${command.args ?? ''}`
    const start = parseStart(text)
    if (deps.pairing && start?.payload) {
      // "Neu koppeln" while paired: the owner's /start p_… or code goes to the pairing window like anyone's.
      let outcome = null
      try { outcome = deps.pairing.handleMessage({ from: msg?.from, chat: msg?.chat, text }) } catch (error) { say('warn', `telegram commands: pairing failed: ${error?.message ?? error}`) }
      if (outcome?.handled) {
        const out = pairingReply(outcome, lang())
        if (out) reply(ctx, out)
        return { action: 'pairing', outcome: outcome.kind }
      }
    }
    say1(ctx, 'c.startPaired', undefined, '✦')
    // /start is what one sends when the chat looks empty: the pinned line comes back with it.
    try { deps.onStart?.() } catch {}
    return { action: 'start' }
  }

  async function stop(ctx, target, base) {
    if (target.threadId) return responder.stopThread(target.threadId, ctx, base)
    const arg = String(target.command?.args ?? '').trim()
    if (arg) {
      const p = parsePrefix(arg.startsWith('#') ? arg : `#${arg}`)
      const link = p?.type === 'handle' ? store.threadByHandle(p.handle) : null
      if (link && !link.handle_reserved_until) return responder.stopThread(link.thread_id, ctx, base)
      reply(ctx, { text: escapeHtml(ct(lang(), 'c.threadUnknown')), parse_mode: 'HTML', disable_notification: true })
      return { action: 'unknown_thread' }
    }
    const running = runningThreads()
    if (!running.length) {
      say1(ctx, 'c.stopNothing')
      return { action: 'nothing_running' }
    }
    // Never guess which run to stop, even with only one running (plan 4.4: "In General: Auswahl").
    return responder.askStop(ctx, running)
  }

  function mute(ctx, target) {
    let args = String(target.command?.args ?? '').trim()
    let threadId = target.threadId ?? null
    // "/stumm #K7 1h": the router already resolved the handle; drop it from the arguments.
    const p = parsePrefix(args)
    if (p?.type === 'handle') {
      args = p.rest
      if (!threadId) {
        const link = store.threadByHandle(p.handle)
        if (!link || link.handle_reserved_until) {
          reply(ctx, { text: escapeHtml(ct(lang(), 'c.threadUnknown')), parse_mode: 'HTML', disable_notification: true })
          return { action: 'unknown_thread' }
        }
        threadId = link.thread_id
      }
    }
    const parsed = parseMute(args, now(), { morningHour: deps.morningHour })
    if (!parsed) {
      say1(ctx, 'c.muteUsage')
      return { action: 'usage' }
    }
    if (parsed.kind === 'off') {
      if (threadId) store.updateThreadLink(threadId, { muted_until: null })
      else store.kvSet(KV.muted, null)
      say1(ctx, 'c.unmuted', undefined, '🔔')
      return { action: 'unmuted', threadId }
    }
    const time = formatTime(parsed.until, { timeZone: zone() })
    if (threadId) {
      store.updateThreadLink(threadId, { muted_until: parsed.until })
      say1(ctx, 'c.mutedThread', { who: threadLabel(refOf(threadId), { titleMax: 30 }), time }, '🔕')
    } else {
      store.kvSet(KV.muted, parsed.until)
      say1(ctx, 'c.muted', { time }, '🔕')
    }
    return { action: 'muted', until: parsed.until, threadId }
  }

  function lock(ctx) {
    store.kvSet(KV.locked, { at: now(), by: 'telegram' })
    try { store.logEvent({ action: 'tg.lock', actor: 'telegram', channel: 'telegram' }) } catch {}
    say1(ctx, 'c.lockDone', undefined, '🔒')
    return { action: 'locked' }
  }

  /** [⇄ Wechseln] on the pinned line: the threads one could write to, most recently active first. */
  function switchPrompt(ctx) {
    const threads = store.listThreadLinks()
      .filter(l => {
        const live = liveOf(l.thread_id)
        return !live?.archived && !live?.deleted && !live?.subagent
      })
      .slice(0, 8)
      .map(l => refOf(l.thread_id))
    const focus = store.getFocus(ctx.chatId)
    const current = focus ? store.getThreadLink(focus)?.handle ?? null : null
    reply(ctx, switchList({ lang: lang(), threads, current }), { kind: 'overview', record: { kind: 'overview', loud: false } })
    return { action: 'switch_list', threads: threads.length }
  }

  /** A thread from that list: the next messages go there; the list goes away. */
  function switchTo(ctx, handle) {
    const link = store.threadByHandle(handle)
    const live = link ? liveOf(link.thread_id) : null
    if (!link || link.handle_reserved_until || live?.archived || live?.deleted) {
      toast(ctx, rt(lang(), 'toast.stale'))
      return { action: 'stale' }
    }
    try { store.setFocus(ctx.chatId, link.thread_id) } catch {}
    toast(ctx, t(lang(), 'pb.now', { who: threadName(refOf(link.thread_id)) }))
    if (Number.isSafeInteger(ctx.cardMid)) enqueue({ chatId: ctx.chatId, kind: 'receipt', method: 'deleteMessage', params: { message_id: ctx.cardMid }, dedupeKey: `del:${ctx.chatId}:${ctx.cardMid}` })
    try { deps.onFocus?.() } catch {}
    return { action: 'switched', threadId: link.thread_id }
  }

  /** "💬 Antworten" and overview taps: a ForceReply to the thread (a reply to it routes at level 3). */
  function promptReply(ctx, threadId) {
    sendMsg(ctx.chatId, forceReplyPrompt({ lang: lang(), thread: refOf(threadId), purpose: 'reply' }), {
      kind: 'force_reply', priority: PRIORITY.receipt, threadId,
      record: { kind: 'force_reply', thread_id: threadId, loud: false },
    })
  }

  async function callback(ctx, target) {
    const c = target.command ?? {}
    const l = lang()
    if (c.cardKind === CB.overview) {
      if (c.value === 'show') {
        toast(ctx)
        return overview(ctx)
      }
      if (c.value === 'switch') {
        toast(ctx)
        return switchPrompt(ctx)
      }
      const w = /^w([A-Za-z0-9]{2,4})$/.exec(String(c.value ?? ''))
      if (w) return switchTo(ctx, w[1])
      // [■ Stopp] on a live card: that card's thread, so nothing is guessed.
      const st = /^s([A-Za-z0-9]{2,4})$/.exec(String(c.value ?? ''))
      if (st) {
        const link = store.threadByHandle(st[1])
        if (!link || link.handle_reserved_until) {
          toast(ctx, rt(l, 'toast.stale'))
          return { action: 'stale' }
        }
        return responder.stopThread(link.thread_id, ctx, `tg:live:${ctx.updateId ?? ctx.callbackId}`)
      }
      const m = /^h([A-Za-z0-9]{2,4})$/.exec(String(c.value ?? ''))
      const link = m ? store.threadByHandle(m[1]) : null
      if (!link || link.handle_reserved_until) {
        toast(ctx, rt(l, 'toast.stale'))
        return { action: 'stale' }
      }
      try { store.setFocus(ctx.chatId, link.thread_id) } catch {}
      const open = store.listOpenRequests({ threadId: link.thread_id, states: ['open'] })
        .filter(r => !['secret', 'soft'].includes(requestClass(toRouterRequest(r))))
      toast(ctx)
      if (open.length) {
        responder.sendCard(open.at(-1).id, ctx.chatId, { repeat: true })
        return { action: 'card', threadId: link.thread_id, requestId: Number(open.at(-1).id) }
      }
      promptReply(ctx, link.thread_id)
      return { action: 'prompt', threadId: link.thread_id }
    }
    if (c.cardKind === CB.finished) {
      // cardId is the thread handle; the router also passes the thread of the sent message.
      const link = target.threadId ? store.getThreadLink(target.threadId) : store.threadByHandle(c.cardId)
      if (!link || link.handle_reserved_until) {
        toast(ctx, rt(l, 'toast.stale'))
        return { action: 'stale' }
      }
      if (c.value === 'reply') {
        toast(ctx)
        promptReply(ctx, link.thread_id)
        return { action: 'prompt', threadId: link.thread_id }
      }
      if (c.value === 'full' && deps.cards?.fullAnswer) {
        toast(ctx)
        await deps.cards.fullAnswer(link.thread_id, { chatId: ctx.chatId })
        return { action: 'full_answer', threadId: link.thread_id }
      }
      toast(ctx, rt(l, 'toast.notPhase1'))
      return { action: 'not_available' }
    }
    toast(ctx, rt(l, 'toast.stale'))
    return { action: 'stale' }
  }

  return {
    /**
     * Runs a routed command target ({kind:'command', command:{name, args, ...}, threadId?}).
     * @param {any} target
     * @param {import('./responder.mjs').Ctx} ctx
     * @param {{ base?: string }} [opts] base commandId for T3 commands (stop)
     */
    async handle(target, ctx, { base } = {}) {
      const name = target?.command?.name
      switch (name) {
        case 'start': return start(ctx, target.command)
        case 'help':
          reply(ctx, helpCard({ lang: lang() }))
          return { action: 'help' }
        case 'status': return status(ctx)
        case 'threads': return overview(ctx)
        case 'stop': return stop(ctx, target, base ?? `tg:cmd:${ctx.updateId}`)
        case 'mute': return mute(ctx, target)
        case 'lock': return lock(ctx)
        case 'callback': return callback(ctx, target)
        default:
          // Unknown, and /neu (Phase 2+): a short hint, never forwarded to an agent.
          say1(ctx, 'c.unknown')
          return { action: 'unknown', name: target?.command?.raw ?? name ?? null }
      }
    },
    overview,
    status,
  }
}

