// Records the README tour: a packaged Void Code, started like the smoke test against throwaway folders and invented
// projects (nothing of a real installation), dark and in English, walking through the chapters of the film: a thread
// with the Token Optimizer bar, the settings and their search, skills, the guided setup of Computer Use, and a window
// that closes while an agent goes on. tools/video cuts assets/tour.webp from it (src/reels/tour.js).
//   [CLAUDE_CODE_OAUTH_TOKEN=...] node tools/record-tour.mjs <exe> <seed statev2.sqlite> <out dir>
//
// Claude Code (claude on PATH) is the real one and really edits and tests a small project. Without a token its words
// come from a script (tools/lib/scripted-claude.mjs, tour-demo.mjs) and the bar's usage limits are demo figures; with
// one (from `claude setup-token`) a real Claude answers and the bar shows its limits.
//
// Writes <out dir>/frames/*.jpg with frames.ffconcat (the window, 1280x800 at twice its pixels), desktop.mp4 (the whole
// screen, only on GitHub) and tour.json: when each chapter begins, where the parts stand and where the pointer clicks,
// in seconds of the film and pixels of the window. No pointer is in the pictures: the cut draws it.
// The window part is isolated like the smoke test; the desktop part moves the real mouse, so it runs on a throwaway
// machine only.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { isolatedEnv, assertPortsFree, realAppState, realAppChanges, saveLinks } from './lib/isolated-app.mjs'
import { ask } from './lib/ask.mjs'
import { CLOSE_NEWS, TRAY_SWITCH, openThread } from './lib/native-page.mjs'
import { mainWindow } from './lib/native-probes.mjs'
import { startScriptedClaude } from './lib/scripted-claude.mjs'
import { areaButton, tabButton } from './lib/settings-menu.mjs'
import { isThrowaway } from './lib/throwaway.mjs'
import { FIRST_QUESTION, FIRST_THREAD, GARDEN_THREAD, LONG_QUESTION, QUESTION, demoLimits, fillDatabase, makeProject, makeSkills, runs } from './lib/tour-demo.mjs'
import { bringToFront, click as clickScreen, hover, placeWindow, trayIcon, trayPlace, windowsOf } from './lib/windows-desk.mjs'

const [exe, seed, outDir] = process.argv.slice(2, 5).map(p => path.resolve(p))
const WIDTH = 1280, HEIGHT = 800, SHARP = 2
const DESKTOP = { x: 200, y: 50, width: 1500, height: 920 }
const frameDir = path.join(outDir, 'frames')
fs.rmSync(frameDir, { recursive: true, force: true })
fs.mkdirSync(frameDir, { recursive: true })
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tour-'))
const TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN
// The artifact is public: the token never goes into a file, even if something prints it.
const clean = text => (TOKEN ? String(text).split(TOKEN).join('[token]') : String(text))

// On a machine of GitHub the project lies where a person would have it; the window shows its path in places.
const projects = isThrowaway() ? 'C:\\Projects' : path.join(root, 'Projects')
const garden = path.join(projects, 'Garden Planner')
fs.rmSync(garden, { recursive: true, force: true })
makeProject(garden)
const api = TOKEN ? null : await startScriptedClaude(runs(garden), {
  log: entry => fs.appendFileSync(path.join(outDir, 'claude.jsonl'), `${JSON.stringify(entry)}\n`),
  usage: n => ({ cache_read_input_tokens: 214_000 + n * 3_100, cache_creation_input_tokens: 2_400 }),
})

// Isolated like the smoke test (tools/lib/isolated-app.mjs): its own folders and, off GitHub, its own ports.
const realBefore = realAppState()
const { env, home, userdata, ports, isolatedPorts, legacyT3 } = await isolatedEnv(root, {
  npm_config_update_notifier: 'false',
  ...(TOKEN ? { CLAUDE_CODE_OAUTH_TOKEN: TOKEN } : { ANTHROPIC_BASE_URL: api.url, ANTHROPIC_AUTH_TOKEN: 'demo', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }),
})
const database = path.join(userdata, 'statev2.sqlite')
fs.copyFileSync(seed, database)
fillDatabase(database, { folder: garden, projectsFolder: projects })
makeSkills({ home, claude: env.CLAUDE_CONFIG_DIR })
fs.writeFileSync(path.join(userdata, 'cli-command-first-launch'), '')
fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: 'en', onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
// Its hint about running on is a message of Windows over the corner the film shows; the film says it itself.
fs.writeFileSync(path.join(userdata, 'tray-notice-shown'), '')

