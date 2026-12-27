// The tests on a real Windows (tools/native-windows.mjs) only run on GitHub. What can be checked without the app is
// checked here: each judgement against the fault it is there for, the stand-in for an agent, and the watch over programs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { ANSWER_FILE, answerText, writeCommand } from '../../tools/lib/fake-agent.mjs'
import * as page from '../../tools/lib/native-page.mjs'
import {
  CHECKPOINTS, PASTE, PASTE_READER, POWERSHELLS_ALLOWED, belongsTo, checkpointsWith, clipboardProblems, leftByTerminal, linkProblems, linksTo,
  mainWindow, makeProject, nulFile, pasteProblems, powershellsStarted, prepareDatabase, versionProblems,
} from '../../tools/lib/native-probes.mjs'
import { isThrowaway } from '../../tools/lib/throwaway.mjs'
import { bringToFront, clipboardFiles, closeWindow, rightClick, setClipboardFiles, setClipboardText, watchPrograms, windowsOf } from '../../tools/lib/windows-desk.mjs'

const windows = process.platform === 'win32'
const onGitHub = isThrowaway()
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-native-test-'))
  t.after(() => {
    fs.rmSync(nulFile(path.join(dir, 'Mein Projekt')), { force: true })
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })
  return dir
}

test('a paste is right when every line arrives once', () => {
  const lines = PASTE.split('\r\n')
  assert.deepEqual(pasteProblems(lines.join('\r'), PASTE), [], 'Enter as a terminal sends it')
  assert.deepEqual(pasteProblems(lines.join('\n'), PASTE), [])
  assert.deepEqual(pasteProblems(`\x1b[200~${lines.join('\r')}\x1b[201~`, PASTE), [], 'marked as a paste')
  assert.match(pasteProblems(lines.join('\r\r'), PASTE)[0], /^4 empty lines too many/, 'both signs of a Windows line end as an Enter each')
  assert.match(pasteProblems(PASTE, PASTE)[0], /empty lines too many/, 'the line ends passed on as they are')
  assert.match(pasteProblems(lines.join('\r') + lines.join('\r'), PASTE)[0], /more than once/)
  assert.match(pasteProblems(lines.join('\r').replace('ü', '?'), PASTE)[0], /changed/)
  assert.match(pasteProblems(lines.slice(0, 2).join('\r'), PASTE)[0], /changed/)
  assert.deepEqual(pasteProblems('', PASTE), ['nothing arrived'])
})

// The app 10 with its server 20, whose terminal 30 has a host 31 and ran 40; 50 is somebody else's.
const programs = [
  { pid: 10, parent: 1, name: 'Void Code.exe', born: 0, gone: 0 },
  { pid: 20, parent: 10, name: 'Void Code.exe', born: 0, gone: 0 },
  { pid: 30, parent: 20, name: 'pwsh.exe', born: 1000, gone: 9000 },
  { pid: 31, parent: 20, name: 'conhost.exe', born: 1001, gone: 9001 },
  { pid: 40, parent: 30, name: 'node.exe', born: 2000, gone: 3000 },
  { pid: 50, parent: 2, name: 'powershell.exe', born: 4000, gone: 0 },
]
test('programs are told apart by who started them, also through ones that ended', () => {
  assert.ok(belongsTo(programs, programs[4], 10))
  assert.ok(!belongsTo(programs, programs[5], 10))
  assert.ok(belongsTo(programs.slice(1), programs[1], 10), 'the app itself need not be in the list')
  assert.ok(!belongsTo([{ pid: 7, parent: 8 }, { pid: 8, parent: 7 }], { pid: 7, parent: 8 }, 10), 'a number used twice ends no search')
})

test('a PowerShell every second is found, one that belongs to something else is not counted', () => {
  assert.equal(powershellsStarted(programs, 10, 3500, 23500).length, 0)
  const polling = Array.from({ length: 18 }, (_, i) => ({ pid: 100 + i, parent: 20, name: 'powershell.exe', born: 4000 + i * 1000, gone: 4400 + i * 1000 }))
  assert.ok(powershellsStarted([...programs, ...polling], 10, 3500, 23500).length > POWERSHELLS_ALLOWED)
  assert.equal(powershellsStarted([...programs, ...polling], 10, 0, 3000).length, 1, 'the terminal\'s own shell lies before the watch')
})

