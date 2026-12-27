// Image cards (C1, C2): the SVG templates, the font metrics, the worker that draws them, and /status and /threads
// as pictures. The drawing tests need the system font (Segoe UI on Windows); without it they are skipped.

import './lib/isolate.mjs'
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import {
  approxFonts, doneImage, overviewImage, cardSvg, imageText, fitText, escapeXml, fontMetrics, fontSet,
} from '../features/telegram/lib/cardimage.mjs'
import { createImageRenderer, fontCandidates } from '../features/telegram/lib/imagecards.mjs'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createCommands } from '../features/telegram/lib/commands.mjs'
import { captionLength } from '../features/telegram/lib/render.mjs'

const MIN = 60_000
const NOW = Date.UTC(2026, 11, 16, 13, 32)
const THREAD = { provider: 'claudeAgent', title: 'Login-Refactor', project: 'Webshop', handle: 'K7', model: 'claude-opus-5-5' }
const RESET = Date.UTC(2026, 11, 18, 9)
const meters = (context, hours, week) => [
  { kind: 'context', percent: context }, { kind: 'hours', hours: 5, percent: hours, resetsAt: NOW + 95 * MIN },
  ...(week ? [{ kind: 'week', percent: week, resetsAt: RESET }] : []),
]
const DONE = {
  kind: 'done', lang: 'de', timeZone: 'UTC', now: NOW, durationMs: 12 * MIN, range: { from: NOW - 12 * MIN, to: NOW },
  files: { count: 7, additions: 197, deletions: 87 }, meters: meters(41, 62),
}
const TABLE = { header: ['Anbieter', 'Preis', 'Speicher', 'Serverort'], rows: [['Nordbox', '9 €', '10 GB', 'Frankfurt'], ['Seebox', '12 €', '50 GB', 'Hamburg']] }
/** The texts of a picture, top to bottom as they were set. */
const texts = svg => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(m => m[1])
const bars = svg => [...svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="1[46]" rx="\d" fill="([^"]+)"/g)].map(m => [Number(m[2]), m[3]])

