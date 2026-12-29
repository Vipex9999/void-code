// The first start of a packaged Void Code on Windows, the way someone new sees it: no settings, no threads, no agents.
// The welcome page with its moving picture comes first, then the setup (no "New in Void Code", no sign-in), then the list "First steps" with its tour, its examples
// and its features, all of it with real clicks up to the switch that hides it, over a restart, and back from Settings.
// After that the app starts twice for people who have worked with it before: once with T3 Code's mark for a finished
// first start, once without, as after a version that did not know the mark. Neither may see the greeting or the list. Pictures in three widths and results.json go to <out dir>.
//   node tools/first-run-windows.mjs <exe> <seed statev2.sqlite> <out dir> [de|en]
// Only on the machines GitHub lends for a single run (tools/lib/throwaway.mjs): anywhere else it ends before it does
// anything, for it presses real buttons in an app that has no thread open.
// Windows itself speaks English on those machines and changes that only with a new sign-in. So the run in English has no
// settings at all, and the one in German has the language chosen and nothing else, not even the mark for a first start.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { ask } from './lib/ask.mjs'
import { assertPortsFree, isolatedEnv, onGitHub, realAppChanges, realAppState } from './lib/isolated-app.mjs'
import { HEIGHT, WIDTHS, germanTexts, languageFindings, serverTexts, textMatcher } from './lib/screens.mjs'

if (!onGitHub || process.platform !== 'win32') {
  console.error('tools/first-run-windows.mjs only runs on a Windows machine of GitHub, never on a computer in use.')
  process.exit(2)
}

