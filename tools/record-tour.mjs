// Records the README tour: a packaged Void Code, started like the smoke test against throwaway folders and the
// seeded demo database (nothing of a real installation), in dark mode, walking through what Void Code adds:
// "New in Void Code", a thread with the Token Optimizer bar, Settings → Extensions and the guided setup of
// Computer Use. Every extension shows up by itself, because the tour uses the app's own pages.
//   [CLAUDE_CODE_OAUTH_TOKEN=...] node tools/record-tour.mjs <exe> <seed statev2.sqlite> <out dir>
// With a token (from `claude setup-token`; needs claude on PATH) the thread part asks a real Claude a question, so the
// Token Optimizer bar shows real usage; without, it opens the seeded thread.
// Writes <out dir>/frames/*.jpg and <out dir>/frames.ffconcat (durations included); tools/video cuts
// assets/tour.webp from them. Isolated like the smoke test, so it may run next to the user's own Void Code.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { isolatedEnv, assertPortsFree, realAppState, realAppChanges, saveLinks } from './lib/isolated-app.mjs'
import { ask } from './lib/ask.mjs'

const [exe, seed, outDir] = process.argv.slice(2, 5).map(p => path.resolve(p))
const WIDTH = 1280
const HEIGHT = 800
const frameDir = path.join(outDir, 'frames')
fs.rmSync(frameDir, { recursive: true, force: true })
fs.mkdirSync(frameDir, { recursive: true })
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tour-'))
const dir = (...p) => { const d = path.join(root, ...p); fs.mkdirSync(d, { recursive: true }); return d }
const TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN
// Isolated like the smoke test (tools/lib/isolated-app.mjs): its own folders and, off GitHub, its own ports.
const realBefore = realAppState()
const { env, userdata, ports, isolatedPorts, legacyT3 } = await isolatedEnv(root, TOKEN ? { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } : {})
fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
fs.writeFileSync(path.join(userdata, 'cli-command-first-launch'), '')
fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'en', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
const QUESTION = 'Name three things to check before a release, one short line each.'
// The artifact is public: the token never goes into a file, even if something prints it.
const clean = text => (TOKEN ? String(text).split(TOKEN).join('[token]') : String(text))
if (TOKEN) {
  // New threads of the demo project start with Claude, in a folder of this run.
  const db = new DatabaseSync(path.join(userdata, 'statev2.sqlite'))
  db.prepare('UPDATE projection_projects SET workspace_root = ?, default_model_selection_json = ?')
    .run(dir('Launch Check'), JSON.stringify({ instanceId: 'claudeAgent', model: process.env.VOID_DEMO_MODEL || 'claude-sonnet-5-5' }))
  db.close()
}

const links = saveLinks(root, exe)