describe('image templates', () => {
  test('done: how long and how many files, one bar, then the meters; never the title', () => {
    const { svg, width, height } = doneImage(DONE)
    assert.deepEqual([width, height], [600, 240])
    assert.deepEqual(texts(svg), ['12 min', '13:20 bis 13:32', '7 Dateien', '+197', '−87', 'Kontextfenster', '41 %', '5-Stunden-Limit', '62 %'])
    const [green, red] = bars(svg).filter(b => ['#7ddc9f', '#f08a8a'].includes(b[1]))
    assert.ok(Math.abs(green[0] / red[0] - 197 / 87) < 0.05, 'in the proportion of plus to minus')
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
    const all = doneImage({ ...DONE, open: { text: 'Anleitung ergänzen' }, meters: meters(88, 96, 84) }).svg
    for (const size of all.matchAll(/font-size="(\d+)"/g)) assert.ok(Number(size[1]) >= 22, `readable on a phone: ${size[1]}`)
  })

  test('done: from 80 % gold, from 95 % red, in bold with when it starts anew', () => {
    const { svg } = doneImage({ ...DONE, meters: meters(79, 95, 80) })
    assert.deepEqual(texts(svg).slice(5), ['Kontextfenster', '79 %', '5-Stunden-Limit', '95 %', 'neu 15:07', 'Wochenlimit', '80 %', 'neu Fr 09:00'])
    assert.match(svg, /font-weight="400"|fill="#cfccc5">Kontextfenster</)
    assert.match(svg, /font-weight="600" fill="#f3f1ec">Wochenlimit</)
    assert.match(svg, /fill="#f08a8a">95 %</)
    assert.match(svg, /fill="#e0a74e">80 %</)
    assert.match(svg, /fill="#f3f1ec">79 %</)
    assert.ok(!texts(doneImage({ ...DONE, now: NOW + 100 * MIN, meters: meters(41, 96) }).svg).includes('5-Stunden-Limit'), 'started anew while the card waited: the number is no longer true')
  })

  test('done: what is not known has no line, and nothing at all is no picture', () => {
    assert.deepEqual(texts(doneImage({ ...DONE, files: null, meters: [] }).svg), ['12 min', '13:20 bis 13:32'])
    assert.deepEqual(texts(doneImage({ ...DONE, durationMs: undefined, range: null, meters: [] }).svg), ['7 Dateien', '+197', '−87'])
    assert.deepEqual(texts(doneImage({ ...DONE, files: { count: 3, additions: 0, deletions: 0 }, meters: [] }).svg).slice(2), ['3 Dateien'], 'pictures and renames have no lines')
    assert.deepEqual(texts(doneImage({ ...DONE, files: { count: 3, additions: 0, deletions: 12 }, meters: [] }).svg).slice(2), ['3 Dateien', '−12'])
    assert.equal(doneImage({ ...DONE, durationMs: undefined, files: null }), null)
    assert.equal(doneImage({ ...DONE, files: 4 }), null, 'a card an older version left in the queue goes out as its text')
    assert.equal(doneImage(null), null)
  })

  test('done: an open task is one line; long and large values stay inside', () => {
    assert.ok(texts(doneImage({ ...DONE, open: { text: 'Anleitung <b> & ergänzen' } }).svg).includes('Offen: Anleitung &lt;b&gt; &amp; ergänzen'))
    const { svg } = doneImage({ ...DONE, durationMs: 108 * MIN, files: { count: 1148, additions: 12904, deletions: 3377 }, open: { text: 'Eine Aufgabe, die niemals in diese eine Zeile eines Telefons passt' }, meters: meters(100, 100, 100) })
    assert.ok(texts(svg).includes('1 Std. 48 min') && texts(svg).includes('1.148 Dateien') && texts(svg).includes('+12.904'))
    assert.ok(texts(svg).some(s => /^Offen: Eine Aufgabe.*…$/.test(s)))
    for (const [, x, w] of svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)) assert.ok(Number(x) + Number(w) <= 568.5, 'nothing over the edge')
    assert.equal(doneImage({ ...DONE, open: { text: '修复登录' } }), null, 'a script the font cannot draw')
    const en = texts(doneImage({ ...DONE, lang: 'en', files: { count: 1, additions: 1204, deletions: 0 }, open: { text: 'Docs' }, meters: meters(1, 2, 99) }).svg)
    assert.deepEqual(en, ['12 min', '13:20 to 13:32', '1 file', '+1,204', 'Open: Docs', 'Context window', '1%', '5-hour limit', '2%', 'Weekly limit', '99%', 'resets Fri 09:00'])
  })

  test('done: a table comes with one small line, a limit near its end with its bar', () => {
    const { svg } = doneImage({ ...DONE, table: TABLE, durationMs: 4 * MIN, meters: meters(18, 62, 84) })
    assert.deepEqual(texts(svg), [...TABLE.header, ...TABLE.rows.flat(), '4 min · Kontext 18 % · 5 Std. 62 %', 'Wochenlimit', '84 %', 'neu Fr 09:00'])
    assert.ok(!svg.includes('Dateien'))
    assert.deepEqual(texts(doneImage({ lang: 'de', now: NOW, table: TABLE }).svg), [...TABLE.header, ...TABLE.rows.flat()])
  })

  test('done: a table that would lose something is not drawn', () => {
    const cell = text => doneImage({ ...DONE, table: { header: ['A', 'B'], rows: [['x', text]] } })
    assert.ok(cell('Größe 12 €'))
    assert.equal(cell('Eine Zelle, die viel zu lang ist, um in eine Zeile dieses kleinen Bilds zu passen'), null, 'never cut')
    assert.equal(cell('✅'), null, 'the font has no emoji')
    assert.equal(cell('fertig ✅'), null)
    assert.equal(cell('价格'), null)
  })

  test('no wordmark on a done card, and no project that says nothing on the overview', () => {
    assert.doesNotMatch(doneImage(DONE).svg, />oid<|>V<\/tspan>/, 'the chat is named Void Code already')
    for (const project of ['No project', 'Void Code']) {
      const overview = overviewImage({ now: NOW, workingThreads: [{ ...THREAD, project }] }).svg
      assert.ok(overview.includes('Login-Refactor') && !overview.includes('No project') && !overview.includes(`>${project}<`), project)
    }
    assert.ok(overviewImage({ now: NOW, workingThreads: [THREAD] }).svg.includes('>Webshop<'))
  })

  test('text is escaped, emoji are dropped, and a script the font cannot draw gives no picture', () => {
    const board = title => overviewImage({ now: NOW, workingThreads: [{ ...THREAD, title }] })
    const { svg } = board('🚀 <b>Fix</b> & "go"')
    assert.ok(svg.includes('&lt;b&gt;Fix&lt;/b&gt; &amp; &quot;go&quot;'))
    assert.ok(!svg.includes('🚀'))
    assert.equal(board('修复登录'), null)
    assert.ok(board('Проект').svg.includes('Проект'), 'Cyrillic is in Segoe UI')
    assert.ok(board('🎉').svg.includes('>#K7<'), 'an empty title shows the handle')
    assert.equal(imageText('a\u200bb\u202ec\nd  e', approxFonts), 'abc d e')
    assert.equal(imageText('👨‍💻 Team 🇩🇪', approxFonts), 'Team')
    assert.equal(escapeXml(`<'&">`), '&lt;&#39;&amp;&quot;&gt;')
  })

  test('long texts end in "…" within the room', () => {
    const long = 'Überarbeite die Authentifizierung für alle Mandanten und räume die Altlasten auf'
    const cut = fitText(long, 300, 26, 600, approxFonts)
    assert.ok(cut.endsWith('…'))
    assert.ok(approxFonts.measure(cut, 26, 600) <= 300)
    assert.equal(fitText('kurz', 300, 26, 600, approxFonts), 'kurz')
  })

  test('overview: waiting and working threads, the rest counted, footer with the day and quiet hours', () => {
    const waiting = Array.from({ length: 7 }, (_, i) => ({ thread: { provider: 'codex', title: `Frage ${i}` }, kind: i ? 'approval' : 'question', since: NOW - (i + 3) * MIN }))
    const { svg, height } = overviewImage({
      lang: 'de', pcName: 'Desktop-PC', now: NOW, timeZone: 'UTC', presence: 'away', waiting,
      workingThreads: [{ provider: 'gemini', title: 'Suche reparieren', project: 'Webshop', steps: { done: 3, total: 5 } }, { provider: 'opencode', title: 'Docs', project: 'Handbuch' }],
      doneToday: 4, quietUntil: NOW + 8 * 60 * MIN,
    })
    for (const s of ['Desktop-PC', '13:32 · PC weg', 'Wartet auf dich', 'Frage 0', 'Frage · 3 min', 'Freigabe · 4 min', '+ 2 weitere', 'Arbeitet', 'Suche reparieren', 'Handbuch', 'Heute fertig: 4 Threads', 'Ruhezeit bis 21:32']) {
      assert.ok(svg.includes(s), `missing ${s}`)
    }
    assert.ok(!svg.includes('Frage 5'), 'five rows, then the count')
    assert.equal((svg.match(/fill-opacity=".12"/g) ?? []).length, 2, 'progress: three of five done')
    assert.ok(height > 500)
  })

  test('overview: nothing waiting and nothing running is one line', () => {
    const { svg, height } = overviewImage({ lang: 'en', pcName: 'Laptop', now: NOW, timeZone: 'UTC', presence: 'here' })
    assert.ok(svg.includes('Nothing is waiting for you'))
    assert.ok(svg.includes('PC here'))
    assert.ok(height < 200)
    assert.equal(overviewImage({ now: NOW, waiting: [{ thread: { title: '中文' } }] }), null)
  })

  test('cardSvg picks the template; unknown kinds give null', () => {
    assert.ok(cardSvg(DONE))
    assert.ok(cardSvg({ kind: 'overview', now: NOW }))
    assert.equal(cardSvg({ kind: 'what' }), null)
    assert.equal(cardSvg(null), null)
  })
})

