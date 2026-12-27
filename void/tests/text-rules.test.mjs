// Which T3 words rename-texts.mjs changes (void/text-rules.mjs), in English and in German.
//   node --test void/tests/text-rules.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  leftoverCommand, leftoverFormal, leftoverT3, leftoverWay, mapTranslated, phraseRules, renameCommand, renameCommandInProse, renameCommandsInSource,
  renameFormalGerman, renameLinkedPage, renameOwnText, renameRestOfT3, renameSourceLine, renameText, renameTranslation, renameWays, renameWaysInSource, UPSTREAM_TEAM,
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

// The ways through the settings: T3 Code's hints name its pages, here a page is a tab in one of seven areas.
const WAYS = {
  'Guest links are off. Turn them on in Settings > Labs.': 'Guest links are off. Turn them on in Settings > System > Experiments.',
  'Workflows are off on this server. Turn them on in its Settings → Labs → Workflows, or': 'Workflows are off on this server. Turn them on in its Settings → System → Experiments → Workflows, or',
  'Aktiviere sie für diesen Server in den Einstellungen → Labs.': 'Aktiviere sie für diesen Server in den Einstellungen → System → Experimente.',
  'Schalte es unter Labs ein, um Anmeldungen hier zu nutzen.': 'Schalte es unter System → Experimente ein, um Anmeldungen hier zu nutzen.',
  'Open Labs': 'Open Experiments',
  'Labs öffnen': 'Experimente öffnen',
  'change its access in Settings → Environments.': 'change its access in Settings → Connections → Other computers.',
  'ändere den Zugriff unter Einstellungen → Umgebungen.': 'ändere den Zugriff unter Einstellungen → Verbindungen → Andere Rechner.',
  'Füge sie zuerst unter „Umgebungen“ hinzu.': 'Füge sie zuerst unter Verbindungen → Andere Rechner hinzu.',
  'Re-enable the WSL backend from Settings > Sharing & access once the WSL distro is fixed.': 'Re-enable the WSL backend from Settings > Connections > Sharing & access once the WSL distro is fixed.',
  'Aktiviere das WSL-Backend unter Einstellungen > Freigabe & Zugriff wieder': 'Aktiviere das WSL-Backend unter Einstellungen > Verbindungen > Freigabe & Zugriff wieder',
  'Open Settings -> Source control & issues to configure this provider.': 'Open Settings -> Projects & Git -> Git & issues to configure this provider.',
  'Check the review guide model in Settings → Source control.': 'Check the review guide model in Settings → Projects & Git → Git & issues.',
  'Öffne die Einstellungen zur Versionskontrolle und suche erneut.': 'Öffne Einstellungen → Projekte & Git → Git & Issues und suche erneut.',
  'unter Einstellungen → Versionskontrolle & Issues ein': 'unter Einstellungen → Projekte & Git → Git & Issues ein',
  'Choose an OpenRouter model in Settings → Voice.': 'Choose an OpenRouter model in Settings → General → Voice.',
  'Prüfe das Ziel unter Einstellungen → Spracheingabe.': 'Prüfe das Ziel unter Einstellungen → Allgemein → Diktieren & Vorlesen.',
  'Turn it on in Settings → Providers.': 'Turn it on in Settings → Agents → Providers.',
  'Switch tracks in About → Update track': 'Switch tracks in System → About Void Code → Update track',
  'Wechsle den Kanal unter Info → Update-Kanal': 'Wechsle den Kanal unter System → Über Void Code → Update-Kanal',
  'in Settings > Integrations > Devices; it applies': 'in Settings > Agents > Test devices; it applies',
}
// Another computer may run the original T3 Code: the page is called the same in both, or the hint names both.
const OTHER_COMPUTER = {
  "Turn it on in {via}'s Settings → Labs to read threads": "Turn it on in {via}'s Settings → Labs or Experiments to read threads",
  'Aktiviere es in den Einstellungen → Labs von {via}, um': 'Aktiviere es in den Einstellungen → Labs oder Experimente von {via}, um',
  'If it runs an older Void Code version, update it or turn them on in its Settings → Labs.': 'If it runs an older Void Code version, update it or turn them on in its Settings → Labs or Experiments.',
  'turn on Linked environments in its Labs settings.': 'turn on Linked environments in its settings under Labs or Experiments.',
}
const STAYS = [
  'On {host}, check Settings > Sharing & access or run `void connect status`',
  ', open Settings > Sharing & access and approve this device.',
  'Öffne auf {host} Einstellungen > Freigabe & Zugriff und aktiviere T3 Connect.',
  'Create a link on a machine: Settings → Sharing & access → Authorized\n   clients → Create link',
  "Link it again in {via}'s Settings → Connections with a new pairing code.",
  'Verknüpfe es erneut in den Einstellungen → Verbindungen von {via}.',
  // Not our settings.
  'Give Void Code Full Disk Access in System Settings → Privacy & Security, then retry.',
  'Install a runtime in Xcode Settings → Components.',
  'Eine kommt dazu unter Windows-Einstellungen → Zeit und Sprache',
  'Select Sign in for it under Settings → MCP.',
  'opens under Settings → Connections → Telegram Remote', 'Einstellungen → Verbindungen → Telegram Remote',
  // Names of pages, search words and the server's settings.
  'Labs', 'Source control & issues', 'Sharing & access', 'Open Sharing & access',
]

