// The tab view (E1): one forum topic per thread. The router sends a message in a tab to its thread (level 4), the
// outbox asks for a thread's tab just before it sends, and the tab module creates, renames, retires and cleans up
// tabs, falling back to the flat chat when Telegram's tabs fail (plan 6.7).

import './lib/isolate.mjs'
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createTopics, topicName, topicColor, TOPIC_TIMING } from '../features/telegram/lib/topics.mjs'
import { route } from '../features/telegram/lib/router.mjs'
import { createOutbox } from '../features/telegram/lib/outbox.mjs'
import { TelegramError } from '../features/telegram/lib/botapi.mjs'

const NOW = Date.UTC(2026, 11, 16, 14, 30)
const MIN = 60_000
const OWNER = { user_id: 4242, chat_id: 4242 }
const tick = () => new Promise(r => setImmediate(r))

describe('tab names and colours', () => {
  test('"Title · Project · Agent", cut at 128 characters with the title shortened first', () => {
    assert.equal(topicName({ provider: 'claudeAgent', title: 'Login-Refactor', project: 'Webshop' }), 'Login-Refactor · Webshop · Claude')
    assert.equal(topicName({ provider: 'codex', title: '', handle: 'Q4' }), '#Q4 · Codex')
    const long = topicName({ provider: 'gemini', title: 'x'.repeat(300), project: 'Projekt' })
    assert.equal(long.length, 128)
    assert.ok(long.endsWith('… · Projekt · Gemini'))
    assert.equal(topicName({ provider: 'codex', title: 'Alt' }, { deleted: true }), '🗑 Alt · Codex')
    assert.equal(topicName({ title: 'a‮b\nc' }), 'a b c · Agent')
    for (const project of ['No project', 'Void Code']) assert.equal(topicName({ provider: 'codex', title: 'Alt', project }), 'Alt · Codex', project)
  })

  test('the agent\'s colour from the six Telegram allows; gold is never used', () => {
    assert.equal(topicColor('claudeAgent'), 0xfb6f5f)
    assert.equal(topicColor('codex'), 0x6fb9f0)
    assert.equal(topicColor('antigravity'), 0xcb86db)
    assert.equal(topicColor('opencode'), 0x8eee98)
    assert.equal(topicColor('cursor'), 0xff93b2)
  })
})

function setup({ wanted = true, failCreate = null, live = {} } = {}) {
  let t = NOW
  const clock = { now: () => t }
  const store = openStore(':memory:', { clock })
  store.setOwner({ user_id: OWNER.user_id, chat_id: OWNER.chat_id, name: 'V', paired_via: 'qr' })
  const calls = []
  let topicNo = 100
  const api = {
    async call(method, params) {
      calls.push({ method, params })
      if (method === 'createForumTopic') {
        if (failCreate) throw new TelegramError({ kind: 'bad_request', code: 400, method, description: failCreate })
        return { message_thread_id: ++topicNo, name: params.name }
      }
      if (method === 'getMe') return { id: 1, is_bot: true, has_topics_enabled: true }
      return true
    },
  }
  const topics = createTopics({
    store, api: () => api, clock, wanted: () => wanted,
    owner: () => store.getOwner(),
    threadRef: (id, link) => ({ provider: link?.provider, title: link?.title_cache, project: link?.project_name, handle: link?.handle }),
    liveOf: id => live[id] ?? { archived: false, deleted: false },
  })
  const thread = (id, title = `Thread ${id}`) => store.ensureThreadLink(id, { provider: 'claudeAgent', project_name: 'Webshop', title_cache: title })
  return { store, topics, calls, thread, live, advance: ms => { t += ms }, now: () => t }
}

