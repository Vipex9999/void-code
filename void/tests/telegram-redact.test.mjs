// Secrets never leave the PC with a Telegram message (lib/redact.mjs): which spellings are hidden, which ordinary
// sentences stay readable, and that every card, button, picture and tab name passes through it.
//   node --test void/tests/telegram-redact.test.mjs
import './lib/isolate.mjs'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { MASK, publicText, redactSecrets, shownAnswer } from '../features/telegram/lib/redact.mjs'
import { redactQuestions } from '../features/telegram/lib/notifier.mjs'
import * as render from '../features/telegram/lib/render.mjs'
import { cardSvg } from '../features/telegram/lib/cardimage.mjs'
import { topicName } from '../features/telegram/lib/topics.mjs'
import { speechText } from '../features/telegram/lib/voice.mjs'
import { openStore } from '../features/telegram/lib/store.mjs'
import { createResponder } from '../features/telegram/lib/responder.mjs'
import { createCommands } from '../features/telegram/lib/commands.mjs'

/** [text, what goes out] */
const HIDDEN = [
  ["Passwort: hunter2", "Passwort: ••••"],
  ["Passwort: sommer", "Passwort: ••••"],
  ["passwort:sommer", "passwort:••••"],
  ["PASSWORT: sommer", "PASSWORT: ••••"],
  ["Kennwort = geheim77", "Kennwort = ••••"],
  ["**Passwort**: hunter2", "**Passwort**: ••••"],
  ["**Passwort:** hunter2", "**Passwort:** ••••"],
  ["**Passwort:** `hunter2`", "**Passwort:** `••••`"],
  ["`password`: hunter2", "`password`: ••••"],
  ["`password`: `hunter2`", "`password`: `••••`"],
  ["__Kennwort__: hunter2", "__Kennwort__: ••••"],
  ["*Passwort:* hunter2", "*Passwort:* ••••"],
  ["- **WLAN-Passwort:** kaffee-tasse", "- **WLAN-Passwort:** ••••"],
  ["Admin-Passwort: hunter2", "Admin-Passwort: ••••"],
  ["Datenbankpasswort: hunter2", "Datenbankpasswort: ••••"],
  ["DB_PASSWORT=hunter2", "DB_PASSWORT=••••"],
  ["PASSWORD_PROD=hunter2", "PASSWORD_PROD=••••"],
  ["passwort2: hunter2", "passwort2: ••••"],
  ["\"passwort\": \"hunter2\"", "\"passwort\": \"••••\""],
  ["\"password\": \"mein geheimes wort\"", "\"password\": \"••••\""],
  ["password: ab,cd;ef", "password: ••••"],
  ["Passwort (neu): hunter2", "Passwort (neu): ••••"],
  ["Passwort für den Admin: hunter2", "Passwort für den Admin: ••••"],
  ["Passwort für Admin: sommer", "Passwort für Admin: ••••"],
  ["Password for admin: summer", "Password for admin: ••••"],
  ["Das Passwort lautet hunter2", "Das Passwort lautet ••••"],
  ["Das Passwort lautet: sommer", "Das Passwort lautet: ••••"],
  ["Das Passwort lautet jetzt „sommer“.", "Das Passwort lautet jetzt „••••“."],
  ["Dein neues Kennwort lautet **sommer**", "Dein neues Kennwort lautet **••••**"],
  ["Das Passwort ist hunter2.", "Das Passwort ist ••••."],
  ["Das Passwort ist \"sommer\".", "Das Passwort ist \"••••\"."],
  ["Das Passwort für den Server ist hunter2", "Das Passwort für den Server ist ••••"],
  ["The password is hunter2", "The password is ••••"],
  ["Passwort → hunter2", "Passwort → ••••"],
  ["Passwort - hunter2", "Passwort - ••••"],
  ["Passwort hunter2", "Passwort ••••"],
  ["mit dem Passwort „sommer“ anmelden", "mit dem Passwort „••••“ anmelden"],
  ["Passwort auf hunter2 geändert", "Passwort auf •••• geändert"],
  ["password changed to hunter2", "password changed to ••••"],
  ["Passwort:\nhunter2", "Passwort:\n••••"],
  ["Passwort:\n\n```\nsommer\n```", "Passwort:\n\n```\n••••\n```"],
  ["### Passwort\n`sommer`", "### Passwort\n`••••`"],
  ["**Passwort**\n\nhunter2", "**Passwort**\n\n••••"],
  ["Passwort: \"Sommer 2024\"", "Passwort: \"••••\""],
  ["Passwort: Sommer 2024!", "Passwort: •••• ••••"],
  ["Passwort: neu hunter2", "Passwort: neu ••••"],
  ["Passwort: max/hunter2", "Passwort: ••••"],
  ["Benutzer/Passwort: max / hunter2", "Benutzer/Passwort: max / ••••"],
  ["PIN: 4711", "PIN: ••••"],
  ["PIN 4711", "PIN ••••"],
  ["Die PIN lautet 4711", "Die PIN lautet ••••"],
  ["PIN ist 0815", "PIN ist ••••"],
  ["SIM-PIN: 12 34", "SIM-PIN: ••••"],
  ["**PIN**: `4711`", "**PIN**: `••••`"],
  ["PUK: 12345678", "PUK: ••••"],
  ["TAN: 123-456", "TAN: ••••"],
  ["CVV: 123", "CVV: ••••"],
  ["Bestätigungscode: 482913", "Bestätigungscode: ••••"],
  ["Sicherheitscode: 482913", "Sicherheitscode: ••••"],
  ["2FA-Code: 482 913", "2FA-Code: ••••"],
  ["PIN-Code: 4711", "PIN-Code: ••••"],
  ["pin: 4711", "pin: ••••"],
  ["API-Schlüssel: abcdef", "API-Schlüssel: ••••"],
  ["Api-Schluessel: abcdef", "Api-Schluessel: ••••"],
  ["API-Schlu\u0308ssel: abcdef", "API-Schlu\u0308ssel: ••••"],
  ["**API-SCHLÜSSEL:** abcdef", "**API-SCHLÜSSEL:** ••••"],
  ["Geheimschlüssel = abcdef", "Geheimschlüssel = ••••"],
  ["Zugangsschlüssel lautet abcdef", "Zugangsschlüssel lautet ••••"],
  ["Lizenzschlüssel: AAAA-BBBB", "Lizenzschlüssel: ••••"],
  ["**API-Key**: abcdef", "**API-Key**: ••••"],
  ["`token`: abcdef", "`token`: ••••"],
  ["Zugangstoken: abcdef", "Zugangstoken: ••••"],
  ["**Client Secret:** abcdef", "**Client Secret:** ••••"],
  ["Zugangsdaten: max / hunter2", "Zugangsdaten: max / ••••"],
  ["Zugangsdaten: max:hunter2", "Zugangsdaten: ••••"],
  ["Zugangsdaten: Benutzer max, Passwort hunter2", "Zugangsdaten: Benutzer max, Passwort ••••"],
  ["Anmeldedaten: max hunter2", "Anmeldedaten: max ••••"],
  ["Passphrase: correct horse battery staple", "Passphrase: ••••"],
  ["Seed-Phrase: correct horse battery staple", "Seed-Phrase: ••••"],
  ["| Passwort | hunter2 |", "| Passwort | •••• |"],
  ["| **Passwort** | sommer |", "| **Passwort** | •••• |"],
  ["| `password` | `hunter2` |", "| `password` | •••• |"],
  ["| Benutzer | max |\n| Kennwort | sommer |", "| Benutzer | max |\n| Kennwort | •••• |"],
  ["| Feld | Wert |\n|---|---|\n| Passwort | sommer |\n| Port | 8080 |", "| Feld | Wert |\n|---|---|\n| Passwort | •••• |\n| Port | 8080 |"],
  ["| Benutzer | Passwort |\n|---|---|\n| max | sommer |\n| eva | winter |", "| Benutzer | Passwort |\n|---|---|\n| max | •••• |\n| eva | •••• |"],
  ["Benutzer | Passwort\n--- | ---\nmax | sommer", "Benutzer | Passwort\n--- | ---\nmax | ••••"],
  ["| Dienst | PIN | Ort |\n|:--|:-:|--:|\n| Tür | 4711 | Keller |", "| Dienst | PIN | Ort |\n|:--|:-:|--:|\n| Tür | •••• | Keller |"],
  ["| API-Schlüssel | abcdef |", "| API-Schlüssel | •••• |"],
  ["| Passwort: | sommer |", "| Passwort: | •••• |"],
  ["| Passwort | hunter2 |\n|---|---|\n| Benutzer | max |", "| Passwort | •••• |\n|---|---|\n| Benutzer | max |"],
  ["| WLAN | Passwort für Gäste |\n|---|---|\n| Gast | `kaffee und kuchen` |", "| WLAN | Passwort für Gäste |\n|---|---|\n| Gast | •••• |"],
  ["<td>Passwort</td><td>sommer</td>", "<td>Passwort</td><td>••••</td>"],
  ["<b>Passwort</b>: sommer", "<b>Passwort</b>: ••••"],
  ["| Zugangsdaten | max / sommer |", "| Zugangsdaten | •••• |"],
  ["|Passwort|som\\|mer|", "|Passwort|••••|"],
  ["mysql --password geheim", "mysql --password ••••"],
  ["app --api-key abcdef", "app --api-key ••••"],
  ["curl -u max:hunter2 https://x.de", "curl -u max:•••• https://x.de"],
  ["Passwort: hunter2, Benutzer: max", "Passwort: ••••, Benutzer: max"],
  ["Passwort:\r\nsommer\r\n", "Passwort:\r\n••••\r\n"],
  ["Passwort\thunter2", "Passwort\t••••"],
  ["Passwort: geheim (bitte ändern)", "Passwort: •••• (bitte ändern)"],
  ["- Passwort: sommer\n- Port: 8080", "- Passwort: ••••\n- Port: 8080"],
  ["> Passwort: sommer", "> Passwort: ••••"],
  ["password: \"it's me\"", "password: \"••••\""],
  ["passwort_neu: sommer", "passwort_neu: ••••"],
  ["Mein Passwort lautet sommer und die PIN 4711", "Mein Passwort lautet •••• und die PIN ••••"],
  ["Passwörter: sommer, winter", "Passwörter: ••••, ••••"],
  ["PasswortHash: abcdef", "PasswortHash: ••••"],
  ["Dein Passwort ist: sommer", "Dein Passwort ist: ••••"],
  ["Das neue Passwort heißt sommer", "Das neue Passwort heißt ••••"],
  ["Passwort zurückgesetzt: hunter2", "Passwort zurückgesetzt: ••••"],
  ["Passwort geändert in hunter2", "Passwort geändert in ••••"],
  ["Passwort (hunter2)", "Passwort (••••)"],
  ["PIN (4711)", "PIN (••••)"],
  ["Passwort (Admin): sommer", "Passwort (Admin): ••••"],
  ["Your new password is now: summer", "Your new password is now: ••••"],
  ["Kennwort des Servers: sommer", "Kennwort des Servers: ••••"],
  ["PW: sommer", "PW: ••••"],
  ["Admin-PW: hunter2", "Admin-PW: ••••"],
  ["DB_PASS=sommer", "DB_PASS=••••"],
  ["Benutzer: max\nPass: hunter2", "Benutzer: max\nPass: ••••"],
  ["WLAN-Schlüssel: 8347-2938-1111", "WLAN-Schlüssel: ••••"],
  ["WPA2-Key: kaffee-tasse", "WPA2-Key: ••••"],
  ["Login: admin / hunter2!", "Login: admin / ••••"],
  ["Login mit `admin` / `hunter2`", "Login mit `admin` / `••••`"],
  ["Passwort auf \"blauer Elefant\" geändert", "Passwort auf \"••••\" geändert"],
  ["<password>sommer</password>", "<password>••••</password>"],
  ["redis://:hunter2@host:6379", "redis://:••••@host:6379"],
  ["Authorization: Basic YWRtaW46Z2Vo", "Authorization: Basic ••••"],
  ["sshpass -p sommer ssh max@host", "sshpass -p •••• ssh max@host"],
  ["mysqldump -u root -psommer shop", "mysqldump -u root -p•••• shop"],
  ["Wiederherstellung: 123456-234567-345678-456789-567890-678901-789012-890123", "Wiederherstellung: ••••"],
  // Signs nobody sees, which the phone leaves out as well.
  ["Pass\u00adwort: sommer", "Passwort: ••••"],
  ["Pass\u200bwort\u200b: sommer", "Passwort: ••••"],
  // Tables as agents write them: with an emoji, with a column between the name and its value.
  ["| Feld | Wert |\n|---|---|\n| Benutzer | max |\n| 🔑 Passwort | sommer |", "| Feld | Wert |\n|---|---|\n| Benutzer | max |\n| 🔑 Passwort | •••• |"],
  ["| Name | Zweck | Wert |\n|---|---|---|\n| DB_PASSWORD | Datenbank | sommer |", "| Name | Zweck | Wert |\n|---|---|---|\n| DB_PASSWORD | Datenbank | •••• |"],
  ["| Name | PW |\n|---|---|\n| max | sommer |", "| Name | PW |\n|---|---|\n| max | •••• |"],
]