test('hints lead through the seven areas, in English and in German', () => {
  for (const [from, to] of Object.entries({ ...WAYS, ...OTHER_COMPUTER })) {
    assert.notEqual(leftoverWay(from), null, `an old way goes unnoticed: ${from}`)
    assert.equal(renameWays(from), to)
    assert.equal(renameWays(to), to, 'a second run changes nothing')
    assert.equal(leftoverWay(to), null)
  }
})

test('hints about another computer and other programs keep their way', () => {
  for (const text of STAYS) {
    assert.equal(renameWays(text), text)
    assert.equal(leftoverWay(text), null, text)
  }
})

test('a way nobody has a rule for is noticed, so the build stops', () => {
  assert.equal(leftoverWay('Turn it on in Settings → Gadgets.'), 'Settings → Gadgets.')
  assert.equal(leftoverWay('Schalte es unter Einstellungen → Spielwiese ein.'), 'Einstellungen → Spielwiese ein.')
})

test('ways in a source file: also over two lines, never in a comment', () => {
  assert.equal(renameWaysInSource('<T>\n  Turn it on in Settings →\n  Labs.\n</T>'), '<T>\n  Turn it on in Settings →\n  System →\n  Experiments.\n</T>')
  assert.equal(renameWaysInSource('  // see Settings → Labs\nmsg("Switch tracks in About → Update track")'), '  // see Settings → Labs\nmsg("Switch tracks in System → About Void Code → Update track")')
})

test('a page that a hint links by its name alone is called like its tab', () => {
  const link = name => `added in{" "}\n<Link to="/settings/devices" className="underline">\n  ${name}\n</Link>`
  assert.equal(renameWaysInSource(link('Devices')), link('Test devices'))
  assert.equal(renameWaysInSource(link('Test devices')), link('Test devices'))
  assert.equal(renameWaysInSource('<h2>Devices</h2>'), '<h2>Devices</h2>')
  assert.deepEqual(renameLinkedPage({ t: 'Link', i: 2, c: 'Devices' }), { t: 'Link', i: 2, c: 'Test devices' })
  assert.deepEqual(renameLinkedPage({ t: 'Link', i: 2, c: 'Geräte' }), { t: 'Link', i: 2, c: 'Testgeräte' })
  for (const node of [{ t: 'strong', c: 'Geräte' }, { t: 'Link', c: ['Devices'] }, { i: 1, v: 'v' }]) assert.deepEqual(renameLinkedPage(node), node)
})