describe('creating tabs', () => {
  test('a thread\'s first message creates its tab once, with name and colour; later messages reuse it', async () => {
    const h = setup()
    h.thread('t-1', 'Login-Refactor')
    const [a, b] = await Promise.all([h.topics.ensure('t-1'), h.topics.ensure('t-1')])
    assert.equal(a, 101)
    assert.equal(b, 101, 'two messages at once share one creation')
    const creates = h.calls.filter(c => c.method === 'createForumTopic')
    assert.equal(creates.length, 1)
    assert.deepEqual(creates[0].params, { chat_id: OWNER.chat_id, name: 'Login-Refactor · Webshop · Claude', icon_color: 0xfb6f5f })
    assert.equal(h.store.getThreadLink('t-1').topic_id, 101)
    assert.equal(await h.topics.ensure('t-1'), 101)
    assert.equal(h.calls.filter(c => c.method === 'createForumTopic').length, 1)
  })

  test('nothing without the tab view, without a thread, or for a deleted thread', async () => {
    const off = setup({ wanted: false })
    off.thread('t-1')
    assert.equal(await off.topics.ensure('t-1'), null)
    const h = setup({ live: { 't-2': { deleted: true } } })
    h.thread('t-2')
    assert.equal(await h.topics.ensure(null), null)
    assert.equal(await h.topics.ensure('t-2'), null)
    assert.equal(h.calls.length, 0)
  })

  test('a failed creation sends flat and tries again after 10 min', async () => {
    const h = setup({ failCreate: 'Bad Gateway' })
    h.thread('t-1')
    assert.equal(await h.topics.ensure('t-1'), null)
    assert.equal(h.store.getThreadLink('t-1').topic_state, 'failed')
    assert.equal(await h.topics.ensure('t-1'), null)
    assert.equal(h.calls.length, 1, 'no second try right away')
    h.advance(TOPIC_TIMING.retryCreateMs)
    await h.topics.ensure('t-1')
    assert.equal(h.calls.length, 2)
    assert.equal(h.topics.active(), true, 'one failure is no outage')
  })

  test('creating refused outright (tabs off or down at Telegram): everything flat for 30 min', async () => {
    const h = setup({ failCreate: 'Bad Request: BOT_FORUM_CREATE_FORBIDDEN' })
    h.thread('t-1')
    h.thread('t-2')
    assert.equal(await h.topics.ensure('t-1'), null)
    assert.equal(h.topics.active(), false)
    assert.equal(await h.topics.ensure('t-2'), null)
    assert.equal(h.calls.length, 1, 'nothing is created meanwhile')
    h.advance(TOPIC_TIMING.outageFlatMs)
    assert.equal(h.topics.active(), true)
  })
})

describe('gone tabs, names and cleanup', () => {
  test('one gone tab is created again after an hour; two within 5 min mean an outage', async () => {
    const h = setup()
    h.thread('t-1')
    h.thread('t-2')
    const t1 = await h.topics.ensure('t-1')
    const t2 = await h.topics.ensure('t-2')
    h.topics.onGone({ thread_id: 't-1', topic_id: t1 })
    assert.equal(h.store.getThreadLink('t-1').topic_id, null)
    assert.equal(h.store.getThreadLink('t-1').topic_state, 'gone')
    assert.equal(h.topics.active(), true)
    assert.equal(await h.topics.ensure('t-1'), null, 'not again within the hour')
    h.advance(TOPIC_TIMING.recreateAfterMs)
    assert.equal(await h.topics.ensure('t-1'), 103)
    h.topics.onGone({ thread_id: 't-2', topic_id: t2 })
    h.topics.onGone({ thread_id: 't-1', topic_id: 103 })
    assert.equal(h.topics.active(), false, 'two within 5 min: flat')
  })

  test('a new title renames the tab at most once an hour; a deleted thread gets "🗑" at once', async () => {
    const h = setup()
    h.thread('t-1', 'Neuer Thread')
    const id = await h.topics.ensure('t-1')
    h.store.updateThreadLink('t-1', { title_cache: 'Login-Refactor' })
    await h.topics.ensure('t-1')
    assert.equal(h.calls.filter(c => c.method === 'editForumTopic').length, 0)
    h.advance(TOPIC_TIMING.renameEveryMs)
    await h.topics.ensure('t-1')
    await tick()
    const [edit] = h.calls.filter(c => c.method === 'editForumTopic')
    assert.deepEqual(edit.params, { chat_id: OWNER.chat_id, message_thread_id: id, name: 'Login-Refactor · Webshop · Claude' })
    h.live['t-1'] = { deleted: true }
    h.topics.sweep()
    await tick()
    const edits = h.calls.filter(c => c.method === 'editForumTopic')
    assert.equal(edits.at(-1).params.name, '🗑 Login-Refactor · Webshop · Claude')
    h.topics.sweep()
    await tick()
    assert.equal(h.calls.filter(c => c.method === 'editForumTopic').length, edits.length, 'once')
  })

  test('"Aufräumen" deletes the tabs of archived and deleted threads only', async () => {
    const h = setup()
    for (const id of ['t-1', 't-2', 't-3']) {
      h.thread(id)
      await h.topics.ensure(id)
    }
    h.live['t-1'] = { archived: true }
    h.live['t-2'] = { deleted: true }
    assert.equal(await h.topics.cleanup(), 2)
    assert.deepEqual(h.calls.filter(c => c.method === 'deleteForumTopic').map(c => c.params.message_thread_id), [101, 102])
    assert.equal(h.store.getThreadLink('t-1').topic_id, null)
    assert.equal(h.store.getThreadLink('t-3').topic_id, 103)
  })

  test('the mode is set with setMySettings (users may not create tabs) and read back with getMe', async () => {
    const h = setup()
    assert.equal(await h.topics.applyMode(true), true)
    assert.deepEqual(h.calls[0], { method: 'setMySettings', params: { has_topics_enabled: true, allows_users_to_create_topics: false, has_topic_sidebar: true } })
    assert.equal(h.store.getBot().topics_enabled, true)
    await h.topics.applyMode(false)
    assert.deepEqual(h.calls[2].params, { has_topics_enabled: false })
  })
})

