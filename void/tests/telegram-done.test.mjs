// A finished run on the phone (features/telegram/lib/donecard.mjs): when it gets a picture, what then stands in the
// picture and what in the words, and that the text alone says everything. No T3 and no Telegram; the outbox at the end
// is the real one with a fake API.
import './lib/isolate.mjs'
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { composeDone, NO_FACTS, readFacts } from '../features/telegram/lib/donecard.mjs'
import { cardSvg } from '../features/telegram/lib/cardimage.mjs'
import { captionLength, decodeCallback, isBalancedHtml } from '../features/telegram/lib/render.mjs'
import { redactSecrets } from '../features/telegram/lib/redact.mjs'
import { outboxRow, photoRow } from '../features/telegram/lib/notifier.mjs'
import { createOutbox } from '../features/telegram/lib/outbox.mjs'
import { openStore } from '../features/telegram/lib/store.mjs'
import { TelegramError } from '../features/telegram/lib/botapi.mjs'

const MIN = 60_000
const NOW = Date.UTC(2026, 11, 28, 21, 5)
const THREAD = { provider: 'claudeAgent', project: 'Webshop', title: 'Login-Refactor', handle: 'K7' }
const ANSWER = 'Die Anmeldung läuft jetzt über einen Dienst, alle 38 Tests sind grün.'
const TABLE = '| Anbieter | Preis | Speicher |\n|---|---|---|\n| Nordbox | 9 € | 10 GB |\n| **Seebox** | 12 € | 50 GB |'
const FOOT = '\n\n🟠 Claude · Webshop · #K7'

const files = (count, names = []) => ({ count, additions: 197, deletions: 87, files: names.map(name => ({ name })), partial: false })
const limit = (kind, percent, resetsAt = NOW + 95 * MIN) => ({ kind, hours: kind === 'hours' ? 5 : null, label: null, group: null, percent, resetsAt, minutes: null, elapsed: null })
const facts = (more = {}) => ({ ...NO_FACTS, context: 41, limits: [limit('hours', 62), limit('week', 47, Date.UTC(2026, 11, 30, 9))], ...more })
const run = (more = {}) => {
  const minutes = more.minutes ?? 12
  const source = more.source ?? ANSWER
  const r = composeDone({
    lang: 'de', thread: THREAD, view: 'flat', timeZone: 'UTC', now: NOW, detail: 'summary', pictures: true,
    source, text: redactSecrets(source).text, durationMs: minutes * MIN, startedAt: NOW - minutes * MIN, completedAt: NOW, facts: facts(), ...more,
  }, more.drawable)
  assert.ok(isBalancedHtml(r.msg.text))
  if (!r.image) return { text: r.msg.text, msg: r.msg }
  assert.ok(isBalancedHtml(r.image.caption.text))
  const drawn = cardSvg({ ...r.image.spec, now: NOW })
  return { text: r.msg.text, msg: r.msg, caption: r.image.caption.text, spec: r.image.spec, shown: [...(drawn?.svg ?? '').matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1]) }
}

