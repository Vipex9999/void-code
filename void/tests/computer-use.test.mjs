// Computer Use: the rules (policy.mjs), the MCP server's protocol (mcp.mjs) and the shared marketplace.
// Runs on any OS; the native engine itself is checked by the extension's self-test on Windows.
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as policy from '../features/computer-use/policy.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MCP = path.join(HERE, '..', 'features', 'computer-use', 'mcp.mjs')

test('tiers: Void Code itself, password managers and streaming are blocked; remote desktops read; browsers full; terminals and editors click', () => {
  assert.equal(policy.tierOf({ exe: 'Void Code.exe' }), 'deny')
  assert.equal(policy.tierOf({ exe: 'KeePassXC.exe' }), 'deny')
  assert.equal(policy.tierOf({ exe: 'whatever.exe', description: 'Netflix' }), 'deny')
  assert.equal(policy.tierOf({ exe: 'osk.exe' }), 'deny')
  assert.equal(policy.tierOf({ exe: 'brave.exe', description: 'Brave Browser' }), 'full')
  assert.equal(policy.tierOf({ exe: 'chrome.exe', description: 'Google Chrome' }), 'full')
  assert.equal(policy.tierOf({ exe: 'mstsc.exe' }), 'read')
  assert.equal(policy.tierOf({ exe: 'Code.exe', description: 'Visual Studio Code' }), 'click')
  assert.equal(policy.tierOf({ exe: 'WindowsTerminal.exe' }), 'click')
  assert.equal(policy.tierOf({ exe: 'python.exe', cls: 'ConsoleWindowClass' }), 'click')
  assert.equal(policy.tierOf({ exe: 'explorer.exe' }), 'click')
  assert.equal(policy.tierOf({ exe: 'Notepad.exe', description: 'Notepad' }), 'full')
  assert.equal(policy.tierOf({ exe: 'EXCEL.EXE', description: 'Microsoft Excel' }), 'full')
  // T3 Code next to Void Code, in all its editions.
  for (const exe of ['T3 Code.exe', 'T3 Code (Alpha).exe', 'T3 Code (Beta).exe', 'T3 Code (Nightly).exe', 't3code.exe']) assert.equal(policy.tierOf({ exe }), 'deny', exe)
  assert.equal(policy.tierOf({ exe: 'whatever.exe', name: 'T3 Code (Beta)' }), 'deny')
  // A window title shows content, not the app: a browser tab named Netflix stays a browser.
  assert.equal(policy.tierOf({ exe: 'brave.exe', description: 'Brave Browser', title: 'Netflix - Brave' }), 'full')
})

test('what each tier allows', () => {
  assert.ok(policy.allows('full', 'keys'))
  assert.ok(policy.allows('click', 'click'))
  assert.ok(policy.allows('click', 'scroll'))
  assert.ok(!policy.allows('click', 'keys'))
  assert.ok(!policy.allows('click', 'click-other'))
  assert.ok(!policy.allows('click', 'drag'))
  assert.ok(policy.allows('read', 'move'))
  assert.ok(!policy.allows('read', 'click'))
  assert.ok(!policy.allows('deny', 'move'))
})

test('system key combos need their own grant; ordinary shortcuts do not', () => {
  for (const combo of ['win+r', 'super', 'alt+tab', 'Alt+F4', 'ctrl+esc', 'ctrl+shift+escape', 'ctrl+alt+delete', 'cmd+d']) assert.ok(policy.isSystemCombo(combo), combo)
  for (const combo of ['ctrl+s', 'ctrl+shift+t', 'Return', 'escape', 'alt+f', 'shift+tab', 'F5', '+']) assert.ok(!policy.isSystemCombo(combo), combo)
  assert.ok(policy.pressesEscape('Escape'))
  assert.ok(!policy.pressesEscape('ctrl+s'))
})

test('screenshots are scaled like Claude does: long side and tile budget', () => {
  const full = policy.screenshotSize(1920, 1080)
  assert.ok(full.width <= 1568 && Math.ceil(full.width / 28) * Math.ceil(full.height / 28) <= 1568, JSON.stringify(full))
  assert.ok(full.width >= 1400, 'not smaller than needed')
  assert.ok(Math.abs(full.width / full.height - 1920 / 1080) < 0.01)
  const big = policy.screenshotSize(3840, 2160)
  assert.ok(Math.ceil(big.width / 28) * Math.ceil(big.height / 28) <= 1568)
  assert.deepEqual(policy.screenshotSize(800, 600), { width: 800, height: 600 })
})

test('app names the model writes find the app', () => {
  assert.equal(policy.nameScore('Notepad', { name: 'Notepad', exe: 'Notepad.exe' }), 3)
  assert.equal(policy.nameScore('notepad.exe', { exe: 'Notepad.exe' }), 3)
  assert.equal(policy.nameScore('Excel', { name: 'Microsoft Excel', exe: 'EXCEL.EXE' }), 3)
  assert.equal(policy.nameScore('Calc', { name: 'Calculator' }), 2)
  assert.equal(policy.nameScore('Photoshop', { name: 'Notepad', exe: 'Notepad.exe' }), 0)
})

test('desktop and taskbar count as Windows itself', () => {
  assert.ok(policy.isShellWindow({ class: 'Shell_TrayWnd' }))
  assert.ok(policy.isShellWindow({ cls: 'Progman' }))
  assert.ok(!policy.isShellWindow({ class: 'Notepad' }))
})

// ---- the MCP server ----

function startMcp(env, script = MCP) {
  const child = spawn(process.execPath, [script], { env: { ...process.env, T3CODE_THREAD_ID: '', VOID_THREAD_ID: '', ...env }, stdio: ['pipe', 'pipe', 'inherit'] })
  let buffer = ''
  const waiting = new Map()
  const requests = []
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    let i
    while ((i = buffer.indexOf('\n')) >= 0) {
      const m = JSON.parse(buffer.slice(0, i))
      buffer = buffer.slice(i + 1)
      if (m.method) requests.push(m)
      else waiting.get(m.id)?.(m)
    }
  })
  let n = 0
  const call = (method, params) =>
    new Promise(resolve => {
      const id = ++n
      waiting.set(id, resolve)
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  return { child, call, requests, stop: () => child.kill() }
}

test('MCP: outside a Void Code thread it offers no tools', async () => {
  const mcp = startMcp({})
  try {
    const init = await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'test', version: '1' } })
    assert.equal(init.result.serverInfo.name, 'void-computer')
    assert.equal(init.result.protocolVersion, '2025-06-18')
    const list = await mcp.call('tools/list', {})
    assert.deepEqual(list.result.tools, [])
    const call = await mcp.call('tools/call', { name: 'screenshot', arguments: {} })
    assert.equal(call.result.isError, true)
  } finally {
    mcp.stop()
  }
})

test('MCP: in a thread it offers the full tool set with valid schemas, and unknown methods get an error', async () => {
  // A port nobody listens on: the tools are there without asking, as VOID_THREAD_ID is Void Code's alone.
  const mcp = startMcp({ T3CODE_THREAD_ID: 'thread-test', VOID_THREAD_ID: 'thread-test', VOID_COMPUTER_PORT: '9' })
  try {
    const init = await mcp.call('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    assert.match(init.result.instructions, /request_access/)
    // Claude Code cuts longer ones.
    assert.ok(init.result.instructions.length < 2048, String(init.result.instructions.length))
    const { tools } = (await mcp.call('tools/list', {})).result
    const names = tools.map(t => t.name)
    for (const name of ['request_access', 'screenshot', 'zoom', 'left_click', 'double_click', 'type', 'key', 'scroll', 'left_click_drag', 'open_application', 'list_apps', 'computer_batch', 'wait', 'read_screen', 'wait_for']) {
      assert.ok(names.includes(name), name)
    }
    for (const t of tools) {
      assert.equal(t.inputSchema.type, 'object', t.name)
      for (const r of t.inputSchema.required ?? []) assert.ok(r in t.inputSchema.properties, `${t.name}.${r}`)
      // Not every provider takes these.
      assert.doesNotMatch(JSON.stringify(t.inputSchema), /"(oneOf|anyOf|allOf|\$ref)"/, t.name)
    }
    // By name or by place; the arguments of before still work.
    for (const name of ['left_click', 'double_click', 'triple_click', 'right_click', 'middle_click', 'mouse_move', 'scroll']) {
      const { properties, required } = tools.find(t => t.name === name).inputSchema
      assert.ok(properties.target && properties.coordinate, name)
      assert.ok(!required.includes('target') && !required.includes('coordinate'), name)
    }
    const bad = await mcp.call('nope/nothing', {})
    assert.equal(bad.error.code, -32601)
    // No Void Code running here: the answer says so instead of hanging.
    const shot = await mcp.call('tools/call', { name: 'screenshot', arguments: {} })
    assert.equal(shot.result.isError, true)
  } finally {
    mcp.stop()
  }
})

// ---- the shared marketplace ----

test('extensions share the marketplace: each one replaces only its own entry', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-mp-'))
  const previous = process.env.VOIDCODE_HOME
  process.env.VOIDCODE_HOME = home
  try {
    const runtime = await import(`../extensions/runtime.mjs?home=${encodeURIComponent(home)}`)
    runtime.putMarketplacePlugin({ name: 'token-optimizer', source: './plugins/token-optimizer', version: '1' })
    runtime.putMarketplacePlugin({ name: 'void-computer', source: './plugins/void-computer', version: '1.0.0-a' })
    runtime.putMarketplacePlugin({ name: 'token-optimizer', source: './plugins/token-optimizer', version: '2' })
    const file = path.join(home, 'void', 'marketplace', '.claude-plugin', 'marketplace.json')
    const m = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(m.name, 'void-code')
    assert.deepEqual(m.plugins.map(p => `${p.name}@${p.version}`), ['token-optimizer@2', 'void-computer@1.0.0-a'])
  } finally {
    if (previous === undefined) delete process.env.VOIDCODE_HOME
    else process.env.VOIDCODE_HOME = previous
  }
})