await assertPortsFree(ports)
const child = spawn(exe, ['--remote-debugging-port=0'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
for (const s of [child.stdout, child.stderr]) s.on('data', b => { log += b })
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (what, fn, ms = 60_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
    if (child.exitCode !== null) throw new Error(`the app exited (${child.exitCode}) while ${what}`)
  }
  throw new Error(`timeout while ${what}`)
}
const host = (p, body) => ask(`http://127.0.0.1:${ports.extensions}${p}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }, body === undefined ? 30_000 : 240_000).then(r => r.body)

let ws
let failed = null
try {
  const port = await until('waiting for DevTools', () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1])
  const page = await until('waiting for the window', async () => (await ask(`http://127.0.0.1:${port}/json`, {}, 10_000)).body.find(t => t.type === 'page' && !t.url.startsWith('devtools')))
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
  let id = 0
  const waiting = new Map()
  // ---- recording: Chromium's screencast sends a frame whenever the page changes; each stays until the next
  const frames = []
  let recording = false
  ws.onmessage = m => {
    const d = JSON.parse(m.data)
    if (d.method === 'Page.screencastFrame') {
      if (recording) {
        const file = `${String(frames.length).padStart(4, '0')}.jpg`
        fs.writeFileSync(path.join(frameDir, file), Buffer.from(d.params.data, 'base64'))
        frames.push({ file, at: Date.now() })
      }
      ws.send(JSON.stringify({ id: ++id, method: 'Page.screencastFrameAck', params: { sessionId: d.params.sessionId } }))
      return
    }
    waiting.get(d.id)?.(d.result)
  }
  const cdp = (method, params = {}) => new Promise(r => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const js = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value
  const record = async () => {
    recording = true
    await cdp('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: WIDTH, maxHeight: HEIGHT, everyNthFrame: 1 })
  }
  // The cut: what was on screen until now stays, the waiting after it is left out.
  const pause = async () => {
    await cdp('Page.stopScreencast')
    recording = false
    if (frames.length) frames.at(-1).end = Date.now()
  }

  // ---- a visible pointer, so the viewer sees what is clicked
  const POINTER = `(() => {
    if (document.getElementById('void-tour-pointer')) return true
    const p = document.createElement('div')
    p.id = 'void-tour-pointer'
    p.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M5 3l14 9.5-6.2 1.3L9.6 20z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>'
    Object.assign(p.style, { position: 'fixed', left: '${WIDTH - 160}px', top: '${HEIGHT - 140}px', zIndex: 2147483647, pointerEvents: 'none', transition: 'left .75s cubic-bezier(.45,0,.2,1), top .75s cubic-bezier(.45,0,.2,1)' })
    const ring = document.createElement('div')
    ring.id = 'void-tour-ring'
    Object.assign(ring.style, { position: 'absolute', left: '-11px', top: '-11px', width: '26px', height: '26px', borderRadius: '50%', border: '2px solid #ffc85a', opacity: '0', transform: 'scale(.4)', transition: 'opacity .35s, transform .35s' })
    p.appendChild(ring)
    document.documentElement.appendChild(p)
    return true
  })()`
  const find = finder => `(${finder})`
  const pointAt = async (finder, ms = 900) => {
    await js(POINTER)
    const ok = await js(`(() => { const el = ${find(finder)}; if (!el) return false; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); const p = document.getElementById('void-tour-pointer'); p.style.left = (r.left + Math.min(r.width / 2, 40)) + 'px'; p.style.top = (r.top + r.height / 2) + 'px'; return true })()`)
    if (!ok) throw new Error(`nothing to point at: ${finder.slice(0, 120)}`)
    await sleep(ms)
  }
  const click = async (finder, hold = 700) => {
    await pointAt(finder)
    await js(`(() => { const r = document.getElementById('void-tour-ring'); r.style.opacity = '1'; r.style.transform = 'scale(1)'; setTimeout(() => { r.style.opacity = '0'; r.style.transform = 'scale(.4)' }, 380) })()`)
    await sleep(160)
    await js(`${find(finder)}?.click()`)
    await sleep(hold)
  }
  // Typing as a person types: a few characters at a time.
  const type = async text => {
    for (let i = 0; i < text.length;) {
      const n = 1 + Math.floor(Math.random() * 3)
      await cdp('Input.insertText', { text: text.slice(i, i + n) })
      i += n
      await sleep(35 + Math.random() * 55 + (text[i - 1] === ' ' ? 40 : 0))
    }
  }
  const button = (...labels) => `[...document.querySelectorAll('button,a,[role=button]')].find(b => ${JSON.stringify(labels)}.includes((b.getAttribute('aria-label') ?? '').trim()) || ${JSON.stringify(labels)}.includes(b.textContent.trim()))`
  const dialogWith = text => `[...document.querySelectorAll('[role=dialog]')].find(d => d.innerText.includes(${JSON.stringify(text)}))`

  await cdp('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
  const thread = `[...document.querySelectorAll('li[data-thread-item]')].find(e => e.textContent.includes('Release launch check'))`
  await until('finding the seeded thread', () => js(`!!${thread}`))
  // Dark, as most people run it: the app's own appearance choice, stored in this throwaway profile only.
  await js(`localStorage.setItem('t3code:theme', 'dark'); localStorage.setItem('t3code:theme-appearance-mode', 'dark'); true`)
  await cdp('Page.reload')
  await sleep(1500)
  await until('finding the seeded thread again', () => js(`!!${thread}`))
  // A missing agent CLI on this build machine shows a provider error; it is not part of the tour.
  // The same for the "Some requests are slow" notice: requests to the missing CLI wait, the success notices stay.
  await js(`window.__voidTourDismiss ??= setInterval(() => {
    const buttons = [...document.querySelectorAll('button')]
    buttons.find(b => /^Dismiss .+ provider (error|warning|disabled)$/.test(b.getAttribute('aria-label') ?? ''))?.click()
    buttons.filter(b => b.getAttribute('aria-label') === 'Dismiss notification')
      .find(b => {
        // Up to the toast itself, never into the list holding the other notices.
        for (let e = b.parentElement; e && e.querySelectorAll('button[aria-label="Dismiss notification"]').length === 1; e = e.parentElement)
          if (e.textContent?.includes('Some requests are slow')) return true
        return false
      })?.click()
  }, 200); true`)

  // Token Optimizer is set up off camera: that part is installing, not something to watch.
  const setUp = async (id, ms) => {
    await host(`/v1/extensions/${id}/actions/setup`, null).catch(() => null)
    await until(`setting up ${id}`, async () => {
      const view = (await host(`/v1/extensions/${id}`))?.extension
      return view?.operation?.phase && view.operation.phase !== 'running' ? view : null
    }, ms).catch(() => null)
    return (await host(`/v1/extensions/${id}/enabled`, { enabled: true }).catch(() => ({}))).extension?.enabled
  }
  console.log(`Token Optimizer on: ${await setUp('token-optimizer', 240_000)}`)

  // 1 · New in Void Code, once after the update.
  const newDialog = dialogWith('New in Void Code')
  await until('waiting for "New in Void Code"', () => js(`!!${newDialog}`), 45_000)
  await sleep(1500)
  await record()
  await sleep(3800)
  await click(`${newDialog} && [...${newDialog}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Got it')`, 900)

  // 2 · A thread with the Token Optimizer bar above the prompt.
  await pause()
  if (TOKEN) {
    // A new Claude thread: the question is typed and sent, the wait for the answer is cut.
    const editor = `(() => { const e = document.querySelector('[data-testid="composer-editor"]'); return e?.isContentEditable ? e : e?.querySelector('[contenteditable="true"]') })()`
    const sendButton = `document.querySelector('button[aria-label="Submit message"], button[aria-label="Send message"]')`
    const stopButton = `document.querySelector('button[aria-label="Stop generation"]')`
    await js(`document.querySelector('button[aria-label="New thread in Launch Check"]')?.click()`)
    await until('a new thread', () => js(`!!${editor}`), 20_000)
    await sleep(1200)
    await record()
    await sleep(600)
    await click(editor, 300)
    await js(`(${editor})?.focus(); true`)
    await type(QUESTION)
    await sleep(500)
    await until('the send button', () => js(`!!${sendButton} && !${sendButton}.disabled`), 10_000)
    await click(sendButton, 1600)
    await pause()
    await until('Claude starting', () => js(`!!${stopButton}`), 30_000).catch(() => null)
    await until('Claude answering', () => js(`!${stopButton}`), 240_000)
    const problem = await js(`document.body.innerText.match(/Provider error\\n+([^\\n]+)/)?.[1] ?? null`)
    if (problem) throw new Error(`Claude: ${problem}`)
    // The bar reads the usage once the turn is done.
    await sleep(3500)
  } else {
    await js(`${thread}.querySelector('a,button,[role=button]')?.click() ?? ${thread}.click()`)
    await until('opening the thread', () => js(`document.body.innerText.includes('The release opens and shows this thread.')`), 20_000)
  }
  await until('the Token Optimizer bar', () => js(`!!document.querySelector('[data-void-token-bar]')`), 20_000).catch(() => null)
  await sleep(1200)
  await record()
  await sleep(1600)
  await pointAt(`document.querySelector('[data-void-token-bar] [data-void-token-pill]')`, 3000)

  // 3 · Settings → Extensions: every extension with its switch.
  await click(button('Settings'), 1400)
  await click(`[...document.querySelectorAll('a,button')].find(e => e.textContent.trim() === 'Extensions')`, 2200)
  // Each extension has its own page; its row in the overview opens it.
  await click(`document.querySelector('[data-void-extension="computer-use"]')`, 1200)
  await until('the page of Computer Use', () => js(`!!document.querySelector('[data-void-extension-page="computer-use"]')`), 15_000)
  await sleep(1400)

  // 4 · The guided setup of Computer Use; the engine build itself is cut.
  // "Set up" while something is missing, else "Details": both open the same setup.
  await click(`document.querySelector('[data-void-open-setup="computer-use"]') ?? document.querySelector('[data-void-open-setup-details="computer-use"]')`, 2200)
  // Settings is a dialog too; the setup is the one with the marker.
  const wizard = `document.querySelector('[data-void-setup="computer-use"]')?.closest('[role=dialog]')`
  await click(`${wizard} && [...${wizard}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Set up everything')`, 1500)
  await pause()
  const ready = await until('setting up Computer Use', () => js(`!!document.querySelector('[data-void-setup="computer-use"][data-void-setup-ready]')`), 240_000).catch(() => false)
  await record()
  await sleep(2200)
  if (ready) {
    // "Everything is in place" shows while the last check still runs and the buttons are still disabled.
    const turnOn = `${wizard} && [...${wizard}.querySelectorAll('button')].find(b => ['Turn on', 'Activate'].includes(b.textContent.trim()))`
    await until('the buttons to come back', () => js(`${turnOn}?.disabled === false`), 60_000).catch(() => false)
    await click(turnOn, 2600)
  }
  await sleep(2500)
  await pause()
  console.log(`Computer Use ready: ${ready}`)

  // ---- the cut list for ffmpeg: each frame until the next one, or until the pause after it
  const seconds = frames.map((frame, i) => Math.max(0.02, ((frame.end ?? frames[i + 1]?.at ?? frame.at + 300) - frame.at) / 1000))
  const lines = ['ffconcat version 1.0']
  frames.forEach((frame, i) => lines.push(`file 'frames/${frame.file}'`, `duration ${seconds[i].toFixed(3)}`))
  lines.push(`file 'frames/${frames.at(-1).file}'`)
  fs.writeFileSync(path.join(outDir, 'frames.ffconcat'), `${lines.join('\n')}\n`)
  console.log(`${frames.length} frames, ${seconds.reduce((a, b) => a + b, 0).toFixed(1)} s`)
} catch (error) {
  failed = error
  console.error(clean(error?.stack ?? error))
} finally {
  ws?.close()
  fs.writeFileSync(path.join(outDir, 'app.log'), clean(log))
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  await sleep(2000)
  // On GitHub the copy claims its link like a first install; next to the user's own app it must not have.
  const claimed = links.restore()
  if (isolatedPorts && claimed.length) failed ??= new Error(`the test copy claimed ${claimed.join(', ')}`)
  if (fs.existsSync(legacyT3)) failed ??= new Error("the test copy made a folder of T3 Code's (.t3)")
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 1000 }) } catch {}
}
const changed = realAppChanges(realBefore)
if (changed.length) console.error(`THE REAL VOID CODE ON THIS COMPUTER CHANGED: ${changed.join(' | ')}`)
if (failed) console.error(clean(failed.message))
process.exitCode = failed || changed.length ? 1 : 0