const READABLE = [
  "Das Passwort-Feld ist jetzt breiter",
  "Passwort vergessen? Seite gebaut",
  "Das Passwort-Feld: 300px breit",
  "Passwortfeld: breiter",
  "Passwort-Reset: fertig",
  "Das Passwort ist falsch",
  "Das Passwort ist jetzt Pflicht.",
  "Das Passwort muss mindestens 12 Zeichen haben",
  "Passwort: mindestens 12 Zeichen",
  "Passwort: Das Feld ist jetzt breiter",
  "Passwort: Pflichtfeld",
  "Passwort: geändert",
  "Passwort: fehlt",
  "Passwort: siehe Tresor",
  "Passwort zurücksetzen",
  "Passwort ändern und Abmelden getestet",
  "Passwort und PIN werden nicht gespeichert",
  "Wie lautet das Passwort?",
  "Der Token-Verbrauch sinkt um 12 %",
  "Token: 12 %",
  "**Tokens:** 12.345",
  "| Modell | Tokens |\n|---|---|\n| Opus | 12.345 |",
  "| Modell | Token |\n|---|---|\n| Opus | 12.345 |",
  "| Seite | Passwort |\n|---|---|\n| Login | ja |\n| Profil | ✅ |\n| Reset | – |",
  "| Bereich | Änderung |\n|---|---|\n| Passwort | Feld ist jetzt breiter |\n| Login | neu |",
  "| Spalte | Typ |\n|---|---|\n| password | varchar(255) |\n| token | text |",
  "| Passwort | geändert |",
  "GPIO-Pin: 13",
  "Pin 13 am Stecker",
  "pin: 5",
  "Spin: 4711",
  "Die Tanne: 1234",
  "Der Schlüssel: Geduld",
  "Schlüssel: Wert",
  "Datei passwort.txt gelesen",
  "passwort: string",
  "passwort?: string",
  "if (passwort === eingabe) {",
  "const passwort = getPasswort()",
  "token => verify(token)",
  "Passwort: src/login.ts",
  "Passwort per bcrypt gehasht",
  "Passwort mit SHA256 gehasht",
  "Passwort mit Argon2id gehasht",
  "Passwort-Manager eingebaut",
  "Das Passwort wird nicht mehr im Klartext gespeichert",
  "Neue Seite: Passwort vergessen",
  "Passwort-Länge auf 12 erhöht",
  "Passwort auf 12 Zeichen verlängert",
  "Passwort: Reset per Link",
  "\"Passwort: \" + wert",
  "`Passwort: ${wert}`",
  "Zugangsdaten liegen im Tresor",
  "Zugangsdaten: liegen im Tresor",
  "PIN-Eingabe: 4 Stellen",
  "PIN: 4-stellig",
  "PIN: 4 Stellen",
  "Die PIN hat jetzt 6 Ziffern",
  "Passwort für Gäste: geändert",
  "Password reset page built",
  "The password field is wider now",
  "The password is required",
  "Forgot password? Page built",
  "Passwort (optional)",
  "Passwort:\n\n- Feld ist breiter\n- Knopf ist neu",
  "### Passwort\nDas Feld ist breiter.",
  "Passwort\nBenutzer",
  "secretary: Anna",
  "Kennwörter: gehasht",
  "API-Schlüssel fehlt",
  "API-Schlüssel: fehlt",
  "| Secret | Zweck |\n|---|---|\n| STRIPE_KEY | Zahlung |",
  "use the --token flag",
  "Fortschritt: 4711 Zeilen",
  "Passwort 2. Versuch",
  "Kontrast 4711",
  "Schritt 3: Passwort prüfen",
  "Passwort-Test: 12 von 12 grün",
  "Zugangscode-Seite: fertig",
  "Passwort geändert: Seite neu gebaut",
  "Das Passwort ist jetzt überall gleich",
  "Password handling is done: page built",
  "Passwort ist jetzt: Pflicht",
  "Passwort (min. 12 Zeichen)",
  "Passwort (Pflichtfeld)",
  "Änderungen am Passwort: Feld breiter, Knopf neu",
  "Das Passwort heißt jetzt anders",
  "Pass: 903, Fail: 0",
  "PASS void/tests/readme.test.mjs",
  "pass: alle Tests grün",
  "FILES_PER_PASS = 5000",
  "Login: https://example.com/anmelden",
  "Login mit Google / GitHub",
  "User: build/VoidCode2.apk",
  "Der Bypass: 12345a",
  "The token went to `~/.void/data2` in the VM",
  "👩\u200d💻 arbeitet am Pass\u00adwort-Feld",
]