test('Explorer from the Start menu has no file, but is still Explorer: click tier with a warning on the card', () => {
  const exe = policy.exeForAppId('Microsoft.Windows.Explorer')
  assert.equal(exe, 'explorer.exe')
  assert.equal(policy.tierOf({ exe, name: 'Explorer' }), 'click')
  assert.equal(policy.riskOf({ exe }), 'runs-anything')
  assert.equal(policy.riskOf({ exe: 'WindowsTerminal.exe' }), 'runs-anything')
  assert.equal(policy.riskOf({ exe: 'notepad.exe' }), null)
  assert.equal(policy.riskOf({ exe: 'brave.exe' }), 'web')
  assert.equal(policy.exeForAppId('Microsoft.WindowsNotepad_8wekyb3d8bbwe!App'), null)
})

test('after an update the service waits for the engine that is still being built, and says so when the build fails', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-build-'))
  const missing = path.join(dir, 'engine', 'VoidComputer.exe')
  let waited = false
  const failing = new Promise((_, reject) => setTimeout(() => { waited = true; reject(new Error('csc failed')) }, 50))
  failing.catch(() => {})
  const svc = createService({ engineExe: () => missing, building: () => failing, enabled: () => true, dataDir: path.join(dir, 'data'), t3Db: null })
  await assert.rejects(svc.selfTest(), /could not be updated/)
  assert.ok(waited)
  const idle = createService({ engineExe: () => missing, enabled: () => true, dataDir: path.join(dir, 'data2'), t3Db: null })
  await assert.rejects(idle.selfTest(), /not built yet/)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('MCP: all apps and extra rights of one request go on one approval card', async () => {
  const http = await import('node:http')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-ask-'))
  fs.mkdirSync(path.join(home, 'void', 'computer-use'), { recursive: true })
  fs.writeFileSync(path.join(home, 'void', 'computer-use', 'token'), 'test-token')
  const script = path.join(home, 'void', 'computer-use', 'mcp.mjs')
  fs.copyFileSync(MCP, script)
  const grants = []
  const opened = []
  const selections = new Map()
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => (body += chunk))
    req.on('end', () => {
      const json = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
      if (req.headers['x-void-token'] !== 'test-token') return res.writeHead(401).end()
      if (req.url === '/v1/resolve') {
        return json({
          ok: true,
          granted: ['Editor'],
          apps: [
            { query: 'Explorer', found: true, name: 'Windows-Explorer', tier: 'click', warning: 'runs-anything', icon: 'explorer-icon', path: 'C:/Windows/explorer.exe' },
            { query: 'Brave', found: true, name: 'Brave', tier: 'full', warning: 'web', icon: 'brave-icon', path: null },
            { query: 'Editor', found: true, name: 'Editor', tier: 'full' },
            { query: 'Netflix', found: true, name: 'Netflix', tier: 'deny' },
          ],
        })
      }
      if (req.url === '/v1/selection/take') {
        const { id } = JSON.parse(body)
        const selection = selections.get(id) ?? null
        selections.delete(id)
        return json({ ok: true, selection })
      }
      if (req.url === '/v1/grant') {
        grants.push(JSON.parse(body))
        return json({ ok: true })
      }
      if (req.url === '/v1/tool') {
        opened.push(JSON.parse(body))
        return json({ content: [{ type: 'text', text: 'Brave is open.' }] })
      }
      if (req.url.startsWith('/v1/attach')) return res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      json({ ok: true })
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const mcp = startMcp({ T3CODE_THREAD_ID: 'thread-ask', VOID_THREAD_ID: 'thread-ask', VOID_COMPUTER_PORT: String(server.address().port) }, script)
  try {
    await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'test', version: '1' } })
    const answer = mcp.call('tools/call', { name: 'request_access', arguments: { apps: ['Explorer', 'Brave', 'Editor', 'Netflix'], reason: 'Ordner und Seiten ansehen', clipboardWrite: true, open: 'Brave' } })
    let asks = []
    for (let i = 0; i < 100 && asks.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
      asks = mcp.requests.filter(m => m.method === 'elicitation/create')
    }
    assert.equal(asks.length, 1)
    const message = asks[0].params.message
    const line = message.split('\n').at(-1)
    assert.ok(line.startsWith('[void-computer] '))
    const card = JSON.parse(line.slice('[void-computer] '.length))
    assert.equal(card.kind, 'access')
    assert.deepEqual(card.apps.map(a => [a.app, a.tier, a.risk]), [['Windows-Explorer', 'click', 'runs-anything'], ['Brave', 'full', 'web']])
    assert.deepEqual(card.extras, ['clipboardWrite'])
    assert.match(card.id, /^[0-9a-f-]{36}$/)
    // The user unticks Explorer: the card sends its ticks to the service, then answers yes.
    selections.set(card.id, { apps: ['Brave'], extras: ['clipboardWrite'] })
    mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: asks[0].id, result: { action: 'accept' } }) + '\n')
    const { content } = (await answer).result
    const text = content[0].text
    // The app to start with is opened after the grant, and its answer comes along.
    assert.deepEqual(opened.map(o => [o.name, o.args.app]), [['open_application', 'Brave']])
    assert.equal(content[1].text, 'Brave is open.')
    assert.match(text, /Windows-Explorer: declined by the user \(unticked on the card\)/)
    assert.match(text, /Brave: granted, tier full/)
    assert.match(text, /Editor: already granted/)
    assert.match(text, /Netflix: blocked/)
    assert.match(text, /clipboardWrite: granted/)
    assert.equal(mcp.requests.filter(m => m.method === 'elicitation/create').length, 1)
    assert.deepEqual(grants.map(g => [g.apps.map(a => a.name), g.clipboardWrite]), [[['Brave'], true]])

    // A yes without ticks (the card's message was lost) grants nothing.
    const second = mcp.call('tools/call', { name: 'request_access', arguments: { apps: ['Explorer'], reason: 'Ordner ansehen', open: 'Explorer' } })
    let next = []
    for (let i = 0; i < 100 && next.length === 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 20))
      next = mcp.requests.filter(m => m.method === 'elicitation/create').slice(1)
    }
    mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: next[0].id, result: { action: 'accept' } }) + '\n')
    assert.match((await second).result.content[0].text, /Windows-Explorer: not granted: the card sent no selection/)
    assert.equal(grants.length, 1)
    assert.equal(opened.length, 1, 'an app that was not allowed is not opened')
  } finally {
    mcp.stop()
    server.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('service: only Void Code window sends the ticks of a card, and they are taken once', async () => {
  const { createService, parseSelection } = await import('../features/computer-use/service.mjs')
  assert.equal(parseSelection('{"id":"short","apps":[]}'), null)
  assert.equal(parseSelection('not json'), null)
  assert.deepEqual(parseSelection(JSON.stringify({ id: 'a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d', apps: ['Brave', 7], extras: ['clipboardRead', 'everything'] })), {
    id: 'a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d',
    apps: ['Brave'],
    extras: ['clipboardRead'],
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-sel-'))
  const svc = createService({ engineExe: () => path.join(dir, 'none.exe'), enabled: () => true, dataDir: dir, t3Db: null })
  const server = svc.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const token = fs.readFileSync(path.join(dir, 'token'), 'utf8').trim()
  const id = 'a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d'
  const send = origin => fetch(`${base}/v1/selection`, { method: 'POST', headers: { 'Content-Type': 'text/plain', ...(origin ? { Origin: origin } : {}) }, body: JSON.stringify({ id, apps: ['Brave'], extras: [] }) })
  const take = async () => (await (await fetch(`${base}/v1/selection/take`, { method: 'POST', headers: { 'x-void-token': token }, body: JSON.stringify({ thread: 't', id }) })).json()).selection
  try {
    assert.equal((await send('https://evil.example')).status, 403)
    assert.equal(await take(), null)
    const ok = await send('t3code://app')
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get('access-control-allow-origin'), 't3code://app')
    assert.deepEqual(await take(), { apps: ['Brave'], extras: [] })
    assert.equal(await take(), null)
    // Void Code's window leaves out its Origin on loopback requests (T3 Code 0.1.12 and later).
    const bare = await send(null)
    assert.equal(bare.status, 200)
    assert.equal(bare.headers.get('access-control-allow-origin'), 't3code://app')
    assert.deepEqual(await take(), { apps: ['Brave'], extras: [] })
  } finally {
    server.close()
    svc.stopEngine()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A stand-in for the native engine: answers like VoidComputer.exe and writes every command it gets to a log.
// `type` presses Esc in the middle of the text and, like an engine without the stop check, still answers "done".
const FAKE_ENGINE = `
import fs from 'node:fs'
import readline from 'node:readline'
const log = process.argv[2]
const missingArm = process.argv[3] === 'no-arm'
const say = m => process.stdout.write(JSON.stringify(m) + String.fromCharCode(10))
say({ ready: true, pid: process.pid })
const editor = { hwnd: 1, exe: 'editor.exe', description: 'Editor', class: 'EditorWnd', path: 'C:/Apps/editor.exe', title: 'Editor' }
// 'layout': the first window list is the desktop at takeover, every later one the desktop after Void Code worked.
const browser = { hwnd: 2, exe: 'browser.exe', description: 'Browser', class: 'BrowserWnd', path: 'C:/Apps/browser.exe', title: 'Browser' }
const music = { hwnd: 3, exe: 'music.exe', description: 'Music', class: 'MusicWnd', path: 'C:/Apps/music.exe', title: 'Music' }
const second = { ...editor, hwnd: 4, title: 'Editor 2' }
let windowLists = 0
// The real pointer lives in a file, so a test can move it like the user does.
const posFile = log + '.pos'
const pos = () => (fs.existsSync(posFile) ? JSON.parse(fs.readFileSync(posFile, 'utf8')) : { x: 5, y: 5 })
const setPos = p => fs.writeFileSync(posFile, JSON.stringify({ x: p.x, y: p.y }))
readline.createInterface({ input: process.stdin }).on('line', line => {
  const r = JSON.parse(line)
  fs.appendFileSync(log, JSON.stringify(r) + String.fromCharCode(10))
  const ok = extra => say({ id: r.id, ok: true, ...extra })
  if (r.cmd === 'arm') return missingArm && r.on ? say({ id: r.id, ok: false, error: 'arm failed' }) : ok({ armed: r.on })
  if (r.cmd === 'windows') {
    windowLists++
    if (process.argv[3] !== 'layout') return ok({ windows: [editor] })
    return ok({ windows: windowLists === 1 ? [editor, { ...browser, minimized: true }, music] : [editor, browser, second, music] })
  }
  if (r.cmd === 'hide') return ok({ hidden: r.hwnds })
  if (r.cmd === 'cursor') return ok(pos())
  if (r.cmd === 'move' || r.cmd === 'click') {
    setPos(r)
    return ok()
  }
  if (r.cmd === 'screens') return ok({ screens: [{ index: 0, x: 0, y: 0, w: 1000, h: 800 }] })
  if (r.cmd === 'capture') return ok({ x: 0, y: 0, screenWidth: 1000, screenHeight: 800, width: r.width, height: r.height, data: process.argv[3] === 'picture' ? 'abcd'.repeat(100) : '' })
  if (r.cmd === 'at') return ok({ window: editor })
  if (r.cmd === 'foreground') return ok({ window: editor })
  if (r.cmd === 'type' && process.argv[3] === 'error-first') {
    // The engine's stop error overtakes its own "escape" event.
    say({ id: r.id, ok: false, error: 'stopped by the user (Esc)' })
    return setTimeout(() => say({ event: 'escape' }), 30)
  }
  if (r.cmd === 'type') {
    say({ event: 'escape' })
    return setTimeout(() => ok(), 80)
  }
  ok()
})
`

function fakeEngine(mode = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-fake-'))
  const exe = path.join(dir, 'engine.mjs')
  const log = path.join(dir, 'log.jsonl')
  fs.writeFileSync(exe, FAKE_ENGINE)
  fs.writeFileSync(log, '')
  return {
    dir,
    exe,
    log,
    commands: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)),
    spawnEngine: file => spawn(process.execPath, [file, log, mode], { stdio: ['pipe', 'pipe', 'pipe'] }),
  }
}

test('Esc in the middle of typing: the thread is told it was stopped and its next action is refused', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const fake = fakeEngine()
  const svc = createService({ engineExe: () => fake.exe, spawnEngine: fake.spawnEngine, enabled: () => true, dataDir: path.join(fake.dir, 'data'), t3Db: null })
  try {
    svc.grant('thread-a', [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }], {})
    const typed = await svc.runTool('thread-a', 'type', { text: 'a long text the user stops with Esc' })
    assert.equal(typed.isError, true)
    assert.match(typed.content[0].text, /stopped computer use with Esc/)
    assert.equal(svc.holder, null)
    const again = await svc.runTool('thread-a', 'key', { text: 'Return' })
    assert.equal(again.isError, true)
    assert.match(again.content[0].text, /stopped computer use with Esc/)
    assert.ok(!fake.commands().some(c => c.cmd === 'key'), 'no key after Esc')
    assert.deepEqual(fake.commands().filter(c => c.cmd === 'arm').map(c => c.on), [true, false])
  } finally {
    svc.stopEngine()
    await new Promise(resolve => setTimeout(resolve, 100))
    fs.rmSync(fake.dir, { recursive: true, force: true })
  }
})

test('Esc in the middle of typing, when the engine answers before its Esc event: the thread is told it was stopped', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const fake = fakeEngine('error-first')
  const svc = createService({ engineExe: () => fake.exe, spawnEngine: fake.spawnEngine, enabled: () => true, dataDir: path.join(fake.dir, 'data'), t3Db: null })
  try {
    svc.grant('thread-a', [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }], {})
    const typed = await svc.runTool('thread-a', 'type', { text: 'a long text the user stops with Esc' })
    assert.equal(typed.isError, true)
    assert.match(typed.content[0].text, /stopped computer use with Esc/)
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(svc.holder, null)
    assert.match((await svc.runTool('thread-a', 'key', { text: 'Return' })).content[0].text, /stopped computer use with Esc/)
  } finally {
    svc.stopEngine()
    await new Promise(resolve => setTimeout(resolve, 100))
    fs.rmSync(fake.dir, { recursive: true, force: true })
  }
})

