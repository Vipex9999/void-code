// Image cards (C1, C2): the SVG templates, the font metrics, the worker that draws them, and /status and /threads
// as pictures. The drawing tests need the system font (Segoe UI on Windows); without it they are skipped.

import './lib/isolate.mjs'
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import {
  approxFonts, doneImage, boardImage, statusImage, cardSvg, imageText, fitText, escapeXml, fontMetrics, fontSet,
} from '../features/telegram/lib/cardimage.mjs'
import { createImageRenderer, fontCandidates } from '../features/telegram/lib/imagecards.mjs'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createCommands } from '../features/telegram/lib/commands.mjs'
import { decodeCallback } from '../features/telegram/lib/render.mjs'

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

  test('text is escaped, emoji are dropped, and a script the font cannot draw gives no picture', () => {
    const board = title => boardImage({ now: NOW, working: [{ thread: { ...THREAD, title } }] })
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

  const BOARD = {
    kind: 'board', lang: 'de', now: NOW,
    waiting: [{ thread: { provider: 'codex', title: 'Datenbank-Umzug', handle: 'Q4' }, kind: 'approval', since: NOW - 12 * MIN }, { thread: THREAD, kind: 'question', since: NOW - 3 * MIN }],
    working: [
      { thread: { provider: 'claudeAgent', title: 'Rechnungen als PDF', handle: 'M3', project: 'Webshop' }, startedAt: NOW - 24 * MIN, steps: { done: 5, total: 8, current: 'Vorlage für den Druck anpassen' } },
      { thread: { provider: 'gemini', title: 'Suche reparieren', handle: 'S2' }, startedAt: NOW - 6 * MIN, steps: { done: 1, total: 4, current: null } },
      { thread: { provider: 'opencode', title: 'Ferienplan', handle: 'F5' }, startedAt: NOW - 20_000, steps: null },
    ],
  }
  /** The task boxes of a board, by row: how many are filled, of how many. */
  const boxes = svg => {
    const rows = new Map()
    for (const [, y, fill] of svg.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="10" rx="\d" fill="([^"]+)"/g)) rows.set(y, [...(rows.get(y) ?? []), fill !== '#fff'])
    return [...rows.values()].map(r => [r.filter(Boolean).length, r.length])
  }

  test('board: who waits and since when, who works, for how long, how far and at what', () => {
    const { svg, width } = boardImage(BOARD)
    assert.equal(width, 600)
    assert.deepEqual(texts(svg), [
      'Wartet auf dich', 'Datenbank-Umzug', 'Freigabe · 12 min', 'Login-Refactor', 'Frage · 3 min',
      'Arbeitet', 'Rechnungen als PDF', '24 min', 'Vorlage für den Druck anpassen', 'Suche reparieren', '6 min', 'Ferienplan', 'unter 1 min',
    ], 'no project, no PC name, no clock and no numbers of the day: the text says those')
    assert.deepEqual(boxes(svg), [[5, 8], [1, 4]])
    for (const size of svg.matchAll(/font-size="(\d+)"/g)) assert.ok(Number(size[1]) >= 22, `readable on a phone: ${size[1]}`)
    assert.deepEqual(texts(boardImage({ ...BOARD, lang: 'en' }).svg).filter(s => /[a-z] ·|for you|Working/.test(s)), ['Waiting for you', 'Approval · 12 min', 'Question · 3 min', 'Working'])
  })

  test('board: one kind only, more than fit, long lists and long waits', () => {
    assert.ok(!texts(boardImage({ ...BOARD, waiting: [] }).svg).includes('Wartet auf dich'))
    assert.ok(!texts(boardImage({ ...BOARD, working: [] }).svg).includes('Arbeitet'))
    assert.equal(boardImage({ lang: 'de', now: NOW }), null, 'nothing to list is a text')
    assert.deepEqual(texts(boardImage({ ...BOARD, moreWaiting: 1, moreWorking: 7 }).svg).filter(s => s.startsWith('+')), ['+ 1 weitere', '+ 7 weitere'])
    const one = (working, waiting = []) => boardImage({ ...BOARD, waiting, working: [working] }).svg
    const long = 'Eine Aufgabe, die niemals in diese eine Zeile eines Telefons passt'
    const svg = one({ thread: { ...THREAD, title: long }, startedAt: NOW - 108 * MIN, steps: { done: 9, total: 21, current: long } })
    assert.deepEqual(boxes(svg), [[1, 2]], 'more than twelve tasks: one bar')
    assert.ok(texts(svg).includes('1 Std. 48 min') && texts(svg).filter(s => /^Eine Aufgabe.*…$/.test(s)).length === 2)
    const since = ms => texts(one({ thread: THREAD }, [{ thread: THREAD, kind: 'plan', since: NOW - ms }])).find(s => s.startsWith('Plan'))
    assert.deepEqual([since(23 * 60 * MIN), since(24 * 60 * MIN), since(71 * 60 * MIN)], ['Plan · 23 Std.', 'Plan · 1 Tag', 'Plan · 2 Tage'])
  })

  test('board: what cannot be drawn or told apart', () => {
    const named = (title, current) => boardImage({ ...BOARD, waiting: [], working: [{ thread: { ...THREAD, title }, steps: { done: 0, total: 2, current } }] })
    assert.equal(named('中文'), null, 'the buttons of the text name it')
    assert.deepEqual(texts(named('Fix', '中文').svg), ['Arbeitet', 'Fix'], 'a task is an extra, only it goes')
    const same = boardImage({ ...BOARD, working: [{ thread: { ...THREAD, title: 'login-refactor', handle: 'B8' } }] })
    assert.ok(texts(same.svg).includes('#K7') && texts(same.svg).includes('#B8') && !texts(same.svg).includes('#Q4'))
  })

  const HOUR = 60 * MIN
  const limit = (kind, percent, resetsIn, elapsed, more = {}) => ({ kind, hours: kind === 'hours' ? 5 : null, label: null, group: null, percent, resetsAt: resetsIn === null ? null : NOW + resetsIn, elapsed, ...more })
  const account = (driver, provider, windows, more = {}) => ({ driver, provider, account: null, checkedAt: NOW - 4 * MIN, windows, ...more })
  const STATUS = {
    kind: 'status', lang: 'de', timeZone: 'UTC', now: NOW,
    limits: [account('claudeAgent', 'Claude', [limit('hours', 38, 95 * MIN, 0.68), limit('week', 84, 43.5 * HOUR, 0.65)]), account('codex', 'Codex', [limit('hours', 12, 3 * HOUR, 0.4)], { checkedAt: NOW - 18 * MIN })],
  }
  const LINE = /<rect x="([\d.]+)" y="[\d.]+" width="3" height="28"/g

  test('status: every limit with its bar, when it starts anew, and how much of its time is over', () => {
    const { svg } = statusImage(STATUS)
    assert.deepEqual(texts(svg), ['Claude', 'Stand 13:28', '5 Stunden', '38 %', 'neu 15:07', 'Woche', '84 %', 'neu Fr 09:02', 'Codex', 'Stand 13:14', '5 Stunden', '12 %', 'neu 16:32', 'So viel Zeit ist schon um'])
    for (const size of svg.matchAll(/font-size="(\d+)"/g)) assert.ok(Number(size[1]) >= 22)
    const track = Number(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="16" rx="8" fill="#fff"/.exec(svg)[1])
    const width = Number(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)" height="16" rx="8" fill="#fff"/.exec(svg)[2])
    const at = [...svg.matchAll(LINE)].map(m => (Number(m[1]) + 1.5 - track) / width)
    assert.deepEqual(at.map(x => Math.round(x * 100)), [68, 65, 40])
    assert.deepEqual([...svg.matchAll(/fill="(#[a-f0-9]+)">\d+ %/g)].map(m => m[1]), ['#f3f1ec', '#e0a74e', '#f3f1ec'])
    const en = texts(statusImage({ ...STATUS, lang: 'en' }).svg)
    assert.deepEqual(en.slice(0, 8), ['Claude', 'as of 13:28', '5 hours', '38%', 'resets 15:07', 'Week', '84%', 'resets Fri 09:02'])
  })

  test('status: groups and accounts apart; the worst value stays inside', () => {
    const windows = [limit('hours', 100, HOUR, 1, { group: 'Gemini' }), limit('hours', 0, HOUR, 0, { group: 'Claude and GPT' }), limit('month', 95, 20 * 24 * HOUR, 0.3, { group: 'Gemini' })]
    const { svg } = statusImage({ ...STATUS, limits: [account('antigravity', 'Antigravity', windows, { account: 'Arbeit' }), account('x', 'Mein Agent', [limit('other', 50, null, null, { label: 'Ein Limit mit einem sehr langen Namen' })])] })
    assert.deepEqual(texts(svg).filter(s => /Antigravity|Agent|Ein Limit|Monat/.test(s)).map(s => s.slice(0, 32)), ['Antigravity · Arbeit · Gemini', 'Monat', 'Antigravity · Arbeit · Claud…', 'Mein Agent', texts(svg).find(s => s.startsWith('Ein Limit')).slice(0, 32)])
    assert.match(svg, /fill="#f08a8a">95 %</)
    for (const [, x, w] of svg.matchAll(/<rect x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/g)) assert.ok(Number(x) + Number(w) <= 600, 'nothing over the edge')
  })

  test('status: an old reading has no line for the time but keeps its colour until the limit starts anew, a limit that started anew is gone, and without any there is no picture', () => {
    const old = { ...STATUS, limits: STATUS.limits.map(a => ({ ...a, checkedAt: NOW - 61 * MIN })) }
    const { svg } = statusImage(old)
    assert.ok(texts(svg).includes('Stand 12:31') && !texts(svg).includes('So viel Zeit ist schon um'))
    assert.equal([...svg.matchAll(LINE)].length, 0)
    assert.equal(svg.match(/fill="(#\w+)">84 %</)[1], statusImage(STATUS).svg.match(/fill="(#\w+)">84 %</)[1], 'it can only be fuller by now')
    const endless = statusImage({ ...STATUS, limits: [account('codex', 'Codex', [limit('hours', 97, null, null)], { checkedAt: NOW - 61 * MIN })] })
    assert.match(endless.svg, /fill="#f3f1ec">97 %</, 'without an end nobody knows whether it still holds')
    assert.ok(!texts(statusImage({ ...STATUS, now: NOW + 96 * MIN }).svg).includes('38 %'))
    assert.ok(statusImage({ ...STATUS, timeZone: null }), 'the time zone of this PC, also after a trip through the queue')
    for (const limits of [undefined, [], [account('codex', 'Codex', [limit('hours', 12, -1, 1)])], [account('codex', '价格', [limit('hours', 12, HOUR, 0)])]]) assert.equal(statusImage({ ...STATUS, limits }), null)
    assert.equal(statusImage({ ...STATUS, limits: Array.from({ length: 9 }, () => STATUS.limits[0]) }), null, 'too many for a phone: the text lists them')
  })

  test('cardSvg picks the template; unknown kinds give null', () => {
    assert.ok(cardSvg(DONE))
    assert.ok(cardSvg(BOARD) && cardSvg(STATUS))
    assert.equal(cardSvg({ kind: 'overview', now: NOW, waiting: [{ thread: THREAD }] }), null, 'left in the queue by an older version: its text goes out')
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

  test('a done card and the board become PNGs at twice the size', async () => {
    assert.equal(renderer.available(), true)
    const png = await renderer.render(DONE)
    assert.ok(png instanceof Uint8Array)
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.deepEqual(size(png), { w: 1200, h: 480 })
    const ov = await renderer.render({ kind: 'board', lang: 'de', now: NOW, waiting: [{ thread: THREAD, kind: 'question', since: NOW - MIN }] })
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
  const LIMITS = [{ instanceId: 'claude_1', driver: 'claudeAgent', provider: 'Claude', account: null, checkedAt: NOW, windows: [{ kind: 'week', hours: null, label: null, group: null, percent: 84, resetsAt: RESET, minutes: 10_080, elapsed: 0.5 }] }]
  const list = (runId, ...steps) => ({ runs: [{ id: runId, ordinal: 1 }], plans: [{ kind: 'todo_list', runId, steps: steps.map(([text, status], i) => ({ id: `${i}`, text, status })) }] })

  function setup({ pictures = true, t3 = {}, detail = 'summary', timing, waiting = 0, working = 1 } = {}) {
    const clock = { now: () => NOW, setTimeout, clearTimeout }
    const store = openStore(':memory:', { clock })
    store.setOwner({ user_id: OWNER, chat_id: OWNER, name: 'V', paired_via: 'qr' })
    const items = []
    const live = {}
    const link = (id, more) => {
      live[id] = { status: 'running', last_activity_at: NOW - Object.keys(live).length }
      return store.ensureThreadLink(id, { provider: 'claudeAgent', project_name: 'Webshop', title_cache: `Thread ${id}`, ...more })
    }
    for (let i = 0; i < waiting; i++) {
      link(`w${i}`)
      const { request } = store.openRequest({ thread_id: `w${i}`, source: 'runtime', t3_request_id: `rq-${i}`, kind: 'user_input', steps_json: [{ id: 'a', question: 'Ok?' }], text_answerable: true })
      store.transitionRequest(request.id, 'created', 'open', { card_message_id: 500 + i })
    }
    for (let i = 0; i < working; i++) link(`r${i}`)
    const commands = createCommands({
      store, responder: {}, outbox: { enqueue: item => (items.push(item), { id: items.length }) }, clock, timing, timeZone: 'UTC',
      live: id => live[id] ?? null, runOf: id => ({ runId: `run-${id}`, runStartedAt: NOW - 5 * MIN }), detail: id => (typeof detail === 'function' ? detail(id) : detail),
      status: () => ({ presence: 'away', mode: 'away', quiet: { from: '22:00', to: '07:00' }, doneToday: 2 }),
      t3: { state: 'ready', getThreadProjection: async () => ({}), getUsageLimits: async () => LIMITS, ...t3 }, imageCards: () => pictures,
    })
    return { store, items, run: async name => (await commands.handle({ kind: 'command', command: { name } }, { chatId: OWNER, messageId: 77, updateId: 1 }), items.at(-1)) }
  }
  const labels = p => (p.reply_markup?.inline_keyboard ?? []).flat().map(b => b.text)

  test('/threads: the picture with its buttons; what it shows is not in the text, but all of it in the text without it', async () => {
    const h = setup({ waiting: 1, t3: { getThreadProjection: async id => list(`run-${id}`, ['Alt', 'completed'], ['**Tests** anpassen', 'running'], ['Doku', 'pending']) } })
    const it = await h.run('threads')
    assert.deepEqual([it.method, it.kind, it.image.kind, it.record.kind], ['sendPhoto', 'overview', 'board', 'overview'])
    assert.deepEqual(it.image.working, [{ thread: { provider: 'claudeAgent', agent: null, title: 'Thread r0', handle: it.image.working[0].thread.handle }, startedAt: NOW - 5 * MIN, steps: { done: 1, total: 3, current: 'Tests anpassen' } }])
    assert.equal(it.params.caption, '<b>1 wartet auf dich</b>\nHeute fertig: 2')
    assert.deepEqual(labels(it.params), ['🟠 Thread w0', '🟠 Thread r0'])
    assert.deepEqual(it.params.reply_parameters, { message_id: 77, allow_sending_without_reply: true })
    assert.equal(it.params.disable_notification, true)
    assert.equal(it.fallback.method, 'sendMessage')
    assert.equal(it.fallback.params.text, '<b>1 wartet auf dich</b> · 1 arbeitet\nHeute fertig: 2')
    assert.deepEqual(labels(it.fallback.params), ['🟠 Thread w0 · Frage', '🟠 Thread r0 · 1 von 3 fertig'])
    assert.equal(it.fallback.record.kind, 'overview')
    assert.ok(cardSvg(it.image).svg.includes('Tests anpassen'))
  })

  test('/threads: picture and buttons name the same threads in the same order, five of each', async () => {
    const asked = []
    const h = setup({ waiting: 7, working: 6, t3: { getThreadProjection: async id => (asked.push(id), {}) } })
    const it = await h.run('threads')
    const pictured = [...it.image.waiting, ...it.image.working].map(x => x.thread.handle)
    const tapped = it.params.reply_markup.inline_keyboard.flat().map(b => decodeCallback(b.callback_data).choice.slice(1))
    assert.equal(pictured.length, 10)
    assert.deepEqual(tapped, pictured)
    assert.deepEqual([it.image.moreWaiting, it.image.moreWorking], [2, 1])
    assert.equal(asked.length, 5, 'only what is listed is asked for')
    assert.match(it.fallback.params.text, /\+ 3 weitere$/)
    assert.doesNotMatch(it.params.caption, /weitere/)
  })

  test('/threads: a task that may not leave the PC is not named, only how far the list is', async () => {
    const secret = async id => list(`run-${id}`, ['Passwort: hunter2 setzen', 'running'], ['Doku', 'pending'])
    const plain = async id => list(`run-${id}`, ['Kundendaten prüfen', 'running'], ['Doku', 'pending'])
    for (const [getThreadProjection, detail] of [[secret, 'summary'], [plain, 'hint'], [plain, () => { throw new Error('x') }], [plain, () => undefined]]) {
      const it = await setup({ t3: { getThreadProjection }, detail }).run('threads')
      assert.deepEqual(it.image.working[0].steps, { done: 0, total: 2, current: null })
      assert.doesNotMatch(JSON.stringify(it), /hunter2|Kundendaten/)
    }
  })

  test('/threads: a list that does not come in time, or not at all, is left out', async () => {
    const slow = setup({ working: 2, timing: { tasksMaxMs: 60 }, t3: { getThreadProjection: id => (id === 'r0' ? new Promise(() => {}) : Promise.resolve(list(`run-${id}`, ['A', 'running']))) } })
    const from = Date.now()
    const it = await slow.run('threads')
    assert.ok(Date.now() - from < 1_000)
    assert.deepEqual(it.image.working.map(w => w.steps?.total ?? null), [null, 1])
    const failing = await setup({ t3: { getThreadProjection: async () => { throw new Error('offline') } } }).run('threads')
    assert.equal(failing.image.working[0].steps, null)
    let asked = 0
    await setup({ t3: { state: 'connecting', getThreadProjection: async () => (asked++, {}) } }).run('threads')
    assert.equal(asked, 0, 'without T3 nothing is waited for')
  })

  test('/threads with nothing to list is a text', async () => {
    const it = await setup({ working: 0 }).run('threads')
    assert.deepEqual([it.method, it.image, it.params.text], ['sendMessage', undefined, 'Gerade läuft nichts.\nHeute fertig: 2'])
  })

  test('/status: the limits stand in the picture and not below it, without it in the text; no buttons', async () => {
    const it = await setup({ waiting: 1 }).run('status')
    assert.deepEqual([it.method, it.kind, it.image.kind], ['sendPhoto', 'info', 'status'])
    assert.equal(it.params.caption, '<b>Verbunden</b> · du bist weg\n1 wartet · 1 arbeitet · 2 heute fertig\nRuhezeit 22:00–07:00')
    assert.equal(it.fallback.params.text, `${it.params.caption}\nClaude: Woche 84 % (neu Fr 09:00)`)
    assert.equal(it.params.reply_markup ?? it.fallback.params.reply_markup, undefined)
    assert.ok(!JSON.stringify(it).includes('claude_1'), 'the id of the account stays here')
    assert.ok(cardSvg({ ...it.image, now: NOW }))
  })

  test('/status without limits is a text: none known, T3 away, or an answer that does not come', async () => {
    const text = '<b>Verbunden</b> · du bist weg\n1 arbeitet · 2 heute fertig\nRuhezeit 22:00–07:00'
    for (const getUsageLimits of [async () => [], async () => { throw new Error('x') }, () => new Promise(() => {})]) {
      const it = await setup({ timing: { limitsMaxMs: 40 }, t3: { getUsageLimits } }).run('status')
      assert.deepEqual([it.method, it.image, it.params.text], ['sendMessage', undefined, text])
    }
    const away = await setup({ t3: { state: 'offline', getUsageLimits: () => assert.fail('not asked') } }).run('status')
    assert.match(away.params.text, /^<b>Nicht erreichbar/)
  })

  test('with pictures off: the texts, with all of it', async () => {
    const h = setup({ pictures: false, t3: { getThreadProjection: async id => list(`run-${id}`, ['A', 'completed'], ['B', 'pending']) } })
    const threads = await h.run('threads')
    const status = await h.run('status')
    assert.deepEqual([threads, status].map(i => [i.method, i.image, i.fallback]), [['sendMessage', undefined, undefined], ['sendMessage', undefined, undefined]])
    assert.deepEqual(labels(threads.params), ['🟠 Thread r0 · 1 von 2 fertig'])
    assert.match(status.params.text, /Claude: Woche 84 %/)
  })
})