test('what a terminal leaves behind is found: its shell, a program in it, a helper', () => {
  const left = change => leftByTerminal(programs.map(p => ({ ...p, ...change[p.pid] })), 10, 30, 900, 15000).map(p => p.pid)
  assert.deepEqual(left({}), [])
  assert.deepEqual(left({ 30: { gone: 0 } }), [30])
  assert.deepEqual(left({ 31: { gone: 0 } }), [31])
  assert.deepEqual(left({ 40: { gone: 0 } }), [40], 'its shell is gone, it is not')
  assert.deepEqual(left({ 31: { gone: 0, born: 16000 } }), [], 'something the app does just now')
})

test('links to a file with spaces and umlauts', () => {
  const file = 'C:\\Users\\me\\Void Proben Übung\\Mit Leerzeichen\\Grüße an alle.txt'
  const good = linksTo(file).map(([text]) => ({ text, href: file.replaceAll('\\', '/') }))
  assert.deepEqual(linkProblems(good, file), [])
  assert.equal(linkProblems([], file).length, 4)
  assert.match(linkProblems(good.map(l => (l.text === 'path' ? { ...l, href: 'C:/Users/me/Void' } : l)), file)[0], /leads to C:\/Users\/me\/Void$/)
  assert.match(linksTo(file)[3][1], /^\[address\]\(file:\/\/\/C:\/Users\/me\/Void%20Proben%20%C3%9Cbung\//)
})

test('the clipboard, the versions and the window', () => {
  const file = 'C:\\a b\\Grüße.txt'
  assert.deepEqual(clipboardProblems(['c:\\A B\\Grüße.txt'], file), [])
  assert.match(clipboardProblems([], file)[0], /no file/)
  assert.match(clipboardProblems(['C:\\a b\\Gr??e.txt'], file)[0], /another file/)
  assert.match(clipboardProblems([file, file], file)[0], /2 files/)
  assert.deepEqual(versionProblems({ electron: '44.13.3' }, { electron: '44.13.3' }), [])
  assert.deepEqual(versionProblems({ electron: '44.10.1' }, { electron: '44.13.3' }), ['electron is 44.10.1, not 44.13.3'])
  assert.deepEqual(versionProblems({}, { electron: '44.13.3' }), ['electron is unknown, not 44.13.3'])
  const w = (kind, title, visible, size = 900) => ({ kind, title, visible, minimized: false, left: 0, top: 0, right: size, bottom: size })
  const main = w('Chrome_WidgetWin_1', 'Void Code', false)
  assert.equal(mainWindow([w('Electron_NotifyIconHostWindow', '', false), w('Chrome_WidgetWin_1', 'menu', true, 120), main]), main, 'a hidden window is still the window')
  assert.equal(mainWindow([w('Chrome_WidgetWin_0', '', true)]), null)
})

test('a project with a file called NUL: plain git gives up on it, a checkpoint with the change is told from one without', t => {
  const project = makeProject(path.join(folder(t), 'Mein Projekt'))
  assert.equal(fs.readFileSync(project.linked, 'utf8'), 'Hallo aus der Datei.\n')
  assert.ok(fs.existsSync(nulFile(project.folder)))
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: project.folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  // The fault this is there for: only Windows has a device of this name.
  if (windows) assert.throws(() => git('add', '-A'), /NUL/)
  assert.deepEqual(checkpointsWith(project.folder, ANSWER_FILE, 'Hallo'), { refs: [], holding: [] })
  git('update-ref', `${CHECKPOINTS}/a/0`, 'HEAD')
  assert.deepEqual(checkpointsWith(project.folder, ANSWER_FILE, 'Hallo'), { refs: [`${CHECKPOINTS}/a/0`], holding: [] })
  fs.writeFileSync(path.join(project.folder, ANSWER_FILE), answerText('Hallo'))
  git('add', ANSWER_FILE)
  git('commit', '-q', '-m', 'x')
  git('update-ref', `${CHECKPOINTS}/a/1`, 'HEAD')
  assert.deepEqual(checkpointsWith(project.folder, ANSWER_FILE, answerText('Hallo').trim()).holding, [`${CHECKPOINTS}/a/1`])
})

test('the seed\'s database gets the project, its model and the links; a seed that changed is noticed', t => {
  const file = path.join(folder(t), 'state.sqlite')
  const db = new DatabaseSync(file)
  const said = 'The release opens and shows this thread.'
  db.exec(`CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT, default_model_selection_json TEXT, default_thread_env_mode TEXT);
    CREATE TABLE projection_thread_messages (message_id TEXT, text TEXT);
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT, payload_json TEXT);
    INSERT INTO projection_projects VALUES ('p', '/tmp/x', '{}', NULL);
    INSERT INTO projection_thread_messages VALUES ('m', '${said}'), ('n', 'other');
    INSERT INTO orchestration_v2_projection_messages VALUES ('m', '{"role":"assistant","text":"${said}"}'), ('n', '{"text":"other"}');
    INSERT INTO orchestration_v2_projection_turn_items VALUES ('t', '{"type":"assistant_message","text":"${said}"}');`)
  const wanted = { folder: 'C:\\a b', linked: 'C:\\a b\\ü.txt', model: { instanceId: 'fx', model: 'default' } }
  prepareDatabase(file, wanted)
  assert.deepEqual({ ...db.prepare('SELECT workspace_root w, default_model_selection_json m, default_thread_env_mode e FROM projection_projects').get() }, { w: 'C:\\a b', m: '{"instanceId":"fx","model":"default"}', e: 'local' })
  const item = JSON.parse(db.prepare('SELECT payload_json p FROM orchestration_v2_projection_turn_items').get().p)
  assert.equal(item.type, 'assistant_message')
  assert.ok(item.text.startsWith(said) && item.text.includes('[path](<C:\\a b\\ü.txt>)'))
  assert.equal(db.prepare('SELECT text FROM projection_thread_messages WHERE message_id = ?').get('m').text, item.text)
  assert.equal(db.prepare('SELECT text FROM projection_thread_messages WHERE message_id = ?').get('n').text, 'other')
  db.close()
  assert.throws(() => prepareDatabase(file, wanted), /looks different/)
})

test('what runs in the window and in the terminal is JavaScript that can be read', t => {
  const takesElement = name => ['shown', 'click', 'focus', 'middleOf'].includes(name)
  const parts = Object.entries(page).flatMap(([name, value]) => (typeof value === 'function' ? [[name, value(takesElement(name) ? 'document.body' : '"x" y')]] : typeof value === 'string' ? [[name, value]] : []))
  assert.ok(parts.length > 15)
  for (const [name, code] of parts) assert.doesNotThrow(() => new Function(`return ${code}`), name)
  const reader = path.join(folder(t), 'reader.mjs')
  fs.writeFileSync(reader, PASTE_READER)
  assert.equal(spawnSync(process.execPath, ['--check', reader]).status, 0)
})

// The words a user sees come from T3 Code; a build has them at hand.
const T3 = process.env.T3_CHECKOUT
test('the names the test looks for are the app\'s', { skip: !T3 && 'no T3 Code here' }, () => {
  const texts = language => JSON.parse(fs.readFileSync(path.join(T3, 'apps/web/src/i18n/translations', `${language}.json`), 'utf8'))
  const en = texts('en'), de = texts('de')
  const german = english => Object.keys(en).filter(key => en[key] === english).map(key => de[key])
  for (const [english, wanted, used] of [
    ['Keep running in tray', 'Im Infobereich weiterlaufen', page.TRAY_SWITCH], ['Toggle terminal drawer', 'Terminalbereich umschalten', page.TERMINAL_BUTTON],
    ['Close Terminal', 'Terminal schließen', page.TERMINAL_CLOSE], [page.COPY_FILE.en, page.COPY_FILE.de, null],
  ]) {
    assert.ok(german(english).includes(wanted), `${english}: ${german(english).join(', ') || 'gone'}`)
    if (used) assert.ok(used.includes(english) && used.includes(wanted), english)
  }
})

test('the stand-in for an agent answers like fx and does what it says', async t => {
  const dir = path.join(folder(t), 'with space')
  const file = writeCommand(dir)
  const say = (...args) => execFileSync(`"${file}"`, args, { shell: true, encoding: 'utf8' })
  assert.match(say('--version'), /^fx \d/)
  assert.equal(JSON.parse(say('status')).auth, 'test')
  const child = spawn(`"${file}"`, ['acp'], { shell: true, stdio: ['pipe', 'pipe', 'inherit'] })
  const over = new Promise(resolve => child.on('close', resolve))
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const ask = async (id, method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    const got = []
    for (;;) {
      const message = JSON.parse((await lines.next()).value)
      got.push(message)
      if (message.id === id) return got
    }
  }
  assert.equal((await ask(1, 'initialize', {}))[0].result.protocolVersion, 1)
  const { sessionId } = (await ask(2, 'session/new', { cwd: dir }))[0].result
  const turn = await ask(3, 'session/prompt', { sessionId, prompt: [{ type: 'text', text: '<t3_code_instructions>\nRules\n</t3_code_instructions>\n\n<user_request>\nGrüß Gott\n</user_request>' }] })
  assert.equal(turn.length, 2, 'an answer and an end')
  assert.equal(turn[1].result.stopReason, 'end_turn')
  assert.equal(fs.readFileSync(path.join(dir, ANSWER_FILE), 'utf8'), 'Answer to: Grüß Gott\n', 'the user\'s words alone')
  assert.ok((await ask(4, 'session/unknown', {}))[0].error)
  child.stdin.end()
  await over
})

test('the watch over programs sees one that lives for a moment, and who started it', { skip: !windows && 'Windows only' }, async () => {
  assert.ok(Array.isArray(windowsOf(process.pid)))
  const watch = await watchPrograms(60)
  const before = Date.now()
  spawnSync(process.env.ComSpec, ['/d', '/c', 'ping -n 2 127.0.0.1 > nul'], { windowsHide: true })
  const stays = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
  await new Promise(r => setTimeout(r, 1500))
  const list = await watch.stop()
  stays.kill()
  const mine = list.filter(p => p.born >= before && belongsTo(list, p, process.pid))
  const short = mine.find(p => p.name.toLowerCase() === 'cmd.exe')
  assert.ok(short?.gone > short?.born, JSON.stringify(mine))
  assert.equal(mine.find(p => p.pid === stays.pid)?.gone, 0)
})

test('nothing clicks, closes or touches the clipboard on a computer in use', { skip: onGitHub && 'this is a throwaway machine' }, () => {
  for (const act of [() => closeWindow(1), () => bringToFront(1, 1), () => rightClick(1, 0, 0), () => setClipboardText('x'), () => clipboardFiles()]) assert.throws(act, /only on a throwaway machine/)
})

test('a file on Windows\' clipboard is read with its real name', { skip: !(windows && onGitHub) && 'only on GitHub, on Windows' }, t => {
  const file = path.join(folder(t), 'Grüße an alle.txt')
  fs.writeFileSync(file, 'x')
  setClipboardText('only text')
  assert.deepEqual(clipboardFiles(), [])
  setClipboardFiles([file])
  assert.deepEqual(clipboardProblems(clipboardFiles(), file), [])
})

test('the PowerShell part holds plain signs only, as Windows PowerShell reads it', () => {
  const text = fs.readFileSync(new URL('../../tools/lib/windows-desk.ps1', import.meta.url), 'latin1')
  assert.deepEqual(text.split('\n').filter(line => /[^\t\r\x20-\x7e]/.test(line)), [])
})
