// Image cards (C1, C2): the SVG templates, the font metrics, the worker that draws them, and /status and /threads
// as pictures. The drawing tests need the system font (Segoe UI on Windows); without it they are skipped.

import './lib/isolate.mjs'
import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import {
  approxFonts, doneImage, overviewImage, cardSvg, imageText, fitText, modelName, escapeXml, fontMetrics, fontSet,
} from '../features/telegram/lib/cardimage.mjs'
import { createImageRenderer, fontCandidates } from '../features/telegram/lib/imagecards.mjs'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createCommands } from '../features/telegram/lib/commands.mjs'
import { captionLength } from '../features/telegram/lib/render.mjs'

const MIN = 60_000
const NOW = Date.UTC(2026, 11, 16, 13, 32)
const THREAD = { provider: 'claudeAgent', title: 'Login-Refactor', project: 'Webshop', handle: 'K7', model: 'claude-opus-5-5' }

describe('image templates', () => {
  test('done: pill, duration, title, agent and project, files and model', () => {
    const { svg, width, height } = doneImage({ lang: 'de', thread: THREAD, durationMs: 12 * MIN, files: 4 })
    assert.equal(width, 600)
    assert.equal(height, 290)
    for (const s of ['Fertig', 'nach 12 min', 'Login-Refactor', 'Claude · Webshop', '>4<', 'Dateien', 'Opus 5.5', 'Modell']) {
      assert.ok(svg.includes(s), `missing ${s}`)
    }
    assert.ok(svg.includes('#fb6f5f'), 'Claude gets its coral dot')
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
  })

  test('no wordmark on a done card, and no project that says nothing', () => {
    const { svg } = doneImage({ lang: 'de', thread: THREAD, durationMs: 65 * MIN })
    assert.doesNotMatch(svg, />oid<|>V<\/tspan>/, 'the chat is named Void Code already')
    assert.ok(svg.includes('>nach 1 h 5 min<'))
    for (const project of ['No project', 'Void Code']) {
      const done = doneImage({ thread: { ...THREAD, project } }).svg
      assert.ok(done.includes('>Claude<') && !done.includes(project), project)
      const overview = overviewImage({ now: NOW, workingThreads: [{ ...THREAD, project }] }).svg
      assert.ok(overview.includes('Login-Refactor') && !overview.includes('No project') && !overview.includes(`>${project}<`), project)
    }
    assert.ok(overviewImage({ now: NOW, workingThreads: [THREAD] }).svg.includes('>Webshop<'))
  })

  test('done: one file is singular, English works, no stats means a shorter picture', () => {
    assert.ok(doneImage({ lang: 'de', thread: THREAD, files: 1 }).svg.includes('>Datei<'))
    const en = doneImage({ lang: 'en', thread: { ...THREAD, model: null }, durationMs: 75 * MIN })
    assert.ok(en.svg.includes('Done') && en.svg.includes('after 1 h 15 min'))
    const bare = doneImage({ thread: { provider: 'codex', title: 'X' } })
    assert.equal(bare.height, 200)
    assert.ok(!bare.svg.includes('<line'))
  })

  test('text is escaped, emoji are dropped, and a script the font cannot draw gives no picture', () => {
    const { svg } = doneImage({ thread: { ...THREAD, title: '🚀 <b>Fix</b> & "go"' } })
    assert.ok(svg.includes('&lt;b&gt;Fix&lt;/b&gt; &amp; &quot;go&quot;'))
    assert.ok(!svg.includes('🚀'))
    assert.equal(doneImage({ thread: { ...THREAD, title: '修复登录' } }), null)
    assert.equal(doneImage({ thread: { ...THREAD, project: 'Проект' } })?.svg.includes('Проект'), true, 'Cyrillic is in Segoe UI')
    assert.equal(imageText('a\u200bb\u202ec\nd  e', approxFonts), 'abc d e')
    assert.equal(imageText('👨‍💻 Team 🇩🇪', approxFonts), 'Team')
    assert.equal(escapeXml(`<'&">`), '&lt;&#39;&amp;&quot;&gt;')
  })

  test('an empty title shows the handle', () => {
    assert.ok(doneImage({ thread: { ...THREAD, title: '🎉' } }).svg.includes('>#K7<'))
  })

  test('long texts end in "…" within the room', () => {
    const long = 'Überarbeite die Authentifizierung für alle Mandanten und räume die Altlasten auf'
    const cut = fitText(long, 300, 26, 600, approxFonts)
    assert.ok(cut.endsWith('…'))
    assert.ok(approxFonts.measure(cut, 26, 600) <= 300)
    assert.equal(fitText('kurz', 300, 26, 600, approxFonts), 'kurz')
    const { svg } = doneImage({ thread: { ...THREAD, title: long } })
    assert.match(svg, /font-size="38"[^>]*>Überarbeite[^<]*…</, 'a long title is set smaller, then cut')
  })

  test('model names as people say them', () => {
    assert.equal(modelName('claude-opus-5-5'), 'Opus 5.5')
    assert.equal(modelName('claude-sonnet-4-5-20250929'), 'Sonnet 4.5')
    assert.equal(modelName('claude-haiku-5'), 'Haiku 5')
    assert.equal(modelName('gpt-5.1-codex'), 'GPT-5.1 Codex')
    assert.equal(modelName('gpt-5'), 'GPT-5')
    assert.equal(modelName('gemini-3-pro'), 'gemini-3-pro')
    assert.equal(modelName(null), '')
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
    assert.ok(cardSvg({ kind: 'done', thread: THREAD }))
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
    const png = await renderer.render({ kind: 'done', lang: 'de', thread: THREAD, durationMs: 12 * MIN, files: 4 })
    assert.ok(png instanceof Uint8Array)
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.deepEqual(size(png), { w: 1200, h: 580 })
    const ov = await renderer.render({ kind: 'overview', lang: 'de', pcName: 'PC', now: NOW, waiting: [{ thread: THREAD, kind: 'question', since: NOW - MIN }] })
    assert.equal(size(ov).w, 1200)
  })

  test('nothing to draw, or a missing resvg, gives null', async () => {
    assert.equal(await renderer.render({ kind: 'done', thread: { title: '中文' } }), null)
    assert.equal(await renderer.render({ kind: 'nope' }), null)
    const none = createImageRenderer({ resvgDir: 'Z:/does/not/exist' })
    assert.equal(none.available(), false)
    assert.equal(await none.render({ kind: 'done', thread: THREAD }), null)
    const noFont = createImageRenderer({ fonts: [{ family: 'X', files: { 400: 'Z:/none.ttf' } }] })
    assert.equal(await noFont.render({ kind: 'done', thread: THREAD }), null)
  })

  test('a picture that takes too long is given up and the worker starts again for the next', async () => {
    const slow = createImageRenderer({ timeoutMs: 1 })
    assert.equal(await slow.render({ kind: 'done', thread: THREAD }), null)
    await slow.stop()
    const ok = await renderer.render({ kind: 'done', thread: THREAD })
    assert.ok(ok?.length > 1000)
  })

  test('the worker ends when idle and comes back on the next picture', async () => {
    await renderer.render({ kind: 'done', thread: THREAD })
    await new Promise(r => setTimeout(r, 400))
    const again = await renderer.render({ kind: 'done', thread: THREAD })
    assert.ok(again?.length > 1000)
  })

  test('the worker also draws when Node runs code as a module (the worker inherits that flag)', () => {
    const lib = new URL('../features/telegram/lib/imagecards.mjs', import.meta.url).href
    const code = `const { createImageRenderer } = await import(${JSON.stringify(lib)})
const r = createImageRenderer({ log: (...a) => console.error(...a) })
const png = await r.render({ kind: 'done', thread: ${JSON.stringify(THREAD)} })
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