/** Keys known by their own shape, in any sentence. */
const SHAPES = [
  'export OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456',
  'curl -H "Authorization: Bearer abcdefghijklmnop1234567890"',
  'git clone https://user:hunter2secret@github.com/x/y.git',
  'DB_PASSWORD=correct-horse-battery',
  '{"client_secret": "s3cr3t-value"}',
  `token ${['123456789', 'AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'].join(':')} in the url`,
  'ghp_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ',
  '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
  'AKIAIOSFODNN7EXAMPLE',
]

describe('what is hidden', () => {
  for (const [text, out] of HIDDEN) {
    test(JSON.stringify(text), () => {
      const r = redactSecrets(text)
      assert.equal(r.text, out)
      assert.equal(r.redacted, true)
      assert.ok(out.includes(MASK))
      assert.deepEqual(redactSecrets(out).text, out, 'a second pass changes nothing')
    })
  }
  test('keys with a shape of their own', () => {
    for (const text of [...SHAPES, `whsec_${'a1'.repeat(16)}`, `gsk_${'a1'.repeat(20)}`, `xai-${'a1'.repeat(20)}`]) {
      const r = redactSecrets(text)
      assert.ok(r.redacted && r.text.includes(MASK), text)
    }
    assert.equal(redactSecrets('DB_PASSWORD=correct-horse-battery').text, 'DB_PASSWORD=••••')
    assert.equal(redactSecrets('git clone https://user:hunter2@github.com/x.git').text, 'git clone https://user:••••@github.com/x.git')
  })
  test('long texts: one answer of a megabyte does not hold up the bot', () => {
    for (const text of ['Passwort '.repeat(1e5), 'Passwort: '.repeat(1e5), '| Passwort | x '.repeat(6e4), '| Passwort | xyz1 |\n'.repeat(3e4), 'a.b-'.repeat(25e4), `Passwort${' '.repeat(1e6)}`, 'Passwort:\n'.repeat(1e5), 'login: a'.repeat(1e5), 'a_pass='.repeat(1e5), '<password>x'.repeat(1e5), 'mysql -p '.repeat(1e5), 'Authorization: '.repeat(6e4), 'Pass\u200bwort '.repeat(1e5)]) {
      const from = performance.now()
      redactSecrets(text)
      // Takes well under a second; a pattern that goes over the text again for every hit would take minutes.
      assert.ok(performance.now() - from < 15_000, JSON.stringify(text.slice(0, 20)))
    }
  })
})