const fonts = fontCandidates().find(c => existsSync(c.files[400]))

describe('font metrics', { skip: !fonts && 'no system font' }, () => {
  test('widths and coverage come from the font file', () => {
    const m = fontMetrics(readFileSync(fonts.files[400]))
    assert.ok(m)
    assert.ok(m.width(0x69) < m.width(0x57), 'i is narrower than W')
    assert.ok(m.width(0xfc) > 0, 'ü is in the font')
    assert.equal(m.width(0x4fee), null, 'CJK is not')
    const set = fontSet(fonts.family, { 400: m })
    assert.ok(set.has(0x41) && !set.has(0x4fee))
    const real = set.measure('Login-Refactor', 46, 600)
    assert.ok(Math.abs(real - approxFonts.measure('Login-Refactor', 46, 600)) < real * 0.25, 'the estimate is close')
  })

  test('a file that is not a font gives null', () => {
    assert.equal(fontMetrics(Buffer.from('not a font at all, just text')), null)
    assert.equal(fontMetrics(new Uint8Array(4)), null)
  })
})

describe('drawing in the worker', { skip: !fonts && 'no system font' }, () => {
  const renderer = createImageRenderer({ idleMs: 200 })
  after(() => renderer.stop())
  const size = png => ({ w: png.readUInt32BE?.(16) ?? Buffer.from(png).readUInt32BE(16), h: Buffer.from(png).readUInt32BE(20) })

  test('a done card and the overview become PNGs at twice the size', async () => {
    assert.equal(renderer.available(), true)
    const png = await renderer.render(DONE)
    assert.ok(png instanceof Uint8Array)
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.deepEqual(size(png), { w: 1200, h: 480 })
    const ov = await renderer.render({ kind: 'overview', lang: 'de', pcName: 'PC', now: NOW, waiting: [{ thread: THREAD, kind: 'question', since: NOW - MIN }] })
    assert.equal(size(ov).w, 1200)
  })

  test('nothing to draw, or a missing resvg, gives null', async () => {
    assert.equal(await renderer.render({ ...DONE, open: { text: '中文' } }), null)
    assert.equal(await renderer.render({ kind: 'nope' }), null)
    const none = createImageRenderer({ resvgDir: 'Z:/does/not/exist' })
    assert.equal(none.available(), false)
    assert.equal(await none.render(DONE), null)
    const noFont = createImageRenderer({ fonts: [{ family: 'X', files: { 400: 'Z:/none.ttf' } }] })
    assert.equal(await noFont.render(DONE), null)
  })

  test('a picture that takes too long is given up and the worker starts again for the next', async () => {
    const slow = createImageRenderer({ timeoutMs: 1 })
    assert.equal(await slow.render(DONE), null)
    await slow.stop()
    const ok = await renderer.render(DONE)
    assert.ok(ok?.length > 1000)
  })

  test('the worker ends when idle and comes back on the next picture', async () => {
    await renderer.render(DONE)
    await new Promise(r => setTimeout(r, 400))
    const again = await renderer.render(DONE)
    assert.ok(again?.length > 1000)
  })

  test('the worker also draws when Node runs code as a module (the worker inherits that flag)', () => {
    const lib = new URL('../features/telegram/lib/imagecards.mjs', import.meta.url).href
    const code = `const { createImageRenderer } = await import(${JSON.stringify(lib)})
const r = createImageRenderer({ log: (...a) => console.error(...a) })
const png = await r.render(${JSON.stringify(DONE)})
console.log(png ? png.length : 'null')
await r.stop()`
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 30_000 })
    assert.equal(run.stderr, '')
    assert.ok(Number(run.stdout.trim()) > 1000, run.stdout)
  })
})