const [exe, seed, outDir] = process.argv.slice(2, 5).map(p => path.resolve(p))
const LANG = process.argv[5] ?? 'de'
fs.mkdirSync(outDir, { recursive: true })
const T = {
  de: { news: 'Neu in Void Code', noAgent: 'Ohne Agenten starten', noProject: 'Ohne Projekt starten', next: 'Weiter', done: 'Fertig', hide: 'Erste Schritte ausblenden', list: 'Erste Schritte', skipSignIn: 'Vorerst überspringen' },
  en: { news: 'New in Void Code', noAgent: 'Start without an agent', noProject: 'Start without a project', next: 'Next', done: 'Done', hide: 'Hide first steps', list: 'First steps', skipSignIn: 'Skip for now' },
}[LANG]

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${detail}`)
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const realBefore = realAppState()
const roots = []

/** A new user's folders. `prepare` puts in what someone has who was here before. */
async function newHome(name, prepare = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `void-first-run-${name}-`))
  roots.push(root)
  const home = await isolatedEnv(root)
  // Marks the command line's first launch as done, so the app never touches the real PATH.
  fs.writeFileSync(path.join(home.userdata, 'cli-command-first-launch'), '')
  prepare(home.userdata)
  return home
}

/** Starts the app and answers with what a check needs. close() ends it as a user does, with the window. */
async function start(name, { env, ports, userdata }) {
  await assertPortsFree(ports)
  const child = spawn(exe, ['--remote-debugging-port=0', '--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log += data })
  const until = async (what, fn, ms = 60_000) => {
    let last = ''
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
      const value = await Promise.resolve().then(fn).catch(error => { last = ` (${String(error?.message ?? error).slice(0, 200)})`; return null })
      if (value) return value
      if (child.exitCode !== null) throw new Error(`the app exited (${child.exitCode}) while ${what}`)
    }
    throw new Error(`timeout while ${what}${last}`)
  }
  let ws
  const kill = async () => {
    ws?.close()
    fs.writeFileSync(path.join(outDir, `${name}.log`), log)
    const logs = path.join(userdata, 'logs')
    if (fs.existsSync(logs)) fs.cpSync(logs, path.join(outDir, `${name}-logs`), { recursive: true })
    // Only this process tree, by its number.
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch {}
    await sleep(2000)
  }
  try {
    const port = await until('waiting for DevTools', () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1])
    const page = await until('waiting for the window', async () => (await ask(`http://127.0.0.1:${port}/json`, {}, 10_000)).body?.find(t => t.type === 'page' && !t.url.startsWith('devtools')))
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  } catch (error) {
    await kill()
    throw error
  }
  let id = 0
  const waiting = new Map()
  ws.onmessage = message => { const data = JSON.parse(message.data); waiting.get(data.id)?.(data.result) }
  const cdp = (method, params = {}) => new Promise(resolve => {
    const n = ++id
    const timer = setTimeout(() => { waiting.delete(n); console.log(`INFO no answer to ${method} within 60 s`); resolve(null) }, 60_000)
    waiting.set(n, value => { clearTimeout(timer); waiting.delete(n); resolve(value) })
    ws.send(JSON.stringify({ id: n, method, params }))
  })
  const js = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value
  const app = {
    until,
    js,
    kill,
    /** Clicks in the middle of a button with the browser's own mouse: what is covered or outside cannot be clicked. */
    async click(what, find, ms = 20_000) {
      const at = await until(`finding ${what}`, () => js(`(() => {
        const e = ${find}
        if (!e || e.disabled) return null
        e.scrollIntoView({ block: 'nearest' })
        const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
        const hit = document.elementFromPoint(x, y)
        return hit && (e.contains(hit) || hit.contains(e)) ? { x, y } : null
      })()`), ms)
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, ...at, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 })
    },
    async width(width) {
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
      await sleep(500)
    },
    async shot(file) {
      const picture = await cdp('Page.captureScreenshot', { format: 'png' })
      if (picture?.data) fs.writeFileSync(path.join(outDir, `${file}.png`), Buffer.from(picture.data, 'base64'))
      return Boolean(picture?.data)
    },
    /** One picture per width of the smoke test. False when one is missing or something of ours sticks out of the window. */
    async shots(file, selector) {
      let fits = true
      for (const width of WIDTHS) {
        await app.width(width)
        const inside = await js(`[...document.querySelectorAll(${JSON.stringify(selector)})].every(e => { const r = e.getBoundingClientRect(); return r.left >= -1 && r.right <= innerWidth + 1 })`)
        fits = (await app.shot(`${file}-${width}`)) && inside && fits
      }
      await app.width(WIDTHS[0])
      return fits
    },
    /** Closes the window, which ends the app, so that it writes down what it keeps. */
    async close() {
      const ended = new Promise(resolve => child.once('exit', () => resolve(true)))
      await sleep(1500)
      cdp('Runtime.evaluate', { expression: 'window.close()' })
      const ok = await Promise.race([ended, sleep(30_000).then(() => false)])
      await kill()
      return ok
    },
  }
  await app.width(WIDTHS[0])
  return app
}

const button = text => `[...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)} && b.getBoundingClientRect().width > 0)`
const labelled = text => `document.querySelector('button[aria-label=${JSON.stringify(text)}]')`
const step = name => `document.querySelector('[data-void-first-step="${name}"]')`
const INTRO = `document.querySelector('[data-void-welcome-intro]')?.dataset.voidWelcomeIntro ?? null`
const LEAVE_INTRO = `document.querySelector('[data-void-welcome-go]')`
const NEWS = `[...document.querySelectorAll('[role=dialog]')].some(d => d.innerText.includes(${JSON.stringify(T.news)}))`
const COUNT = `document.querySelector('[data-void-first-steps]')?.dataset.voidFirstSteps ?? null`
const STORED = `localStorage.getItem('void:first-steps:v1')`

