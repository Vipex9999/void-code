// The tab view (E1): one forum topic per thread in the private chat with the bot (Bot API 9.3/9.4; the bot turns
// the mode on itself with setMySettings, 10.5). Off by default: the flat chat stays the main view, tabs are for
// people with many long threads side by side.
//
// A thread gets its tab with its first message: the outbox asks for it just before sending. The name is
// "Title · Project · Agent", the colour the agent's (plan K3; gold is Void Code's own and not used). Users cannot
// create or delete tabs (K2), so a tab is renamed only when the title really changed, and once "🗑 …" when its
// thread was deleted (K4: every rename leaves a service line). "Aufräumen" deletes the tabs of finished threads.
//
// Failures (plan 6.7): a tab that cannot be created is retried after 10 min, and the message goes out flat. A tab
// that is gone ("message thread not found") is created again only if the others still work and its last creation
// is an hour ago; two gone tabs within 5 min, or creating being refused, mean an outage at Telegram: the whole view
// goes flat for 30 min, nothing is created meanwhile.

import { agentInfo, projectName } from './render.mjs'
import { publicText } from './redact.mjs'

export const TOPIC_TIMING = Object.freeze({
  retryCreateMs: 10 * 60_000,
  recreateAfterMs: 60 * 60_000,
  outageWindowMs: 5 * 60_000,
  outageFlatMs: 30 * 60_000,
  renameEveryMs: 60 * 60_000,
  sweepEveryMs: 60_000,
})
const COLORS = { claudeagent: 0xfb6f5f, claude: 0xfb6f5f, codex: 0x6fb9f0, gemini: 0xcb86db, antigravity: 0xcb86db, opencode: 0x8eee98 }
const OTHER_COLOR = 0xff93b2
const NAME_MAX = 128
const KV_OUTAGE = 'topics:flatUntil'
const nameKey = threadId => `topics:name:${threadId}`

/** The tab's colour for an agent (one of the six Telegram allows). */
export function topicColor(provider) {
  return COLORS[String(provider ?? '').toLowerCase()] ?? OTHER_COLOR
}

/** "Login-Refactor · Webshop · Claude", at most 128 characters; the title is cut first. */
export function topicName(ref, { deleted = false } = {}) {
  const clean = s => String(s ?? '').replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim()
  const agent = agentInfo(ref?.provider, ref?.agent).name
  const project = clean(projectName(ref?.project)).slice(0, 30)
  const tail = [project, agent].filter(Boolean).join(' · ')
  const prefix = deleted ? '🗑 ' : ''
  let title = clean(publicText(ref?.title)) || (ref?.handle ? `#${ref.handle}` : 'Thread')
  const room = NAME_MAX - prefix.length - (tail ? tail.length + 3 : 0)
  if ([...title].length > room) title = `${[...title].slice(0, Math.max(1, room - 1)).join('').trimEnd()}…`
  return `${prefix}${[title, tail].filter(Boolean).join(' · ')}`.slice(0, NAME_MAX)
}

/**
 * @param {object} deps
 * @param {any} deps.store
 * @param {() => any} deps.api                       the Bot API client (call(method, params))
 * @param {{ now(): number, setInterval?: Function, clearInterval?: Function }} deps.clock
 * @param {(level: string, msg: string) => void} [deps.log]
 * @param {() => boolean} deps.wanted                the tab view is chosen
 * @param {() => ({ chat_id: number }|null)} deps.owner
 * @param {(threadId: string, link: object|null) => object} deps.threadRef
 * @param {(threadId: string) => ({ archived?: boolean, deleted?: boolean, live?: boolean }|null)} [deps.liveOf]
 * @param {(note: string) => void} [deps.notice]    tells the user something about the tabs (silent line)
 * @param {Partial<typeof TOPIC_TIMING>} [deps.timing]
 */
