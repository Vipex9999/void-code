// Which T3 words rename-texts.mjs changes (void/text-rules.mjs), in English and in German.
//   node --test void/tests/text-rules.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  leftoverCommand, leftoverT3, mapTranslated, phraseRules, renameCommand, renameCommandInProse, renameCommandsInSource, renameOwnText,
  renameRestOfT3, renameSourceLine, renameText, renameTranslation, UPSTREAM_TEAM,
} from '../text-rules.mjs'

const rename = s => renameText(s, 'Void Code')

test('English: threads, server, data folder, process; the app name as before', () => {
  const cases = {
    'Start a T3 thread': 'Start a thread',
    'Created T3 threads': 'Created threads',
    'Update T3 thread metadata': 'Update thread metadata',
    'Resume agent-owned conversations as T3 threads.': 'Resume agent-owned conversations as threads.',
    'This T3 home is unavailable': 'This Void Code data folder is unavailable',
    'Leave empty to use the T3 home folder.': 'Leave empty to use the Void Code data folder.',
    'The process is not a child of the T3 Server.': 'The process is not a child of the Void Code server.',
    'T3 process': 'Void Code process',
    'T3 system footprint': 'Void Code system footprint',
    'Use T3 desktop for automatic return': 'Use the Void Code desktop app for automatic return',
    'Agents also report T3 Code problems they hit on their own, such as a T3 tool that failed.':
      'Agents also report Void Code problems they hit on their own, such as a Void Code tool that failed.',
    'OpenRouter chooses who runs your model. T3 requests zero data retention;': 'OpenRouter chooses who runs your model. Void Code requests zero data retention;',
    'T3 could not ask for approval here.': 'Void Code could not ask for approval here.',
    'Open T3 Code': 'Open Void Code',
  }
  for (const [from, to] of Object.entries(cases)) assert.equal(rename(from), to)
})

test('German: the hyphenated forms, with articles that fit "Datenordner"', () => {
  const cases = {
    'T3-Thread starten': 'Thread starten',
    'Starten eines T3-Threads abgelehnt': 'Starten eines Threads abgelehnt',
    'Der T3-Server dieser Umgebung': 'Der Void-Code-Server dieser Umgebung',
    'Unterprozess des T3-Servers': 'Unterprozess des Void-Code-Servers',
    'Dieses T3-Home ist nicht verfügbar': 'Dieser Void-Code-Datenordner ist nicht verfügbar',
    'verwendet dieses T3-Home (PID ': 'verwendet diesen Void-Code-Datenordner (PID ',
    'mit diesem T3-Home': 'mit diesem Void-Code-Datenordner',
    'im Ordner workflows des T3-Home dieses Servers': 'im Ordner workflows des Void-Code-Datenordners dieses Servers',
    'um den T3-Home-Ordner zu verwenden': 'um den Void-Code-Datenordner zu verwenden',
    'T3-Prozess': 'Void-Code-Prozess',
    'Systembedarf von T3': 'Systembedarf von Void Code',
    'bekannte T3-Vorgänge': 'bekannte Void-Code-Vorgänge',
    'T3 Desktop für automatische Rückkehr verwenden': 'Void-Code-Desktop-App für automatische Rückkehr verwenden',
    'etwa ein fehlgeschlagenes T3-Tool.': 'etwa ein fehlgeschlagenes Void-Code-Tool.',
    'Der T3-Code-Hintergrunddienst': 'Der Void-Code-Hintergrunddienst',
  }
  for (const [from, to] of Object.entries(cases)) assert.equal(rename(from), to)
})

test('feedback goes to T3 Code\'s team upstream, and the texts say so', () => {
  assert.equal(rename('Feedback for the T3 team'), `Feedback for the ${UPSTREAM_TEAM.en}`)
  assert.equal(rename('Agents send no feedback to the T3 team.'), `Agents send no feedback to the ${UPSTREAM_TEAM.en}.`)
  assert.equal(rename('Diesen Bericht an das T3-Team senden?'), `Diesen Bericht an das ${UPSTREAM_TEAM.de} senden?`)
  assert.equal(leftoverT3(rename('Feedback for the T3 team')), false)
})

test('T3 Connect, T3 Chat and T3 Code\'s own names stay', () => {
  for (const text of [
    'Sign in to T3 Connect',
    'Dein T3-Connect-Konto',
    'Upgrade on T3 Chat',
    'Link T3 Chat Pro for up to {count} tunnels',
    'Das T3-Chat-Konto konnte nicht getrennt werden.',
    'in userdata/settings.json in its folder (~/.t3 by default)',
    'You confirm the link on t3.chat.',
    't3.json is invalid',
  ]) {
    assert.equal(rename(text), text)
    assert.equal(renameTranslation(text, text, 'Void Code'), text)
    assert.equal(renameOwnText(text, 'Void Code'), text)
  }
})

