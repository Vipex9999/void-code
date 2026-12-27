// Records the Computer Use demo for the README: a packaged Void Code on a clean Windows (the workflow
// "Computer Use demo"), with the demo database and a real Claude Code, signed in with a token from the environment. A Claude
// thread is asked to click through folders in File Explorer, open a text file and write in Notepad; the approval
// cards are ticked off like a user would, and the whole desktop is filmed while Claude works. Twice: once with "Keep
// the chat in view" off (Void Code steps aside), once on (it shrinks to the edge of the screen). VOID_DEMO_VARIANTS
// (comma separated ids) picks some of them.
//   CLAUDE_CODE_OAUTH_TOKEN=... (from `claude setup-token`) node tools/record-computer-use.mjs <exe> <seed statev2.sqlite> <out dir>
// Writes <out dir>/<variant>.mp4 (30 fps), <variant>.json (when what happened, in seconds of the film, for the cut in
// tools/video) plus a screenshot and the page text of each run. Needs ffmpeg and claude on PATH.
// Run it only on a machine without a running Void Code: the app's local services (ports 24860-24862) must be its
// own, and it moves the real mouse.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { ask } from './lib/ask.mjs'
import { isThrowaway } from './lib/throwaway.mjs'

// It works in the build machine's own profile (Documents, Start menu) and moves the real mouse: never on a computer
// someone uses, and never next to a Void Code of its own.
if (!isThrowaway()) throw new Error('Only for GitHub Actions: this works in the real user profile and moves the real mouse.')

const [exe, seed, outDir] = process.argv.slice(2, 5).map(p => path.resolve(p))
const MODEL = process.env.VOID_DEMO_MODEL || 'claude-sonnet-5-5'
const WINDOW = { x: 210, y: 70, width: 1500, height: 920 }
// The folders Claude clicks through: in the build machine's own Documents, so Explorer shows them as on any PC.
const DOCUMENTS = path.join(os.homedir(), 'Documents')
const FILES = {
  'Weekend trip/ideas.txt': [
    'Weekend by the sea - ideas',
    '',
    '- Friday evening train, back on Sunday',
    '- Swim in the morning if it is warm enough',
    '- Rent bikes and ride along the coast',
    '- Fish restaurant at the harbour on Saturday',
    '- Evenings get windy, bring something warm',
    '- Sunglasses broke last time, need new ones',
    '- Take pictures for Grandma',
  ],
  'Weekend trip/train tickets.txt': ['Friday 17:42 platform 4', 'Sunday 16:10 back'],
  'Recipes/pancakes.txt': [
    'Pancakes for four',
    '',
    '250 g flour, 500 ml milk, 3 eggs, a pinch of salt.',
    'Butter for the pan. Serve with blueberries and maple syrup.',
  ],
  'Recipes/lemon cake.txt': ['Lemon cake', '', '200 g butter, 200 g sugar, 4 eggs, 250 g flour, 2 lemons.'],
  'Invoices 2026/march.txt': ['Invoice 2026-03', 'Paid.'],
  'Photos/README.txt': ['Holiday pictures go here.'],
}
const ASK = 'Show me on screen, without your own file tools: '
const VARIANTS = [
  {
    id: 'explorer',
    compact: false,
    prompt: `${ASK}in File Explorer, click your way to Documents > Weekend trip and open ideas.txt. Then turn the ideas into a tidy packing list and write it at the end of that file in Notepad. Do not save it.`,
  },
  {
    id: 'explorer-in-view',
    compact: true,
    prompt: `${ASK}in File Explorer, click your way to Documents > Recipes and open pancakes.txt. Then write a shopping list for it at the end of that file in Notepad. Do not save it.`,
  },
].filter(v => !process.env.VOID_DEMO_VARIANTS || process.env.VOID_DEMO_VARIANTS.split(',').includes(v.id))
const TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN
if (!TOKEN) throw new Error('CLAUDE_CODE_OAUTH_TOKEN is not set')
// The artifact is public: the token never goes into a file, even if something prints it.
const clean = text => String(text).split(TOKEN).join('[token]')
fs.mkdirSync(outDir, { recursive: true })

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-demo-'))
const dir = (...p) => { const d = path.join(root, ...p); fs.mkdirSync(d, { recursive: true }); return d }
const voidHome = dir('void'), userdata = dir('void', 'userdata'), workspace = dir('Notes')
fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
for (const [file, lines] of Object.entries(FILES)) {
  fs.mkdirSync(path.dirname(path.join(DOCUMENTS, file)), { recursive: true })
  fs.writeFileSync(path.join(DOCUMENTS, file), lines.join('\r\n') + '\r\n')
}
fs.writeFileSync(path.join(userdata, 'cli-command-first-launch'), '')
fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'en', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
// The demo project points at a folder on this machine and starts new threads with Claude.
const db = new DatabaseSync(path.join(userdata, 'statev2.sqlite'))
db.prepare('UPDATE projection_projects SET workspace_root = ?, default_model_selection_json = ?')
  .run(workspace, JSON.stringify({ instanceId: 'claudeAgent', model: MODEL }))