describe('what stays readable', () => {
  for (const text of [...READABLE, 'function login(token: string) {}', 'password: ${DB_PASSWORD}', 'max_tokens=1000 and tokens: 5', 'npm run db:migrate -- --env=staging', 'Die Suche indexiert jetzt auch Unterseiten; alle 38 Tests grün.']) {
    test(JSON.stringify(text), () => {
      assert.deepEqual(redactSecrets(text), { text, redacted: false })
    })
  }
  test('nothing in, nothing out', () => {
    for (const v of [null, undefined, '']) assert.deepEqual([redactSecrets(v), publicText(v)], [{ text: '', redacted: false }, ''])
  })
})

// ---- every way out ------------------------------------------------------------------------------------------------

const LEAK = /hunter2|sommer77/
const TITLE = 'Passwort: hunter2 einbauen'
const thread = { provider: 'claudeAgent', title: TITLE, project: 'Kennwort = sommer77', handle: 'K7', model: 'claude-opus-5-5' }
const clean = (what, name) => {
  const s = typeof what === 'string' ? what : JSON.stringify(what)
  assert.ok(!LEAK.test(s), `${name}: ${s}`)
  return s
}

describe('every card, button, picture and tab', () => {
  const T0 = Date.UTC(2026, 11, 8, 12)
  const views = ['flat', 'topic']
  const questions = [
    { header: '**PIN**: 4711', question: 'Passwort: hunter2 behalten?', options: [{ label: 'Kennwort: sommer77', description: 'Passwort lautet hunter2', value: 'Kennwort: sommer77' }, { label: 'Nein' }] },
    { question: 'Und die `password`: hunter2?' },
  ]

  test('titles and projects, wherever a thread is named', () => {
    const list = [{ thread, kind: 'question', since: T0 }]
    for (const lang of ['de', 'en']) {
      for (const view of views) {
        const o = { lang, thread, view, cardId: '1' }
        const cards = {
          identityLine: render.identityLine(thread, view),
          metaLine: render.metaLine(thread, { view, isCard: true }),
          live: render.liveCard({ ...o, startedAt: T0, now: T0 + 60_000 }),
          question: render.questionCard({ ...o, questions: [{ question: 'Weiter?' }] }),
          approval: render.approvalCard({ ...o, command: 'npm test' }),
          details: render.approvalDetails({ ...o, command: 'npm test' }),
          plan: render.planCard({ ...o, markdown: '1. A' }),
          closed: render.closedCard({ ...o, state: 'answered', answer: 'ja' }),
          secret: render.secretNotice(o),
          reminder: render.reminderCard(o),
          done: render.doneCard({ ...o, markdown: 'Fertig.' }),
          message: render.messageCard({ ...o, markdown: 'Fertig.' }),
          full: render.fullAnswer({ ...o, markdown: 'Fertig.' }),
          file: render.fullAnswer({ ...o, markdown: 'Fertig. '.repeat(4000) }),
          batch: render.doneBatch({ lang, items: [{ thread }] }),
          error: render.errorCard({ ...o, message: 'x' }),
          limit: render.limitCard(o),
          pending: render.receiptPending({ ...o, reason: 'only' }),
          decision: render.receiptDecision({ ...o, decision: 'accept' }),
          delivered: render.receiptDelivered({ ...o, mode: 'queued' }),
          sure: render.receiptSure(o),
          final: render.receiptFinal({ ...o, state: 'failed' }),
          picker: render.picker({ ...o, candidates: [{ thread }] }),
          closedAsk: render.closedElsewhereAsk({ ...o, reason: 'answeredPc' }),
          prompt: render.forceReplyPrompt(o),
          pin: render.pinBar(o),
          switch: render.switchList({ lang, threads: [thread] }),
          overview: render.overviewCard({ lang, waiting: list, working: [{ thread, steps: { done: 1, total: 2 } }] }),
          away: render.awayLine({ lang, running: [thread] }),
          morning: render.morningSummary({ lang, open: list, done: [{ thread }] }),
          tab: topicName(thread),
          overviewPicture: cardSvg({ kind: 'board', lang, now: T0, waiting: list, working: [{ thread }] }).svg,
        }
        for (const [name, card] of Object.entries(cards)) clean(card, `${name} ${lang} ${view}`)
      }
    }
    assert.match(render.pinBar({ thread }).text, /Passwort: •••• einbauen/, 'the rest of the title stays')
  })

  test('the tasks of the live card; with "Inhalt bleibt am PC" none of them, only how far they are', () => {
    const steps = [{ text: 'Passwort: hunter2 setzen', status: 'completed' }, { text: '| PIN | 4711 |', status: 'running' }, { text: 'Passwort-Feld breiter machen', status: 'pending' }]
    const card = clean(render.liveCard({ thread, now: T0, steps }).text, 'tasks')
    assert.ok(!card.includes('4711'))
    assert.match(card, /✓ Passwort: •••• setzen/)
    assert.match(card, /◦ Passwort-Feld breiter machen/)
    const hint = render.liveCard({ thread, now: T0, steps, stepTexts: false }).text
    assert.match(hint, /Schritt 2 von 3/)
    assert.ok(!/setzen|breiter/.test(hint))
  })

  test('questions: text, options and earlier answers; what an option sends back stays as it is', () => {
    for (const step of [0, 1]) {
      const card = render.questionCard({ thread, cardId: '1', questions, step, answers: ['Passwort: hunter2'] })
      assert.ok(!clean(card, 'question').includes('4711'))
    }
    assert.equal(questions[0].options[0].value, 'Kennwort: sommer77')
    const r = redactQuestions(questions)
    assert.equal(r.redacted, true)
    clean(r.questions.map(q => [q.header, q.question, q.options.map(o => [o.label, o.description])]), 'redactQuestions')
  })

  test('an approval with a secret in any part never offers Allow, whoever built the card', () => {
    const parts = { command: 'login --password hunter2', prompt: 'Passwort: hunter2', cwd: 'C:/x?token=hunter2', reason: 'Kennwort lautet sommer77', appName: 'token=hunter2', files: [{ path: 'password=hunter2.txt' }] }
    const allow = card => card.reply_markup.inline_keyboard.flat().some(b => render.decodeCallback(b.callback_data).choice === 'accept')
    assert.equal(allow(render.approvalCard({ thread, cardId: '1', command: 'npm test' })), true)
    for (const [part, value] of Object.entries(parts)) {
      const o = { thread, cardId: '1', command: 'npm test', [part]: value }
      const card = render.approvalCard(o)
      clean(card, part)
      assert.equal(allow(card), false, part)
      clean(render.approvalDetails(o), `${part} in full`)
    }
  })

  test('quoted messages and answers', () => {
    clean(render.picker({ cardId: '1', excerpt: 'mein Passwort lautet hunter2', candidates: [] }), 'picker')
    clean(render.voiceEcho({ text: 'Mein Passwort lautet hunter2.' }), 'echo')
    clean(render.closedCard({ thread, state: 'answered', answer: 'Passwort: hunter2' }), 'closed')
    clean(render.closedElsewhereAsk({ thread, cardId: '1', reason: 'answeredPc', answer: 'PW ist egal, Passwort: hunter2' }), 'ask')
  })

  test('the answer to a question about a password is left out, unless the card offered it', () => {
    const ask = [{ question: 'Wie lautet das Passwort?', options: [{ label: 'Keins' }] }]
    assert.equal(shownAnswer(ask, 'sommerwiese'), null)
    assert.equal(shownAnswer(ask, 'Keins'), 'Keins')
    assert.equal(shownAnswer([{ header: 'PIN', question: 'Welche?' }], '0815'), null)
    assert.equal(shownAnswer([{ question: 'Soll das Passwort-Feld breiter werden?' }], 'Ja, etwas'), 'Ja, etwas')
    assert.equal(shownAnswer([{ question: 'Wie viele Token?' }], '5000'), '5000')
    assert.equal(shownAnswer({ command: 'x' }, 'Passwort: hunter2'), 'Passwort: ••••')
    assert.equal(shownAnswer(null, null), null)
  })

  test('the answer to a question about a token is left out when it looks like one', () => {
    const ask = [{ question: 'Welcher Token soll in die Einstellung?', options: [] }]
    assert.equal(shownAnswer(ask, 'abc123def456'), null)
    assert.equal(shownAnswer(ask, 'der alte'), 'der alte')
  })

  test('a hidden secret is read out as such', () => {
    assert.equal(speechText(redactSecrets('Das Passwort lautet hunter2.').text, { lang: 'de' }), 'Das Passwort lautet ausgeblendet.')
    assert.equal(speechText(redactSecrets('The password is hunter2.').text, { lang: 'en' }), 'The password is hidden.')
  })
})