test('the command is void, in every language', () => {
  const cases = {
    'Could not install t3': 'Could not install void',
    't3 command': 'void command',
    'The t3 command is unavailable.': 'The void command is unavailable.',
    'Add its folder to your PATH to run `t3`.': 'Add its folder to your PATH to run `void`.',
    'Der t3-Befehl ist nicht verfügbar.': 'Der void-Befehl ist nicht verfügbar.',
    'No se pudo cargar el estado del comando t3.': 'No se pudo cargar el estado del comando void.',
    't3 명령을 사용할 수 없습니다. `t3`를': 'void 명령을 사용할 수 없습니다. `void`를',
    'Uruchom ponownie \\`t3 connect\\` w terminalu': 'Uruchom ponownie \\`void connect\\` w terminalu',
    'Stop it with `t3 service uninstall`, and set a separate T3CODE_HOME': 'Stop it with `void service uninstall`, and set a separate VOIDCODE_HOME',
    'e.g. claude mcp add --transport http t3 ': 'e.g. claude mcp add --transport http voidcode ',
    'Run hermes mcp login t3code.': 'Run hermes mcp login voidcode.',
    'Füge t3code unter mcp_servers in ~/.hermes/config.yaml hinzu': 'Füge voidcode unter mcp_servers in ~/.hermes/config.yaml hinzu',
  }
  for (const [from, to] of Object.entries(cases)) {
    assert.equal(renameTranslation(from, from, 'Void Code'), to)
    assert.equal(renameTranslation(to, to, 'Void Code'), to, 'a second run changes nothing')
    assert.equal(leftoverCommand(to), false)
  }
  assert.equal(leftoverCommand('Could not install t3'), true)
})

test('a computer that may run either app gets both commands, once', () => {
  const both = 'Run `void connect link` / `t3 connect link` on the host'
  assert.equal(renameCommand('Run `t3 connect link` on the host'), both)
  assert.equal(renameCommand(both), both)
  assert.equal(renameOwnText(`msg("${both}")`, 'Void Code'), `msg("${both}")`)
  assert.equal(renameCommand('From there, or t3 pair'), 'From there, or void pair / t3 pair')
  assert.equal(renameCommand('From there, or void pair / t3 pair'), 'From there, or void pair / t3 pair')
  assert.equal(leftoverCommand(both), false)
})

test('the English decides: search words and T3 Code\'s own package keep t3 in every language', () => {
  const stays = {
    'report bug problem t3 team send feedback': 'informe error problema t3 equipo enviar comentarios',
    'webhook automations t3 connect': 'webhook automatisierungen t3 connect',
    'managed tunnel limit t3 chat': 'verwalteter tunnel limit t3 chat',
    'Run `{command}` on {serverLabel}, then restart t3 with your usual options.': 'Führe `{command}` aus und starte t3 dann neu.',
    'Stop t3 on {serverLabel}, then relaunch. This does not update an installed t3 command.': 'Stoppe t3. Ein installierter t3-Befehl wird nicht aktualisiert.',
  }
  for (const [english, german] of Object.entries(stays)) {
    assert.equal(renameTranslation(english, english, 'Void Code'), english)
    assert.equal(renameTranslation(german, english, 'Void Code'), german)
    assert.equal(leftoverCommand(german, english), false)
  }
  assert.equal(renameTranslation('The t3@1.2.3 update failed.', 'x', 'Void Code'), 'The t3@1.2.3 update failed.')
})

test('the command in source: only inside texts and in the <code> of a text', () => {
  assert.equal(renameCommandsInSource('const t3 = "t3"; fail(msg("Could not remove t3"), t3)'), 'const t3 = "t3"; fail(msg("Could not remove void"), t3)')
  assert.equal(renameCommandsInSource('gt({ context: "the t3 command" })`Install t3`'), 'gt({ context: "the void command" })`Install void`')
  assert.equal(renameCommandsInSource('Use <code className="font-mono">t3</code> from any terminal'), 'Use <code className="font-mono">void</code> from any terminal')
  assert.equal(renameCommandsInSource('<T>Skip the install if you already have <code>t3</code>.</T>'), '<T>Skip the install if you already have <code>t3</code>.</T>')
  assert.equal(mapTranslated('msg(\n  "a",\n)', () => 'X'), 'X,\n)')
})