export function createTopics(deps) {
  const { store, clock, owner, threadRef } = deps
  const T = { ...TOPIC_TIMING, ...deps.timing }
  const now = () => clock.now()
  const say = (level, msg) => {
    try {
      deps.log?.(level, msg)
    } catch {}
  }
  const creating = new Map()
  let gone = [] // times tabs were found gone
  let timer = null

  const flatUntil = () => Number(store.kvGet(KV_OUTAGE, 0)) || 0
  const active = () => {
    try {
      return deps.wanted() === true && now() >= flatUntil()
    } catch {
      return false
    }
  }

  function goFlat(why) {
    const until = now() + T.outageFlatMs
    store.kvSet(KV_OUTAGE, until)
    say('warn', `telegram tabs: ${why}; sending flat for 30 min`)
  }

  async function create(threadId, link) {
    const o = owner()
    if (!o) return null
    const ref = threadRef(threadId, link)
    const name = topicName(ref)
    try {
      const topic = await deps.api().call('createForumTopic', { chat_id: o.chat_id, name, icon_color: topicColor(ref.provider) })
      const id = topic?.message_thread_id
      if (!Number.isSafeInteger(id)) throw new Error('no message_thread_id')
      store.updateThreadLink(threadId, { topic_id: id, topic_state: 'active', topic_recreated_at: now() })
      store.kvSet(nameKey(threadId), { name, at: now() })
      return id
    } catch (err) {
      store.updateThreadLink(threadId, { topic_id: null, topic_state: 'failed', topic_recreated_at: now() })
      const text = String(err?.description ?? err?.message ?? err)
      // Refused outright (the mode is off, or Telegram's tabs are down): no more tries for a while.
      if (/FORUM|topic|forum|not enough rights|can't be used/i.test(text)) goFlat(`creating a tab was refused (${text})`)
      else say('warn', `telegram tabs: could not create the tab of ${threadId} (${text})`)
      return null
    }
  }

  /**
   * The tab a message of this thread goes to: its tab, a new one, or null (flat). Never throws.
   * @param {string|null} threadId
   * @returns {Promise<number|null>}
   */
  async function ensure(threadId) {
    try {
      if (!threadId || !active()) return null
      const link = store.getThreadLink(threadId)
      if (!link || link.handle_reserved_until) return null
      if (Number.isSafeInteger(link.topic_id)) {
        renameIfChanged(threadId, link)
        return link.topic_id
      }
      const since = now() - (Number(link.topic_recreated_at) || 0)
      if (link.topic_state === 'failed' && since < T.retryCreateMs) return null
      if (link.topic_state === 'gone' && since < T.recreateAfterMs) return null
      const live = deps.liveOf?.(threadId)
      if (live?.deleted) return null
      if (!creating.has(threadId)) creating.set(threadId, create(threadId, link).finally(() => creating.delete(threadId)))
      return await creating.get(threadId)
    } catch (err) {
      say('warn', `telegram tabs: ${err?.message ?? err}`)
      return null
    }
  }

  /** The outbox sent a message flat because its tab was gone. */
  function onGone(row) {
    const at = now()
    gone = [...gone.filter(x => at - x < T.outageWindowMs), at]
    const threadId = row?.thread_id
    const link = threadId ? store.getThreadLink(threadId) : null
    if (link && link.topic_id === row.topic_id) store.updateThreadLink(threadId, { topic_id: null, topic_state: 'gone' })
    if (gone.length >= 2) {
      gone = []
      goFlat('two tabs were gone within 5 min')
    }
  }

  function renameIfChanged(threadId, link) {
    const ref = threadRef(threadId, link)
    const want = topicName(ref, { deleted: deps.liveOf?.(threadId)?.deleted === true })
    const had = store.kvGet(nameKey(threadId), null)
    if (had?.name === want) return
    const deleted = want.startsWith('🗑 ')
    // K4: only a deletion is shown at once; a new title at most once an hour.
    if (!deleted && had && now() - (Number(had.at) || 0) < T.renameEveryMs) return
    const o = owner()
    if (!o) return
    store.kvSet(nameKey(threadId), { name: want, at: now() })
    Promise.resolve()
      .then(() => deps.api().call('editForumTopic', { chat_id: o.chat_id, message_thread_id: link.topic_id, name: want }))
      .catch(err => say('warn', `telegram tabs: rename failed (${err?.description ?? err?.message ?? err})`))
  }

  /** Marks the tabs of deleted threads (once). Runs every minute while the view is on. */
  function sweep() {
    if (!active()) return
    for (const link of store.listThreadLinks()) {
      if (!Number.isSafeInteger(link.topic_id)) continue
      if (deps.liveOf?.(link.thread_id)?.deleted) renameIfChanged(link.thread_id, link)
    }
  }

  /**
   * "Aufräumen": deletes the tabs of archived and deleted threads (with their messages; the threads stay in Void
   * Code). @returns {Promise<number>} tabs deleted
   */
  async function cleanup() {
    const o = owner()
    if (!o) return 0
    let n = 0
    for (const link of store.listThreadLinks()) {
      if (!Number.isSafeInteger(link.topic_id)) continue
      const live = deps.liveOf?.(link.thread_id)
      if (live && !live.archived && !live.deleted) continue
      try {
        await deps.api().call('deleteForumTopic', { chat_id: o.chat_id, message_thread_id: link.topic_id })
      } catch (err) {
        if (!/not found/i.test(String(err?.description ?? err?.message ?? ''))) {
          say('warn', `telegram tabs: could not delete a tab (${err?.description ?? err?.message ?? err})`)
          continue
        }
      }
      store.updateThreadLink(link.thread_id, { topic_id: null, topic_state: 'deleted' })
      store.kvSet(nameKey(link.thread_id), null)
      n++
    }
    return n
  }

  /**
   * Turns Telegram's tab mode on or off for the bot (setMySettings, Bot API 10.5) and reads back what it has.
   * Users may not create tabs themselves (K2). @returns {Promise<boolean|null>} whether tabs are on, null unknown
   */
  async function applyMode(on) {
    const api = deps.api()
    try {
      await api.call('setMySettings', on
        ? { has_topics_enabled: true, allows_users_to_create_topics: false, has_topic_sidebar: true }
        : { has_topics_enabled: false })
    } catch (err) {
      say('warn', `telegram tabs: setMySettings failed (${err?.description ?? err?.message ?? err})`)
    }
    try {
      const me = await api.call('getMe', {})
      const enabled = typeof me?.has_topics_enabled === 'boolean' ? me.has_topics_enabled : null
      store.setBot({ topics_enabled: enabled })
      if (on && enabled) store.kvSet(KV_OUTAGE, null)
      return enabled
    } catch {
      return null
    }
  }

  return {
    ensure,
    onGone,
    cleanup,
    applyMode,
    sweep,
    active,
    start() {
      if (timer || typeof clock.setInterval !== 'function') return
      timer = clock.setInterval(() => {
        try {
          sweep()
        } catch {}
      }, T.sweepEveryMs)
      timer?.unref?.()
    },
    stop() {
      if (timer) clock.clearInterval?.(timer)
      timer = null
    },
  }
}