describe('/status and /threads as a picture (C2)', () => {
  const OWNER = 4242
  function setup(imageCards, { steps } = {}) {
    let t = NOW
    const clock = { now: () => t, setTimeout, clearTimeout }
    const store = openStore(':memory:', { clock })
    store.setOwner({ user_id: OWNER, chat_id: OWNER, name: 'V', paired_via: 'qr' })
    const items = []
    const outbox = { enqueue: item => (items.push(item), { id: items.length }) }
    const live = {}
    const commands = createCommands({
      store, responder: {}, outbox, clock, live: id => live[id] ?? null, timeZone: 'UTC',
      status: () => ({ pcName: 'Werkbank', presence: 'away', mode: 'away', quiet: { from: '22:00', to: '07:00' }, doneToday: 2 }),
      imageCards: () => imageCards, progress: id => (id === 't-1' ? steps ?? null : null),
    })
    const link = store.ensureThreadLink('t-1', { provider: 'claudeAgent', project_name: 'Webshop', title_cache: 'Login-Refactor' })
    live['t-1'] = { status: 'running', last_activity_at: t }
    return { store, items, commands, link }
  }
  const ctx = () => ({ chatId: OWNER, messageId: 77, fromId: OWNER, updateId: 1 })
  const run = async (h, name) => h.commands.handle({ kind: 'command', command: { name } }, ctx())

  test('with image cards on: sendPhoto with the overview picture, its buttons, and the text card as fallback', async () => {
    const h = setup(true)
    await run(h, 'threads')
    const [it] = h.items
    assert.equal(it.method, 'sendPhoto')
    assert.equal(it.kind, 'overview')
    assert.equal(it.image.kind, 'overview')
    assert.equal(it.image.workingThreads[0].title, 'Login-Refactor')
    assert.equal(it.params.caption, '<b>1 arbeitet</b>')
    assert.deepEqual(it.params.reply_parameters, { message_id: 77, allow_sending_without_reply: true })
    assert.equal(it.params.disable_notification, true)
    assert.deepEqual(it.params.reply_markup.inline_keyboard.map(row => row.map(b => b.text)), [['🟠 Login-Refactor · Webshop']])
    assert.equal(it.fallback.method, 'sendMessage')
    assert.equal(it.fallback.params.text, '<b>1 arbeitet</b>\nHeute fertig: 2', 'the text also says what only the picture shows')
    assert.deepEqual(it.fallback.params.reply_markup, it.params.reply_markup)
    assert.equal(it.fallback.record.kind, 'overview')

    await run(h, 'status')
    const st = h.items[1]
    assert.equal(st.method, 'sendPhoto')
    assert.ok(captionLength(st.params.caption) <= 1024)
    assert.equal(st.params.caption, '<b>Nicht erreichbar</b>\nMeldet sich, wenn du weg bist\nRuhezeit 22:00–07:00', 'the caption leaves out what the picture shows')
    assert.equal(st.fallback.params.text, '<b>Nicht erreichbar</b> · du bist weg\n1 arbeitet\nMeldet sich, wenn du weg bist\nRuhezeit 22:00–07:00', 'the fallback is the full status card')
    assert.equal(st.fallback.params.reply_markup, undefined, 'the text status card keeps having no buttons')
    assert.ok(st.params.reply_markup.inline_keyboard.length, 'the picture offers the threads it lists')
  })

  test('the progress of a thread reaches the picture where it is known, and is drawn as a bar', async () => {
    const h = setup(true, { steps: { done: 3, total: 5 } })
    await run(h, 'threads')
    assert.deepEqual(h.items[0].image.workingThreads[0].steps, { done: 3, total: 5 })
    assert.equal((cardSvg(h.items[0].image).svg.match(/<rect [^>]*width="18"/g) ?? []).length, 5)
    const plain = setup(true)
    await run(plain, 'threads')
    assert.equal(plain.items[0].image.workingThreads[0].steps, undefined)
  })

  test('with image cards off: the text cards', async () => {
    const h = setup(false)
    await run(h, 'threads')
    await run(h, 'status')
    assert.deepEqual(h.items.map(i => i.method), ['sendMessage', 'sendMessage'])
    assert.ok(h.items.every(i => !i.image && !i.fallback))
  })
})