const untranslated = process.env.VOID_UNTRANSLATED && fs.existsSync(process.env.VOID_UNTRANSLATED) ? JSON.parse(fs.readFileSync(process.env.VOID_UNTRANSLATED, 'utf8')) : []
const language = { untranslatedMatch: textMatcher(untranslated), serverMatch: textMatcher(serverTexts()), german: germanTexts() }
const wrongLanguage = [], wrongBrand = []
/** Reads our own part of a view: the other language and T3 Code's name have no place there. */
async function read(app, id, selector) {
  const visible = await app.js(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(e => [e.innerText, ...[e, ...e.querySelectorAll('[aria-label]')].map(x => x.getAttribute('aria-label') ?? '')].join(String.fromCharCode(10))).join(String.fromCharCode(10))`) ?? ''
  if (visible.trim() === '') wrongLanguage.push(`${id}: nothing to read`)
  wrongLanguage.push(...languageFindings({ lang: LANG, view: { id, voidPage: true }, visible, ...language }).failures)
  wrongBrand.push(...visible.split(/\r?\n/).filter(line => /\bT3\b/.test(line)).map(line => `${id}: ${line.trim()}`))
}

async function someoneNew() {
  const home = await newHome('new', userdata => {
    if (LANG !== 'en') fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: LANG } }))
  })
  let app = await start('new', home)
  let news = false
  try {
    // From the first moment on: a window that comes for a second counts too.
    await app.until('waiting for the welcome page', async () => {
      news ||= await app.js(NEWS)
      return (await app.js(INTRO)) === 'start'
    }, 120_000)
    check('someone new is greeted first', !news && (await app.js('location.hash')).startsWith('#/welcome'))
    await app.shot('0-welcome-moving')
    // The words are there at the latest a second after the pictures should have been, and the picture stands after 3.2.
    const still = await app.until('waiting for the picture to stand', () => app.js(`document.querySelector('[data-void-welcome-intro]').getAnimations({ subtree: true }).length === 0`), 15_000).catch(() => false)
    check('the welcome page comes to rest', still)
    check('its pictures are there', await app.js(`[...document.querySelectorAll('[data-void-welcome-intro] img')].every(e => e.naturalWidth > 0)`))
    await read(app, 'welcome page', '[data-void-welcome-intro]')
    check('the welcome page fits in three widths', await app.shots('0-welcome', '[data-vwi="words"] > *'))
    await app.click('the button of the welcome page', LEAVE_INTRO)
    await app.until('waiting for the setup', async () => (await app.js(INTRO)) === null && app.js(`!!document.querySelector('[data-void-welcome]')`), 15_000)
    check('its button leads to the setup of the agents', (await app.js('location.hash')).startsWith('#/welcome'))
    await sleep(6000)
    check('without "New in Void Code" and without a sign-in', !(await app.js(NEWS)) && !(await app.js(`!!(${button(T.skipSignIn)})`)))
    const { body } = await ask(`http://127.0.0.1:${home.ports.extensions}/v1/whats-new`)
    check('this version counts as seen, so the next update shows its points', body?.ok && body.entries.length === 0, JSON.stringify(body).slice(0, 200))
    check('the page speaks the language of this run', (await app.js('document.documentElement.lang')) === LANG, await app.js('document.documentElement.lang'))
    await read(app, 'greeting', '[data-void-welcome]')
    check('the greeting fits in three widths', await app.shots('1-greeting', '[data-void-welcome], [data-void-welcome] ~ *'))

    await app.click(T.noAgent, button(T.noAgent))
    await app.until('waiting for the list', async () => (await app.js(COUNT)) === '0/5')
    check('after it the list is there, 0 of 5', true)
    await app.shot('2-list-without-project')
    await app.click(T.noProject, button(T.noProject))
    await app.until('waiting for the first tick', async () => (await app.js(COUNT)) === '1/5')
    check('starting without a project ticks "Open a project"', await app.js(`${step('project')}.hasAttribute('data-done')`))

    const field = `document.querySelector('[data-testid="composer-editor"]')`
    await app.until('waiting for the examples', () => app.js(`!!document.querySelector('[data-void-examples] button')`))
    await read(app, 'examples', '[data-void-examples]')
    check('list and examples fit in three widths', await app.shots('2-list', '[data-void-examples] button'))
    const example = await app.js(`document.querySelector('[data-void-examples] button').textContent`)
    await app.click('an example', `document.querySelector('[data-void-examples] button')`)
    await app.until('waiting for the text in the field', async () => (await app.js(`${field}.textContent`)) === example)
    await sleep(2500)
    const after = { text: await app.js(`${field}.textContent`), count: await app.js(COUNT), threads: await app.js(`document.querySelectorAll('li[data-thread-item]').length`) }
    check('an example only fills the field, nothing is sent', after.text === example && after.count === '1/5', JSON.stringify(after))

    await app.click('the tour', step('tour'))
    const places = []
    for (const place of ['threads', 'tasks', 'panels', 'settings']) {
      const shown = await app.until(`waiting for the tour's ${place}`, () => app.js(`document.querySelector('[data-void-tour-card="${place}"]') && !!document.querySelector('[data-void-tour-ring="${place}"]')`), 10_000).catch(() => false)
      if (shown) places.push(place)
      await read(app, `tour ${place}`, '[data-void-tour-card]')
      await app.shots(`3-tour-${place}`, '[data-void-tour-card]')
      await app.click('the next place', button(place === 'settings' ? T.done : T.next)).catch(() => {})
    }
    check('the tour finds its four places', places.length === 4, places.join(', '))
    await app.until('waiting for the second tick', async () => (await app.js(COUNT)) === '2/5')
    check('after the tour 2 of 5', true)

    await app.click('the features', step('features'))
    await app.until('waiting for the features', () => app.js(`!!document.querySelector('[data-void-pick-features]')`))
    // The names stand there at once; whether a feature is on is known when the local service has answered.
    await app.until('waiting for what the features are', () => app.js(`[...document.querySelectorAll('[data-void-feature]')].every(e => !e.querySelector('button:disabled'))`)).catch(() => false)
    await read(app, 'features', '[data-void-pick-features]')
    check('the features fit in three widths', await app.shots('4-features', '[data-void-pick-features]'))
    const features = await app.js(`[...document.querySelectorAll('[data-void-feature]')].map(e => [e.dataset.voidFeature, e.hasAttribute('data-on')])`) ?? []
    check('all six features are there and off', features.length === 6 && features.every(([, on]) => !on), JSON.stringify(features))
    await app.click(T.done, `[...document.querySelectorAll('[data-void-pick-features] button')].find(b => b.textContent.trim() === ${JSON.stringify(T.done)})`)
    await app.until('waiting for the third tick', async () => (await app.js(COUNT)) === '3/5')
    const extensions = (await ask(`http://127.0.0.1:${home.ports.extensions}/v1/extensions`)).body?.extensions ?? []
    check('after the features 3 of 5, and nothing went on by itself', extensions.length > 0 && extensions.every(e => !e.enabled), extensions.map(e => `${e.id}:${e.enabled}`).join(' '))
    await read(app, 'list', '[data-void-first-steps]')

    await app.click(T.hide, labelled(T.hide))
    await app.until('waiting for the list to go', async () => (await app.js(COUNT)) === null)
    await app.shot('5-hidden')
    check('the window ends the app', await app.close())
  } catch (error) {
    await app.shot('new-failed').catch(() => {})
    await app.kill()
    throw error
  }

  app = await start('new-again', home)
  try {
    await app.until('waiting for the start screen', () => app.js(`!!document.querySelector('[data-testid="composer-editor"]') || !!(${button(T.noProject)})`), 120_000)
    await sleep(6000)
    const seen = { count: await app.js(COUNT), hash: await app.js('location.hash'), news: await app.js(NEWS) }
    check('hidden it stays away after a restart, with no greeting and no news', seen.count === null && !seen.hash.startsWith('#/welcome') && !seen.news, JSON.stringify(seen))
    await app.shot('6-restarted')
    await app.js(`location.hash = '#/settings/void-about'`)
    await app.until('opening About Void Code', () => app.js(`!!document.querySelector('[data-void-open-first-steps]')`))
    await app.shot('7-open-again')
    await app.click('the welcome page on About Void Code', `document.querySelector('[data-void-open-welcome]')`)
    const again = await app.until('waiting for the welcome page', () => app.js(INTRO), 15_000).catch(() => null)
    await app.click('the button of the welcome page', LEAVE_INTRO)
    const gone = await app.until('waiting for the settings', async () => (await app.js(INTRO)) === null, 15_000).catch(() => false)
    check('About Void Code shows the welcome page again, and it closes', again === 'again' && gone, `${again} ${gone}`)
    await app.click('the button on About Void Code', `document.querySelector('[data-void-open-first-steps]')`)
    const back = await app.until('waiting for the list to come back', () => app.js(COUNT), 15_000).catch(() => null)
    check('Settings bring it back with its ticks', back === '3/5', String(back))
    await app.shot('8-back')
  } finally {
    await app.kill()
  }
}