describe('when a run gets a picture', () => {
  test('from two minutes, from three files, or with a table that fits; else only text', () => {
    const f = n => facts({ files: files(n) })
    assert.equal(run({ minutes: 1.9 }).spec, undefined)
    assert.ok(run({ minutes: 2 }).spec)
    assert.equal(run({ minutes: 1, facts: f(2) }).spec, undefined)
    assert.ok(run({ minutes: 1, facts: f(3) }).spec)
    assert.ok(run({ minutes: 1, source: `Hier:\n\n${TABLE}` }).spec.table)
    assert.equal(run({ minutes: 1, source: `${TABLE}\n\nund\n\n${TABLE}` }).spec, undefined, 'two tables')
    assert.equal(run({ minutes: 1, source: TABLE, drawable: () => false }).spec, undefined, 'no font on this PC')
    const broken = run({ source: TABLE, drawable: () => { throw new Error('font file cut short') } })
    assert.equal(broken.spec, undefined)
    assert.match(broken.text, /Nordbox \| 9 €/, 'the message goes out all the same')
  })

  test('never with text that stays on the PC, a question back, pictures off, or nothing but the duration to show', () => {
    for (const minutes of [1, 60]) {
      const hint = run({ minutes, detail: 'hint', facts: facts({ files: files(5), open: { text: 'Geheim', more: 0 } }), source: TABLE })
      assert.equal(hint.spec, undefined)
      assert.equal(hint.text, `✅ <b>Login-Refactor</b>\nFertig\n\n🟠 Claude · Webshop · ${minutes === 1 ? '1 min' : '1 h'} · #K7`)
    }
    const asks = run({ asksBack: true })
    assert.equal(asks.spec, undefined)
    assert.match(asks.text, /^✅ <b>Login-Refactor<\/b> · fragt nach\n/)
    assert.equal(run({ pictures: false }).spec, undefined)
    assert.equal(run({ facts: undefined }).spec, undefined)
    assert.equal(run({ minutes: null, durationMs: null, startedAt: null }).spec, undefined)
  })

  test('a short run says nothing about limits, unless one is near its end', () => {
    assert.equal(run({ minutes: 1 }).text, `✅ <b>Login-Refactor</b>\n${ANSWER}\n\n🟠 Claude · Webshop · 1 min · #K7`)
    const near = facts({ context: 97, limits: [limit('hours', 62), limit('week', 84, Date.UTC(2026, 11, 30, 9))] })
    assert.equal(run({ minutes: 1, facts: near }).text, `✅ <b>Login-Refactor</b>\n${ANSWER}\nWochenlimit 84 %, neu Mi 09:00\n\n🟠 Claude · Webshop · 1 min · #K7`)
  })
})

