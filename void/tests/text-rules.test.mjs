// Which T3 words rename-texts.mjs changes (void/text-rules.mjs), in English and in German.
//   node --test void/tests/text-rules.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { leftoverT3, phraseRules, renameSourceLine, renameText, UPSTREAM_TEAM } from '../text-rules.mjs'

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

test('T3 Connect, T3 Chat, the t3 command and ~/.t3 keep their names', () => {
  for (const text of [
    'Sign in to T3 Connect',
    'Dein T3-Connect-Konto',
    'Upgrade on T3 Chat',
    'Link T3 Chat Pro for up to {count} tunnels',
    'Das T3-Chat-Konto konnte nicht getrennt werden.',
    'Run `t3 connect link` on that machine.',
    'in userdata/settings.json in its folder (~/.t3 by default)',
  ]) assert.equal(rename(text), text)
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