test('the engine stops typing, held keys, drags, clicks and scrolling at their next step once Esc was pressed', () => {
  const source = fs.readFileSync(path.join(HERE, '..', 'features', 'computer-use', 'engine', 'VoidComputer.cs'), 'utf8')
  const body = name => {
    const start = source.search(new RegExp(`static (void|string|Dictionary<string, object>) ${name}\\(`))
    assert.ok(start >= 0, name)
    return source.slice(start, source.indexOf('\n        }\n', start))
  }
  for (const name of ['TypeText', 'KeyCombo', 'Drag', 'Borrowing', 'ClickFor', 'PressOn', 'Scroll']) assert.match(body(name), /ThrowIfStopped\(\)/, `${name} checks for Esc`)
  // A button that is down always comes up again.
  assert.match(body('Button'), /if \(action != "up"\) ThrowIfStopped\(\);/)
  assert.match(body('KeyCombo'), /PauseUnlessStopped\(/)
  assert.match(source, /stopRequested = true;\s*\n\s*Emit\(new Dictionary<string, object> \{ \{ "event", "escape" \} \}\)/)
  assert.match(body('Arm'), /if \(on\) stopRequested = false;/)
})

test('a click meant for a window is pressed only through the last look, and that look has a thread of its own', () => {
  const source = fs.readFileSync(path.join(HERE, '..', 'features', 'computer-use', 'engine', 'VoidComputer.cs'), 'utf8')
  const body = name => {
    const start = source.indexOf(name)
    assert.ok(start >= 0, name)
    return source.slice(start, source.indexOf('\n        }\n', start))
  }
  // The second press of a double click does not get what the first one opened.
  assert.match(body('static string ClickFor('), /PressOn\(user, meant, x, y, button\)[\s\S]*if \(meant != 0 && !InFront\(meant, x, y\)\) break;[\s\S]*Press\(user, [^\n]*Near\(at, x, y\)[^\n]*InFront\(meant, x, y\)/)
  assert.doesNotMatch(body('static string ClickFor('), /Send\(/)
  // The app is waited for before the user's mouse is held still.
  assert.match(body('static string PressOn('), /InTheWay\([\s\S]*Press\(user, [^\n]*Near\(at, x, y\)[^\n]*Busy\.Now\(thread\)[^\n]*InFront\(hwnd, x, y\)[^\n]*Near\(Pointer\(\), x, y\)\)\);\n\s*if \(!look\.Held\) return null;/)
  const press = body('static LastLook Press(UserPointer user, int x, int y, Native.INPUT[]')
  assert.match(press, /new LastLook\([\s\S]*user\.Press\(look\);[\s\S]*if \(!user\.Take\([^\n]*\) look\.GiveWay\(\);\s*else if \([^\n]*!Stays\(x, y\)\) look\.Miss\(\);[\s\S]*Send\([\s\S]*finally\s*\{\s*look\.Release\(\);\s*user\.Press\(null\);/)
  assert.doesNotMatch(press, /InTheWay|Listens|UntilLetGo/)
  // On the thread that presses, Windows once let a press through without its answer (measured on GitHub).
  assert.match(body('class MouseHook'), /new Thread\(Run\)[\s\S]*void Run\(\)[\s\S]*hook = Hook\(\)[\s\S]*GetMessage\([\s\S]*UnhookWindowsHookEx\(hook\)[\s\S]*IntPtr Hook\(\) \{ return Native\.SetWindowsHookEx\(/)
})

test('the pointer is borrowed only while the mouse hook watches, so that what the user presses goes where his hand is', () => {
  const source = fs.readFileSync(path.join(HERE, '..', 'features', 'computer-use', 'engine', 'VoidComputer.cs'), 'utf8')
  const body = name => {
    const start = source.indexOf(name)
    assert.ok(start >= 0, name)
    return source.slice(start, source.indexOf('\n        }\n', start))
  }
  // Every click and scroll: the hook is there before anything else happens, and an error or Esc gives the pointer back.
  assert.match(body('static Dictionary<string, object> Borrowing('), /Watch\(\);[\s\S]*try \{ not = work\(user\); \}\s*catch \(Exception\) \{ Unwatch\(true\); throw; \}/)
  for (const name of ['Click', 'Scroll']) assert.match(body(`static Dictionary<string, object> ${name}(`), /(return|answer =) Borrowing\(r, user =>/)
  for (const name of ['static Dictionary<string, object> Click(', 'static string ClickFor(', 'static string PressOn(', 'static LastLook Press(UserPointer user, int x, int y, string', 'static LastLook Press(UserPointer user, int x, int y, Native.INPUT[]', 'static Dictionary<string, object> Scroll(']) {
    assert.doesNotMatch(body(name), /MoveTo\(|SetCursorPos|ToUser/, `${name} moves the pointer only through UserPointer`)
  }
  // What is meant to leave the pointer somewhere ends the watching first; handing the screen back ends it as well.
  assert.match(source, /case "move":\s*\{[^}]*Unwatch\(false, new Point\(x, y\)\);\s*MoveTo\(x, y\);/)
  assert.match(body('static void Button('), /Unwatch\(false\);[\s\S]*Send\(/)
  assert.match(body('static void Drag('), /Unwatch\(false, new Point\(fx, fy\)\);\s*MoveTo\(fx, fy\)/)
  assert.match(body('static void Arm('), /else Unwatch\(true\);/)
  assert.match(body('static void Unwatch('), /watch\.Dispose\(\);/)
  // Windows can have taken it away silently since the last time.
  assert.match(body('static UserPointer Watch('), /borrowed\.Begin\(\)\)\s*\{\s*watch\.Renew\(\);/)
  // The hook ends by itself with the first thing the user does after the engine is done.
  assert.match(body('class MouseHook'), /user\.Takes\([\s\S]*if \(user\.Over\) End\(\);/)
  // The lock that the hook waits for is never held while an event is sent, which would wait for the hook.
  assert.match(source, /new UserPointer\(Pointer, ToUser, UserHolds, /)
  assert.match(source, /static void ToUser\(Point at\) \{ Native\.SetCursorPos\(at\.X, at\.Y\); \}/)
})

test('the engine never makes a window vanish: every change of how one is shown goes through the call that looks whether it is there', () => {
  const source = fs.readFileSync(path.join(HERE, '..', 'features', 'computer-use', 'engine', 'VoidComputer.cs'), 'utf8')
  // Windows answers the first ShowWindow of a program that was started without a window by hiding that window.
  const start = source.indexOf('static void Show(')
  const show = source.slice(start, source.indexOf('\n        }\n', start))
  assert.match(show, /ShowWindow\(hwnd, how\);\s+if \(!Native\.IsWindowVisible\(hwnd\)\) Native\.ShowWindow\(hwnd, how\);/)
  assert.doesNotMatch(source.replace(show, ''), /Native\.ShowWindow\(/)
  assert.match(source, /if \(!Native\.IsWindowVisible\(hwnd\)\) Show\(hwnd, Native\.SW_SHOW\);/, 'one that is there is not shown again')
})

test('a takeover that cannot arm Esc leaves the screen free: other threads are not blocked, and the next try arms again', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-arm-'))
  const app = [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }]
  // The engine file is missing (an update could not rebuild it).
  const missing = createService({ engineExe: () => path.join(dir, 'none.exe'), enabled: () => true, dataDir: path.join(dir, 'data'), t3Db: null })
  missing.grant('thread-a', app, {})
  missing.grant('thread-b', app, {})
  const first = await missing.runTool('thread-a', 'screenshot', {})
  assert.match(first.content[0].text, /not built yet/)
  assert.equal(missing.holder, null)
  const other = await missing.runTool('thread-b', 'screenshot', {})
  assert.doesNotMatch(other.content[0].text, /Another Void Code thread/)
  fs.rmSync(dir, { recursive: true, force: true })

  // The engine runs but refuses to arm; the retry must ask it again.
  const fake = fakeEngine('no-arm')
  const svc = createService({ engineExe: () => fake.exe, spawnEngine: fake.spawnEngine, enabled: () => true, dataDir: path.join(fake.dir, 'data'), t3Db: null })
  try {
    svc.grant('thread-a', app, {})
    assert.equal((await svc.runTool('thread-a', 'key', { text: 'Return' })).isError, true)
    assert.equal(svc.holder, null)
    assert.equal((await svc.runTool('thread-a', 'key', { text: 'Return' })).isError, true)
    assert.deepEqual(fake.commands().filter(c => c.cmd === 'arm').map(c => c.on), [true, true])
    assert.ok(!fake.commands().some(c => c.cmd === 'key'))
  } finally {
    svc.stopEngine()
    await new Promise(resolve => setTimeout(resolve, 100))
    fs.rmSync(fake.dir, { recursive: true, force: true })
  }
})

test('handing back: windows of granted apps that Void Code opened or brought up go back down, the hidden ones come back', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const apps = [
    { found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' },
    { found: true, name: 'Browser', exes: ['browser.exe'], tier: 'full' },
  ]
  for (const keep of [false, true]) {
    const fake = fakeEngine('layout')
    const svc = createService({ engineExe: () => fake.exe, spawnEngine: fake.spawnEngine, enabled: () => true, dataDir: path.join(fake.dir, 'data'), t3Db: null })
    try {
      svc.grant('thread-a', apps, {})
      if (keep) assert.equal((await svc.runTool('thread-a', 'open_application', { app: 'Browser', keep_open: true })).isError, undefined)
      else assert.equal((await svc.runTool('thread-a', 'key', { text: 'Return' })).isError, undefined)
      await svc.release('turn-end')
      const sent = fake.commands()
      // The music player is not granted: hidden while Void Code works, back afterwards, never minimised by tidying.
      assert.deepEqual(sent.find(c => c.cmd === 'hide').hwnds, [3])
      assert.deepEqual(sent.find(c => c.cmd === 'restore').hwnds, [3])
      // The editor was open before and stays. Its new second window goes down; so does the browser, which was
      // minimised before, unless the user asked to see it (keep_open).
      assert.deepEqual(sent.find(c => c.cmd === 'minimize').hwnds, keep ? [4] : [2, 4])
      assert.ok(sent.findIndex(c => c.cmd === 'minimize') < sent.findIndex(c => c.cmd === 'restore'))
    } finally {
      svc.stopEngine()
      await new Promise(resolve => setTimeout(resolve, 100))
      fs.rmSync(fake.dir, { recursive: true, force: true })
    }
  }
})

test('the pointer: back where the user had it at the end, and after each click once the user moves the mouse meanwhile', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const app = [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }]
  for (const userMoves of [false, true]) {
    const fake = fakeEngine()
    const svc = createService({ engineExe: () => fake.exe, spawnEngine: fake.spawnEngine, enabled: () => true, dataDir: path.join(fake.dir, 'data'), t3Db: null })
    const moves = () => fake.commands().filter(c => c.cmd === 'move').map(c => [c.x, c.y])
    try {
      svc.grant('thread-a', app, {})
      await svc.runTool('thread-a', 'screenshot', {})
      assert.equal((await svc.runTool('thread-a', 'left_click', { coordinate: [100, 100] })).isError, undefined)
      // Nobody touched the mouse: it stays where Void Code clicked, so whatever opened there stays open.
      assert.deepEqual(moves(), [])
      if (userMoves) {
        fs.writeFileSync(fake.log + '.pos', JSON.stringify({ x: 700, y: 600 }))
        assert.equal((await svc.runTool('thread-a', 'left_click', { coordinate: [200, 200] })).isError, undefined)
        assert.deepEqual(moves(), [[700, 600]], 'the user gets the pointer back right after the click')
      }
      await svc.release('turn-end')
      assert.deepEqual(moves().at(-1), userMoves ? [700, 600] : [5, 5])
    } finally {
      svc.stopEngine()
      await new Promise(resolve => setTimeout(resolve, 100))
      fs.rmSync(fake.dir, { recursive: true, force: true })
    }
  }
})

// overlay.cjs runs in Electron's main process; here it gets a stand-in for 'electron' that does nothing.
async function loadOverlay() {
  const { createRequire } = await import('node:module')
  const require = createRequire(import.meta.url)
  const Module = require('node:module')
  const inert = new Proxy(function () {}, { get: () => inert, apply: () => inert, construct: () => inert })
  const original = Module._load
  Module._load = function (request, ...rest) {
    return request === 'electron' ? inert : original.call(this, request, ...rest)
  }
  try {
    return require('../features/computer-use/overlay.cjs')
  } finally {
    Module._load = original
  }
}

test('overlay: follows the service again after the server died mid-stream or went silent', async () => {
  const http = await import('node:http')
  const { connect } = await loadOverlay()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-overlay-'))
  const tokenFile = path.join(dir, 'token')
  fs.writeFileSync(tokenFile, 'token-1')
  const seen = []
  let connections = 0
  let arrived = () => {}
  const server = http.createServer((req, res) => {
    connections++
    seen.push(req.headers['x-void-token'])
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (connections === 1) {
      // Void Code's server crashes in the middle of the stream: no proper end, the socket just goes.
      res.write(`data: ${JSON.stringify({ type: 'start' })}\n\n`, () => setTimeout(() => res.socket.destroy(), 30))
    }
    // The second connection stays silent: no events, no pings.
    arrived()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const until = (n, ms = 3000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`only ${connections} connections`)), ms)
      arrived = () => connections >= n && (clearTimeout(timer), resolve())
      arrived()
    })
  const events = []
  const options = { port: server.address().port, tokenFile, retryMs: 50, silenceMs: 1500, onEvent: e => events.push(e.type) }
  try {
    connect(options)
    await until(1)
    // After a restart the service has a new token; the next connection reads it.
    fs.writeFileSync(tokenFile, 'token-2')
    // Well before the silence watch would step in.
    await until(2, 800)
    assert.deepEqual(events, ['start'])
    await until(3)
    assert.deepEqual(seen.slice(0, 3), ['token-1', 'token-2', 'token-2'])
  } finally {
    options.closed = true
    server.closeAllConnections()
    server.close()
    await new Promise(resolve => setTimeout(resolve, 100))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

// ---- Antigravity and the Gemini CLI: cards in Void Code's own window ----

/** A stand-in for the Computer Use service: answers what mcp.mjs asks and records it. */
async function fakeService(handlers) {
  const http = await import('node:http')
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-win-'))
  fs.mkdirSync(path.join(home, 'void', 'computer-use'), { recursive: true })
  fs.writeFileSync(path.join(home, 'void', 'computer-use', 'token'), 'test-token')
  // As in the app: the MCP server is a copy next to the token.
  const mcp = path.join(home, 'void', 'computer-use', 'mcp.mjs')
  fs.copyFileSync(MCP, mcp)
  const calls = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => (raw += chunk))
    req.on('end', async () => {
      if (req.headers['x-void-token'] !== 'test-token') return res.writeHead(401).end()
      if (req.url.startsWith('/v1/attach')) return res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const body = raw ? JSON.parse(raw) : {}
      calls.push({ url: req.url, body })
      const answer = (await handlers[req.url]?.(body)) ?? (req.url === '/v1/thread' ? { ok: true, known: true } : { ok: true })
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { home, mcp, calls, port: String(server.address().port), close: () => (server.close(), fs.rmSync(home, { recursive: true, force: true })) }
}

const resolvedApps = () => ({ ok: true, granted: [], apps: [{ query: 'Notepad', found: true, name: 'Notepad', tier: 'full' }, { query: 'Brave', found: true, name: 'Brave', tier: 'full', warning: 'web' }] })

test('MCP: for Antigravity the card goes to Void Code\'s window through the service, never as an elicitation', async () => {
  let waits = 0
  const svc = await fakeService({
    '/v1/resolve': resolvedApps,
    '/v1/ask/wait': () => (++waits < 2 ? { ok: true, state: 'pending' } : { ok: true, state: 'answered', accept: true, selection: { apps: ['Notepad'], extras: [] } }),
  })
  const mcp = startMcp({ T3CODE_THREAD_ID: 'thread-agy', VOID_COMPUTER_PORT: svc.port, VOID_COMPUTER_APPROVAL: 'window' }, svc.mcp)
  try {
    await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'agy', version: '1' } })
    const answer = await mcp.call('tools/call', { name: 'request_access', arguments: { apps: ['Notepad', 'Brave'], reason: 'Notiz schreiben' }, _meta: { progressToken: 'p1' } })
    const text = answer.result.content[0].text
    assert.match(text, /Notepad: granted, tier full/)
    assert.match(text, /Brave: declined by the user \(unticked on the card\)/)
    assert.equal(mcp.requests.filter(m => m.method === 'elicitation/create').length, 0)
    const ask = svc.calls.find(c => c.url === '/v1/ask')
    assert.equal(ask.body.thread, 'thread-agy')
    assert.deepEqual(ask.body.card.apps.map(a => [a.app, a.risk]), [['Notepad', null], ['Brave', 'web']])
    assert.ok(svc.calls.filter(c => c.url === '/v1/ask/wait').every(c => c.body.id === ask.body.card.id))
    // While it waited, the client heard that the call is still alive.
    assert.ok(mcp.requests.some(m => m.method === 'notifications/progress' && m.params.progressToken === 'p1'))
    assert.deepEqual(svc.calls.filter(c => c.url === '/v1/grant').map(c => c.body.apps.map(a => a.name)), [['Notepad']])
  } finally {
    mcp.stop()
    svc.close()
  }
})

test('MCP: a client that cannot ask gets the card in Void Code\'s window; a closed card grants nothing', async () => {
  const svc = await fakeService({ '/v1/resolve': resolvedApps, '/v1/ask/wait': () => ({ ok: true, state: 'cancelled' }) })
  const mcp = startMcp({ T3CODE_THREAD_ID: 'thread-x', VOID_COMPUTER_PORT: svc.port }, svc.mcp)
  try {
    await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'other', version: '1' } })
    const text = (await mcp.call('tools/call', { name: 'request_access', arguments: { apps: ['Notepad'], reason: 'x' } })).result.content[0].text
    assert.match(text, /Notepad: not granted\./)
    assert.match(text, /closed without an answer/)
    assert.ok(svc.calls.some(c => c.url === '/v1/ask'))
    assert.equal(svc.calls.filter(c => c.url === '/v1/grant').length, 0)
  } finally {
    mcp.stop()
    svc.close()
  }
})

test('MCP: started by Antigravity without the thread variable, it asks the service which thread its agent belongs to', async () => {
  const svc = await fakeService({ '/v1/whoami': body => ({ ok: true, thread: body.pid === process.pid ? 'thread-found' : null }) })
  const mcp = startMcp({ VOID_COMPUTER_PORT: svc.port, VOID_COMPUTER_FIND_THREAD: '1' }, svc.mcp)
  try {
    const init = await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agy', version: '1' } })
    assert.match(init.result.instructions, /request_access/)
    assert.ok((await mcp.call('tools/list', {})).result.tools.length > 10)
    await mcp.call('tools/call', { name: 'screenshot', arguments: {} })
    assert.equal(svc.calls.find(c => c.url === '/v1/tool').body.thread, 'thread-found')
  } finally {
    mcp.stop()
    svc.close()
  }
  // Without the setting (the Claude CLI in a terminal) nothing is looked up and no tools are offered.
  const plain = await fakeService({ '/v1/whoami': () => ({ ok: true, thread: 'thread-found' }) })
  const cli = startMcp({ VOID_COMPUTER_PORT: plain.port }, plain.mcp)
  try {
    await cli.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' } })
    assert.deepEqual((await cli.call('tools/list', {})).result.tools, [])
    assert.equal(plain.calls.length, 0)
  } finally {
    cli.stop()
    plain.close()
  }
})

test('service: a card for the window is shown only to Void Code\'s window, narrowed by the answer, and read once', async () => {
  const { createService, parseAskCard } = await import('../features/computer-use/service.mjs')
  const id = 'a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d'
  const card = { id, apps: [{ app: 'Notepad', tier: 'full' }, { app: 'Brave', tier: 'full', risk: 'web' }], extras: ['clipboardWrite'], reason: 'Notiz' }
  assert.equal(parseAskCard({ ...card, id: 'short' }), null)
  assert.equal(parseAskCard({ ...card, apps: [{ app: 'X', tier: 'root' }] }), null)
  assert.equal(parseAskCard({ ...card, extras: ['everything'] }), null)
  assert.equal(parseAskCard({ ...card, apps: [], extras: [] }), null)
  assert.equal(parseAskCard(card).kind, 'access')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-asks-'))
  const svc = createService({ engineExe: () => path.join(dir, 'none.exe'), enabled: () => true, dataDir: dir, t3Db: null })
  const server = svc.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  const token = fs.readFileSync(path.join(dir, 'token'), 'utf8').trim()
  const post = (pathname, body) => fetch(base + pathname, { method: 'POST', headers: { 'x-void-token': token }, body: JSON.stringify(body) }).then(r => r.json())
  const asks = (thread, origin) => fetch(`${base}/v1/asks?thread=${thread}`, { headers: origin ? { Origin: origin } : {} })
  const answer = (body, origin = 't3code://app') => fetch(`${base}/v1/answer`, { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: origin }, body: JSON.stringify(body) })
  try {
    assert.equal((await post('/v1/ask', { thread: 'thread-a', card })).ok, true)
    assert.equal((await post('/v1/ask', { thread: 'thread-a', card })).ok, false)
    assert.equal((await asks('thread-a', 'https://evil.example')).status, 403)
    assert.deepEqual((await (await asks('thread-b', 't3code://app')).json()).asks, [])
    const listed = await (await asks('thread-a', 't3code://app')).json()
    assert.deepEqual(listed.asks.map(a => [a.id, a.card.apps.map(x => x.app)]), [[id, ['Notepad', 'Brave']]])
    assert.equal((await answer({ id, accept: true, apps: ['Notepad'] }, 'https://evil.example')).status, 403)
    // Another thread cannot wait on it; the answer cannot add what the card did not ask for.
    assert.equal((await post('/v1/ask/wait', { thread: 'thread-b', id, waitMs: 0 })).state, 'gone')
    const waiting = post('/v1/ask/wait', { thread: 'thread-a', id, waitMs: 5000 })
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal((await answer({ id, accept: true, apps: ['Notepad', 'Excel'], extras: ['clipboardWrite', 'systemKeys'] })).status, 200)
    assert.deepEqual(await waiting, { ok: true, state: 'answered', accept: true, selection: { apps: ['Notepad'], extras: ['clipboardWrite'] } })
    assert.equal((await post('/v1/ask/wait', { thread: 'thread-a', id, waitMs: 0 })).state, 'gone')
    assert.equal((await answer({ id, accept: true, apps: ['Notepad'] })).status, 404)

    // A declined card and a cancelled one.
    const second = { ...card, id: 'b1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d' }
    await post('/v1/ask', { thread: 'thread-a', card: second })
    await answer({ id: second.id, accept: false })
    assert.deepEqual(await post('/v1/ask/wait', { thread: 'thread-a', id: second.id, waitMs: 0 }), { ok: true, state: 'answered', accept: false, selection: null })
    const third = { ...card, id: 'c1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d' }
    await post('/v1/ask', { thread: 'thread-a', card: third })
    assert.equal((await post('/v1/ask/wait', { thread: 'thread-a', id: third.id, waitMs: 0 })).state, 'pending')
    await post('/v1/ask/cancel', { thread: 'thread-a', id: third.id })
    assert.deepEqual((await (await asks('thread-a')).json()).asks, [])
  } finally {
    server.close()
    svc.stopEngine()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('setup for Antigravity and the Gemini CLI: our entry in mcpServers, everything else untouched, with a backup', async () => {
  const { writeJsonAgent, jsonAgentState, jsonAgentEntry, launcherText, AGENT_SERVER } = await import('../features/computer-use/extension.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-gemini-'))
  const file = path.join(dir, 'config', 'mcp_config.json')
  const entry = jsonAgentEntry(path.join(dir, 'void-computer-agents.cmd'), { trust: true })
  try {
    // A file that does not exist yet is created with only our server.
    assert.equal(writeJsonAgent(file, entry, true), true)
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers[AGENT_SERVER], entry)
    assert.equal(writeJsonAgent(file, entry, true), false)
    assert.ok(jsonAgentState(file, entry).current)

    const theirs = { mcpServers: { filesystem: { command: 'npx', args: ['fs'] }, [AGENT_SERVER]: entry }, other: { keep: [1, 2] } }
    fs.writeFileSync(file, JSON.stringify(theirs))
    const before = fs.readFileSync(file, 'utf8')
    assert.equal(writeJsonAgent(file, entry, false), true)
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { mcpServers: { filesystem: { command: 'npx', args: ['fs'] } }, other: { keep: [1, 2] } })
    assert.equal(fs.readFileSync(`${file}.void-backup`, 'utf8'), before)
    assert.equal(writeJsonAgent(file, entry, false), false)
    assert.equal(jsonAgentState(file, entry).present, false)

    // A file saved with a byte order mark is still read and merged.
    fs.writeFileSync(file, '﻿' + JSON.stringify({ mcpServers: { filesystem: { command: 'npx' } } }))
    assert.equal(writeJsonAgent(file, entry, true), true)
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers), ['filesystem', AGENT_SERVER])
    assert.equal(writeJsonAgent(file, entry, false), true)

    // Someone else's void-computer, and a file with comments, stay as they are.
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { [AGENT_SERVER]: { command: 'mine.exe' } } }))
    assert.throws(() => writeJsonAgent(file, entry, true), /did not write/)
    assert.equal(jsonAgentState(file, entry).foreign, true)
    fs.writeFileSync(file, '{ // settings\n "mcpServers": {} }')
    assert.throws(() => writeJsonAgent(file, entry, true), /not plain JSON/)
    assert.ok(jsonAgentState(file, entry).broken)
    assert.equal(fs.readFileSync(file, 'utf8'), '{ // settings\n "mcpServers": {} }')

    // The launcher sets what the MCP server needs, finds mcp.mjs next to itself and keeps a % in the path literal.
    const text = launcherText('C:\\Apps\\100% Void\\Void Code.exe')
    assert.match(text, /set "ELECTRON_RUN_AS_NODE=1"/)
    assert.match(text, /set "VOID_COMPUTER_APPROVAL=window"/)
    assert.ok(text.includes('"C:\\Apps\\100%% Void\\Void Code.exe" "%~dp0mcp.mjs"'))
    assert.ok(!text.includes('chcp'))
    assert.ok(launcherText('C:\\Users\\Jörg\\Void Code\\Void Code.exe').includes('chcp 65001 >nul'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the launcher starts the MCP server through cmd as Antigravity and the Gemini CLI do, in a folder with spaces', { skip: process.platform !== 'win32' }, async () => {
  const { launcherText, jsonAgentEntry } = await import('../features/computer-use/extension.mjs')
  const svc = await fakeService({ '/v1/whoami': () => ({ ok: true, thread: 'thread-cmd' }) })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void cu launcher '))
  try {
    fs.copyFileSync(MCP, path.join(dir, 'mcp.mjs'))
    fs.writeFileSync(path.join(dir, 'token'), 'test-token')
    const launcher = path.join(dir, 'void-computer-agents.cmd')
    // Plain Node stands in for Void Code's executable here.
    fs.writeFileSync(launcher, launcherText(process.execPath))
    const entry = jsonAgentEntry(launcher)
    const env = { ...process.env, VOID_COMPUTER_PORT: svc.port }
    delete env.T3CODE_THREAD_ID
    delete env.VOID_THREAD_ID
    const child = spawn(entry.command, entry.args, { env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    let buffer = ''
    const lines = []
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      buffer += chunk
      let i
      while ((i = buffer.indexOf('\n')) >= 0) {
        lines.push(JSON.parse(buffer.slice(0, i)))
        buffer = buffer.slice(i + 1)
      }
    })
    const ask = async (id, method, params) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      for (let i = 0; i < 250; i++) {
        const found = lines.find(m => m.id === id)
        if (found) return found
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      throw new Error(`no answer to ${method}`)
    }
    const init = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'agy', version: '1' } })
    assert.match(init.result.instructions, /request_access/)
    assert.ok((await ask(2, 'tools/list', {})).result.tools.length > 10)
    assert.ok(svc.calls.some(c => c.url === '/v1/whoami'))
    child.stdin.end()
    await new Promise(resolve => child.once('exit', resolve))
  } finally {
    svc.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("MCP: finds the service of the Void Code that copied it (service.json next to it), so a test copy never reaches the user's app", async () => {
  const svc = await fakeService({ '/v1/resolve': resolvedApps, '/v1/ask/wait': () => ({ ok: true, state: 'cancelled' }) })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-copy-'))
  fs.copyFileSync(MCP, path.join(dir, 'mcp.mjs'))
  fs.writeFileSync(path.join(dir, 'token'), 'test-token')
  fs.writeFileSync(path.join(dir, 'service.json'), JSON.stringify({ port: Number(svc.port) }))
  const env = { T3CODE_THREAD_ID: 'thread-copy' }
  delete process.env.VOID_COMPUTER_PORT
  const mcp = startMcp(env, path.join(dir, 'mcp.mjs'))
  try {
    await mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'other', version: '1' } })
    await mcp.call('tools/call', { name: 'request_access', arguments: { apps: ['Notepad'], reason: 'x' } })
    assert.ok(svc.calls.some(c => c.url === '/v1/resolve'), 'asked the service named in service.json')
  } finally {
    mcp.stop()
    svc.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('service: a request target that URL cannot parse gets a 400 and does not end the server', async () => {
  const net = await import('node:net')
  const { createService } = await import('../features/computer-use/service.mjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-url-'))
  const svc = createService({ engineExe: () => path.join(dir, 'none.exe'), enabled: () => true, dataDir: dir, t3Db: null })
  const server = svc.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  const port = server.address().port
  try {
    // Node's HTTP parser accepts this absolute-form target; WHATWG URL throws on it.
    const raw = await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', () => sock.end('GET http://[/ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'))
      let text = ''
      sock.setEncoding('utf8')
      sock.on('data', c => (text += c))
      sock.on('end', () => resolve(text))
      sock.on('error', reject)
    })
    assert.match(raw, /^HTTP\/1\.1 400/)
    const again = await fetch(`http://127.0.0.1:${port}/v1/selection`, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' })
    assert.equal(again.status, 403)
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ---- only Void Code's own threads: a T3 Code on the same computer shares the agents' settings ----

const initialize = mcp => mcp.call('initialize', { protocolVersion: '2025-06-18', capabilities: { elicitation: {} }, clientInfo: { name: 'claude', version: '1' } })
const toolCount = async mcp => (await mcp.call('tools/list', {})).result.tools.length

test('MCP: a thread of T3 Code gets no tools; one of Void Code gets them with either variable', async () => {
  const svc = await fakeService({ '/v1/thread': body => ({ ok: true, known: body.thread === 'void-thread' }) })
  const count = async env => {
    const mcp = startMcp({ VOID_COMPUTER_PORT: svc.port, ...env }, svc.mcp)
    try {
      const init = await initialize(mcp)
      const tools = await toolCount(mcp)
      if (tools === 0) {
        const refused = await mcp.call('tools/call', { name: 'screenshot', arguments: {} })
        assert.equal(refused.result.isError, true)
      }
      assert.equal(/request_access/.test(init.result.instructions ?? ''), tools > 0)
      return tools
    } finally {
      mcp.stop()
    }
  }
  try {
    assert.equal(await count({ T3CODE_THREAD_ID: 't3-thread' }), 0)
    // A T3 Code started from a Void Code thread hands the variable on, and sets its own id next to it.
    assert.equal(await count({ T3CODE_THREAD_ID: 't3-thread', VOID_THREAD_ID: 'void-thread' }), 0)
    assert.ok(!svc.calls.some(c => c.url === '/v1/tool'), 'nothing reached the computer')
    assert.ok((await count({ T3CODE_THREAD_ID: 'void-thread' })) > 10)
    const asked = svc.calls.filter(c => c.url === '/v1/thread').length
    assert.ok((await count({ T3CODE_THREAD_ID: 'void-thread', VOID_THREAD_ID: 'void-thread' })) > 10)
    assert.ok((await count({ VOID_THREAD_ID: 'void-thread' })) > 10)
    assert.equal(svc.calls.filter(c => c.url === '/v1/thread').length, asked, 'VOID_THREAD_ID needs no question')
  } finally {
    svc.close()
  }
})

test('service: only threads in Void Code\'s own database are served, a brand-new one as soon as its row is there', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const { DatabaseSync } = await import('node:sqlite')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-threads-'))
  const file = path.join(dir, 'statev2.sqlite')
  const svc = createService({ engineExe: () => path.join(dir, 'none.exe'), enabled: () => true, dataDir: path.join(dir, 'data'), t3Db: file, threadWaitMs: 1200 })
  const server = svc.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  const token = fs.readFileSync(path.join(dir, 'data', 'token'), 'utf8').trim()
  const post = (pathname, body) => fetch(`http://127.0.0.1:${server.address().port}${pathname}`, { method: 'POST', headers: { 'x-void-token': token }, body: JSON.stringify(body) }).then(r => r.json())
  const error = console.error
  console.error = () => {}
  let db = null
  try {
    assert.equal((await post('/v1/thread', { thread: 'mine' })).known, false, 'no database, no thread')
    db = new DatabaseSync(file)
    db.exec('create table orchestration_v2_projection_threads (thread_id text primary key)')
    db.exec("insert into orchestration_v2_projection_threads values ('mine')")
    assert.equal((await post('/v1/thread', { thread: 'mine' })).known, true)
    assert.equal((await post('/v1/thread', { thread: 'foreign' })).known, false)
    // Every call is checked, not only the one that shows the tools.
    const tool = await post('/v1/tool', { thread: 'foreign', name: 'screenshot', args: {} })
    assert.equal(tool.isError, true)
    assert.match(tool.content[0].text, /only in Void Code threads/)
    for (const pathname of ['/v1/ask', '/v1/grant', '/v1/resolve']) assert.equal((await post(pathname, { thread: 'foreign', apps: [] })).ok, false, pathname)
    assert.equal((await post('/v1/resolve', { thread: 'mine', apps: [] })).error?.includes?.('only in Void Code threads') ?? false, false)
    // The agent of a new thread can be quicker than the thread's row.
    const early = post('/v1/thread', { thread: 'new' })
    await new Promise(resolve => setTimeout(resolve, 400))
    db.exec("insert into orchestration_v2_projection_threads values ('new')")
    assert.equal((await early).known, true)
  } finally {
    console.error = error
    db?.close()
    server.close()
    svc.stopEngine()
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {} // the service keeps its read-only connection; the temp root goes at the end
  }
})

// ---- the measurements ----

const readLines = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))

test('metrics: every call leaves one line of figures; never texts, app names, titles, paths or thread ids', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const fake = fakeEngine('picture')
  const data = path.join(fake.dir, 'data')
  const options = { engineExe: () => fake.exe, spawnEngine: fake.spawnEngine, enabled: () => true, dataDir: data, t3Db: null }
  const svc = createService(options)
  let next = null
  try {
    const thread = 'thread-secret-4711'
    svc.grant(thread, [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }], { clipboardWrite: true })
    const run = (name, args) => svc.runTool(thread, name, args)
    assert.ok(!(await run('screenshot', {})).isError)
    await run('computer_batch', { actions: [{ action: 'left_click', coordinate: [10, 10] }, { action: 'key', text: 'ctrl+s' }, { action: 'wait', duration: 0.05 }] })
    await run('write_clipboard', { text: 'CLIPBOARD-SECRET' })
    assert.ok((await run('open_application', { app: 'SecretApp' })).isError)
    await run('computer_batch', { actions: [{ action: 'SECRET-ACTION' }] })
    await run('SECRET-TOOL', {})
    await run('__proto__', {})
    await run('left_click', { coordinate: ['SECRET-COORDINATE', 1] })
    // The fake engine presses Esc in the middle of typing.
    assert.ok((await run('type', { text: 'TYPED-SECRET password' })).isError)
    await svc.metricsWritten()

    const file = path.join(data, 'metrics.jsonl')
    const content = fs.readFileSync(file, 'utf8')
    for (const secret of ['SECRET', 'secret', 'password', 'ditor', 'C:/', 'thread', 'ctrl', '4711', fake.dir]) assert.ok(!content.includes(secret), secret)
    const lines = readLines(file)
    assert.deepEqual(lines.map(l => [l.tool, l.take, l.error]), [
      ['screenshot', 1, null],
      ['computer_batch', 1, null],
      ['write_clipboard', 1, null],
      ['open_application', 1, 'not-granted'],
      ['computer_batch', 1, 'input'],
      ['left_click', 1, 'input'],
      ['type', 1, 'stopped'],
    ])
    assert.deepEqual(lines[1].steps, ['left_click', 'key', 'wait'])
    assert.ok(lines[1].waitMs >= 30 && lines[1].pauseMs === 0, JSON.stringify(lines[1]))
    assert.ok(lines[0].engineMs > 0 && lines[0].engineMs <= lines[0].ms)
    assert.equal(lines[0].imageBytes, 300)
    assert.ok(lines[0].imagePixels > 0 && lines[2].imagePixels === undefined)
    for (const line of lines) {
      const known = ['at', 'take', 'tool', 'steps', 'ms', 'engineMs', 'waitMs', 'pauseMs', 'imageBytes', 'imagePixels', 'error']
      assert.deepEqual(Object.keys(line).filter(k => !known.includes(k)), [])
    }

    // The next start goes on with the takeover numbers.
    next = createService(options)
    next.grant('thread-b', [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }], {})
    await next.runTool('thread-b', 'screenshot', {})
    await next.metricsWritten()
    assert.equal(readLines(file).at(-1).take, 2)
  } finally {
    // Hand the screen back first: a service that still holds it starts the engine again to restore the desktop.
    await next?.release('test')
    svc.stopEngine()
    next?.stopEngine()
    await new Promise(resolve => setTimeout(resolve, 100))
    fs.rmSync(fake.dir, { recursive: true, force: true })
  }
})