describe('nothing twice, and nothing missing', () => {
  const all = facts({ files: files(7), open: { text: 'Anleitung ergänzen', more: 1 }, limits: [limit('hours', 62), limit('week', 84, Date.UTC(2026, 11, 30, 9))] })

  test('numbers in the picture, words below it, status and title first', () => {
    const r = run({ facts: all })
    assert.deepEqual(r.shown, ['12 min', '20:53 bis 21:05', '7 Dateien', '+197', '−87', 'Offen: Anleitung ergänzen', 'Kontextfenster', '41 %', '5-Stunden-Limit', '62 %', 'Wochenlimit', '84 %', 'neu Mi 09:00'])
    assert.equal(r.caption, `✅ <b>Login-Refactor</b>\n${ANSWER}${FOOT}`)
    assert.ok(!r.shown.some(s => /Login|Claude|Webshop/.test(s)))
  })

  test('without a picture the text says the same', () => {
    for (const pictures of [true, false]) {
      assert.equal(run({ facts: all, pictures }).text, [
        '✅ <b>Login-Refactor</b>', ANSWER, '7 Dateien geändert (+197 −87)', 'Noch offen: Anleitung ergänzen und 1 weitere',
        '20:53 bis 21:05 · Kontext 41 % · 5 Std. 62 %', 'Wochenlimit 84 %, neu Mi 09:00', '', '🟠 Claude · Webshop · 12 min · #K7',
      ].join('\n'))
    }
  })

  test('a table in the picture leaves the text; files and the open task are not in that picture, so they stay', () => {
    const source = `Drei Anbieter verglichen, ich empfehle Seebox.\n\n${TABLE}\n\nSag Bescheid.`
    const r = run({ source, facts: all, minutes: 4 })
    assert.deepEqual(r.shown, ['Anbieter', 'Preis', 'Speicher', 'Nordbox', '9 €', '10 GB', 'Seebox', '12 €', '50 GB', '4 min · Kontext 41 % · 5 Std. 62 %', 'Wochenlimit', '84 %', 'neu Mi 09:00'])
    assert.equal(r.caption, `✅ <b>Login-Refactor</b>\nDrei Anbieter verglichen, ich empfehle Seebox.\n\nSag Bescheid.\n7 Dateien geändert (+197 −87)\nNoch offen: Anleitung ergänzen und 1 weitere${FOOT}`)
    assert.match(r.text, /\nAnbieter \| Preis \| Speicher\nNordbox \| 9 € \| 10 GB\nSeebox \| 12 € \| 50 GB\n/)
    assert.match(r.text, /\nKontext 41 % · 5 Std\. 62 %\n/)
    assert.equal(run({ source: TABLE, minutes: 1 }).caption, `✅ <b>Login-Refactor</b>\nFertig${FOOT}`)
  })

  test('a table that is not in the picture stays below it, whole', () => {
    const wide = '| A | B |\n|---|---|\n| x | Eine Zelle, die viel zu lang ist, um in eine Zeile dieses kleinen Bilds zu passen |'
    for (const [table, line] of [[wide, /\nx \| Eine Zelle, die viel zu lang ist/], [TABLE.replace('9 €', '✅'), /\nNordbox \| ✅ \| 10 GB/], [`${TABLE}\n\nUnd:\n\n${TABLE}`, /Seebox[^]*Seebox/]]) {
      const r = run({ source: `Der Vergleich:\n\n${table}` })
      assert.equal(r.spec.table, undefined)
      assert.deepEqual(r.shown.slice(0, 2), ['12 min', '20:53 bis 21:05'])
      assert.match(r.caption, line)
    }
  })

  test('a table with a secret in it or hidden by the words before it is no picture', () => {
    const secret = run({ source: `Zugang:\n\n| Benutzer | Kennwort |\n|---|---|\n| max | blaueWiese |` })
    assert.equal(secret.spec.table, undefined)
    assert.ok(!JSON.stringify(secret).includes('blaueWiese'))
    const masked = run({ source: TABLE, text: TABLE.replace('9 €', '••••') })
    assert.equal(masked.spec.table, undefined)
  })

  test('the weekly limit shows up only near its end; a limit whose time is over not at all', () => {
    assert.ok(!run().shown.includes('Wochenlimit'))
    assert.ok(!/Woche/.test(run().text))
    const over = run({ facts: facts({ limits: [limit('hours', 99, NOW - 1)] }) })
    assert.deepEqual(over.shown.slice(2), ['Kontextfenster', '41 %'])
    assert.ok(!/99/.test(over.text))
  })

  test('someone else at work in the same folder: the text says whose files these may be', () => {
    assert.match(run({ facts: all, shared: true }).text, /\n7 Dateien im Ordner geändert \(/)
  })

  test('in a tab the tab names the thread, so the words start with the status', () => {
    const r = run({ view: 'topic', facts: all })
    assert.equal(r.caption, `✅ Fertig\n${ANSWER}\n\n🟠 Claude`)
    assert.match(r.text, /^✅ Fertig · 12 min\n/)
  })

  test('in English', () => {
    const r = run({ lang: 'en', facts: all, minutes: 65 })
    assert.deepEqual(r.shown.slice(0, 3), ['1 h 5 min', '20:00 to 21:05', '7 files'])
    assert.match(r.text, /\n7 files changed \(\+197 −87\)\nStill open: Anleitung ergänzen and 1 more\n20:00 to 21:05 · Context 41% · 5 h 62%\nWeekly limit 84%, resets Wed 09:00\n/)
  })

  test('a long answer keeps to the 1024 characters below a picture and offers the whole one', () => {
    const task = { text: 'Noch eine wirklich lange Aufgabe, die viele Worte braucht '.repeat(4), more: 12 }
    const names = [`${'a'.repeat(90)}.ts`, `${'b'.repeat(90)}.ts`]
    for (const detail of ['summary', 'full']) {
      for (const source of ['Ein Satz mit <Zeichen> & mehr. '.repeat(400), `${'Wort '.repeat(300)}\n\n${TABLE}`, `**${'x'.repeat(5000)}**`]) {
        const r = run({ source, detail, facts: facts({ files: files(2, names), open: task, context: 99, limits: [limit('hours', 99), limit('week', 99), limit('month', 99)] }) })
        assert.ok(r.spec, 'still a picture')
        assert.ok(captionLength(r.caption) <= 1024, `${captionLength(r.caption)}`)
        assert.ok(r.msg.text.length <= 4096)
      }
    }
    const { image } = composeDone({ lang: 'de', thread: THREAD, detail: 'summary', pictures: true, now: NOW, text: 'Satz. '.repeat(500), durationMs: 5 * MIN, facts: facts() })
    assert.equal(decodeCallback(image.caption.reply_markup.inline_keyboard[0][0].callback_data).choice, 'full')
  })
})

describe('reading the numbers of a run', () => {
  function clockAt(t = 0) {
    const timers = []
    return {
      now: () => t,
      setTimeout: (fn, ms) => (timers.push({ at: t + ms, fn }), timers.at(-1)),
      clearTimeout: x => timers.includes(x) && timers.splice(timers.indexOf(x), 1),
      pending: () => timers.length,
      async to(end) {
        for (;;) {
          for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r))
          timers.sort((a, b) => a.at - b.at)
          if (!timers.length || timers[0].at > end) break
          const next = timers.shift()
          t = next.at
          next.fn()
        }
        t = end
      },
    }
  }
  const projection = ready => ({
    runs: [{ id: 'r1', ordinal: 1, checkpointId: ready ? 'cp' : null }],
    checkpoints: ready ? [{ id: 'cp', scopeId: 's', runId: 'r1', ordinalWithinScope: 1, status: 'ready', files: [{ path: 'a.ts', additions: 3, deletions: 1 }] }] : [],
    plans: [{ kind: 'todo_list', runId: 'r1', status: 'active', steps: [{ id: '1', text: 'Bauen', status: 'completed' }, { id: '2', text: 'Passwort: hunter2', status: 'pending' }, { id: '3', text: '**Testen**', status: 'running' }] }],
    thread: { activeProviderThreadId: 'p' }, providerThreads: [{ id: 'p', contextUsage: { usedTokens: 41, maxTokens: 100 } }],
  })
  const limits = async o => (assert.deepEqual(o, { instanceId: 'claudeAgent', model: 'm' }), [{ checkedAt: 0, windows: [limit('hours', 62)] }])
  const start = (clock, deps) => readFacts({ threadId: 't', runId: 'r1', provider: 'claudeAgent', model: 'm' }, { clock, limits, ...deps })

  test('the files are looked for at 0, 1, 2 and 4 seconds; found, nothing waits any longer', async () => {
    for (const [readyAt, waited] of [[0, 0], [1_500, 2_000], [Infinity, 4_000]]) {
      const clock = clockAt()
      const asked = []
      const job = start(clock, { read: async (id, fields) => (asked.push([clock.now(), fields.includes('checkpoints')]), projection(clock.now() >= readyAt)) })
      await clock.to(10_000)
      assert.equal(job.settled, true)
      assert.equal(job.waitedMs, waited)
      assert.deepEqual(asked.filter(a => a[1]).map(a => a[0]), [0, 1_000, 2_000, 4_000].filter(at => at <= waited))
      assert.equal(job.known.files?.count ?? null, waited === 4_000 ? null : 1, 'no list is no number, not a zero')
      assert.deepEqual(job.known.open, { text: 'Testen', more: 1 }, 'a task with a secret counts but is not named')
      assert.equal(job.known.context, 41)
      assert.equal(job.known.limits[0].percent, 62)
      assert.equal(clock.pending(), 0)
    }
  })

  test('a T3 that hangs or fails holds the card for five seconds at most', async () => {
    const clock = clockAt()
    const hangs = start(clock, { read: () => new Promise(() => {}) })
    await clock.to(4_999)
    assert.equal(hangs.settled, false)
    assert.equal(hangs.known.limits.length, 1, 'what came is there')
    await clock.to(5_000)
    assert.equal(hangs.settled, true)
    const fails = start(clock, { read: async () => { throw new Error('offline') }, limits: async () => { throw new Error('offline') } })
    await clock.to(20_000)
    await fails.done
    assert.deepEqual(fails.known, NO_FACTS)
  })

  test('no limit is guessed: no account, two groups of models, or a reading from hours ago', async () => {
    const H = 60 * MIN
    const read = async () => projection(true)
    const known = async (account, run = {}) => {
      const clock = clockAt(5 * H)
      const job = readFacts({ threadId: 't', runId: 'r1', provider: 'claudeAgent', model: 'm', ...run }, { clock, read, limits: async () => account && [account] })
      await clock.to(5 * H + 10_000)
      assert.equal(job.settled, true)
      return job.known.limits.length
    }
    const windows = [limit('hours', 62)]
    assert.equal(await known({ checkedAt: 4 * H, windows }), 1)
    assert.equal(await known({ checkedAt: 4 * H, windows }, { provider: null }), 0, 'the first account of the list may be another one')
    assert.equal(await known({ checkedAt: 4 * H - 1, windows }), 0)
    assert.equal(await known({ checkedAt: null, windows }), 0)
    assert.equal(await known({ checkedAt: 5 * H, windows: [{ ...windows[0], group: 'Gemini' }, { ...windows[0], group: 'Claude and GPT' }] }), 0)
    assert.equal(await known(undefined), 0)
  })

  test('stopped: what is known stays as it is, late answers are not taken', async () => {
    const clock = clockAt()
    let answer
    const job = start(clock, { read: () => new Promise(resolve => (answer = resolve)) })
    await clock.to(500)
    job.stop()
    answer(projection(true))
    await clock.to(10_000)
    assert.equal(job.known.files, null)
    assert.equal(job.waitedMs, 500)
    assert.equal(clock.pending(), 0)
  })
})