test('German says du, also where T3 Code says Sie', () => {
  for (const [from, to] of Object.entries({
    'Lesen Sie fertige Antworten mit der Schaltfläche neben „Kopieren“ vor. Ein lokales Modell läuft darauf.': 'Lass dir fertige Antworten mit der Schaltfläche neben „Kopieren“ vorlesen. Ein lokales Modell läuft darauf.',
    'Wenn Sie den Schlüssel aktualisieren, bleibt Vorlesen aktiviert.': 'Wenn du den Schlüssel aktualisierst, bleibt Vorlesen aktiviert.',
    'Antworten, die Sie abspielen, werden über ': 'Antworten, die du abspielst, werden über ',
    'Verbinden Sie sich mit ': 'Verbinde dich mit ',
    'Das ging nicht. Prüfen Sie die Verbindung.': 'Das ging nicht. Prüfe die Verbindung.',
    'Das ging nicht. Versuchen Sie es erneut.': 'Das ging nicht. Versuche es erneut.',
    '-API-Schlüssel. Fügen Sie über die Schlüssel-Schaltfläche einen hinzu.': '-API-Schlüssel. Füge über die Schlüssel-Schaltfläche einen hinzu.',
    'Die Antwort Ihres Agenten kann jetzt vorgelesen werden.': 'Die Antwort deines Agenten kann jetzt vorgelesen werden.',
  })) {
    assert.equal(leftoverFormal(from), true, from)
    assert.equal(renameFormalGerman(from), to)
    assert.equal(leftoverFormal(to), false, to)
  }
  // "They", not "you".
  for (const text of ['Sie wurde möglicherweise entfernt.', 'Die Apps schließen? Sie starten neu.', 'Wähle ein Projekt. Ihre Issues erscheinen hier.', ' ein. Sie laufen auf dem Rechner.']) {
    assert.equal(leftoverFormal(text), false, text)
    assert.equal(renameFormalGerman(text), text)
  }
})

test('the areas and tabs the rules name are the ones of the menu', () => {
  const labels = fs.readFileSync(new URL('../web/apps/web/src/components/settings/void/voidSettingsLabels.ts', import.meta.url), 'utf8')
  const names = new Set([...labels.matchAll(/msg\(\{ context: "settings (?:area|tab)" \}\)`([^`]+)`/g)].map(m => m[1]))
  const german = JSON.parse(fs.readFileSync(new URL('../i18n/de.json', import.meta.url), 'utf8'))
  const known = new Set([...names, ...[...names].map(name => german[name] ?? name)])
  for (const way of Object.values(WAYS)) {
    for (const part of (/(?:Settings|Einstellungen) (?:→|->|>) (.+)/.exec(way)?.[1] ?? '').split(/ (?:→|->|>) /).filter(Boolean).slice(0, 2)) {
      assert.ok([...known].some(name => part.startsWith(name)), part)
    }
  }
})

test('Void Code\'s own texts, its README and its forms name today\'s ways', () => {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const files = dir => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => {
    const file = `${dir}/${entry.name}`
    return entry.isDirectory() ? entry.name === 'vendor' ? [] : files(file) : [file]
  })
  const read = ['README.md', 'void/whats-new.json', ...files('.github/ISSUE_TEMPLATE'),
    ...['void/features', 'void/extensions', 'void/desktop', 'void/i18n', 'void/web'].flatMap(files).filter(file => /\.(?:mjs|cjs|tsx?|json)$/.test(file))]
  assert.ok(read.length > 100, String(read.length))
  // What an earlier version brought keeps its words, unless it still tells the way.
  const THEN = /Extensions opens at once|Erweiterungen öffnet sofort/
  const old = read.flatMap(file => fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/)
    .filter(line => !THEN.test(line) && leftoverWay(line)).map(line => `${file}: ${line.trim().slice(0, 160)}`))
  assert.deepEqual(old, [])
})