test('metrics: a file that cannot be written never gets in the way of computer use', async () => {
  const { createService } = await import('../features/computer-use/service.mjs')
  const fake = fakeEngine()
  const data = path.join(fake.dir, 'data')
  // A folder where the file should be: every read and write fails, like a locked file.
  fs.mkdirSync(path.join(data, 'metrics.jsonl'), { recursive: true })
  const svc = createService({ engineExe: () => fake.exe, spawnEngine: fake.spawnEngine, enabled: () => true, dataDir: data, t3Db: null })
  try {
    svc.grant('thread-a', [{ found: true, name: 'Editor', exes: ['editor.exe'], tier: 'full' }], {})
    for (let i = 0; i < 3; i++) assert.ok(!(await svc.runTool('thread-a', 'screenshot', {})).isError)
    await svc.metricsWritten()
  } finally {
    await svc.release('test')
    svc.stopEngine()
    await new Promise(resolve => setTimeout(resolve, 100))
    fs.rmSync(fake.dir, { recursive: true, force: true })
  }
})

test('metrics: the file never grows beyond its limit; the newest lines stay', async () => {
  const { createMetrics, MAX_BYTES } = await import('../features/computer-use/metrics.mjs')
  assert.ok(MAX_BYTES <= 1024 * 1024)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-metrics-'))
  try {
    const file = path.join(dir, 'metrics.jsonl')
    const metrics = createMetrics({ file, maxBytes: 600 })
    for (let take = 1; take <= 100; take++) {
      metrics.record({ take, tool: 'screenshot' })
      await metrics.flush()
      assert.ok(fs.statSync(file).size <= 600, String(take))
    }
    const lines = readLines(file)
    assert.equal(lines.at(-1).take, 100)
    assert.ok(lines.length > 5)
    lines.forEach((line, i) => assert.equal(line.take, 100 - lines.length + 1 + i))
    assert.equal(createMetrics({ file, maxBytes: 600 }).lastTake, 100)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('metrics: the evaluation reads a sample file and compares two periods', async () => {
  const tool = path.join(HERE, '..', '..', 'tools', 'computer-use-timing.mjs')
  const sample = path.join(HERE, 'fixtures', 'computer-use-metrics.jsonl')
  const { analyze, parseLines, parsePeriod } = await import('../../tools/computer-use-timing.mjs')
  const calls = parseLines(fs.readFileSync(sample, 'utf8'))
  assert.equal(calls.length, 6, 'the half line is left out')
  const early = analyze(calls, parsePeriod('..2026-12-04'))
  assert.equal(early.rounds, 4)
  assert.equal(early.takes, 1)
  assert.equal(early.thinkingMs, 3000 + 4000 + 4000)
  assert.equal(early.waitMs, 4000)
  assert.equal(early.totalMs, 11_000 + 6000)
  assert.equal(early.handsPerRound, 3 / 4)
  assert.equal(early.lookingRounds, 2)
  assert.deepEqual(early.errors, { 'screen-changed': 1 })
  assert.equal(analyze(calls, parsePeriod('2026-12-12..')).rounds, 2)

  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [tool, sample, '--a', '..2026-12-04', '--b', '2026-12-12..'])
    let out = ''
    child.stdout.on('data', chunk => (out += chunk))
    child.on('error', reject)
    child.on('exit', code => (code ? reject(new Error(`exit ${code}`)) : resolve(out)))
  })
  assert.match(output, /Rounds +4 +2\n/)
  assert.match(output, /Looking-only rounds +2 \(50 %\)/)
  // Older figures do not say how large the pictures were: left open instead of counted as nothing.
  assert.match(output, /Pictures per round +not measured +not measured\n/)
  assert.equal(analyze([...calls, { ...calls[0], at: '2026-12-13T00:00:00Z', imagePixels: 1456 * 819 }, { ...calls[0], at: '2026-12-13T00:00:01Z', imageBytes: 0 }], parsePeriod('2026-12-13..')).pixelsPerRound, (1456 * 819) / 2)
})

