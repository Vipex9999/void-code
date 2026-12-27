// Telegram bot texts (lib/texts.mjs) and message rendering (lib/render.mjs): escaping, splitting, callback data and
// every card the bot sends. Pure functions, no network.
//   node --test void/tests/telegram-render.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as texts from '../features/telegram/lib/texts.mjs'
import * as r from '../features/telegram/lib/render.mjs'
import { findFooterHandle } from '../features/telegram/lib/router.mjs'
import { LINE_EM, fitEm, fitLine, textEm } from '../features/telegram/lib/width.mjs'
import { RESPONDER_TEXTS } from '../features/telegram/lib/responder.mjs'
import { COMMAND_TEXTS, pairingReply } from '../features/telegram/lib/commands.mjs'
import { SERVICE_TEXTS } from '../features/telegram/service.mjs'

const K7 = { provider: 'claudeAgent', project: 'Webshop', title: 'Login-Refactor', handle: 'K7' }
const Q4 = { provider: 'codex', project: 'Backend', title: 'Migration v3', handle: 'Q4' }
const TZ = 'Europe/Berlin'
const AT_1433 = Date.UTC(2026, 11, 8, 13, 33) // 14:33 in Berlin

// An independent check that Telegram would parse the HTML: only known tags, properly nested, no raw < or &.
const TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'strike', 'del', 'span', 'tg-spoiler', 'a', 'code', 'pre', 'blockquote', 'tg-emoji', 'tg-time'])
function assertTelegramHtml(html, label = '') {
  const stack = []
  const re = /<(\/?)([a-z-]+)((?:\s+[a-z-]+(?:="[^"<>]*")?)*)\s*>|&(lt|gt|amp|quot|#\d+|#x[\da-f]+);|([<>&])/gi
  for (const m of html.matchAll(re)) {
    if (m[5]) assert.fail(`${label}: raw "${m[5]}" at ${m.index}: ${html.slice(Math.max(0, m.index - 30), m.index + 30)}`)
    if (!m[2]) continue
    const name = m[2].toLowerCase()
    assert.ok(TAGS.has(name), `${label}: unsupported tag <${name}>`)
    if (m[1]) assert.equal(stack.pop(), name, `${label}: </${name}> closes the wrong tag`)
    else stack.push(name)
  }
  assert.deepEqual(stack, [], `${label}: unclosed tags`)
}
const visible = html => r.htmlToText(html)
const buttonsOf = msg => (msg.reply_markup?.inline_keyboard ?? []).flat()
const choicesOf = msg => buttonsOf(msg).map(b => r.decodeCallback(b.callback_data)?.choice)
function assertMessage(msg, label) {
  assert.equal(msg.parse_mode, 'HTML', label)
  assert.equal(typeof msg.disable_notification, 'boolean', label)
  assert.ok(msg.text.length >= 1 && msg.text.length <= r.TEXT_LIMIT, `${label}: length ${msg.text.length}`)
  assertTelegramHtml(msg.text, label)
  for (const b of buttonsOf(msg)) {
    assert.ok(r.decodeCallback(b.callback_data), `${label}: callback ${b.callback_data}`)
    assert.ok(Buffer.byteLength(b.callback_data) <= 64)
    if (b.style) assert.ok(['success', 'danger', 'primary'].includes(b.style))
  }
}

// ---- texts ----------------------------------------------------------------------------------------------------

test('texts: German and English have the same keys and the same placeholders, and no markup', () => {
  const de = texts.TEXTS.de
  const en = texts.TEXTS.en
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort())
  for (const key of Object.keys(de)) {
    assert.deepEqual(texts.placeholders(de[key]), texts.placeholders(en[key]), key)
    for (const value of [de[key], en[key]]) {
      assert.ok(value.trim().length > 0, `${key} is empty`)
      // render.mjs escapes every text; markup in a text would show up as literal <b>.
      assert.doesNotMatch(value, /[<>&]/, `${key} holds markup characters`)
    }
  }
  for (const key of Object.keys(de).filter(k => k.endsWith('_one'))) assert.ok(Object.hasOwn(de, key.replace(/_one$/, '_other')), key)
})

test('texts: button labels stay at 18 characters, so phones do not cut them', () => {
  for (const lang of texts.LANGS) {
    // The responder's own few labels (RESPONDER_TEXTS) follow the same rule.
    const labels = { ...texts.TEXTS[lang], ...RESPONDER_TEXTS[lang] }
    for (const [key, value] of Object.entries(labels).filter(([k]) => k.startsWith('b.'))) {
      assert.ok([...value].length <= 18, `${lang} ${key}: "${value}" has ${[...value].length}`)
    }
  }
})

test('texts: language resolution, plurals, quotes and missing values', () => {
  assert.equal(texts.resolveLang('de-DE'), 'de')
  assert.equal(texts.resolveLang('en_US'), 'en')
  assert.equal(texts.resolveLang('EN'), 'en')
  assert.equal(texts.resolveLang('fr'), 'de')
  assert.equal(texts.resolveLang(undefined), 'de')
  assert.equal(texts.resolveLang('english'), 'de', 'only real language codes count')
  assert.equal(texts.tn('de', 'd.batch', 1), '1 Thread fertig')
  assert.equal(texts.tn('de', 'd.batch', 3), '3 Threads fertig')
  assert.equal(texts.tn('en', 'd.batch', 0), '0 threads done')
  assert.equal(texts.quote('de', 'x'), '„x“')
  assert.equal(texts.quote('en', 'x'), '“x”')
  assert.equal(texts.t('de', 'rc.failed', {}), 'Konnte nicht an  zustellen.', 'a missing value is a gap, not a crash')
  assert.throws(() => texts.t('de', 'no.such.key'), /unknown key/)
  assert.throws(() => texts.t('de', 'toString'), /unknown key/, 'prototype names are not texts')
})

test('commands: both alias sets work in either language, /neu is not a Phase 1 command', () => {
  for (const [word, id] of [['/threads', 'threads'], ['/status', 'status'], ['/stopp', 'stop'], ['/stop', 'stop'], ['/stumm', 'mute'], ['/mute', 'mute'],
    ['/sperren', 'lock'], ['/lock', 'lock'], ['/hilfe', 'help'], ['/help', 'help'], ['/start', 'start'], ['/Stopp@void_k7_bot', 'stop'], ['/stumm 1h', 'mute'], ['mute', 'mute']]) {
    assert.equal(texts.commandId(word), id, word)
  }
  for (const word of ['/neu', '/new', '/fokus', '/', '', '/stop@', '/stop!', 'hallo', null]) assert.equal(texts.commandId(word), null, String(word))
  assert.equal(texts.commandName('stop', 'de'), 'stopp')
  assert.equal(texts.commandName('stop', 'en'), 'stop')
  for (const lang of texts.LANGS) {
    const menu = texts.commandMenu(lang)
    assert.deepEqual(menu.map(c => texts.commandId(c.command)), ['threads', 'status', 'stop', 'mute', 'lock', 'help'])
    for (const c of menu) {
      assert.match(c.command, /^[a-z0-9_]{1,32}$/)
      assert.ok(c.description.length >= 1 && c.description.length <= 256)
    }
  }
  assert.equal(texts.commandMenu('de')[2].command, 'stopp')
  assert.equal(texts.commandMenu('en')[2].command, 'stop')
})

test('bot profile texts fit Telegram\'s limits', () => {
  for (const lang of texts.LANGS) {
    assert.ok(texts.t(lang, 'bot.description').length <= 512)
    assert.ok(texts.t(lang, 'bot.shortActive', { pc: 'X'.repeat(40) }).length <= 120)
    assert.ok(texts.t(lang, 'bot.shortInactive', { time: '14:32' }).length <= 120)
  }
})

// ---- escaping and text hygiene ----------------------------------------------------------------------------------

test('escapeHtml: the four characters, control characters, lone surrogates, non-strings', () => {
  assert.equal(r.escapeHtml('<b>"Tom" & Jerry</b>'), '&lt;b&gt;&quot;Tom&quot; &amp; Jerry&lt;/b&gt;')
  assert.equal(r.escapeHtml('a\u0000b\u0007c\td\r\ne\rf\u007f'), 'abc\td\ne\nf')
  assert.equal(r.escapeHtml('x\uD800y'), 'x\uFFFDy', 'a lone surrogate would make the request body invalid UTF-8')
  assert.equal(r.escapeHtml('😀'), '😀')
  assert.equal(r.escapeHtml(null), '')
  assert.equal(r.escapeHtml(undefined), '')
  assert.equal(r.escapeHtml(42), '42')
  assert.equal(r.escapeHtml('&amp;'), '&amp;amp;', 'never treats input as already escaped')
})

test('hidden characters are found and revealed; labels drop direction overrides', () => {
  assert.ok(r.hasHiddenChars('rm -rf /\u202Etxt.exe'))
  assert.ok(r.hasHiddenChars('ls\u200B'))
  assert.ok(!r.hasHiddenChars('ls -la | grep "ä"'))
  assert.equal(r.revealHiddenChars('a\u202Eb'), 'a⟦U+202E⟧b')
  assert.equal(r.cleanLabel('  Max\u202E  Muster\n'), 'Max Muster')
})

test('truncate, clip and excerpt cut between graphemes and words', () => {
  assert.equal(r.truncate('Login-Refactor', 40), 'Login-Refactor')
  assert.equal(r.truncate('abcdefghij', 5), 'abcd…')
  assert.equal(r.truncate('👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧', 2), '👨‍👩‍👧…', 'a family emoji is one character')
  assert.equal(r.truncate('abc', 0), '')
  const ex = r.excerpt('Die Suche indexiert jetzt auch Unterseiten und alle Tests sind grün', 30)
  assert.ok(ex.length <= 30 && ex.endsWith('…') && !ex.includes('Unterseit…'), ex)
  assert.equal(r.excerpt('kurz', 30), 'kurz')
  const c = r.escapeClip('a&b'.repeat(100), 20)
  assert.ok(c.clipped && c.html.length <= 20 && !/&[a-z]*…$/.test(c.html), c.html)
})

// ---- callback data ----------------------------------------------------------------------------------------------

test('callback_data: round trip, 64-byte limit, strict decoding', () => {
  const data = r.encodeCallback('q', 'req_01HZX9', '0:o2')
  assert.equal(data, 'v1|q|req_01HZX9|0:o2')
  assert.deepEqual(r.decodeCallback(data), { kind: 'q', cardId: 'req_01HZX9', choice: '0:o2' })
  const uuid = '0f8fad5b-d9cb-469f-a165-70867728950e'
  assert.ok(r.encodeCallback('a', uuid, 'decline').length <= 64)
  assert.throws(() => r.encodeCallback('a', 'x'.repeat(60), 'accept'), RangeError)
  assert.throws(() => r.encodeCallback('a', 'id|x', 'accept'), TypeError)
  assert.throws(() => r.encodeCallback('a', 'id', ''), TypeError)
  assert.throws(() => r.encodeCallback('a', 'ünï', 'accept'), TypeError)
  assert.throws(() => r.encodeCallback('QQ', 'id', 'x'), TypeError)
  assert.deepEqual(r.decodeCallback('v1|pair|n0nce|yes'), { kind: 'pair', cardId: 'n0nce', choice: 'yes' }, 'longer kinds of other modules')
  for (const bad of ['v2|q|id|x', 'v1|toolongkind|id|x','v1|q|id', 'v1|q|id|x|y', 'v1||id|x', 'v1|q||x', 'v1|q|id|', `v1|q|${'x'.repeat(60)}|x`, 'v1|q|ïd|x', 'v1|q|i d|x', 42, null, '', {}]) {
    assert.equal(r.decodeCallback(bad), null, String(bad))
  }
})

test('question choices carry the step, so a late tap on an older step is recognisable', () => {
  assert.deepEqual(r.parseQuestionChoice('0:o2'), { step: 0, action: 'option', n: 2 })
  assert.deepEqual(r.parseQuestionChoice('1:t3'), { step: 1, action: 'toggle', n: 3 })
  assert.deepEqual(r.parseQuestionChoice('2:next'), { step: 2, action: 'next', n: null })
  assert.deepEqual(r.parseQuestionChoice('0:own'), { step: 0, action: 'own', n: null })
  assert.deepEqual(r.parseQuestionChoice('1:pc'), { step: 1, action: 'pc', n: null })
  assert.deepEqual(r.parseQuestionChoice('2'), { step: null, action: 'option', n: 2 }, 'a bare number is an option without step')
  for (const bad of ['0:12', '0:onext', 'x:o1', 'o1', '0:o', '1234', '', null]) assert.equal(r.parseQuestionChoice(bad), null, String(bad))
})

// ---- splitting --------------------------------------------------------------------------------------------------

test('splitHtml: parts fit, stay valid, keep every visible character, and continue open tags', () => {
  const para = 'Ein Absatz mit <b>fett</b> &amp; Text. '.repeat(20)
  const html = `${para}\n\n<pre><code class="language-js">${'const x = 1 &lt; 2\n'.repeat(400)}</code></pre>\n\n<blockquote expandable>${'Zitat '.repeat(500)}</blockquote>`
  for (const limit of [200, 1000, 4096]) {
    const parts = r.splitHtml(html, limit)
    assert.ok(parts.length > 1)
    for (const p of parts) {
      assert.ok(p.length <= limit, `part ${p.length} > ${limit}`)
      assertTelegramHtml(p, `limit ${limit}`)
    }
    assert.equal(parts.map(visible).join(''), visible(html), 'no character lost or added')
  }
  const parts = r.splitHtml(html, 1000)
  const codeParts = parts.filter(p => p.includes('const x'))
  assert.ok(codeParts.length > 1)
  for (const p of codeParts) assert.match(p, /<pre><code class="language-js">[\s\S]*<\/code><\/pre>/, 'the code block continues with its language')
  assert.ok(parts.filter(p => p.includes('Zitat')).every(p => p.includes('<blockquote expandable>')))
})

test('splitHtml: prefers paragraph ends, never splits surrogate pairs or entities', () => {
  const html = `${'a'.repeat(700)}\n\n${'b'.repeat(700)}\n${'c'.repeat(700)}`
  const parts = r.splitHtml(html, 1000)
  assert.equal(parts[0], `${'a'.repeat(700)}\n\n`)
  const emoji = '😀&amp;'.repeat(500)
  for (const p of r.splitHtml(emoji, 101)) {
    assert.ok(p.length <= 101)
    assert.equal(p, p.toWellFormed(), 'no lone surrogate')
    assert.match(p, /^(😀|&amp;)+$/)
  }
})

test('splitHtml: short input, empty input, pathological tags', () => {
  assert.deepEqual(r.splitHtml('kurz'), ['kurz'])
  assert.deepEqual(r.splitHtml(''), [])
  const hugeLink = `<a href="https://example.com/${'x'.repeat(300)}">Link</a> ${'y'.repeat(300)}`
  const parts = r.splitHtml(hugeLink, 100)
  for (const p of parts) { assert.ok(p.length <= 100); assertTelegramHtml(p) }
  assert.equal(parts.map(visible).join(''), visible(hugeLink), 'the text stays even when the tag cannot')
  assert.throws(() => r.splitHtml('x'.repeat(50), 4), RangeError)
  const fitted = r.fitHtml(`<b>${'x'.repeat(100)}</b>`, 50)
  assert.ok(fitted.length <= 50 && fitted.endsWith('…'))
  assertTelegramHtml(fitted)
})

test('layoutLong: one message, up to four parts, or a .md document with a short summary', () => {
  const head = '🟠 <b>Claude</b> · Webshop › Login-Refactor\n📄 Ganze Antwort'
  const markup = { inline_keyboard: [[{ text: 'x', callback_data: 'v1|f|K7|reply' }]] }
  const one = r.layoutLong({ head, body: 'kurz', foot: '#K7', reply_markup: markup, loud: true })
  assert.equal(one.length, 1)
  assert.equal(one[0].params.text, `${head}\nkurz\n\n#K7`, 'a blank line before the footer')
  assert.equal(r.layoutLong({ head, body: '', foot: '#K7' })[0].params.text, `${head}\n#K7`, 'no blank line without content')
  assert.equal(one[0].params.disable_notification, false)

  const body = Array.from({ length: 9 }, (_, k) => `Absatz ${k} ${'wort '.repeat(250)}`).join('\n\n')
  const parts = r.layoutLong({ head, body, foot: '#K7', reply_markup: markup, loud: true })
  assert.ok(parts.length >= 2 && parts.length <= 4, String(parts.length))
  parts.forEach((p, k) => {
    assert.equal(p.method, 'sendMessage')
    assert.ok(p.params.text.length <= 4096)
    assertTelegramHtml(p.params.text)
    assert.ok(p.params.text.endsWith(`(${k + 1}/${parts.length})\n\n#K7`), 'marker and footer on every part')
    assert.equal(p.params.text.startsWith(head), k === 0, 'head only on the first part')
    assert.equal(Boolean(p.params.reply_markup), k === parts.length - 1, 'buttons on the last part')
    assert.equal(p.params.disable_notification, k !== 0, 'only the first part may ring')
  })

  const md = `# Bericht\n\n${'Sehr **langer** Text & mehr. '.repeat(1200)}`
  const doc = r.layoutLong({ head, body: r.markdownToHtml(md), foot: '#K7', fullText: md, filename: 'antwort-K7.md' })
  assert.equal(doc.length, 1)
  assert.equal(doc[0].method, 'sendDocument')
  assert.equal(doc[0].file.data, md, 'the document holds the original text')
  assert.equal(doc[0].file.filename, 'antwort-K7.md')
  assert.match(doc[0].file.contentType, /^text\/markdown/)
  const caption = doc[0].params.caption
  assert.ok(caption.length <= r.CAPTION_LIMIT)
  assertTelegramHtml(caption)
  assert.ok(caption.startsWith(head) && caption.endsWith('#K7'))
  const summary = visible(caption.slice(head.length + 1).split('\n')[0])
  assert.ok(summary.length <= 600 && summary.startsWith('Bericht'), summary)
  assert.ok(!summary.includes('**'), 'summary without Markdown')
})

test('safeFilename keeps names harmless', () => {
  assert.equal(r.safeFilename('antwort-K7.md'), 'antwort-K7.md')
  assert.equal(r.safeFilename('../../etc/passwd'), 'etc-passwd.md')
  assert.equal(r.safeFilename(''), 'antwort.md')
  assert.equal(r.safeFilename('freigabe.txt'), 'freigabe.txt')
})

// ---- Markdown ---------------------------------------------------------------------------------------------------

test('markdownToHtml: code, emphasis, safe links, quotes; everything else escaped', () => {
  const out = r.markdownToHtml('# Titel\n\nText mit **fett**, *kursiv*, `a<b>` und [Doku](https://x.dev/a?b=1&c=2).\n\n```js\nif (a < b && c) {}\n```\n> zitiert **hier**\n- Punkt\nsnake_case_name bleibt')
  assert.equal(out, [
    '<b>Titel</b>',
    '',
    'Text mit <b>fett</b>, <i>kursiv</i>, <code>a&lt;b&gt;</code> und <a href="https://x.dev/a?b=1&amp;c=2">Doku</a>.',
    '',
    '<pre><code class="language-js">if (a &lt; b &amp;&amp; c) {}</code></pre>',
    '<blockquote>zitiert hier</blockquote>',
    '• Punkt',
    'snake_case_name bleibt',
  ].join('\n'))
  assertTelegramHtml(out)
  assert.equal(r.markdownToHtml('[x](javascript:alert(1))'), '[x](javascript:alert(1))', 'only http(s) links')
  assert.equal(r.markdownToHtml('<script>'), '&lt;script&gt;')
  const crossing = r.markdownToHtml('**a *b** c*')
  assertTelegramHtml(crossing, 'crossing markers fall back to text')
  assert.equal(visible(crossing), '**a *b** c*')
  assert.equal(r.markdownToHtml('```\nnot closed <'), '<pre>not closed &lt;</pre>')
  assert.equal(r.markdownToHtml('**fett `code` fett**'), '**fett <code>code</code> fett**', 'never code inside bold')
})

test('stripMarkdown gives plain text for summaries', () => {
  assert.equal(r.stripMarkdown('## Ergebnis\n**Alle** Tests `grün`, siehe [Log](https://x).\n```\ncode\n```\n- a'), 'Ergebnis\nAlle Tests grün, siehe Log.\ncode\n• a')
  assert.equal(r.countPlanSteps('1. a\n2. b\n   1. sub\n3. c'), 3)
  assert.equal(r.countPlanSteps('- a\n- b'), 2)
  assert.equal(r.countPlanSteps('Kein Plan'), 0)
  assert.equal(r.countPlanSteps('```\n1. code\n```\n1. a'), 1)
})

test('Markdown that would make the emphasis patterns slow renders fast and keeps its text', () => {
  // Unmatched markers on one long line make lazy patterns quadratic; an agent can print such output.
  const oneLine = '**a '.repeat(20_000)
  const manyLines = `${'**a '.repeat(400)}\n`.repeat(300)
  const started = performance.now()
  const html = r.markdownToHtml(oneLine)
  r.stripMarkdown(manyLines)
  const done = r.doneCard({ thread: K7, markdown: manyLines, detail: 'full' })
  const sends = r.fullAnswer({ thread: K7, markdown: oneLine })
  assert.ok(performance.now() - started < 1500, `took ${Math.round(performance.now() - started)} ms`)
  assert.equal(visible(html), oneLine.trim())
  assertMessage(done, 'long full done')
  assert.ok(visible(done.text).split('\n')[1].length <= 240, 'a short lead')
  assert.ok(/<blockquote expandable>[^<]{1000,}/.test(done.text), 'the rest is folded away in the same message')
  assert.deepEqual(choicesOf(done), ['full'])
  assert.equal(sends[0].method, 'sendDocument')
})

// ---- identity and footer ----------------------------------------------------------------------------------------

test('identity line, meta line, footer and thread labels', () => {
  assert.equal(r.metaLine(K7), '🟠 Claude · Webshop · #K7')
  assert.equal(r.metaLine({ ...K7, model: 'Opus' }, { view: 'topic' }), '🟠 Claude · Opus', 'topic view: #K7 only on cards')
  assert.equal(r.metaLine({ ...K7, model: 'Opus' }, { view: 'topic', isCard: true }), '🟠 Claude · Opus · #K7')
  assert.equal(r.metaLine({ provider: 'codex', project: '<img>' }), '🔵 Codex · &lt;img&gt;')
  assert.equal(r.threadName(K7), 'Login-Refactor')
  assert.equal(r.threadName({ handle: 'K7' }), '#K7')
  assert.equal(r.threadName({ provider: 'codex' }), 'Codex')
  assert.equal(r.identityLine(K7), '🟠 <b>Claude</b> · Webshop › Login-Refactor')
  assert.equal(r.identityLine(Q4), '🔵 <b>Codex</b> · Backend › Migration v3')
  assert.equal(r.identityLine({ provider: 'opencode', title: 'API-Docs' }), '🟢 <b>OpenCode</b> · API-Docs')
  assert.equal(r.identityLine({ provider: 'antigravity' }), '🟣 <b>Antigravity</b>')
  assert.equal(r.identityLine({ provider: 'my-acp', agent: 'Hermes' }), '⚪ <b>Hermes</b>')
  assert.equal(r.identityLine({ ...K7, model: 'Opus' }, 'topic'), '🟠 <b>Claude</b> · Opus')
  assert.equal(r.identityLine({ provider: 'codex', project: '<img>', title: 'a\u202Eb & c' }), '🔵 <b>Codex</b> · &lt;img&gt; › ab &amp; c')
  assert.equal(r.footerLine(K7), '#K7')
  assert.equal(r.footerLine(K7, { view: 'topic' }), '', 'topic view: only on cards')
  assert.equal(r.footerLine(K7, { view: 'topic', isCard: true }), '#K7')
  assert.equal(r.footerLine({ handle: 'k7' }), '#K7')
  assert.equal(r.footerLine({ handle: '<b>' }), '')
  assert.equal(r.threadLabel(K7, { dot: true, project: true }), '🟠 #K7 Login-Refactor · Webshop')
  assert.equal(r.threadLabel(K7, { titleMax: 0 }), '#K7')
  assert.equal(r.threadLabel({ provider: 'codex' }), 'Codex')
})

test('times and durations', () => {
  assert.equal(r.formatTime(AT_1433, { timeZone: TZ }), '14:33')
  assert.equal(r.formatTime('2026-12-08T13:33:00Z', { timeZone: 'UTC' }), '13:33')
  assert.equal(r.formatTime('nonsense'), '')
  const now = Date.UTC(2026, 11, 8, 13, 0)
  assert.equal(r.formatWhen(Date.UTC(2026, 11, 8, 15, 0), now, { timeZone: TZ }), '16:00')
  assert.equal(r.formatWhen(Date.UTC(2026, 11, 9, 6, 0), now, { timeZone: TZ }), 'morgen 07:00')
  assert.equal(r.formatWhen(Date.UTC(2026, 11, 9, 6, 0), now, { timeZone: TZ, lang: 'en' }), 'tomorrow 07:00')
  assert.equal(r.formatWhen(Date.UTC(2026, 11, 11, 6, 0), now, { timeZone: TZ }), '11.12. 07:00')
  assert.equal(r.formatDuration(20_000, 'de'), 'unter 1 min')
  assert.equal(r.formatDuration(12 * 60_000, 'de'), '12 min')
  assert.equal(r.formatDuration(65 * 60_000, 'de'), '1 h 5 min')
  assert.equal(r.formatDuration(120 * 60_000, 'en'), '2 h')
})

// ---- question cards ---------------------------------------------------------------------------------------------

const TOKENS_QUESTION = {
  question: 'Sollen die alten Session-Tokens beim Deploy ungültig werden?',
  options: [{ label: 'Ja, alle sofort (empfohlen)' }, { label: 'Nur inaktive, älter als 30 Tage' }, { label: 'Nein, beibehalten' }],
}

test('question card: thread first, the answers on the buttons, own answer, rings', () => {
  const msg = r.questionCard({ thread: K7, cardId: 'req1', questions: [TOKENS_QUESTION] })
  assertMessage(msg, 'question')
  assert.equal(msg.text, [
    '❓ <b>Login-Refactor</b>',
    'Sollen die alten Session-Tokens beim Deploy ungültig werden?',
    '',
    '🟠 Claude · Webshop · #K7',
  ].join('\n'))
  assert.equal(msg.disable_notification, false)
  const rows = msg.reply_markup.inline_keyboard
  assert.deepEqual(rows.map(row => row.map(b => b.text)), [['Ja, alle sofort (empfohlen)'], ['Nur inaktive, älter als 30 Tage'], ['Nein, beibehalten'], ['✏️ Eigene Antwort']])
  assert.equal(rows[0][0].style, 'primary', 'the recommended option stands out')
  assert.equal(rows[1][0].style, undefined)
  assert.deepEqual(r.decodeCallback(rows[1][0].callback_data), { kind: r.CB.question, cardId: 'req1', choice: '0:o2' })
  assert.equal(r.decodeCallback(rows[3][0].callback_data).choice, '0:own')

  // Short answers share a row; what a button cannot show is listed under the question too, folded away.
  const short = r.questionCard({ thread: K7, cardId: 'r', questions: [{ question: 'Weiter?', options: [{ label: 'Ja' }, { label: 'Nein' }] }] })
  assert.deepEqual(buttonsOf(short).map(b => b.text), ['Ja', 'Nein', '✏️ Eigene Antwort'])
  assert.equal(short.reply_markup.inline_keyboard[0].length, 2)
  assert.doesNotMatch(short.text, /blockquote/)
  const described = r.questionCard({ thread: K7, cardId: 'r', questions: [{ question: 'Wie?', options: [{ label: 'Schnell', description: 'ohne Tests' }, { label: 'Gründlich' }] }] })
  assert.match(described.text, /<blockquote expandable>• Schnell – ohne Tests\n• Gründlich<\/blockquote>/)
  const topic = r.questionCard({ thread: { ...K7, model: 'Opus' }, cardId: 'r', view: 'topic', questions: [TOKENS_QUESTION] })
  assert.equal(topic.text.split('\n')[0], '❓ Frage', 'the topic names the thread already')
  assert.equal(topic.text.split('\n').at(-1), '🟠 Claude · Opus · #K7')
})

test('multi-step, multi-select card: step header, toggles, earlier answers, back/next, rest on the PC', () => {
  const questions = [TOKENS_QUESTION, { question: 'Welche Umgebungen sollen migriert werden?', multiSelect: true, minSelections: 2, options: [{ label: 'Staging' }, { label: 'Produktion' }, { label: 'Lokal' }] }, { question: 'Wann?' }]
  const msg = r.questionCard({ thread: K7, cardId: 'req2', questions, step: 1, answers: ['Nur inaktive, älter als 30 Tage'], selected: [2] })
  assertMessage(msg, 'step card')
  assert.equal(msg.text, [
    '❓ <b>Login-Refactor</b> · 2 von 3',
    'Welche Umgebungen sollen migriert werden?',
    'Wähle mindestens 2.',
    '✓ Frage 1: „Nur inaktive, älter als 30 Tage“',
    '',
    '🟠 Claude · Webshop · #K7',
  ].join('\n'))
  // The answers first, then the other buttons in a fixed order, two to a row.
  assert.deepEqual(msg.reply_markup.inline_keyboard.map(row => row.map(b => b.text)),
    [['☐ Staging', '☑ Produktion'], ['☐ Lokal'], ['‹ Zurück', 'Weiter ›'], ['✏️ Eigene Antwort', 'Rest am PC']])
  const several = r.questionCard({ thread: K7, cardId: 'req2', questions: [{ ...questions[1], minSelections: 1 }] })
  assert.match(several.text, /werden\?\nMehrere Antworten möglich\.\n/)
  const single = r.questionCard({ thread: K7, cardId: 'req2', questions, step: 0 })
  assert.deepEqual(single.reply_markup.inline_keyboard.slice(3).map(row => row.map(b => b.text)), [['✏️ Eigene Antwort', 'Rest am PC']])
  const labels = buttonsOf(msg).map(b => b.text)
  assert.deepEqual(labels, ['☐ Staging', '☑ Produktion', '☐ Lokal', '‹ Zurück', 'Weiter ›', '✏️ Eigene Antwort', 'Rest am PC'])
  assert.deepEqual(choicesOf(msg), ['1:t1', '1:t2', '1:t3', '1:back', '1:next', '1:own', '1:pc'])
  // The last step sends instead of going on; a free-text step has no option buttons.
  const last = r.questionCard({ thread: K7, cardId: 'req2', questions, step: 2, answers: ['a', ['Staging', 'Lokal']] })
  assert.match(last.text, /✓ Frage 2: „Staging, Lokal“/)
  assert.match(last.text, /Antworte einfach mit Text\./)
  assert.deepEqual(choicesOf(last), ['2:back', '2:own', '2:pc'])
  const lastMulti = r.questionCard({ thread: K7, cardId: 'req2', questions: [questions[1]], step: 0 })
  assert.equal(buttonsOf(lastMulti).find(b => b.style === 'primary').text, 'Senden')
})

test('question card: no own answer when not allowed, long and many options stay within limits', () => {
  const strict = r.questionCard({ thread: K7, cardId: 'r', questions: [{ ...TOKENS_QUESTION, allowCustomAnswer: false }] })
  assert.ok(!choicesOf(strict).includes('0:own'))
  assert.doesNotMatch(strict.text, /frei antworten/)
  const options = Array.from({ length: 30 }, (_, k) => ({ label: `Option ${k} <x> ${'lang '.repeat(40)}`, description: 'Beschreibung & mehr '.repeat(30) }))
  const big = r.questionCard({ thread: K7, cardId: 'r', questions: [{ question: 'Frage? '.repeat(1000), options }] })
  assertMessage(big, 'big question')
  assert.ok(big.text.endsWith('#K7'), 'the footer is never cut away')
  assert.equal(buttonsOf(big).filter(b => /^Option \d+/.test(b.text)).length, 12)
  assert.ok(buttonsOf(big).every(b => b.text.length <= 48), 'button texts stay short')
  assert.ok(visible(big.text).includes('+ 18 weitere Optionen'))
})

// ---- approval cards ---------------------------------------------------------------------------------------------

test('approval card: command in <pre>, folder, reason; only allow once, deny and deny with note (F2)', () => {
  const msg = r.approvalCard({
    thread: Q4, cardId: 'req3', requestKind: 'command', command: 'npm run db:migrate -- --env=staging', cwd: 'D:\\work\\backend',
    reason: 'Schema für v3 anwenden', supportsFeedback: true,
    options: ['accept', 'acceptForSession', 'acceptAlways', 'decline', 'cancel'].map(decision => ({ decision, label: decision })),
  })
  assertMessage(msg, 'approval')
  assert.equal(msg.text, [
    '🔐 <b>Migration v3</b>',
    'Darf ich diesen Befehl ausführen?',
    '<pre>npm run db:migrate -- --env=staging</pre>',
    'in <code>D:\\work\\backend</code>',
    'Grund: „Schema für v3 anwenden“',
    '',
    '🔵 Codex · Backend · #Q4',
  ].join('\n'))
  assert.equal(msg.disable_notification, false)
  const buttons = buttonsOf(msg)
  assert.deepEqual(buttons.map(b => b.text), ['✅ Einmal erlauben', '⛔ Ablehnen', '💬 Ablehnen + Notiz', '■ Stopp'])
  assert.deepEqual(msg.reply_markup.inline_keyboard.map(row => row.length), [2, 2])
  assert.deepEqual(choicesOf(msg), ['accept', 'decline', 'note', 'stop'])
  assert.equal(buttons[0].style, 'success')
  assert.equal(buttons[1].style, 'danger')
  assert.ok(!choicesOf(msg).some(c => /session|always/i.test(c)), 'never for the session, never always')
})

test('approval card: what the request does not allow is not offered', () => {
  const noAccept = r.approvalCard({ thread: Q4, cardId: 'r', command: 'ls', options: [{ decision: 'decline' }] })
  assert.deepEqual(choicesOf(noAccept), ['decline', 'stop'])
  const cancelOnly = r.approvalCard({ thread: Q4, cardId: 'r', command: 'ls', options: [{ decision: 'accept' }, { decision: 'cancel' }], supportsFeedback: true })
  assert.deepEqual(choicesOf(cancelOnly), ['accept', 'cancel', 'stop'], 'deny maps to cancel; a note needs decline')
  const noFeedback = r.approvalCard({ thread: Q4, cardId: 'r', command: 'ls' })
  assert.deepEqual(choicesOf(noFeedback), ['accept', 'decline', 'stop'], 'web defaults without options; no note without feedback support')
  const noStop = r.approvalCard({ thread: Q4, cardId: 'r', command: 'ls', canStop: false })
  assert.ok(!choicesOf(noStop).includes('stop'))
})

test('approval card: content that is not fully visible leaves only Ablehnen', () => {
  const long = r.approvalCard({ thread: Q4, cardId: 'r', command: `echo ${'x'.repeat(5000)}`, supportsFeedback: true })
  assertMessage(long, 'long command')
  assert.deepEqual(choicesOf(long), ['decline', 'more', 'stop'])
  assert.match(long.text, /Zu lang – am PC entscheiden oder 🔎 Mehr zeigen\./)
  assert.deepEqual(long.reply_markup.inline_keyboard.map(row => row.map(b => b.text)), [['⛔ Ablehnen'], ['🔎 Mehr zeigen', '■ Stopp']])
  const manyLines = r.approvalCard({ thread: Q4, cardId: 'r', command: Array.from({ length: 60 }, (_, k) => `echo ${k}`).join('\n') })
  assert.deepEqual(choicesOf(manyLines), ['decline', 'more', 'stop'])
  const escapedLong = r.approvalCard({ thread: Q4, cardId: 'r', command: '&'.repeat(1000) })
  assert.ok(!choicesOf(escapedLong).includes('accept'), 'the limit counts the escaped form')

  const shown = r.approvalCard({ thread: Q4, cardId: 'r', command: `echo ${'x'.repeat(5000)}`, shownInFull: true })
  assert.deepEqual(choicesOf(shown), ['accept', 'decline', 'stop'], 'after 🔎 Mehr zeigen the decision is possible')

  const secret = r.approvalCard({ thread: Q4, cardId: 'r', command: 'curl -H "Authorization: ••••"', redacted: true, shownInFull: true, supportsFeedback: true })
  assert.deepEqual(choicesOf(secret), ['decline', 'stop'])
  assert.match(secret.text, /Enthält Geheimnisse – am PC entscheiden\./)

  const trojan = r.approvalCard({ thread: Q4, cardId: 'r', command: 'cat notes\u202Etxt.sh', shownInFull: true })
  assert.deepEqual(choicesOf(trojan), ['decline', 'stop'])
  assert.match(trojan.text, /⟦U\+202E⟧/)
  assert.match(trojan.text, /unsichtbare Zeichen/)

  const files = Array.from({ length: 12 }, (_, k) => ({ path: `src/f${k}.ts`, added: k, removed: 1 }))
  const fileChange = r.approvalCard({ thread: Q4, cardId: 'r', requestKind: 'file-change', files })
  assert.match(fileChange.text, /^🔐 <b>Migration v3<\/b>\nDarf ich diese Dateien ändern\?\n/)
  assert.match(fileChange.text, /<code>src\/f0\.ts<\/code> · \+0 −1/)
  assert.match(fileChange.text, /\+ 4 weitere Dateien/)
  assert.deepEqual(choicesOf(fileChange), ['decline', 'more', 'stop'])
  const fewFiles = r.approvalCard({ thread: Q4, cardId: 'r', requestKind: 'file-change', files: files.slice(0, 3) })
  assert.ok(choicesOf(fewFiles).includes('accept'))

  const empty = r.approvalCard({ thread: Q4, cardId: 'r', requestKind: 'permission' })
  assert.deepEqual(choicesOf(empty), ['decline', 'stop'], 'nothing to look at, nothing to allow')
  assert.match(empty.text, /Details gibt es nur am PC/)
})

// Each part of an approval in its own character, so a missing one can be counted.
const PARTS = { command: '¢', files: '£', prompt: '¤', cwd: '¥', reason: '¦', appName: '§' }
const approvalOf = (n, extra) => ({
  thread: Q4, cardId: 'r', supportsFeedback: true,
  command: PARTS.command.repeat(n.command), files: [...Array.from({ length: 4 }, () => ({ path: 'a.ts' })), { path: PARTS.files.repeat(n.files), added: 3 }],
  prompt: PARTS.prompt.repeat(n.prompt), cwd: PARTS.cwd.repeat(n.cwd), reason: PARTS.reason.repeat(n.reason), appName: PARTS.appName.repeat(n.appName),
  ...extra,
})

test('approval card: exactly one full message may be allowed, one character more in any part may not', () => {
  for (const lang of ['de', 'en']) for (const view of ['flat', 'topic']) for (const part of Object.keys(PARTS)) {
    const label = `${lang} ${view} ${part}`
    const n = { command: 1300, files: 185, prompt: 1050, cwd: 285, reason: 985, appName: 12 }
    // Another part fills the message up to 10 characters below the limit, then this one goes over it.
    const filler = part === 'command' ? 'prompt' : 'command'
    n[filler] += r.TEXT_LIMIT - 10 - r.approvalCard(approvalOf(n, { lang, view })).text.length
    n[part] += 10
    const full = r.approvalCard(approvalOf(n, { lang, view }))
    assertMessage(full, label)
    assert.equal(full.text.length, r.TEXT_LIMIT, label)
    assert.deepEqual(choicesOf(full), ['accept', 'decline', 'note', 'stop'], label)
    for (const [key, ch] of Object.entries(PARTS)) assert.equal(full.text.split(ch).length - 1, n[key], `${label}: all of ${key} is there`)

    n[part] += 1
    const over = r.approvalCard(approvalOf(n, { lang, view }))
    assertMessage(over, `${label} over`)
    assert.deepEqual(choicesOf(over), ['decline', 'more', 'stop'], `${label}: something is missing`)
    assert.ok(over.text.includes(texts.t(lang, 'a.tooLong')), `${label}: the card says so`)
    assert.ok(over.text.endsWith('#Q4'), label)
    // "Mehr zeigen" has all of it; then the decision is possible, unless something else forbids it.
    const details = r.approvalDetails(approvalOf(n, { lang, view })).map(s => s.params.text).join('')
    for (const [key, ch] of Object.entries(PARTS)) assert.equal(details.split(ch).length - 1, n[key], `${label}: details have all of ${key}`)
    assert.deepEqual(choicesOf(r.approvalCard(approvalOf(n, { lang, view, shownInFull: true }))), ['accept', 'decline', 'note', 'stop'], label)
    assert.deepEqual(choicesOf(r.approvalCard(approvalOf(n, { lang, view, shownInFull: true, redacted: true }))), ['decline', 'stop'], label)
  }
})

test('approval card: a part over its own limit leaves only Ablehnen, with room to spare', () => {
  const one = { command: 'ls', supportsFeedback: true, thread: Q4, cardId: 'r' }
  for (const extra of [
    { command: 'x'.repeat(1801) }, { files: [{ path: 'x'.repeat(201) }] }, { files: Array.from({ length: 9 }, () => ({ path: 'a' })) },
    { prompt: 'x'.repeat(1201) }, { cwd: 'x'.repeat(301) }, { reason: 'x'.repeat(1001) }, { appName: 'x'.repeat(33) },
  ]) {
    const msg = r.approvalCard({ ...one, ...extra })
    assert.ok(msg.text.length < 3000)
    assert.deepEqual(choicesOf(msg), ['decline', 'more', 'stop'], Object.keys(extra)[0])
  }
  assert.ok(choicesOf(r.approvalCard({ ...one, reason: 'x'.repeat(1000) })).includes('accept'), 'a long reason is shown whole')
})

test('approval card: warnings and what is said about the content survive when the content is cut', () => {
  const n = { command: 1700, files: 190, prompt: 1100, cwd: 290, reason: 990, appName: 30 }
  const msg = r.approvalCard(approvalOf(n, { fullAccess: true }))
  assert.match(msg.text, /\n⚠ Dieser Thread hat Vollzugriff\.\nZu lang – am PC entscheiden oder 🔎 Mehr zeigen\.\n\n🔵 Codex · Backend · #Q4$/)
  assert.match(r.approvalCard(approvalOf(n, { redacted: true })).text, /\nEnthält Geheimnisse – am PC entscheiden\.\n\n/)
  const hidden = r.approvalCard(approvalOf(n, { cwd: 'a\u202Eb' }))
  assert.match(hidden.text, /\nEnthält unsichtbare Zeichen – am PC entscheiden\.\n\n/)
  assert.ok(!choicesOf(hidden).includes('accept'))
})

test('approval card: a character nobody can see, in any part, is shown as its code and leaves only Ablehnen', () => {
  const one = { command: 'ls', thread: Q4, cardId: 'r', supportsFeedback: true }
  for (const [ch, code] of [['\u0000', '0000'], ['\u0008', '0008'], ['\u001B', '001B'], ['\u007F', '007F'], ['\u0085', '0085'], ['\u00AD', '00AD'], ['\u200B', '200B'], ['\u202E', '202E'], ['\u3164', '3164'], ['\u{E0041}', 'E0041']]) {
    const evil = `a${ch}b`
    for (const extra of [{ command: evil }, { files: [{ path: evil }] }, { prompt: evil }, { cwd: evil }, { reason: evil }]) {
      const label = `${code} ${Object.keys(extra)[0]}`
      const msg = r.approvalCard({ ...one, ...extra, shownInFull: true })
      assert.deepEqual(choicesOf(msg), ['decline', 'stop'], label)
      assert.ok(msg.text.includes(`a⟦U+${code}⟧b`), label)
      assert.match(msg.text, /unsichtbare Zeichen/)
      assert.ok(r.approvalDetails({ ...one, ...extra })[0].params.text.includes(`a⟦U+${code}⟧b`), label)
    }
    assert.deepEqual(choicesOf(r.approvalCard({ ...one, appName: evil })), ['decline', 'stop'], `${code} appName`)
  }
  assert.ok(choicesOf(r.approvalCard({ ...one, command: 'printf "ä\\t€"\r\n\techo 日本 😀 ❤️' })).includes('accept'), 'ordinary text stays allowed')
})

test('approval card: once Allow was refused no later card offers it, and it says why without inventing secrets', () => {
  for (const lang of ['de', 'en']) {
    const o = { lang, thread: Q4, cardId: 'r', supportsFeedback: true, command: 'x'.repeat(1801), pcOnly: true }
    const again = r.approvalCard(o)
    assert.deepEqual(choicesOf(again), ['decline', 'more', 'stop'], 'the whole content stays one tap away')
    assert.ok(again.text.includes(texts.t(lang, 'a.tooLong')))
    const shown = r.approvalCard({ ...o, shownInFull: true })
    assert.deepEqual(choicesOf(shown), ['decline', 'stop'])
    assert.ok(shown.text.includes(texts.t(lang, 'a.pcOnly')))
    for (const msg of [again, shown]) assert.ok(!msg.text.includes(texts.t(lang, 'a.secret')))
  }
})

test('approval card: hint detail, repeat after a typed "ja", full-access warning, prompt as quote, English', () => {
  const hint = r.approvalCard({ thread: Q4, cardId: 'r', command: 'secret stuff', detail: 'hint' })
  assert.equal(hint.text, '🔐 Freigabe nötig in #Q4 – am PC entscheiden')
  assert.deepEqual(choicesOf(hint), ['decline'])
  const repeat = r.approvalCard({ thread: Q4, cardId: 'r', command: 'ls', repeat: true, fullAccess: true })
  assert.match(repeat.text, /Freigaben gehen nur per Knopf\./)
  assert.match(repeat.text, /⚠ Dieser Thread hat Vollzugriff\./)
  const tool = r.approvalCard({ thread: Q4, cardId: 'r', requestKind: 'mcp-elicitation', appName: 'github', prompt: 'Darf ich <Issues> lesen?' })
  assert.match(tool.text, /^🔐 <b>Migration v3<\/b>\nEin Werkzeug fragt nach\.\ngithub\n/)
  assert.match(tool.text, /<blockquote>Darf ich &lt;Issues&gt; lesen\?<\/blockquote>/)
  const en = r.approvalCard({ lang: 'en', thread: Q4, cardId: 'r', command: 'ls' })
  assert.match(en.text, /^🔐 <b>Migration v3<\/b>\nMay I run this command\?\n/)
  assert.match(r.approvalCard({ thread: Q4, cardId: 'r', command: 'ls', view: 'topic' }).text, /^🔐 Freigabe nötig\nDarf ich diesen Befehl ausführen\?\n/)
  assert.deepEqual(buttonsOf(en).map(b => b.text), ['✅ Allow once', '⛔ Deny', '■ Stop'])
})

test('approvalDetails sends the whole command, as a .txt document when it is very long', () => {
  const short = r.approvalDetails({ thread: Q4, command: 'echo hi', cwd: 'D:\\w' })
  assert.equal(short.length, 1)
  assert.match(short[0].params.text, /^🔎 <b>Migration v3<\/b> · Freigabe\n/)
  assert.match(short[0].params.text, /\nin <code>D:\\w<\/code>\n\n/)
  assert.match(short[0].params.text, /🔵 Codex · Backend · #Q4$/)
  assert.match(short[0].params.text, /<pre>echo hi<\/pre>/)
  const huge = r.approvalDetails({ thread: Q4, command: 'x'.repeat(30_000) })
  assert.equal(huge[0].method, 'sendDocument')
  assert.equal(huge[0].file.filename, 'freigabe-Q4.txt')
  assert.match(huge[0].file.contentType, /^text\/plain/)
  assert.ok(huge[0].file.data.startsWith('xxx'))
})

// ---- plan, done, error, limit -----------------------------------------------------------------------------------

test('plan card: step count, steps visible, the rest expandable, implement and revise', () => {
  const md = `1. Index-Builder um Unterseiten erweitern\n2. Tests\n3. **Doku** anpassen\n4. Release\n5. Aufräumen\n\n${'Details zu allem. '.repeat(100)}`
  const msg = r.planCard({ thread: { provider: 'gemini', project: 'Doku-Site', title: 'Suche reparieren', handle: 'M3' }, cardId: 'plan1', markdown: md })
  assertMessage(msg, 'plan')
  assert.match(msg.text, /^📋 <b>Suche repar…<\/b> · Plan · 5 Schritte\n/, 'the title gives way, the words stay')
  assert.match(msg.text, /3\. Doku anpassen/)
  assert.match(msg.text, /<blockquote expandable>Details zu allem\./)
  assert.deepEqual(choicesOf(msg), ['accept', 'revise'])
  assert.equal(buttonsOf(msg)[0].style, 'success')
  const huge = r.planCard({ thread: K7, cardId: 'plan1', markdown: `1. a\n${'Text '.repeat(3000)}` })
  assert.deepEqual(choicesOf(huge), ['accept', 'revise', 'full'])
  assert.equal(r.planCard({ thread: K7, cardId: 'p', markdown: 'x', detail: 'hint' }).text, '📋 Plan bereit in #K7 – am PC ansehen')
})

test('done card: status first, one or two sentences, the rest folded away, full answer only when something was cut', () => {
  const thread = { provider: 'gemini', project: 'Doku-Site', title: 'Suche reparieren', handle: 'M3' }
  const msg = r.doneCard({ thread, durationMs: 12 * 60_000, markdown: 'Die Suche indexiert jetzt auch **Unterseiten**; alle 38 Tests grün.' })
  assertMessage(msg, 'done')
  assert.equal(msg.text, '✅ <b>Suche reparieren</b>\nDie Suche indexiert jetzt auch Unterseiten; alle 38 Tests grün.\n\n🟣 Gemini · 12 min · #M3', 'too long for one line: the project gives way')
  assert.equal(msg.disable_notification, true, 'silent unless the notifier says otherwise')
  assert.deepEqual(choicesOf(msg), [], 'replying needs no button: the next message goes to the thread that spoke last')
  const withReply = r.doneCard({ thread, markdown: 'x', replyButton: true })
  assert.deepEqual(choicesOf(withReply), ['reply'])
  assert.equal(r.decodeCallback(buttonsOf(withReply)[0].callback_data).cardId, 'M3')

  const md = 'Alte Session-Tokens werden beim Deploy ungültig. Alle 38 Tests sind grün. Dafür habe ich die Middleware umgebaut, einen nächtlichen Job angelegt und die Migration angepasst. Offen ist noch, ob Admin-Sessions ausgenommen werden sollen. Geändert: auth/middleware.ts, jobs/cleanup.ts.'
  const folded = r.doneCard({ thread, markdown: md })
  assert.equal(folded.text, '✅ <b>Suche reparieren</b>\nAlte Session-Tokens werden beim Deploy ungültig. Alle 38 Tests sind grün.\n<blockquote expandable>Dafür habe ich die Middleware umgebaut, einen nächtlichen Job angelegt und die Migration angepasst. Offen ist noch, ob Admin-Sessions ausgenommen werden sollen. Geändert: auth/middleware.ts, jobs/cleanup.ts.</blockquote>\n\n🟣 Gemini · Doku-Site · #M3')
  assert.deepEqual(choicesOf(folded), [], 'nothing was left out')

  const long = r.doneCard({ thread, markdown: 'Satz. '.repeat(1000), loud: true, asksBack: true })
  assert.match(long.text, /^✅ <b>Suche reparieren<\/b> · fragt nach\n/)
  assert.ok(visible(long.text).split('\n')[1].length <= 240)
  assert.deepEqual(choicesOf(long), ['full'])
  assert.equal(long.disable_notification, false)

  // One endless sentence: the lead ends at a word, the quote goes on from there.
  const run = r.doneCard({ thread, markdown: 'wort '.repeat(100) })
  assert.match(run.text, /\nwort( wort)+ …\n<blockquote expandable>… wort/)

  const full = r.doneCard({ thread, detail: 'full', markdown: '**Fertig.** Siehe `out.txt`.' })
  assert.match(full.text, /<b>Fertig\.<\/b> Siehe <code>out\.txt<\/code>\./)
  const hint = r.doneCard({ thread, detail: 'hint', markdown: 'Geheimer Inhalt' })
  assert.doesNotMatch(hint.text, /Geheimer/)
  assert.deepEqual(choicesOf(hint), [], 'no full answer when content stays on the PC')
  assert.equal(r.doneCard({ thread: { ...thread, model: 'Pro' }, view: 'topic', durationMs: 60_000, markdown: 'ok' }).text, '✅ Fertig · 1 min\nok\n\n🟣 Gemini · Pro')
})

test('fullAnswer and doneBatch', () => {
  const sends = r.fullAnswer({ thread: K7, markdown: '**Alles** gut' })
  assert.equal(sends.length, 1)
  assert.match(sends[0].params.text, /^📄 <b>Login-Refact…<\/b> · ganze Antwort\n<b>Alles<\/b> gut\n\n🟠 Claude · Webshop · #K7$/)
  const doc = r.fullAnswer({ thread: K7, markdown: 'lang '.repeat(5000) })
  assert.equal(doc[0].method, 'sendDocument')
  assert.equal(doc[0].file.filename, 'antwort-K7.md')
  const batch = r.doneBatch({ items: [{ thread: K7, durationMs: 18 * 60_000 }, { thread: Q4, durationMs: 4 * 60_000 }] })
  assertMessage(batch, 'batch')
  assert.equal(batch.text, '✅ 2 Threads fertig\n🟠 Login-Refactor · 18 min · #K7\n🔵 Migration v3 · 4 min · #Q4')
  assert.equal(batch.disable_notification, false)
  assert.deepEqual(r.decodeCallback(buttonsOf(batch)[0].callback_data), { kind: 'o', cardId: 'ov', choice: 'show' })
})

test('error and limit cards', () => {
  const err = r.errorCard({ thread: K7, errorClass: 'transport_error', message: 'socket hang up <eof>' })
  assertMessage(err, 'error')
  assert.match(err.text, /^⚠ <b>Login-Refactor<\/b> · abgebrochen\nVerbindung abgebrochen\.\n<blockquote>socket hang up &lt;eof&gt;<\/blockquote>\n\n🟠 Claude · Webshop · #K7$/)
  assert.deepEqual(choicesOf(err), [])
  assert.equal(err.disable_notification, false)
  assert.doesNotMatch(r.errorCard({ thread: K7, message: 'x', detail: 'hint' }).text, /blockquote/)
  const limit = r.limitCard({ thread: K7, resetAt: Date.UTC(2026, 11, 8, 15, 0), now: Date.UTC(2026, 11, 8, 13, 0), timeZone: TZ, autoResume: true })
  assert.equal(limit.text, '⏸ <b>Login-Refactor</b> · Limit\nWieder frei ca. 16:00.\nLäuft danach von selbst weiter.\n\n🟠 Claude · Webshop · #K7')
  assert.equal(r.limitCard({ lang: 'en', thread: K7 }).text, '⏸ <b>Login-Refactor</b> · Limit\n🟠 Claude · Webshop · #K7', 'no time known: nothing between the two lines')
})

test('closed card is a silent edit with the outcome', () => {
  const msg = r.closedCard({ thread: K7, state: 'answered', answer: 'Nur inaktive, älter als 30 Tage', via: 'telegram', at: AT_1433, timeZone: TZ })
  assert.equal(msg.text, '✓ <b>Login-Refactor</b>\nBeantwortet: „Nur inaktive, älter als 30 Tage“ · 14:33\n\n🟠 Claude · Webshop · #K7')
  assert.equal(msg.disable_notification, true)
  assert.equal(msg.reply_markup, undefined, 'buttons are gone')
  // "Am PC beantwortet · am PC" would say it twice; an outcome that does not name the PC gets it.
  for (const [lang, word] of [['de', 'am PC'], ['en', 'on the PC']]) for (const view of ['flat', 'topic']) for (const state of ['answeredPc', 'decidedPc', 'restPc', 'approved', 'declined', 'cancelled']) {
    const { text } = r.closedCard({ lang, view, thread: K7, state, via: 'pc', at: AT_1433, timeZone: TZ })
    assert.equal(text.toLowerCase().split(word.toLowerCase()).length - 1, 1, `${lang} ${view} ${state}: ${text}`)
  }
  assert.match(r.closedCard({ thread: K7, state: 'answeredPc', at: AT_1433, timeZone: TZ }).text, /^✓ <b>Login-Refactor<\/b>\nAm PC beantwortet · 14:33\n/)
  assert.match(r.closedCard({ thread: Q4, state: 'declined', answer: 'Bitte pnpm', via: 'telegram' }).text, /^⛔ <b>Migration v3<\/b>\nAbgelehnt: „Bitte pnpm“\n\n/)
  assert.match(r.closedCard({ thread: K7, state: 'bogus' }).text, /^✗ <b>Login-Refactor<\/b>\nAbgebrochen\n/)
})

test('secret notice and reminder', () => {
  assert.equal(r.secretNotice({ thread: K7 }).text, '🔑 #K7 Login-Refactor braucht ein Geheimnis. Bitte gib es am PC ein.')
  assert.equal(r.reminderCard({ thread: Q4 }).text, '⏰ Noch offen: Freigabe in #Q4 Migration v3')
  assert.equal(r.reminderCard({ thread: Q4 }).disable_notification, false)
})

// ---- receipts, picker, asks -------------------------------------------------------------------------------------

test('receipts are silent, offer undo for 5 s, and say where the text went', () => {
  const pending = r.receiptPending({ thread: K7, cardId: 'hold1', reason: 'only' })
  assert.equal(pending.text, '↪ an 🟠 #K7 Login-Refactor · Webshop – einzige offene Frage · in 5 s')
  assert.equal(pending.disable_notification, true)
  assert.deepEqual(choicesOf(pending), ['other', 'discard'])
  assert.equal(r.decodeCallback(buttonsOf(pending)[0].callback_data).kind, r.CB.receipt)
  assert.equal(r.receiptPending({ lang: 'en', thread: K7, cardId: 'h', reason: 'nope' }).text, '↪ to 🟠 #K7 Login-Refactor · Webshop · in 5 s')

  const decision = r.receiptDecision({ thread: Q4, cardId: 'hold2', decision: 'accept' })
  assert.equal(decision.text, '🔐 Erlauben für #Q4 Migration v3 · in 5 s')
  assert.deepEqual(choicesOf(decision), ['undo'])

  assert.equal(r.receiptDelivered({ thread: K7, cardId: 'h', mode: 'sent' }).text, '↪ an #K7 Login-Refactor ✓ zugestellt')
  assert.deepEqual(choicesOf(r.receiptDelivered({ thread: K7, cardId: 'h', mode: 'queued' })), ['recall'])
  assert.deepEqual(choicesOf(r.receiptDelivered({ thread: K7, cardId: 'h', mode: 'steered' })), ['ignore'])
  assert.deepEqual(choicesOf(r.receiptDelivered({ thread: K7, cardId: 'h', mode: 'queued', recallable: false })), [])
  assert.equal(r.receiptDelivered({ thread: Q4, decision: 'decline' }).text, '🔐 Abgelehnt für #Q4 Migration v3')
  assert.equal(r.receiptSure({ thread: K7 }).text, '→ #K7 Login-Refactor')
  assert.equal(r.receiptFinal({ state: 'undone' }).text, '↪ Rückgängig gemacht – nichts gesendet.')
  assert.deepEqual(choicesOf(r.receiptFinal({ state: 'failed', thread: K7, cardId: 'h' })), ['retry'])
  for (const m of [pending, decision]) assertMessage(m, 'receipt')
})

test('picker: held text quoted, at most six threads, indexes as choices, discard', () => {
  const candidates = Array.from({ length: 8 }, (_, k) => ({ thread: { provider: k % 2 ? 'codex' : 'claudeAgent', title: `Thread ${k}`, project: 'P', handle: `A${k + 2}` }, badge: k === 0 ? 'question' : null }))
  const msg = r.picker({ cardId: 'park1', excerpt: 'Nimm lieber Variante 2 und lass Admin-Sessions in Ruhe, das ist wichtig', candidates, more: true })
  assertMessage(msg, 'picker')
  assert.equal(msg.text, 'Für welchen Thread ist das?\n„Nimm lieber Variante 2 und lass Admin-Sessions in Ruhe, das…“')
  assert.deepEqual(choicesOf(msg), ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'more', 'discard'])
  assert.equal(buttonsOf(msg)[0].text, '🟠 #A2 Thread 0 · P ❓')
  assert.equal(msg.disable_notification, true)
  const backlog = r.picker({ cardId: 'p', heading: 'backlog', backlog: 2, candidates: [], allowNew: true })
  assert.match(backlog.text, /Während ich offline war, kamen 2 Nachrichten\./)
  assert.deepEqual(choicesOf(backlog), ['new', 'discard'])
})

test('closed-elsewhere ask never sends by itself', () => {
  const msg = r.closedElsewhereAsk({ cardId: 'ask1', thread: K7, reason: 'answeredPc', answer: 'Nur inaktive', at: Date.UTC(2026, 11, 8, 13, 31), timeZone: TZ })
  assert.equal(msg.text, '#K7 Login-Refactor: schon am PC beantwortet („Nur inaktive“, 14:31).\nTrotzdem als neue Nachricht an #K7 Login-Refactor senden?')
  assert.deepEqual(choicesOf(msg), ['send', 'discard'])
  assert.equal(r.closedElsewhereAsk({ cardId: 'a', thread: K7, reason: 'expired' }).text.split('\n')[0], '#K7 Login-Refactor: Die Frage ist abgelaufen.')
  assert.equal(r.closedElsewhereAsk({ lang: 'en', cardId: 'a', thread: K7, reason: 'runEnded' }).text.split('\n')[0], '#K7 Login-Refactor: The run has already ended.')
})

test('ForceReply prompt has no buttons and a placeholder within 64 characters', () => {
  const msg = r.forceReplyPrompt({ thread: K7, purpose: 'answer' })
  assert.equal(msg.text, '✏️ Deine Antwort an #K7 Login-Refactor:')
  assert.deepEqual(msg.reply_markup, { force_reply: true, input_field_placeholder: 'Antwort an #K7 …' })
  const note = r.forceReplyPrompt({ lang: 'en', thread: Q4, purpose: 'note' })
  assert.equal(note.reply_markup.input_field_placeholder, 'Note to #Q4 …')
  assert.ok(r.forceReplyPrompt({ thread: {} }).reply_markup.input_field_placeholder.length <= 64)
})

// ---- overview, status, notices ----------------------------------------------------------------------------------

const M3 = { provider: 'gemini', project: 'Doku', title: 'Suche reparieren', handle: 'M3' }
const rowsOf = msg => (msg.reply_markup?.inline_keyboard ?? []).map(row => row.map(b => b.text))

test('overview: the counts as text, every thread once as a button of its own, the waiting ones first', () => {
  const o = {
    timeZone: TZ, doneToday: 4, quietUntil: Date.UTC(2026, 11, 9, 6, 0),
    waiting: [{ thread: K7, kind: 'question' }, { thread: Q4, kind: 'approval' }],
    working: [{ thread: { ...K7, title: 'Texte aufräumen', handle: 'ZZ', project: 'No project' } }, { thread: { ...K7, title: 'Ferienplan sortieren', handle: 'F2' }, steps: { done: 5, total: 8 } }, { thread: M3, steps: null }],
  }
  const msg = r.overviewCard(o)
  assertMessage(msg, 'overview')
  assert.equal(msg.text, '<b>2 warten auf dich</b> · 3 arbeiten\nHeute fertig: 4 · Ruhezeit bis 07:00')
  assert.deepEqual(rowsOf(msg), [['🟠 Login-Refactor · Frage'], ['🔵 Migration v3 · Freigabe'], ['🟠 Texte aufräumen'], ['🟠 Ferienplan sort… · 5 von 8 fertig'], ['🟣 Suche reparieren · Doku']])
  assert.deepEqual(choicesOf(msg), ['hK7', 'hQ4', 'hZZ', 'hF2', 'hM3'])
  assert.deepEqual(buttonsOf(msg).map(b => b.style), ['primary', 'primary', undefined, undefined, undefined])
  assert.equal(msg.disable_notification, true, 'the overview never rings')
  const under = r.overviewCard({ ...o, pictured: true })
  assert.equal(under.text, '<b>2 warten auf dich</b>\nHeute fertig: 4 · Ruhezeit bis 07:00', 'who works is in the picture')
  assert.deepEqual(rowsOf(under).flat(), ['🟠 Login-Refactor', '🔵 Migration v3', '🟠 Texte aufräumen', '🟠 Ferienplan sortieren', '🟣 Suche reparieren'], 'and so is what for and how far')
  assert.deepEqual([choicesOf(under), buttonsOf(under).map(b => b.style)], [choicesOf(msg), buttonsOf(msg).map(b => b.style)])
  assert.equal(r.overviewCard({ ...o, lang: 'en' }).text, '<b>2 waiting for you</b> · 3 working\nDone today: 4 · Quiet hours until 07:00')
})

test('overview: one, none, and offline', () => {
  assert.equal(r.overviewCard({ waiting: [{ thread: K7, kind: 'plan' }], working: [{ thread: M3 }] }).text, '<b>1 wartet auf dich</b> · 1 arbeitet')
  assert.equal(r.overviewCard({ working: [K7, Q4, M3].map(thread => ({ thread })) }).text, '<b>3 arbeiten</b>')
  const idle = r.overviewCard({ doneToday: 4 })
  assert.equal(idle.text, 'Gerade läuft nichts.\nHeute fertig: 4')
  assert.equal(idle.reply_markup, undefined)
  assert.equal(r.overviewCard({ lang: 'en' }).text, 'Nothing is running right now.')
  const offline = r.overviewCard({ timeZone: TZ, offlineSince: AT_1433, waiting: [{ thread: K7, kind: 'question' }], doneToday: 2 })
  assert.equal(offline.text, '<b>Offline seit 14:33</b>')
  assert.equal(offline.reply_markup, undefined)
  assert.equal(r.overviewCard({ lang: 'en', timeZone: TZ, offlineSince: AT_1433 }).text, '<b>Offline since 14:33</b>')
})

test('overview: five of each kind, the rest counted; a thread without a tag is counted too', () => {
  const many = Array.from({ length: 13 }, (_, k) => ({ thread: { provider: 'codex', title: `Aufgabe ${k}`, handle: `A${k + 10}` } }))
  const o = { waiting: many.slice(0, 6).map(x => ({ ...x, kind: 'question' })), working: many.slice(6) }
  const msg = r.overviewCard(o)
  assert.equal(msg.text, '<b>6 warten auf dich</b> · 7 arbeiten\n+ 3 weitere')
  assert.deepEqual(choicesOf(msg), [10, 11, 12, 13, 14, 16, 17, 18, 19, 20].map(n => `hA${n}`))
  assert.equal(r.overviewCard({ ...o, pictured: true }).text, '<b>6 warten auf dich</b>', 'the picture counts them')
  assert.equal(r.overviewCard({ working: many.slice(0, 6) }).text, '<b>6 arbeiten</b>\n+ 1 weitere')
  assert.equal(r.overviewCard({ working: many.slice(0, 5) }).text, '<b>5 arbeiten</b>')
  assert.equal(r.overviewCard({ working: [{ thread: { ...K7, handle: '' } }] }).text, '<b>1 arbeitet</b>\n+ 1 weitere')
})

test('overview buttons fit a phone line, and two that read alike carry their tag', () => {
  const long = 'Alle alten Session-Tokens beim Anmelden ungültig machen und aufräumen'
  const msg = r.overviewCard({
    waiting: [{ thread: { ...K7, title: 'Sitzungen beim Anmelden im ganzen Laden prüfen' }, kind: 'approval' }],
    working: [{ ...Q4, title: 'Anmeldung im Laden testen', project: 'Ein langer Projektname' }, { ...K7, title: `${long} 2`, handle: 'L2' }, { ...K7, title: `${long} 3`, handle: 'L3' }].map(thread => ({ thread })),
  })
  const labels = buttonsOf(msg).map(b => b.text)
  for (const l of labels) assert.ok(textEm(l) <= LINE_EM + 0.01, l)
  assert.match(labels[0], /^🟠 Sitzungen .*… · Freigabe$/, 'the title gives way, not what it waits for')
  assert.equal(labels[1], '🔵 Anmeldung im Laden testen', 'the project goes before the title is cut')
  assert.match(labels[2], /… · #L2$/)
  assert.match(labels[3], /… · #L3$/)
  const same = { waiting: [{ thread: K7, kind: 'question' }], working: [{ ...K7, title: 'login-refactor', project: 'Doku', handle: 'B8' }, M3, { provider: 'codex', handle: 'X9' }].map(thread => ({ thread })) }
  assert.deepEqual(rowsOf(r.overviewCard(same)).flat(), ['🟠 Login-Refactor · Frage · #K7', '🟠 login-refactor · Doku · #B8', '🟣 Suche reparieren · Doku', '🔵 #X9'])
  assert.deepEqual(rowsOf(r.overviewCard({ ...same, pictured: true })).flat(), ['🟠 Login-Refactor · #K7', '🟠 login-refactor · #B8', '🟣 Suche reparieren', '🔵 #X9'])
})

test('status: the connection, the day in numbers, and what is out of the ordinary', () => {
  const full = { t3State: 'ready', presence: 'away', mode: 'away', quiet: { from: '22:00', to: '07:00', active: true }, waiting: 2, working: 3, doneToday: 4, timeZone: TZ }
  const msg = r.statusCard(full)
  assertMessage(msg, 'status')
  assert.equal(msg.text, '<b>Verbunden</b> · du bist weg\n2 warten · 3 arbeiten · 4 heute fertig\nRuhezeit bis 07:00')
  assert.equal(msg.reply_markup, undefined)
  assert.equal(r.statusCard({ ...full, mode: 'always', mutedUntil: AT_1433, locked: true }).text, [
    '<b>Verbunden</b> · du bist weg', '2 warten · 3 arbeiten · 4 heute fertig', 'Meldet sich immer', 'Ruhezeit bis 07:00', 'Stumm bis 14:33', '🔒 Gesperrt – entsperren geht nur am PC.',
  ].join('\n'))
  assert.equal(r.statusCard({ t3State: 'connecting', presence: 'here', waiting: 1, working: 1, quiet: { from: '22:00', to: '07:00' } }).text, '<b>Verbinde …</b> · du bist am PC\n1 wartet · 1 arbeitet\nRuhezeit 22:00–07:00')
  assert.equal(r.statusCard({ t3State: 'ready', doneToday: 1 }).text, '<b>Verbunden</b>\nNichts offen · 1 heute fertig')
  assert.equal(r.statusCard({ t3State: 'no-access', presence: 'here' }).text, '<b>Kein Zugriff, bitte am PC prüfen</b>\nNichts offen')
  assert.equal(r.statusCard({ lang: 'en', waiting: 1, doneToday: 2 }).text, '<b>Not reachable</b>\n1 waiting · 2 done today')
})

test('status without a picture lists the limits, a line per account and group; an old reading says from when it is', () => {
  const now = Date.UTC(2026, 11, 28, 21, 5)
  const hours = { kind: 'hours', hours: 5, group: null, percent: 38, resetsAt: Date.UTC(2026, 11, 28, 22, 40) }
  const week = { kind: 'week', group: null, percent: 84, resetsAt: Date.UTC(2026, 11, 30, 8) }
  const limits = [
    { driver: 'claudeAgent', provider: 'Claude', account: null, checkedAt: now - 60_000, windows: [hours, week] },
    { driver: 'claudeAgent', provider: 'Claude', account: 'A&B', checkedAt: now - 61 * 60_000, windows: [{ ...hours, percent: 0, resetsAt: null }] },
    { driver: 'antigravity', provider: 'Antigravity', account: null, checkedAt: null, windows: [{ ...hours, group: 'Gemini' }, { ...hours, group: 'Claude and GPT' }, { ...week, group: 'Gemini' }] },
    { driver: 'codex', provider: 'Codex', account: null, checkedAt: now, windows: [{ ...hours, resetsAt: now - 1 }] },
  ]
  const lines = lang => r.statusCard({ lang, timeZone: TZ, now, limits }).text.split('\n').slice(2)
  assert.deepEqual(lines('de'), [
    'Claude: 5 Std. 38 % (neu 23:40), Woche 84 % (neu Mi 09:00)',
    'Claude · A&amp;B: 5 Std. 0 % · Stand 21:04',
    'Antigravity · Gemini: 5 Std. 38 % (neu 23:40), Woche 84 % (neu Mi 09:00)',
    'Antigravity · Claude and GPT: 5 Std. 38 % (neu 23:40)',
  ])
  assert.equal(lines('en')[0], 'Claude: 5 h 38% (resets 23:40), Week 84% (resets Wed 09:00)')
})

test('the chat is called Void Code already: its name stays out of the texts, except where it is the instruction', () => {
  const needed = /^(to\.|pair\.|bot\.|m\.voiceNoModel$)/
  for (const [name, table] of Object.entries({ TEXTS: texts.TEXTS, COMMAND_TEXTS, RESPONDER_TEXTS, SERVICE_TEXTS })) for (const lang of ['de', 'en']) {
    for (const [key, text] of Object.entries(table[lang])) {
      if (!needed.test(key)) assert.doesNotMatch(text, /Void Code/, `${name} ${lang} ${key}`)
      assert.doesNotMatch(text, /✦/, `${name} ${lang} ${key}`)
    }
    for (const msg of [r.welcomeCard({ lang, pcName: 'PC1' }), r.onlineAgain({ lang }), r.onlineAgain({ lang, caughtUp: 2 }), r.overviewCard({ lang }), r.statusCard({ lang }), pairingReply({ kind: 'claimed' }, lang)]) assert.doesNotMatch(msg.text, /✦/)
  }
})

test('stranger notice: silent, name cleaned of tricks and markup', () => {
  const msg = r.strangerNotice({ firstName: '<b>Evil</b>\u202E', lastName: 'Corp', username: 'evil_corp', count: 3 })
  assertMessage(msg, 'stranger')
  assert.equal(msg.text, '👤 Jemand anderes hat deinem Bot geschrieben: &lt;b&gt;Evil&lt;/b&gt; Corp (@evil_corp) (3 Versuche). Ignoriert – nur du kannst ihn nutzen.')
  assert.equal(msg.disable_notification, true)
  assert.match(r.strangerNotice({ username: 'bad name!' }).text, /geschrieben: unbekannt\./)
})

test('welcome, help, takeover, offline, online, away, morning summary, notices', () => {
  const welcome = r.welcomeCard({ pcName: 'DESKTOP-VPEX' })
  assert.equal(welcome.text.split('\n')[0], '<b>Verbunden mit DESKTOP-VPEX</b>')
  assert.match(welcome.text, /\n• Oben steht der Thread, unten Agent und Kürzel\.\n/, 'as the cards are built')
  assert.ok(welcome.text.endsWith('/threads · /status · /hilfe'))
  assert.equal(r.helpCard({ lang: 'de' }).text.split('\n').length, 6)
  assert.equal(r.helpCard({ lang: 'en' }).text.split('\n').length, 6)
  const takeover = r.takeoverAsk({ cardId: 'tk1' })
  assert.match(takeover.text, /✦ Void Code möchte diesen Bot übernehmen/)
  assert.deepEqual(choicesOf(takeover), ['yes', 'no'])
  assert.equal(r.offlineLine({ reason: 'suspend' }).text, '💤 PC schläft. Deine Nachrichten warten.')
  assert.equal(r.offlineLine({ reason: 'suspend' }).disable_notification, true)
  assert.equal(r.offlineLine({ lang: 'en', reason: 'disabled' }).text, '⏻ Telegram Remote is switched off.')
  assert.equal(r.onlineAgain({ caughtUp: 3, expired: true }).text, 'Wieder da – 3 Nachrichten nachgeholt.\nÄltere Nachrichten sind bei Telegram verfallen.')
  assert.equal(r.awayLine({ running: [K7, Q4] }).text, 'Du bist weg · 2 Threads laufen\n🟠 Login-Refactor · #K7\n🔵 Migration v3 · #Q4')
  assert.equal(r.awayLine({ running: [K7, Q4] }).disable_notification, true)
  const morning = r.morningSummary({ open: [{ thread: K7, kind: 'question' }, { thread: Q4, kind: 'question' }], done: [{ thread: K7 }, { thread: Q4 }, { thread: { title: 'API-Docs', handle: 'P2' } }] })
  assert.equal(morning.text, [
    '🌅 Über Nacht: 2 Fragen offen, 3 fertig',
    '🟠 Login-Refactor · Frage · #K7',
    '🔵 Migration v3 · Frage · #Q4',
    '🟠 Login-Refactor · #K7',
    '🔵 Migration v3 · #Q4',
    '⚪ API-Docs · #P2',
  ].join('\n'))
  assert.equal(morning.disable_notification, false, 'the one loud message after quiet hours')
  assert.match(r.morningSummary({ lang: 'en' }).text, /Overnight: nothing new/)
  assert.equal(r.notice({ key: 'c.unknown' }).text, 'Kenne ich nicht · /hilfe')
  assert.equal(r.notice({ lang: 'en', key: 'm.sticker' }).text, 'I can’t pass on stickers – write briefly what you mean.')
  assert.equal(r.notice({ key: 'c.stopSent', params: { who: '#K7 <x>' } }).text, 'Stopp an #K7 &lt;x&gt; geschickt.')
  assert.deepEqual(choicesOf(r.editedNotice({ cardId: 'n1' })), ['send'])
})

// ---- the project rule and line widths ---------------------------------------------------------------------------

test('projectName: T3\'s "No project" and the app\'s own name say nothing, a real project stays', () => {
  for (const name of ['No project', 'no PROJECT', '  No   project ', 'Void Code', 'VOID CODE', 'No\u202E project', '', null, undefined]) {
    assert.equal(r.projectName(name), '', JSON.stringify(name))
  }
  for (const name of ['Webshop', 'Void Code Website', 'No project at all', 'Voidcode']) assert.equal(r.projectName(name), name)
})

test('no card names "No project" or "Void Code" as a project; a real one stays', () => {
  const now = Date.UTC(2026, 11, 8, 12)
  // Every builder that writes about a thread, as one string: its text and its button labels.
  const all = project => {
    const th = { ...K7, project }
    const cards = [
      r.questionCard({ thread: th, cardId: 'c', questions: [TOKENS_QUESTION] }),
      r.approvalCard({ thread: th, cardId: 'c', command: 'ls' }),
      r.planCard({ thread: th, cardId: 'c', markdown: '1. a' }),
      r.doneCard({ thread: th, markdown: 'ok' }),
      r.messageCard({ thread: th, markdown: 'ok' }),
      r.errorCard({ thread: th, message: 'x' }),
      r.limitCard({ thread: th, resetAt: now, now, timeZone: TZ }),
      r.liveCard({ thread: th, startedAt: now, now }),
      r.closedCard({ thread: th, state: 'answered' }),
      r.pinBar({ thread: th }),
      r.switchList({ threads: [th] }),
      r.secretNotice({ thread: th }),
      r.reminderCard({ thread: th }),
      r.receiptPending({ thread: th, cardId: 'c' }),
      r.picker({ cardId: 'c', candidates: [{ thread: th }] }),
      r.overviewCard({ timeZone: TZ, waiting: [{ thread: th, kind: 'question' }], working: [{ thread: th }] }),
      r.doneBatch({ items: [{ thread: th }] }),
      r.awayLine({ running: [th] }),
      r.morningSummary({ open: [{ thread: th, kind: 'plan' }], done: [{ thread: th }] }),
    ].map(m => [m.text, ...buttonsOf(m).map(b => b.text)].join('\n'))
    const long = [...r.fullAnswer({ thread: th, markdown: 'ok' }), ...r.approvalDetails({ thread: th, command: 'ls' })].map(s => s.params.text)
    return [r.identityLine(th), r.metaLine(th), r.threadLabel(th, { project: true }), ...cards, ...long].join('\n---\n')
  }
  const none = all(null)
  for (const project of ['No project', 'Void Code', 'void code']) assert.equal(all(project), none, project)
  assert.notEqual(all('Webshop'), none)
  assert.equal(r.metaLine({ ...K7, project: 'No project' }), '🟠 Claude · #K7')
  assert.equal(r.metaLine(K7), '🟠 Claude · Webshop · #K7')
})

test('textEm and fitEm: emoji and wide scripts count more, a cut never splits a character', () => {
  assert.equal(textEm(''), 0)
  assert.equal(textEm('🟠'), 1.35)
  assert.equal(textEm('👨‍👩‍👧'), 1.35, 'a family is one picture')
  assert.equal(textEm('🇩🇪'), 1.35)
  assert.equal(textEm('修复'), 2)
  assert.ok(textEm('Mmm', { bold: true }) > textEm('Mmm') && textEm('iii') < textEm('mmm'))
  assert.equal(fitEm('kurz', 10), 'kurz')
  for (const text of ['Überarbeite die Anmeldung für alle Mandanten', '😀'.repeat(30), 'W'.repeat(80), '修复登录'.repeat(20)]) {
    const cut = fitEm(text, 9)
    assert.ok(cut.endsWith('…') && textEm(cut) <= 9, cut)
    assert.equal(cut, cut.toWellFormed())
  }
})

test('fitLine keeps a line within LINE_EM, also with a title of 80 characters and emoji', () => {
  const whole = line => textEm(`${line.icon} `) + textEm(line.fitted.title, { bold: line.bold })
    + [...line.fitted.extras, line.tail].filter(Boolean).reduce((w, x) => w + textEm(` · ${x}`), 0)
  const fit = line => {
    const fitted = fitLine(line)
    assert.ok(whole({ ...line, fitted }) <= LINE_EM + 1e-9, JSON.stringify(fitted))
    return fitted
  }
  // A heading: what comes after the title stays, the title gives way.
  for (const title of ['a'.repeat(80), 'W'.repeat(80), '😀'.repeat(80), 'Die 🚀 Anmeldung umbauen und alle Altlasten aufräumen '.repeat(2)]) {
    const head = fit({ icon: '✅', title, bold: true, extras: [{ text: 'fragt nach' }] })
    assert.deepEqual(head.extras, ['fragt nach'])
    assert.ok(head.title.endsWith('…') && head.title.length > 3, head.title)
  }
  // A footer: files go first, then the duration, then the project (shortened first, not below 8 characters).
  const foot = project => fit({ icon: '🟠', title: 'Claude', tail: '#K7', extras: [{ text: project, drop: 1, min: 8 }, { text: '12 min', drop: 2 }, { text: '4 Dateien', drop: 3 }] })
  assert.deepEqual(fit({ icon: '🟠', title: 'Claude', tail: '#K7', extras: [{ text: 'Web', drop: 1, min: 8 }, { text: '3 min', drop: 2 }] }).extras, ['Web', '3 min'])
  assert.deepEqual(foot('Webshop').extras, ['Webshop', '12 min'])
  assert.deepEqual(foot('Webshop Backend').extras, ['Webshop Backend'])
  const long = foot('Internationalisierung der Verwaltungsoberfläche')
  assert.equal(long.title, 'Claude', 'the agent stays')
  assert.equal(long.extras.length, 1)
  assert.match(long.extras[0], /^Internationali.*…$/)
  // Cut to exactly the width that is left: a rounding error must not cut the agent's name as well.
  assert.deepEqual(foot('30rabWn01w Mu20nlcAecatb'), { title: 'Claude', extras: ['30rabWn01w Mu2…'] })
  const tight = fit({ icon: '⚪', title: 'Ein langer Agentname', tail: '#K7', extras: [{ text: 'Internationalisierung', drop: 1, min: 8 }] })
  assert.deepEqual(tight.extras, [], 'under 8 characters it goes')
  assert.deepEqual(fitLine({ title: 'x', extras: [{ text: '' }, undefined] }), { title: 'x', extras: [] })
})

// ---- the whole text of every card: with and without a project, in the chat and in a tab --------------------------

test('every card: thread on top, content, a blank line, agent, project and tag at the bottom', () => {
  const at = Date.UTC(2026, 11, 8, 14, 7)
  const now = Date.UTC(2026, 11, 8, 13, 0)
  const one = [{ question: 'Weiter?', options: [{ label: 'Ja' }] }]
  // name, builder, line 1 in the chat, line 1 in a tab, the lines between (the same in both views unless listed)
  const cards = [
    ['question', o => r.questionCard({ ...o, cardId: 'c', questions: one }), '❓ <b>Login</b>', '❓ Frage', ['Weiter?']],
    ['approval', o => r.approvalCard({ ...o, cardId: 'c', command: 'ls' }), '🔐 <b>Login</b>', '🔐 Freigabe nötig', ['Darf ich diesen Befehl ausführen?', '<pre>ls</pre>']],
    ['plan', o => r.planCard({ ...o, cardId: 'c', markdown: '1. a' }), '📋 <b>Login</b> · Plan · 1 Schritt', '📋 Plan bereit · 1 Schritt', ['1. a']],
    ['done', o => r.doneCard({ ...o, markdown: 'Alles grün.' }), '✅ <b>Login</b>', '✅ Fertig', ['Alles grün.']],
    ['done, text at the PC', o => r.doneCard({ ...o, markdown: 'geheim', detail: 'hint' }), '✅ <b>Login</b>', '✅ Fertig', ['Fertig'], []],
    ['done, asks', o => r.doneCard({ ...o, markdown: 'Noch was?', asksBack: true }), '✅ <b>Login</b> · fragt nach', '✅ Fertig · fragt nach', ['Noch was?']],
    ['message', o => r.messageCard({ ...o, markdown: 'Hallo.' }), '💬 <b>Login</b>', '💬 Nachricht', ['Hallo.']],
    ['message, text at the PC', o => r.messageCard({ ...o, markdown: 'geheim', detail: 'hint' }), '💬 <b>Login</b>', '💬 Nachricht', ['Nachricht'], []],
    ['closed', o => r.closedCard({ ...o, state: 'answered', answer: 'Nur alte', via: 'telegram', at, timeZone: 'UTC' }), '✓ <b>Login</b>', '✓ Beantwortet: „Nur alte“ · 14:07', ['Beantwortet: „Nur alte“ · 14:07'], []],
    ['closed at the PC', o => r.closedCard({ ...o, state: 'approved', via: 'pc' }), '✓ <b>Login</b>', '✓ Erlaubt · am PC', ['Erlaubt · am PC'], []],
    ['error', o => r.errorCard({ ...o, errorClass: 'transport_error' }), '⚠ <b>Login</b> · abgebrochen', '⚠ Fehler', ['Verbindung abgebrochen.']],
    ['limit', o => r.limitCard({ ...o, resetAt: at + 3600_000, now, timeZone: 'UTC' }), '⏸ <b>Login</b> · Limit', '⏸ Limit erreicht', ['Wieder frei ca. 15:07.']],
    ['live', o => r.liveCard({ ...o, startedAt: now - 13 * 60_000, now }), '▶ <b>Login</b> · 13 min', '▶ Läuft · 13 min', []],
  ]
  for (const [name, build, chat, tab, lines, tabLines = lines] of cards) {
    for (const project of ['Web', 'No project', null]) {
      const thread = { provider: 'claudeAgent', project, title: 'Login', handle: 'K7', model: 'Opus' }
      const foot = ['🟠 Claude', project === 'Web' ? 'Web' : '', '#K7'].filter(Boolean).join(' · ')
      const flat = build({ thread })
      assert.equal(flat.text, [chat, ...lines, ...(lines.length ? [''] : []), foot].join('\n'), `${name}, ${project}`)
      assert.equal(findFooterHandle(visible(flat.text)), 'K7', name)
      const topic = build({ thread, view: 'topic' })
      const isCard = !/^(done|message|error|limit)/.test(name)
      const tabFoot = isCard ? '🟠 Claude · Opus · #K7' : '🟠 Claude · Opus'
      assert.equal(topic.text, [tab, ...tabLines, ...(tabLines.length ? [''] : []), tabFoot].join('\n'), `${name} in a tab`)
    }
  }
})

test('the thread\'s tag is the last one in a card, whatever the title and the text hold', () => {
  const thread = { provider: 'codex', project: '#AB', title: 'Fix #CD', handle: 'Q4' }
  const cards = [
    r.doneCard({ thread, markdown: 'Siehe #EF.', durationMs: 60_000, files: { count: 2, additions: 1, deletions: 1, files: [{ name: '#XY' }, { name: '#ZW' }] } }),
    r.approvalCard({ thread, cardId: 'c', command: 'echo "#GH"', reason: '#JK' }),
    r.closedCard({ thread, state: 'answered', answer: '#MN' }),
  ]
  for (const card of cards) assert.equal(findFooterHandle(visible(card.text)), 'Q4', card.text)
  const long = r.fullAnswer({ thread, markdown: 'Absatz #PQ\n\n'.repeat(900) })
  for (const send of long) assert.equal(findFooterHandle(visible(send.params.text ?? send.params.caption)), 'Q4')
})

test('done card: a line for the files, the open task and the meters, how long it took in the footer', () => {
  const thread = { provider: 'claudeAgent', title: 'Login', handle: 'K7' }
  const now = Date.UTC(2026, 11, 28, 21, 5)
  const body = o => r.doneCard({ thread, markdown: 'ok', now, timeZone: 'UTC', ...o }).text.split('\n').slice(2).join('\n')
  const files = (names, additions, deletions, count = names.length) => ({ files: { count, additions, deletions, files: names.map(name => ({ name })) } })
  assert.equal(body({ durationMs: 180_000 }), '\n🟠 Claude · 3 min · #K7')
  assert.equal(body({ view: 'topic', durationMs: 180_000 }), '\n🟠 Claude', 'in a tab the first line says it')
  assert.equal(body(files(['README.md'], 4, 2)), 'README.md geändert (+4 −2)\n\n🟠 Claude · #K7')
  assert.equal(body(files(['login.ts', 'session.ts'], 9, 0)), 'login.ts und session.ts geändert (+9)\n\n🟠 Claude · #K7')
  assert.equal(body(files(['a.ts', 'b.ts', 'c.ts'], 1970, 87)), '3 Dateien geändert (+1.970 −87)\n\n🟠 Claude · #K7')
  assert.equal(body(files(['a.ts'], 1, 1, 2)), '2 Dateien geändert (+1 −1)\n\n🟠 Claude · #K7', 'a name left out: the number, not half the truth')
  assert.equal(body(files([], 0, 0, 1)), '1 Datei geändert\n\n🟠 Claude · #K7')
  assert.equal(body({ files: { ...files(['a.ts'], 1, 0).files, shared: true } }), 'a.ts im Ordner geändert (+1)\n\n🟠 Claude · #K7')
  assert.equal(body({ lang: 'en', ...files(['a.ts'], 1200, 0) }), 'a.ts changed (+1,200)\n\n🟠 Claude · #K7')
  assert.match(body(files([`${'lang'.repeat(20)}.config.mjs`], 1, 0)), /^lang[a-z]+….*config\.mjs geändert/, 'cut in the middle')
  assert.equal(body({ open: { text: 'Anleitung ergänzen', more: 0 } }), 'Noch offen: Anleitung ergänzen\n\n🟠 Claude · #K7')
  assert.equal(body({ open: { text: 'Anleitung ergänzen', more: 2 } }), 'Noch offen: Anleitung ergänzen und 2 weitere\n\n🟠 Claude · #K7')
  const meters = [{ kind: 'context', percent: 41 }, { kind: 'hours', hours: 5, percent: 62, resetsAt: now + 1e6 }, { kind: 'week', percent: 84, resetsAt: Date.UTC(2026, 11, 30, 9) }]
  assert.equal(body({ meters, range: { from: now - 12 * 60_000, to: now } }), '20:53 bis 21:05 · Kontext 41 % · 5 Std. 62 %\nWochenlimit 84 %, neu Mi 09:00\n\n🟠 Claude · #K7')
  assert.equal(body({ lang: 'en', meters }), 'Context 41% · 5 h 62%\nWeekly limit 84%, resets Wed 09:00\n\n🟠 Claude · #K7')
  assert.match(body({ thread: { ...thread, project: 'Ein sehr langer Projektname' }, durationMs: 3 * 3_600_000 }), /🟠 Claude · Ein.*… · 3 h · #K7$/, 'the project gives way, not the duration')
})

test('when a limit starts anew: the time today, the weekday this week, else the date', () => {
  const now = Date.UTC(2026, 11, 28, 12)
  const at = (days, lang) => r.resetText(now + days * 86_400_000, now, { lang, timeZone: 'UTC' })
  assert.deepEqual([at(0), at(1), at(6), at(7), at(12, 'en')], ['neu 12:00', 'neu Di 12:00', 'neu So 12:00', 'neu 04.01. 12:00', 'resets Jan 9 12:00'])
})

test('a table in a text has no frame, and the lead never ends inside it', () => {
  const table = '| # | Preis | Speicher |\n|---|:-:|--:|\n| **Seebox** | 12 € | 50 GB |\n| a \\| b |  | `x` |'
  assert.equal(r.stripMarkdown(`Vorher\n${table}\nNachher`), 'Vorher\n# | Preis | Speicher\nSeebox | 12 € | 50 GB\na | b |  | x\nNachher')
  assert.equal(r.markdownToHtml(`${table}\n\nEnde`), '# | Preis | Speicher\n<b>Seebox</b> | 12 € | 50 GB\na | b |  | <code>x</code>\n\nEnde')
  assert.equal(r.stripMarkdown('```\n| a | b |\n|---|---|\n```'), '| a | b |\n|---|---|', 'a code block stays as it is')
  const thread = { provider: 'codex', title: 'T', handle: 'Q4' }
  const words = 'Danach kommt noch mehr dazu. '.repeat(12)
  const after = r.doneCard({ thread, markdown: `Drei Anbieter verglichen:\n\n${table}\n\n${words}` }).text
  assert.match(after, /^✅ <b>T<\/b>\nDrei Anbieter verglichen:\n<blockquote expandable># \| Preis \| Speicher\nSeebox/)
  const first = r.doneCard({ thread, markdown: `${table}\n\n${words}` }).text
  assert.match(first, /^✅ <b>T<\/b>\n<blockquote expandable># \| Preis/)
})

test('lists name one thread per line, cut to the width of a phone', () => {
  const thread = { provider: 'codex', title: 'Eine sehr lange Aufgabe, die niemals in eine Zeile passt', project: 'Backend', handle: 'Q4' }
  const running = Array.from({ length: 7 }, () => thread)
  const away = r.awayLine({ running }).text.split('\n')
  assert.equal(away[0], 'Du bist weg · 7 Threads laufen')
  assert.equal(away.length, 7)
  assert.equal(away.at(-1), '+ 2 weitere')
  for (const line of [away[1], r.doneBatch({ items: [{ thread, durationMs: 3_600_000 }] }).text.split('\n')[1]]) {
    assert.match(line, /^🔵 Eine sehr.*… · .*#Q4$/)
    assert.ok(textEm(line) <= LINE_EM, `${textEm(line)}: ${line}`)
  }
  assert.equal(r.awayLine({ running: [{ provider: 'codex', handle: 'Q4' }] }).text.split('\n')[1], '🔵 Codex · #Q4')
})

// ---- every builder, both languages, hostile input ---------------------------------------------------------------

test('every card stays valid and within limits with hostile, huge input in both languages', () => {
  const evil = `<script>&amp;"\u202E\u0000\uD800${'😀'.repeat(50)}${'x'.repeat(6000)}`
  const thread = { provider: evil, agent: evil, project: evil, title: evil, handle: 'Z9', model: evil }
  const now = Date.UTC(2026, 11, 8, 12)
  for (const lang of ['de', 'en']) {
    const cards = {
      question: r.questionCard({ lang, thread, cardId: 'c', questions: [{ question: evil, header: evil, multiSelect: true, options: Array.from({ length: 20 }, () => ({ label: evil, description: evil })) }, { question: evil }], answers: [evil], selected: [1] }),
      approval: r.approvalCard({ lang, thread, cardId: 'c', requestKind: 'command', command: evil, cwd: evil, reason: evil, prompt: evil, files: [{ path: evil }], appName: evil }),
      plan: r.planCard({ lang, thread, cardId: 'c', markdown: `1. ${evil}\n${evil}` }),
      done: r.doneCard({ lang, thread, markdown: evil, detail: 'full', durationMs: 1e7, files: { count: 1, additions: 3, deletions: 1, files: [{ name: evil }] }, open: { text: evil, more: 2 }, meters: [{ kind: 'context', percent: 99 }, { kind: 'other', label: evil, percent: 12 }], now }),
      message: r.messageCard({ lang, thread, markdown: evil }),
      error: r.errorCard({ lang, thread, message: evil, errorClass: 'provider_error' }),
      limit: r.limitCard({ lang, thread, resetAt: now + 1e8, now }),
      closed: r.closedCard({ lang, thread, state: 'answered', answer: evil, via: 'telegram', at: now }),
      secret: r.secretNotice({ lang, thread }),
      reminder: r.reminderCard({ lang, thread, what: 'question' }),
      pending: r.receiptPending({ lang, thread, cardId: 'c', reason: 'only' }),
      decision: r.receiptDecision({ lang, thread, cardId: 'c', decision: 'decline' }),
      delivered: r.receiptDelivered({ lang, thread, cardId: 'c', mode: 'started' }),
      final: r.receiptFinal({ lang, thread, cardId: 'c', state: 'failed' }),
      picker: r.picker({ lang, cardId: 'c', excerpt: evil, candidates: [{ thread, badge: 'running' }] }),
      ask: r.closedElsewhereAsk({ lang, cardId: 'c', thread, reason: 'answeredPc', answer: evil, at: now }),
      force: r.forceReplyPrompt({ lang, thread, purpose: 'reply' }),
      overview: r.overviewCard({ lang, waiting: Array.from({ length: 12 }, () => ({ thread, kind: 'plan' })), working: [{ thread }, { thread, steps: { done: 1, total: 99 } }] }),
      status: r.statusCard({ lang, t3State: 'no-access', presence: 'here', mode: 'followed', now, limits: [{ provider: evil, account: evil, checkedAt: 1, windows: [{ kind: 'other', label: evil, group: evil, percent: 1 }] }] }),
      stranger: r.strangerNotice({ lang, firstName: evil, lastName: evil, username: evil }),
      welcome: r.welcomeCard({ lang, pcName: evil }),
      batch: r.doneBatch({ lang, items: Array.from({ length: 14 }, () => ({ thread, durationMs: 1 })) }),
      away: r.awayLine({ lang, running: Array.from({ length: 9 }, () => thread) }),
      morning: r.morningSummary({ lang, open: Array.from({ length: 10 }, () => ({ thread, kind: 'approval' })), done: Array.from({ length: 10 }, () => ({ thread })) }),
      takeover: r.takeoverAsk({ lang, cardId: 'c' }),
      online: r.onlineAgain({ lang, caughtUp: 1 }),
    }
    for (const [name, msg] of Object.entries(cards)) {
      assertMessage(msg, `${lang} ${name}`)
      assert.doesNotMatch(msg.text, /<script|\u202E|\u0000/, `${lang} ${name}`)
      assert.equal(msg.text, msg.text.toWellFormed(), `${lang} ${name}`)
      for (const b of buttonsOf(msg)) assert.ok([...b.text].length <= 48, `${lang} ${name} button`)
    }
    for (const send of [...r.fullAnswer({ lang, thread, markdown: evil.repeat(3) }), ...r.approvalDetails({ lang, thread, command: evil, prompt: evil })]) {
      const body = send.params.text ?? send.params.caption
      assert.ok(body.length <= (send.method === 'sendDocument' ? r.CAPTION_LIMIT : r.TEXT_LIMIT))
      assertTelegramHtml(body, `${lang} ${send.method}`)
    }
  }
})