describe('on its way out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-telegram-done-'))
  after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let n = 0

  /** Sends the card of a run with a table through the real outbox; → the calls Telegram saw. */
  async function send(t, { renderImage, refuse = false }) {
    const { msg, image } = composeDone({ lang: 'de', thread: THREAD, detail: 'summary', pictures: true, now: NOW, timeZone: 'UTC', text: `Der Vergleich:\n\n${TABLE}`, durationMs: 4 * MIN, facts: facts() })
    const store = openStore(path.join(dir, `s${++n}.sqlite`))
    const calls = []
    const api = {
      async call(method, params) {
        calls.push([method, params])
        if (refuse && method === 'sendPhoto') throw new TelegramError({ kind: 'bad_request', code: 400, method, description: 'Bad Request: IMAGE_PROCESS_FAILED' })
        return { message_id: calls.length, text: params.text, caption: params.caption }
      },
    }
    let sent
    const done = new Promise(resolve => (sent = resolve))
    const outbox = createOutbox({ store, api, renderImage, timing: { minGapMs: 0, stopGraceMs: 50 }, hooks: { onSent: sent } })
    store.enqueue(photoRow(outboxRow({ chatId: 1, kind: 'done', params: msg, record: { kind: 'card' }, priority: 3 }), image))
    outbox.start()
    await done
    await outbox.stop()
    t.after(() => store.close())
    return calls
  }
  const table = /Seebox \| 12 € \| 50 GB/

  test('drawn: the caption without the table; not drawn or refused: the text with it', async t => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const [[method, params], ...more] = await send(t, { renderImage: async () => png })
    assert.deepEqual([method, more.length], ['sendPhoto', 0])
    assert.doesNotMatch(params.caption, /Seebox/)
    for (const o of [{ renderImage: async () => null }, { renderImage: async () => { throw new Error('no wasm') } }, { renderImage: async () => png, refuse: true }]) {
      const calls = await send(t, o)
      assert.equal(calls.at(-1)[0], 'sendMessage')
      assert.match(calls.at(-1)[1].text, table)
      assert.match(calls.at(-1)[1].text, /Kontext 41 % · 5 Std\. 62 %[^]* · 4 min · #K7$/)
      assert.equal(calls.length, o.refuse ? 2 : 1)
    }
  })
})