// ---- other plugins' hooks ----

test("Token Optimizer's hooks leave Computer Use alone and still see other MCP tools; its copy has a new version", () => {
  const plugin = path.join(HERE, '..', 'features', 'token-optimizer', 'plugin')
  const read = file => JSON.parse(fs.readFileSync(path.join(plugin, file), 'utf8'))
  const { hooks } = read('hooks/hooks.json')
  // As Claude names them: the plugin "void-computer" with its server "computer".
  const extension = fs.readFileSync(path.join(HERE, '..', 'features', 'computer-use', 'extension.mjs'), 'utf8')
  assert.match(extension, /^const PLUGIN = 'void-computer'$/m)
  assert.match(extension, /^const SERVER = 'computer'$/m)
  const own = [...fs.readFileSync(MCP, 'utf8').matchAll(/\bname: '([a-z_]+)',\s+(?:\/\/.*\s+)?description:/g)].map(m => `mcp__plugin_void-computer_computer__${m[1]}`)
  for (const name of ['screenshot', 'computer_batch', 'request_access', 'type']) assert.ok(own.includes(`mcp__plugin_void-computer_computer__${name}`), name)
  // Claude Code reads a matcher with such characters as a regular expression.
  const matching = (event, tool) => hooks[event].filter(h => h.matcher && new RegExp(h.matcher).test(tool))
  for (const event of ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']) {
    for (const tool of own) assert.equal(matching(event, tool).length, 0, `${event} ${tool}`)
  }
  for (const event of ['PreToolUse', 'PostToolUse']) {
    for (const tool of ['mcp__void-code__preview_open', 'mcp__plugin_other_server__screenshot', 'mcp__github__get_issue']) assert.equal(matching(event, tool).length, 1, `${event} ${tool}`)
  }
  assert.equal(matching('PostToolUse', 'Bash').length, 1)

  // Without a new version neither Void Code copies the folder again nor the Claude CLI updates the plugin. Numbers
  // only: the hooks find their version folder by Number.Number.Number.
  const version = read('.claude-plugin/plugin.json').version
  assert.equal(read('VENDOR.json').version, version)
  assert.match(version, /^\d+\.\d+\.\d+$/)
  assert.ok(version.localeCompare('5.13.78', 'en', { numeric: true }) > 0, version)
})