const links = saveLinks(root, exe)
await assertPortsFree(ports)
let child, log = ''
const launch = (...flags) => {
  log = ''
  child = spawn(exe, ['--remote-debugging-port=0', ...flags], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const s of [child.stdout, child.stderr]) s.on('data', b => { log += b })
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (what, fn, ms = 60_000, every = 250) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
    if (child.exitCode !== null) throw new Error(`the app exited (${child.exitCode}) while ${what}`)
  }
  throw new Error(`timeout while ${what}`)
}
const EXT = `http://127.0.0.1:${ports.extensions}`
/** [width, height] of a JPEG. */
const jpegSize = data => {
  for (let i = 2; i < data.length;) {
    if (data[i + 1] >= 0xc0 && data[i + 1] <= 0xc2) return [data.readUInt16BE(i + 7), data.readUInt16BE(i + 5)]
    i += 2 + data.readUInt16BE(i + 2)
  }
  return null
}
const host = (p, body) => ask(`${EXT}${p}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }, body === undefined ? 30_000 : 240_000).then(r => r.body)

// ---- what the cut needs to know, by the clock of this computer until the end
const notes = { window: { chapters: [], rects: [], pointer: [] }, desktop: { marks: [], rects: [], pointer: [] } }
let ws
let failed = null
let film = null
try {
  let id = 0
  const waiting = new Map(), events = new Map()
  // ---- recording: Chromium's screencast sends a frame whenever the page changes; each stays until the next
  const frames = []
  let recording = false, onFrame = null
  const connect = async () => {
    const port = await until('waiting for DevTools', () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1])
    const page = await until('waiting for the window', async () => (await ask(`http://127.0.0.1:${port}/json`, {}, 10_000)).body.find(t => t.type === 'page' && !t.url.startsWith('devtools')))
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    ws.onmessage = m => {
      const d = JSON.parse(m.data)
      if (d.method === 'Page.screencastFrame') {
        onFrame?.(Buffer.from(d.params.data, 'base64'))
        if (recording) {
          const file = `${String(frames.length).padStart(4, '0')}.jpg`
          fs.writeFileSync(path.join(frameDir, file), Buffer.from(d.params.data, 'base64'))
          frames.push({ file, at: Date.now() })
        }
        ws.send(JSON.stringify({ id: ++id, method: 'Page.screencastFrameAck', params: { sessionId: d.params.sessionId } }))
        return
      }
      if (d.method) return void events.get(d.method)?.(d.params)
      waiting.get(d.id)?.(d.result)
      waiting.delete(d.id)
    }
  }
  const cdp = (method, params = {}) => new Promise(r => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })) })
  const js = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value
  // For whoever writes the cut: how it looked and what it said.
  const look = async name => {
    const r = await cdp('Page.captureScreenshot', { format: 'png' })
    if (r?.data) fs.writeFileSync(path.join(outDir, `look-${name}.png`), Buffer.from(r.data, 'base64'))
  }
  const record = async () => {
    recording = true
    await cdp('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: WIDTH * SHARP, maxHeight: HEIGHT * SHARP, everyNthFrame: 1 })
  }
  // The cut: what was on screen until now stays, the waiting after it is left out.
  const pause = async () => {
    await cdp('Page.stopScreencast')
    recording = false
    if (frames.length) frames.at(-1).end = Date.now()
  }
  const chapter = name => { notes.window.chapters.push({ at: Date.now(), name }); console.log(`--- ${name}`) }

  // ---- places and the pointer
  const boxOf = finder => js(`(() => { const e = (${finder}); if (!e) return null; const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(v => Math.round(v * 10) / 10) })()`)
  const rect = async (name, finder) => {
    const box = await boxOf(finder)
    notes.window.rects.push({ at: Date.now(), name, rect: box })
    if (!box) console.log(`no ${name}`)
    return box
  }
  // As a hand does it: there, a moment over it, the click. The button really gets the mouse, so it shows its hover.
  const moveTo = async (finder, { ms = 700, dx = null, dy = null } = {}) => {
    await js(`(${finder})?.scrollIntoView({ block: 'nearest' })`)
    await sleep(60)
    const box = await boxOf(finder)
    if (!box) throw new Error(`nothing to point at: ${finder.slice(0, 160)}`)
    await sleep(ms)
    const x = box[0] + (dx ?? Math.min(box[2] / 2, 60)), y = box[1] + (dy ?? box[3] / 2)
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    return { x, y }
  }
  const click = async (finder, { hold = 700, ...how } = {}) => {
    const at = await moveTo(finder, how)
    await sleep(160)
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 })
    notes.window.pointer.push({ at: Date.now(), ...at, click: true })
    await sleep(70)
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 })
    await sleep(hold)
  }
  // Typing as a person types: a few characters at a time.
  const type = async (text, most = 3) => {
    for (let i = 0; i < text.length;) {
      const n = 1 + Math.floor(Math.random() * most)
      await cdp('Input.insertText', { text: text.slice(i, i + n) })
      i += n
      await sleep(35 + Math.random() * 55 + (text[i - 1] === ' ' ? 40 : 0))
    }
  }
  const labelled = label => `document.querySelector('button[aria-label=${JSON.stringify(label)}]')`
  const editor = `(() => { const e = document.querySelector('[data-testid="composer-editor"]'); return e?.isContentEditable ? e : e?.querySelector('[contenteditable="true"]') })()`
  const sendButton = `document.querySelector('button[aria-label="Submit message"], button[aria-label="Send message"]')`
  const stopButton = labelled('Stop generation')
  const bar = `document.querySelector('[data-void-token-bar] [data-void-token-pill]')`
  const settingsWindow = `document.querySelector('[data-settings-tabs]')?.closest('[role=dialog]')`

  const thread = title => `[...document.querySelectorAll('li[data-thread-item]')].find(e => e.textContent.includes(${JSON.stringify(title)}))`
  /** The app, ready: its threads there, and nothing over them that only a build machine would show. */
  const start = async (...flags) => {
    launch(...flags)
    await connect()
    await until('finding the seeded threads', () => js(`!!${thread(FIRST_THREAD)}`))
    await quiet()
  }
  // An agent CLI this build machine lacks shows a provider error; it is not part of the tour. The same for the "Some
  // requests are slow" notice: requests to a missing CLI wait.
  const quiet = async () => {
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
    // A plan's limits come from Anthropic and not from a script: the answer of the app's own service gets the demo's.
    if (!TOKEN) await cdp('Fetch.enable', { patterns: [{ urlPattern: `http://127.0.0.1:${ports.bar}/status*`, requestStage: 'Response' }] })
  }
  events.set('Fetch.requestPaused', async e => {
    try {
      const raw = await cdp('Fetch.getResponseBody', { requestId: e.requestId })
      const body = JSON.parse(raw?.base64Encoded ? Buffer.from(raw.body, 'base64').toString('utf8') : raw.body)
      for (const t of Object.values(body.threads ?? {})) if (t.driver === 'claudeAgent' && t.limits?.kind !== 'limits') t.limits = demoLimits(Date.now())
      const responseHeaders = (e.responseHeaders ?? []).filter(h => !/^content-length$/i.test(h.name))
      await cdp('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: e.responseStatusCode ?? 200, responseHeaders, body: Buffer.from(JSON.stringify(body)).toString('base64') })
    } catch {
      await cdp('Fetch.continueRequest', { requestId: e.requestId })
    }
  })
  /**
   * Twice the pixels, so a zoom stays sharp. Chromium's screencast counts them by the window's own scale and not by
   * the one a test sets, which is why the app starts with the flag; the first setting that gives sharp pictures stays.
   */
  const sharpen = async () => {
    for (const deviceScaleFactor of [0, SHARP]) {
      await cdp('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor, mobile: false })
      await sleep(1000)
      const size = new Promise(r => { onFrame = data => { const at = jpegSize(data); if (at) r(at) } })
      await cdp('Page.startScreencast', { format: 'jpeg', quality: 50, maxWidth: WIDTH * SHARP, maxHeight: HEIGHT * SHARP, everyNthFrame: 1 })
      await js(`document.body.style.opacity = '0.99'; true`)
      const seen = await Promise.race([size, sleep(5000).then(() => null)])
      await js(`document.body.style.opacity = ''; true`)
      await cdp('Page.stopScreencast')
      onFrame = null
      console.log(`pictures at scale ${deviceScaleFactor}: ${seen}; window ${await js('[innerWidth, innerHeight, devicePixelRatio].join()')}`)
      if (seen?.[0] === WIDTH * SHARP) return
    }
    console.log('the pictures are not sharper than the window')
  }

  await start(`--force-device-scale-factor=${SHARP}`)
  // Dark, as most people run it: the app's own appearance choice, stored in this throwaway profile only.
  await js(`localStorage.setItem('t3code:theme', 'dark'); localStorage.setItem('t3code:theme-appearance-mode', 'dark'); true`)
  await cdp('Page.reload')
  await sleep(1500)
  await until('finding the seeded threads again', () => js(`!!${thread(FIRST_THREAD)}`))
  await quiet()
  await sharpen()
  await until('closing "New in Void Code"', () => js(CLOSE_NEWS), 45_000).catch(() => console.log('no "New in Void Code"'))

  // ---- off camera: Token Optimizer set up, skills counted, the box with the computer's name closed
  await host('/v1/extensions/token-optimizer/actions/setup', null).catch(() => null)
  await until('setting up token-optimizer', async () => {
    const operation = (await host('/v1/extensions/token-optimizer'))?.extension?.operation
    return operation?.phase && operation.phase !== 'running'
  }, 240_000).catch(() => null)
  console.log('Token Optimizer on:', (await host('/v1/extensions/token-optimizer/enabled', { enabled: true }).catch(() => ({}))).extension?.enabled)
  await js(`location.hash = '#/settings/skills'`)
  await until('the skills and how often they were used', () => js(`/\\d+ times/.test(document.querySelector('[data-void-skills]')?.innerText ?? '')`), 60_000).catch(() => console.log('no uses yet'))
  await look('skills-first')

  // A thread in Garden Planner, where Claude can answer.
  const newThread = async () => {
    await js(`location.hash = '#/'`)
    await until('the threads', () => js(`!!${thread(GARDEN_THREAD)}`), 30_000)
    await js(openThread(GARDEN_THREAD))
    await until('the button for a new thread', () => js(`!!${labelled('New thread in Garden Planner')}`), 20_000)
    await sleep(800)
    await js(`${labelled('New thread in Garden Planner')}.click()`)
    await until('a new thread', () => js(`!!${editor} && /build in\\s*Garden Planner/.test(document.body.innerText)`), 20_000)
    await sleep(1500)
  }
  const problem = async () => {
    const said = await js(`document.body.innerText.match(/Provider error\\n+([^\\n]+)/)?.[1] ?? null`)
    if (said) throw new Error(`Claude: ${said}`)
  }
  const send = async () => {
    await until('the send button', () => js(`!!${sendButton} && !${sendButton}.disabled`), 30_000)
    await js(`${sendButton}.click()`)
    await until('Claude starting', () => js(`!!${stopButton}`), 60_000)
  }
  const answered = async () => {
    await until('Claude answering', () => js(`!${stopButton}`), 240_000)
    await problem()
  }
  // Off camera: the thread has begun, so the film opens in the middle of the work and the bar has all its figures.
  await newThread()
  await look('new-thread')
  await js(`(${editor})?.focus(); true`)
  await type(FIRST_QUESTION, 12)
  await send()
  await answered()
  // The box with the details of the thread shows this computer's name; the workflow gives it a harmless one.
  if (!isThrowaway() || os.hostname() !== 'workshop') await js(`document.body.innerText.includes(${JSON.stringify(os.hostname())}) && ${labelled('Toggle thread details panel')}?.click()`)
  await until('its title', () => js(`!!${thread('Water reminders')}`), 15_000).catch(() => console.log('the thread has no title'))
  await sleep(2500)

  // 1 · A thread, and the bar with what it costs.
  chapter('thread')
  await record()
  await sleep(500)
  await rect('composer', `document.querySelector('[data-testid="composer-editor"]')?.closest('form') ?? document.querySelector('[data-testid="composer-editor"]')`)
  await click(editor, { hold: 250 })
  await js(`(${editor})?.focus(); true`)
  await type(QUESTION)
  await sleep(450)
  await until('the send button', () => js(`!!${sendButton} && !${sendButton}.disabled`), 30_000)
  await click(sendButton, { hold: 600 })
  await until('Claude starting', () => js(`!!${stopButton}`), 60_000)
  chapter('working')
  await answered()
  chapter('answered')
  await sleep(1500)
  // The bar reads the usage once the turn is done.
  await until('the Token Optimizer bar', () => js(`!!${bar} && !(${bar}).innerText.includes('--')`), 15_000).catch(() => console.log('the bar has empty values'))
  await rect('bar', bar)
  await rect('bar-whole', `document.querySelector('[data-void-token-bar]')`)
  await look('thread')
  console.log('bar:', (await js(`(${bar})?.innerText`) ?? '').replace(/\n/g, ' '))
  await sleep(6000)
  await rect('bar', bar)

  // 2 · Settings: seven areas on the left, one search over them.
  chapter('settings')
  await click(`${labelled('Settings')} ?? [...document.querySelectorAll('a,button')].find(e => e.getAttribute('aria-label') === 'Settings')`, { hold: 1500 })
  await until('the settings', () => js(`!!${settingsWindow}`), 15_000)
  await rect('settings', settingsWindow)
  await rect('area-first', areaButton('general'))
  await rect('area-last', areaButton('system'))
  await look('settings')
  await sleep(2200)
  const search = `document.querySelector('input[aria-label="Search settings"]')`
  await rect('search', search)
  await click(search, { hold: 350 })
  await js(`(${search})?.focus(); true`)
  await type('phone messages', 2)
  await sleep(700)
  const results = `[...document.querySelectorAll('#settings-search-results [role=option]')]`
  console.log('"phone messages" finds:', JSON.stringify(await js(`${results}.map(e => e.innerText.replace(/\\n/g, ' | '))`)))
  await rect('result', `${results}.find(e => e.innerText.includes('Telegram Remote'))`)
  await rect('results', `document.querySelector('#settings-search-results')`)
  await look('search')
  await sleep(2600)
  await pause()
  await js(`${labelled('Clear settings search')}?.click()`)
  await sleep(500)

  // 3 · Skills & plugins: a list with what is used and what it costs.
  await js(`${areaButton('agents')}?.click()`)
  await sleep(1000)
  await js(`${tabButton('/settings/skills')}?.click()`)
  await until('the skills', () => js(`document.querySelectorAll('[data-void-skill]').length > 5`), 15_000)
  // Until it is answered, its offer to bring skills together stands over the list whenever the page is opened.
  await until('the offer to take skills over', () => js(`(b => { b?.click(); return !!b })([...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === 'Later'))`), 8000).catch(() => console.log('no offer to take skills over'))
  await sleep(1500)
  chapter('skills')
  await record()
  await sleep(1200)
  for (const [i, name] of (await js(`[...document.querySelectorAll('[data-void-skill]')].map(e => e.dataset.voidSkill)`)).entries()) await rect(`skill-${i}-${name}`, `document.querySelectorAll('[data-void-skill]')[${i}]`)
  await rect('skills', `document.querySelector('[data-void-skills]')`)
  await look('skills')
  await sleep(1800)
  await click(`document.querySelector('[role=switch][aria-label="Turn on old-build-script"]')`, { hold: 3200 })
  await look('skills-off')
  await pause()

  // 4 · The guided setup of Computer Use; the build of its engine is cut.
  await js(`${tabButton('/settings/computer-use')}?.click()`)
  await until('the page of Computer Use', () => js(`!!document.querySelector('[data-void-extension-page="computer-use"]')`), 15_000)
  await sleep(1500)
  await look('computer-use')
  chapter('setup')
  await record()
  await sleep(500)
  // "Set up" while something is missing, else "Details": both open the same setup.
  await click(`document.querySelector('[data-void-open-setup="computer-use"]') ?? document.querySelector('[data-void-open-setup-details="computer-use"]')`, { hold: 1600 })
  // Settings is a dialog too; the setup is the one with the marker.
  const wizard = `document.querySelector('[data-void-setup="computer-use"]')?.closest('[role=dialog]')`
  const inWizard = (...labels) => `${wizard} && [...${wizard}.querySelectorAll('button')].find(b => ${JSON.stringify(labels)}.includes(b.textContent.trim()))`
  await rect('wizard', wizard)
  await look('setup')
  await click(inWizard('Set up everything'), { hold: 2200 })
  await rect('wizard', wizard)
  await pause()
  const ready = await until('setting up Computer Use', () => js(`!!document.querySelector('[data-void-setup="computer-use"][data-void-setup-ready]')`), 300_000).catch(() => false)
  console.log('Computer Use ready:', ready)
  if (ready) {
    // "Everything is in place" shows while the last check still runs and the buttons are still disabled.
    await until('the buttons to come back', () => js(`(${inWizard('Turn on', 'Activate')})?.disabled === false`), 60_000).catch(() => console.log('no button to turn it on'))
  }
  chapter('ready')
  await record()
  await rect('wizard', wizard)
  // The cards of its steps: the largest part that begins with the name and holds no other step.
  const card = name => `[...(${wizard}).querySelectorAll('*')].filter(e => e.innerText?.startsWith(${JSON.stringify(name)}) && (e.innerText.match(/\\b(Ready|Skipped)\\b/g) ?? []).length === 1).sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0]`
  await rect('engine', card('Engine'))
  await rect('claude', card('In Claude threads'))
  await look('ready')
  await sleep(2600)
  if (ready) await click(inWizard('Turn on', 'Activate'), { hold: 2600 })
  await rect('wizard', wizard)
  await look('turned-on')
  await sleep(600)
  await pause()
  if (await js(`!!(${wizard})`)) { await js(`(${inWizard('Done', 'Close')})?.click()`); await sleep(800) }

  // 5 · General, Basics: closing the window leaves the agents working.
  await js(`${areaButton('general')}?.click()`)
  await until('the switch', () => js(`!!${TRAY_SWITCH}`), 15_000)
  await js(`(${TRAY_SWITCH}).scrollIntoView({ block: 'center' })`)
  await sleep(1200)
  chapter('tray-switch')
  await record()
  await sleep(900)
  await rect('tray-switch', TRAY_SWITCH)
  await rect('tray-row', `(e => { while (e && !(e.getBoundingClientRect().width > 500)) e = e.parentElement; return e })(${TRAY_SWITCH})`)
  await look('tray-before')
  await click(TRAY_SWITCH, { hold: 2400 })
  await look('tray')
  await pause()
  console.log('running on in the tray:', await js(`(${TRAY_SWITCH})?.getAttribute('aria-checked')`))

  // ---- the cut list for ffmpeg: each frame until the next one, or until the pause after it
  const seconds = frames.map((frame, i) => Math.max(0.02, ((frame.end ?? frames[i + 1]?.at ?? frame.at + 300) - frame.at) / 1000))
  const lines = ['ffconcat version 1.0']
  frames.forEach((frame, i) => lines.push(`file 'frames/${frame.file}'`, `duration ${seconds[i].toFixed(3)}`))
  lines.push(`file 'frames/${frames.at(-1).file}'`)
  fs.writeFileSync(path.join(outDir, 'frames.ffconcat'), `${lines.join('\n')}\n`)
  const starts = []
  seconds.reduce((sum, s, i) => { starts[i] = sum; return sum + s }, 0)
  // The clock → the film: what was noted in a pause is at the cut.
  const filmAt = at => {
    const i = frames.findLastIndex(f => f.at <= at)
    return i < 0 ? 0 : +(starts[i] + Math.min(seconds[i], (at - frames[i].at) / 1000)).toFixed(2)
  }
  for (const list of Object.values(notes.window)) for (const note of list) note.at = filmAt(note.at)
  console.log(`${frames.length} frames, ${seconds.reduce((a, b) => a + b, 0).toFixed(1)} s`)

  // 6 · The whole screen: the window goes, its symbol stays by the clock, the thread goes on.
  if (isThrowaway()) {
    // Once more at the size a screen shows it.
    const first = child
    execFileSync('taskkill', ['/PID', String(first.pid), '/T', '/F'], { stdio: 'ignore' })
    await until('the app to end', () => first.exitCode !== null || first.signalCode !== null, 20_000).catch(() => null)
    await sleep(4000)
    await start('--force-device-scale-factor=1.25')
    await js(openThread('Water reminders'))
    await until('the thread', () => js(`document.body.innerText.includes('All 4 tests are green')`), 30_000)
    const own = () => mainWindow(windowsOf(child.pid))
    placeWindow(own().handle, DESKTOP.x, DESKTOP.y, DESKTOP.width, DESKTOP.height)
    // Out of the menu behind the arrow, into the taskbar: what a user does by dragging it there.
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `Get-ChildItem 'HKCU:\\Control Panel\\NotifyIconSettings' -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath).ExecutablePath -like '*Void Code.exe' } | ForEach-Object { Set-ItemProperty $_.PSPath -Name IsPromoted -Value 1 -Type DWord; $_.PSChildName }`], { stdio: 'inherit' })
    await sleep(2500)
    const icon = trayIcon(child.pid)
    let place = trayPlace(child.pid, icon)
    console.log('the symbol by the clock:', JSON.stringify(icon), JSON.stringify(place))
    bringToFront(child.pid, own().handle)
    await js(`(${editor})?.focus(); true`)
    await type(LONG_QUESTION, 12)
    await sleep(400)
    await js(`${sendButton}?.click()`)
    await until('Claude starting', () => js(`!!${stopButton}`), 60_000)

    // Windows writes "Test Mode" and its build over the corner of a build machine: its own wallpaper covers that.
    const wall = path.join(process.env.RUNNER_TEMP ?? '', 'wall.png')
    const cover = fs.existsSync(wall) ? ['-i', wall, '-filter_complex', '[1:v]crop=220:52:1700:979[c];[0:v][c]overlay=1700:979'] : []
    const desk = notes.desktop
    const mark = what => { desk.marks.push({ at: Date.now(), what }); console.log(what) }
    film = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'gdigrab', '-framerate', '30', '-draw_mouse', '0', '-i', 'desktop', ...cover,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', '-pix_fmt', 'yuv420p', path.join(outDir, 'desktop.mp4')], { stdio: ['pipe', 'inherit', 'inherit'] })
    await sleep(3000)
    const shown = own()
    desk.rects.push({ name: 'window', rect: [shown.left, shown.top, shown.right - shown.left, shown.bottom - shown.top] })
    const point = (x, y) => { clickScreen(x, y); desk.pointer.push({ at: Date.now() - 250, x: Math.round(x), y: Math.round(y), click: true }) }
    mark('close')
    point(shown.right - 29, shown.top + 22)
    await until('the window to go', () => !own()?.visible, 15_000, 100)
    mark('hidden')
    await sleep(2200)
    place = trayPlace(child.pid, icon) ?? place
    desk.rects.push({ name: 'tray', rect: place && [place.left, place.top, place.right - place.left, place.bottom - place.top] })
    if (!place) throw new Error('the symbol by the clock is nowhere')
    hover((place.left + place.right) / 2, (place.top + place.bottom) / 2)
    await sleep(700)
    mark('tray')
    point((place.left + place.right) / 2, (place.top + place.bottom) / 2)
    await until('the window to come back', () => own()?.visible, 15_000, 100)
    mark('back')
    await until('Claude finishing', () => js(`!${stopButton}`), 120_000)
    mark('done')
    await sleep(3500)
    const stopped = Date.now()
    await new Promise(r => { film.once('exit', r); film.stdin.write('q') })
    film = null
    // ffmpeg needs a moment before its first picture: the film's length says when that was.
    const length = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(outDir, 'desktop.mp4')], { encoding: 'utf8' }))
    const began = stopped - length * 1000
    for (const list of [desk.marks, desk.pointer]) for (const note of list) note.at = +((note.at - began) / 1000).toFixed(2)
    console.log(`the screen: ${length.toFixed(1)} s`)
  }
} catch (error) {
  failed = error
  console.error(clean(error?.stack ?? error))
  if (isThrowaway()) try { execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'gdigrab', '-i', 'desktop', '-frames:v', '1', path.join(outDir, 'failure.png')]) } catch {}
} finally {
  film?.kill()
  ws?.close()
  fs.writeFileSync(path.join(outDir, 'tour.json'), `${JSON.stringify(notes, null, 1)}\n`)
  fs.writeFileSync(path.join(outDir, 'app.log'), clean(log))
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
  api?.close()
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