db.close()

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|T3_|ELECTRON_|CLAUDE|ANTHROPIC|NODE_OPTIONS|VOID_|VOIDCODE_)/i.test(k)))
Object.assign(env, {
  // The build machine's own profile, unlike the tour: Windows lists the Start menu apps (Notepad) only for it, and
  // nothing of a person is on that machine.
  VOIDCODE_HOME: voidHome, T3CODE_TELEMETRY_ENABLED: 'false', VOIDCODE_DISABLE_AUTO_UPDATE: 'true',
  CLAUDE_CODE_OAUTH_TOKEN: TOKEN, DISABLE_AUTOUPDATER: '1',
})
const child = spawn(exe, ['--remote-debugging-port=0'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
for (const s of [child.stdout, child.stderr]) s.on('data', b => { log += b })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (what, fn, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) {
    let v = null
    try { v = await fn() } catch (error) { if (String(error?.message).startsWith('Claude: ')) throw error }
    if (v) return v
    if (child.exitCode !== null) throw new Error(`the app exited (${child.exitCode}) while ${what}`)
  }
  throw new Error(`timeout while ${what}`)
}
const host = (p, body) => ask(`http://127.0.0.1:24860${p}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }, body === undefined ? 30_000 : 240_000).then(r => r.body)
const powershell = script => execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`$ProgressPreference = 'SilentlyContinue'
${script}`, 'utf16le').toString('base64')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })

// The window where a person would have it, in front, and nothing else open on the desktop.
const placeWindow = () => powershell(`
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class VoidDemoWindow {
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int hh, bool r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static void CloseTitled(string title) {
    EnumWindows((h, l) => { var s = new StringBuilder(256); GetWindowText(h, s, 256); if (s.ToString() == title) PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero); return true; }, IntPtr.Zero);
  }
}
"@
# The build machine's own notice about its paging file ("System Properties" over "Performance Options") is no part
# of the demo.
Get-Process SystemPropertiesPerformance -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
[VoidDemoWindow]::CloseTitled('System Properties')
[VoidDemoWindow]::CloseTitled('Performance Options')
# Explorer windows of an earlier run.
(New-Object -ComObject Shell.Application).Windows() | ForEach-Object { try { $_.Quit() } catch {} }
(New-Object -ComObject Shell.Application).MinimizeAll()
Start-Sleep -Milliseconds 600
$p = Get-Process -Id ${child.pid}
[VoidDemoWindow]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
[VoidDemoWindow]::MoveWindow($p.MainWindowHandle, ${WINDOW.x}, ${WINDOW.y}, ${WINDOW.width}, ${WINDOW.height}, $true) | Out-Null
[VoidDemoWindow]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
`)

// The whole desktop, without the system cursor: the visitor sees the pointer drawn for the person (white, in the
// app) and Computer Use's own gold cursor for Claude.
let film = null
let filmStart = 0
const startFilm = file => {
  filmStart = Date.now()
  film = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'gdigrab', '-framerate', '30', '-draw_mouse', '0', '-i', 'desktop',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', file], { stdio: ['pipe', 'inherit', 'inherit'] })
}
const stopFilm = async () => {
  if (!film) return
  const done = new Promise(r => film.once('exit', r))
  film.stdin.write('q')
  await Promise.race([done, sleep(15_000)])
  film = null
}

let ws
let failed = null
try {
  const port = await until('waiting for DevTools', () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1])
  const page = await until('waiting for the window', async () => (await ask(`http://127.0.0.1:${port}/json`, {}, 10_000)).body.find(t => t.type === 'page' && !t.url.startsWith('devtools')))
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0
  const waiting = new Map()
  ws.onmessage = m => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result) }
  const cdp = (method, params = {}) => new Promise(r => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const js = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value
  const shot = async name => {
    const r = await cdp('Page.captureScreenshot', { format: 'png' })
    if (r?.data) fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(r.data, 'base64'))
  }

  // ---- the person's pointer: glides to what they click, a gold ring shows the click
  const POINTER = `(() => {
    if (document.getElementById('void-demo-pointer')) return true
    const p = document.createElement('div')
    p.id = 'void-demo-pointer'
    p.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M5 3l14 9.5-6.2 1.3L9.6 20z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>'
    Object.assign(p.style, { position: 'fixed', left: (innerWidth - 220) + 'px', top: (innerHeight - 160) + 'px', zIndex: 2147483647, pointerEvents: 'none', transition: 'left .75s cubic-bezier(.45,0,.2,1), top .75s cubic-bezier(.45,0,.2,1)' })
    const ring = document.createElement('div')
    ring.id = 'void-demo-ring'
    Object.assign(ring.style, { position: 'absolute', left: '-11px', top: '-11px', width: '26px', height: '26px', borderRadius: '50%', border: '2px solid #ffc85a', opacity: '0', transform: 'scale(.4)', transition: 'opacity .35s, transform .35s' })
    p.appendChild(ring)
    document.documentElement.appendChild(p)
    return true
  })()`
  const pointAt = async (finder, ms = 900) => {
    await js(POINTER)
    const ok = await js(`(() => { const el = (${finder}); if (!el) return false; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); const p = document.getElementById('void-demo-pointer'); p.style.left = (r.left + Math.min(r.width / 2, 40)) + 'px'; p.style.top = (r.top + r.height / 2) + 'px'; return true })()`)
    if (!ok) throw new Error(`nothing to point at: ${finder.slice(0, 120)}`)
    await sleep(ms)
  }
  const ring = () => js(`(() => { const r = document.getElementById('void-demo-ring'); r.style.opacity = '1'; r.style.transform = 'scale(1)'; setTimeout(() => { r.style.opacity = '0'; r.style.transform = 'scale(.4)' }, 380) })()`)
  const click = async (finder, hold = 700) => {
    await pointAt(finder)
    await ring()
    await sleep(160)
    await js(`(${finder})?.click()`)
    await sleep(hold)
  }
  // Typing as a person types: a few characters at a time, with the small pauses of real typing.
  const type = async text => {
    for (let i = 0; i < text.length;) {
      const n = 1 + Math.floor(Math.random() * 3)
      await cdp('Input.insertText', { text: text.slice(i, i + n) })
      i += n
      await sleep(35 + Math.random() * 55 + (text[i - 1] === ' ' ? 40 : 0))
    }
  }
  const editor = `(() => { const e = document.querySelector('[data-testid="composer-editor"]'); return e?.isContentEditable ? e : e?.querySelector('[contenteditable="true"]') })()`
  const sendButton = `document.querySelector('button[aria-label="Submit message"], button[aria-label="Send message"]')`
  const stopButton = `document.querySelector('button[aria-label="Stop generation"]')`
  const allowButton = `[...document.querySelectorAll('[aria-label^="Void Code wants"] button')].find(b => b.textContent.trim().startsWith('Allow'))`

  const thread = `[...document.querySelectorAll('li[data-thread-item]')].find(e => e.textContent.includes('Release launch check'))`
  await until('finding the seeded thread', () => js(`!!${thread}`))
  await js(`localStorage.setItem('t3code:theme', 'dark'); localStorage.setItem('t3code:theme-appearance-mode', 'dark'); true`)
  await cdp('Page.reload')
  await sleep(1500)
  await until('finding the seeded thread again', () => js(`!!${thread}`))
  // Notices about the build machine (no Codex here, slow first requests) are not part of the demo.
  await js(`window.__voidDemoDismiss ??= setInterval(() => {
    const buttons = [...document.querySelectorAll('button')]
    buttons.find(b => /^Dismiss .+ provider (error|warning|disabled)$/.test(b.getAttribute('aria-label') ?? '') && !/claude/i.test(b.getAttribute('aria-label')))?.click()
    buttons.filter(b => b.getAttribute('aria-label') === 'Dismiss notification')
      .find(b => {
        for (let e = b.parentElement; e && e.querySelectorAll('button[aria-label="Dismiss notification"]').length === 1; e = e.parentElement)
          if (e.textContent?.includes('Some requests are slow')) return true
        return false
      })?.click()
  }, 200); true`)

  // ---- off camera: "New in Void Code" closed, Computer Use set up (engine, the plugin in Claude Code) and on
  await until('waiting for "New in Void Code"', () => js(`[...document.querySelectorAll('[role=dialog] button')].some(b => b.textContent.trim() === 'Got it')`), 45_000)
    .then(() => js(`[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Got it')?.click()`))
    .catch(() => console.log('no "New in Void Code" window'))
  await host('/v1/extensions/computer-use/actions/setup', null).catch(() => null)
  const cu = await until('setting up Computer Use', async () => {
    const view = (await host('/v1/extensions/computer-use'))?.extension
    return view?.operation?.phase && view.operation.phase !== 'running' ? view : null
  }, 300_000)
  console.log('Computer Use checks:', JSON.stringify((cu.checks ?? []).map(c => ({ id: c.id, state: c.state, detail: c.detail }))))
  const on = (await host('/v1/extensions/computer-use/enabled', { enabled: true }))?.extension?.enabled
  if (!on) throw new Error('Computer Use did not turn on')
  placeWindow()
  await sleep(1500)

  for (const variant of VARIANTS) {
    console.log(`--- ${variant.id}`)
    await host('/v1/extensions/computer-use/options', { id: 'compactWindow', value: variant.compact })
    // The frame and the small window are left out of screen captures unless this is on, and the film is one.
    await host('/v1/extensions/computer-use/options', { id: 'showWhenSharing', value: true })
    await js(`document.querySelector('button[aria-label="New thread in Launch Check"]')?.click()`)
    await until('a new thread', () => js(`!!${editor}`), 20_000)
    await sleep(1500)
    console.log('composer:', await js(`[...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /claude|sonnet|opus|haiku|gpt|codex/i.test(t)).slice(0, 3).join(' | ')`))
    placeWindow()
    await sleep(800)

    const video = path.join(outDir, `${variant.id}.mp4`)
    const events = []
    const mark = what => { events.push({ at: +((Date.now() - filmStart) / 1000).toFixed(2), what }); console.log(`${events.at(-1).at}s ${what}`) }
    startFilm(video)
    await sleep(1800)
    mark('typing')
    await click(editor, 300)
    await js(`(${editor})?.focus(); true`)
    await type(variant.prompt)
    await sleep(600)
    await until('the send button', () => js(`!!${sendButton} && !${sendButton}.disabled`), 10_000)
    mark('send')
    await click(sendButton, 400)

    // Claude asks for Notepad: one card, ticked off like a person would.
    let working = false
    await until('the approval card', async () => {
      // A failing provider (key, credit), or Claude answering without asking for an app, ends the run at once.
      const problem = await js(`document.body.innerText.match(/Provider error\\n+([^\\n]+)/)?.[1] ?? null`)
      if (problem) throw new Error(`Claude: ${problem}`)
      if (await js(`!!${allowButton}`)) return true
      const busy = await js(`!!${stopButton}`)
      if (working && !busy) throw new Error('Claude: finished without asking for an app (see failure-desktop.png)')
      working ||= busy
      return false
    }, 180_000)
    mark('card')
    await sleep(2200)
    await pointAt(allowButton, 1400)
    await ring()
    await sleep(160)
    mark('allow')
    await js(`${allowButton}?.click()`)

    // Claude works; the film runs until the answer is in and the window is back. A second app (Explorer, then
    // Notepad) brings another card: ticked off the same way.
    await until('Claude starting', () => js(`!!${stopButton}`), 20_000).catch(() => null)
    await until('Claude finishing', async () => {
      if (await js(`!!${allowButton}`)) {
        mark('card')
        await sleep(1500)
        await pointAt(allowButton, 1000).catch(() => null)
        await ring()
        await sleep(160)
        mark('allow')
        await js(`${allowButton}?.click()`)
        await sleep(1500)
        return false
      }
      return js(`!${stopButton}`)
    }, 480_000)
    mark('done')
    await sleep(4000)
    await stopFilm()
    fs.writeFileSync(path.join(outDir, `${variant.id}.json`), JSON.stringify({ prompt: variant.prompt, events }, null, 2))
    await shot(variant.id)
    fs.writeFileSync(path.join(outDir, `${variant.id}.txt`), clean(await js('document.body.innerText')))
    console.log(`${variant.id}: ${(fs.statSync(video).size / 1024 / 1024).toFixed(1)} MB`)
    try { execFileSync('taskkill', ['/IM', 'notepad.exe', '/F'], { stdio: 'ignore' }) } catch {}
    try { powershell(`(New-Object -ComObject Shell.Application).Windows() | ForEach-Object { try { $_.Quit() } catch {} }`) } catch {}
    await sleep(1500)
  }
} catch (error) {
  failed = error
  console.error(clean(error?.stack ?? error))
  await stopFilm().catch(() => {})
  try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'gdigrab', '-i', 'desktop', '-frames:v', '1', path.join(outDir, 'failure-desktop.png')]) } catch {}
} finally {
  ws?.close()
  fs.writeFileSync(path.join(outDir, 'app.log'), clean(log))
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  await sleep(2000)
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 1000 }) } catch {}
}
process.exitCode = failed ? 1 : 0