test('the responder and the commands: a question shown again, its next step, its closed card, the ask after it, /threads', async () => {
  const OWNER = 4242
  let t = Date.UTC(2026, 11, 8, 12)
  const clock = { now: () => t, setTimeout: () => 0, clearTimeout: () => {} }
  const store = openStore(':memory:', { clock })
  try {
    store.setOwner({ user_id: OWNER, chat_id: OWNER, name: 'V', paired_via: 'qr' })
    store.ensureThreadLink('t-1', { provider: 'claudeAgent', title_cache: TITLE, project_name: 'Kennwort = sommer77' })
    const items = []
    const outbox = { enqueue: item => items.push(item) }
    const t3 = { state: 'ready', dispatch: async () => ({}), getThreadProjection: async () => ({}) }
    const live = () => ({ status: 'running', last_activity_at: t })
    const responder = createResponder({ store, t3, outbox, clock, lang: 'de', getSnapshot: () => null, live, detail: () => 'summary' })
    const commands = createCommands({ store, t3, responder, outbox, clock, lang: 'de', live, status: () => ({}), imageCards: () => true })
    const steps = [
      { id: 'a', question: 'Passwort: hunter2 behalten?', options: [{ label: 'Ja' }, { label: 'Kennwort: sommer77' }] },
      { id: 'b', question: 'Wie lautet das neue Passwort?' },
    ]
    const { request } = store.openRequest({ thread_id: 't-1', source: 'runtime', t3_request_id: 'rq-1', kind: 'user_input', steps_json: steps, text_answerable: true })
    store.transitionRequest(request.id, 'created', 'open', { card_message_id: 500 })
    const ctx = { chatId: OWNER, updateId: 1, messageId: 7 }
    const target = (choice, updateId) => [{ target: { kind: 'request', requestId: request.id, threadId: 't-1', choice }, level: 1 }, { update_id: updateId, callback_query: { id: `c${updateId}`, from: { id: OWNER }, message: { message_id: 500, chat: { id: OWNER, type: 'private' } }, data: 'x' } }]
    responder.sendCard(request.id, OWNER, { repeat: true })
    assert.equal(items.length, 1)
    await responder.handle(...target({ type: 'button', cardKind: 'q', value: '0:o2' }, 2))
    assert.ok(items.some(i => /Wie lautet das neue Passwort/.test(i.params?.text ?? '')), 'the second step')
    const message = (id, text) => ({ update_id: id, message: { message_id: id, date: t / 1000, chat: { id: OWNER, type: 'private' }, from: { id: OWNER }, text } })
    const typed = { kind: 'request', requestId: request.id, threadId: 't-1', choice: { type: 'text', stepIndex: 1, questionId: 'b', text: 'hunter2' } }
    await responder.handle({ target: typed, level: '2', content: { messageId: 3, kind: 'text', text: 'hunter2', media: [] } }, message(3, 'hunter2'))
    assert.equal(store.getRequest(request.id).resolution_json.answers.b, 'hunter2', 'the agent gets what was typed')
    assert.match(items.findLast(i => i.method === 'editMessageText').params.text, /^✓ .*\nBeantwortet · /, 'closed, without the answer')
    await responder.handle({ target: { kind: 'confirm', reason: 'already_answered', threadId: 't-1', requestId: request.id }, level: '3', content: { messageId: 4, kind: 'text', text: 'noch was', media: [] } }, message(4, 'noch was'))
    assert.ok(items.some(i => /schon beantwortet\./.test(i.params?.text ?? '')), 'the ask, without the answer')
    for (const name of ['threads', 'status']) await commands.handle({ kind: 'command', command: { name, args: '' } }, ctx)
    await commands.handle({ kind: 'command', command: { name: 'callback', cardKind: 'o', value: 'switch' } }, ctx)
    responder.askStop(ctx, ['t-1'])
    assert.ok(items.length > 7)
    assert.ok(items.some(i => i.image?.kind === 'board'))
    // image is what the outbox draws the picture from.
    for (const item of items) clean(item, item.method)
  } finally {
    store.close()
  }
})