describe('router: a message in a tab goes to its thread (level 4)', () => {
  const CHAT = { id: OWNER.chat_id, type: 'private' }
  const ME = { id: OWNER.user_id, is_bot: false, first_name: 'V' }
  const threads = [
    { thread_id: 't-k7', handle: 'K7', title_cache: 'Login-Refactor', provider: 'claude', status: 'idle', topic_id: 51, last_activity_at: NOW - 3 * MIN },
    { thread_id: 't-q4', handle: 'Q4', title_cache: 'Migration', provider: 'codex', status: 'idle', topic_id: 52, last_activity_at: NOW - MIN },
  ]
  const snap = (extra = {}) => ({
    now: NOW, owner: OWNER, botId: 777, onlineSince: NOW - 60 * MIN, openRequests: [], requestById: () => null,
    sentIndex: new Map(), handles: threads, pendingInputs: [], inboundIndex: () => null, recentInbound: [], focus: null, lastLoud: null, ...extra,
  })
  let mid = 3000
  const msg = (text, over = {}) => ({ update_id: mid, message: { message_id: mid++, date: Math.floor((NOW - 2000) / 1000), chat: CHAT, from: ME, text, ...over } })

  test('text in K7\'s tab goes to K7 at once, also when Q4 spoke last', () => {
    const r = route(msg('mach weiter', { message_thread_id: 51, is_topic_message: true }), snap({ focus: { thread_id: 't-q4', set_at: NOW - MIN } }))
    assert.equal(r.level, '4')
    assert.equal(r.target.threadId, 't-k7')
    assert.equal(r.holdMs, 0)
  })

  test('a command in a tab is for that thread; an explicit #Q4 still wins; General and unknown tabs route as before', () => {
    const c = route(msg('/stopp', { message_thread_id: 51, is_topic_message: true }), snap())
    assert.equal(c.target.kind, 'command')
    assert.equal(c.target.threadId, 't-k7')
    const p = route(msg('#Q4 bitte auch die Tests', { message_thread_id: 51, is_topic_message: true }), snap())
    assert.equal(p.target.threadId, 't-q4')
    const g = route(msg('hallo'), snap())
    assert.notEqual(g.level, '4')
    const u = route(msg('hallo', { message_thread_id: 99, is_topic_message: true }), snap())
    assert.notEqual(u.level, '4')
  })
})

describe('outbox: a thread\'s message goes into its tab', () => {
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'void-telegram-topics-'))
  after(() => fs.rmSync(TMP, { recursive: true, force: true }))

  test('the tab is asked for just before a send, never for an edit; a gone tab sends flat and is reported', async t => {
    const store = openStore(path.join(TMP, 'a.sqlite'), { clock: { now: () => Date.now() } })
    const calls = []
    const gone = []
    const asked = []
    let mid = 10
    const api = {
      async call(method, params) {
        calls.push({ method, params })
        if (params.message_thread_id === 66) throw new TelegramError({ kind: 'bad_request', code: 400, method, description: 'Bad Request: message thread not found' })
        return /^send/.test(method) ? { message_id: ++mid, message_thread_id: params.message_thread_id } : true
      },
    }
    const outbox = createOutbox({
      store, api, timing: { minGapMs: 0, stopGraceMs: 50 },
      resolveTopic: async row => (asked.push(row.thread_id), row.thread_id === 't-gone' ? 66 : row.thread_id ? 55 : null),
      hooks: { onTopicGone: row => gone.push(row) },
    })
    t.after(async () => {
      await outbox.stop({ graceMs: 50 })
      store.close()
    })
    outbox.start()
    outbox.enqueue({ chatId: OWNER.chat_id, kind: 'done', threadId: 't-1', payload: { text: 'fertig' } })
    outbox.enqueue({ chatId: OWNER.chat_id, kind: 'info', payload: { text: 'ohne Thread' } })
    outbox.enqueue({ chatId: OWNER.chat_id, kind: 'final', threadId: 't-1', payload: { method: 'editMessageText', params: { message_id: 3, text: 'x' } } })
    outbox.enqueue({ chatId: OWNER.chat_id, kind: 'done', threadId: 't-gone', payload: { text: 'weg' } })
    for (let i = 0; i < 200 && calls.length < 5; i++) await new Promise(r => setTimeout(r, 5))
    const sends = calls.filter(c => c.method === 'sendMessage')
    assert.equal(sends.find(c => c.params.text === 'fertig').params.message_thread_id, 55)
    assert.equal(sends.find(c => c.params.text === 'ohne Thread').params.message_thread_id, undefined)
    assert.equal(calls.find(c => c.method === 'editMessageText').params.message_thread_id, undefined)
    const flat = sends.filter(c => c.params.text === 'weg')
    assert.equal(flat.at(-1).params.message_thread_id, undefined, 'sent flat after the tab was gone')
    assert.equal(gone.length, 1)
    assert.equal(gone[0].topic_id, 66)
  })
})