/** Someone with threads of their own: `settings` is what an earlier app wrote. */
async function someoneBefore(name, what, settings) {
  const home = await newHome(name, userdata => {
    fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
    fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: LANG, ...settings } }))
  })
  const app = await start(name, home)
  const seen = new Set()
  const look = async () => {
    if ((await app.js(INTRO)) !== null) seen.add('welcome page')
    if (await app.js(`!!document.querySelector('[data-void-welcome]')`)) seen.add('greeting')
    if ((await app.js(COUNT)) !== null) seen.add('list')
    if (await app.js(`!!document.querySelector('[data-void-examples]')`)) seen.add('examples')
  }
  try {
    await app.until('finding the thread from before', async () => {
      await look()
      return app.js(`[...document.querySelectorAll('li[data-thread-item]')].some(e => e.textContent.includes('Release launch check'))`)
    }, 120_000)
    for (let i = 0; i < 20; i++) {
      await look()
      await sleep(500)
    }
    // The start screen is where the examples would be. "New in Void Code" may lie over it; that is what it is for.
    await app.js(`location.hash = '#/'`)
    for (let i = 0; i < 8; i++) {
      await sleep(500)
      await look()
    }
    check(`${what}: no greeting, no list, no examples`, seen.size === 0, [...seen].join(', '))
    check(`${what}: nothing is remembered about the list`, (await app.js(STORED)) === null)
    await app.shot(`9-${name}`)
    // The app writes its settings flat; the older shape with "settings" around them is only read.
    await app.until('writing the mark', () => {
      const file = JSON.parse(fs.readFileSync(path.join(home.userdata, 'client-settings.json'), 'utf8'))
      return (file.settings ?? file).onboardingCompletedAt
    }, 10_000)
    check(`${what}: the first start counts as done from now on`, true)
  } finally {
    await app.kill()
  }
}

const part = async (name, run) => {
  try {
    await run()
  } catch (error) {
    check(name, false, String(error?.message ?? error))
  }
}
await part('the first start', someoneNew)
await part('an update', () => someoneBefore('before', 'after an update', { onboardingCompletedAt: '2026-11-01T00:00:00.000Z' }))
await part('an update from an older version', () => someoneBefore('older', 'after an update from an older version', {}))

check(LANG === 'de' ? 'no English in what is ours' : 'no German in what is ours', wrongLanguage.length === 0, wrongLanguage.slice(0, 8).join(' | '))
check('no name of T3 Code in what is ours', wrongBrand.length === 0, wrongBrand.slice(0, 8).join(' | '))
const changed = realAppChanges(realBefore)
check('nothing outside the throwaway folders changed', changed.length === 0, changed.join(' | '))
for (const root of roots) await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(error => console.log(`left behind: ${root} (${error.code})`))
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2))
// Ends here even when something the app opened, such as a browser, still holds its output.
process.exit(results.every(result => result.ok) ? 0 : 1)