test('texts without a translation: server, desktop app, packages', () => {
  const own = s => renameOwnText(s, 'Void Code')
  const cases = {
    '"T3 wakes you on failed checks"': '"Void Code wakes you on failed checks"',
    '`T3\'s headless browser is missing`': '`Void Code\'s headless browser is missing`',
    '"This MCP client is not running inside a T3 thread."': '"This MCP client is not running inside a thread."',
    '"Start T3 to provision the link."': '"Start Void Code to provision the link."',
    '"in its T3 home (~/.t3 by default)"': '"in its Void Code data folder (~/.void by default)"',
    '"(equivalent to T3CODE_HOME)."': '"(equivalent to VOIDCODE_HOME)."',
    '{ command: "t3 up --lan" }': '{ command: "void up --lan" }',
    'return `\\`t3 app\\` is not supported`': 'return `\\`void app\\` is not supported`',
    '<strong>T3</strong> Code</div>': '<strong>Void</strong> Code</div>',
  }
  for (const [from, to] of Object.entries(cases)) assert.equal(own(from), to)
  // Names that are not the app's: code, headers, T3 Connect's account and tunnels, paths, npm's package.
  for (const text of [
    'env.T3CODE_HOME ?? undefined', 'delete env["T3CODE_HOME"]', 'export T3CODE_HOME="$home"', '"T3-Mode-Limit must be"', 'T3: { ...t3, workflow },',
    'Add-Type -Namespace T3 -Name Env', 'raisedByT3 !== true', '"the T3 Connect page of your T3 account"', '"Installing the T3 relay client"',
    '"$HOME/.t3/runtime"', '["t3.cmd", "t3.exe"]', 'command: "sudo npx t3 browser setup"', '`t3@${version}`',
  ]) assert.equal(own(text), text)
})

test('the command in a sentence of the CLI, never in its code', () => {
  assert.equal(renameCommandInProse('`Could not repoint the t3 launcher at ${launcher}.`'), '`Could not repoint the void launcher at ${launcher}.`')
  assert.equal(renameCommandInProse('"Remove t3 from this machine?"'), '"Remove void from this machine?"')
  assert.equal(renameCommandInProse('"Update t3."'), '"Update void."')
  for (const text of ['const t3 = api', '"Could not list t3 releases."', '"Keep using npx t3."', 'npm uninstall -g t3`', 'path.join(dir, "t3")', '({ t3, workflow }) => t3 .run', '`Update to t3@${version}`']) {
    assert.equal(renameCommandInProse(text), text)
  }
})

test('other languages: T3 as the app\'s name, T3 Code where the reports really go', () => {
  assert.equal(renameRestOfT3('Iniciar un hilo de T3.', 'Start a T3 thread', 'Void Code'), 'Iniciar un hilo de Void Code.')
  assert.equal(renameRestOfT3('T3スレッドを開始', 'Start a T3 thread', 'Void Code'), 'Void Codeスレッドを開始')
  assert.equal(renameRestOfT3('Skicka till T3-teamet', `Send to the ${UPSTREAM_TEAM.en}`, 'Void Code'), 'Skicka till T3 Code-teamet')
  assert.equal(renameRestOfT3('T3 Connect, T3 Chat, t3.codes', 'x', 'Void Code'), 'T3 Connect, T3 Chat, t3.codes')
})

test('the variable of the data folder and the command to stop a server are our own', () => {
  assert.equal(rename('Set T3CODE_HOME to a separate folder.'), 'Set VOIDCODE_HOME to a separate folder.')
  assert.equal(rename('Stop `t3 serve`, or remove it with `t3 service uninstall`.'), 'Stop `void serve`, or remove it with `void service uninstall`.')
  assert.equal(rename('Run `t3 serve --host` there.'), 'Run `t3 serve --host` there.')
})

test('renamed text has no T3 left; what slipped through is caught', () => {
  assert.equal(leftoverT3(rename('Restart the T3 server on {label}, T3 Code wants it')), false)
  assert.equal(leftoverT3('Starte den T3-Server neu'), true)
  assert.equal(leftoverT3('Open T3 Code'), true)
  assert.equal(leftoverT3('T3 Connect'), false)
})

test('the app name alone, for translators\' context lines', () => {
  assert.equal(renameText('names a T3 server inside T3 Code', 'Void Code', new Set(), { phrases: false }), 'names a T3 server inside Void Code')
})

test('a source line: the context keeps its words, the text next to it is renamed, comments stay', () => {
  const line = s => renameSourceLine(s, 'Void Code')
  assert.equal(line('  : gt({ context: "noun, the T3 Code server" })`server`;'), '  : gt({ context: "noun, the Void Code server" })`server`;')
  assert.equal(line('  context: "names a T3 server inside sentences",'), '  context: "names a T3 server inside sentences",')
  assert.equal(line('gt({ context: "a T3 server to pick" })`Restart the T3 server`'), 'gt({ context: "a T3 server to pick" })`Restart the Void Code server`')
  assert.equal(line('msg("Start a T3 thread")'), 'msg("Start a thread")')
  assert.equal(line('  // the T3 server restarts'), '  // the T3 server restarts')
})

test('each rule reports when it applied, so rename-texts can name the ones T3 Code no longer needs', () => {
  const used = new Set()
  renameText('Start a T3 thread', 'Void Code', used)
  assert.deepEqual([...used], [/\bT3 (threads?)\b/g.source])
  assert.ok(phraseRules('Void Code').every(([pattern]) => pattern.global))
})
