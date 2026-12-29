// The walk through a packaged Void Code that tools/smoke-windows.mjs and tools/smoke-linux.mjs share: it starts the app
// against throwaway folders and checks what a user would see. The seeded thread opens, the wordmark and names are ours,
// Settings has its seven areas with their tabs, the switch of Token Optimizer works there, the window reaches the service
// of Cloud Sync, the token bar above the composer follows the switch, opens its details and fits every state in three
// widths (<out dir>/bar), and the start screen shows the picked model's figure and limits (<out dir>/start). At the end it
// photographs the main views in three widths into <out dir>/screens (Z2, compared by tools/compare-screens.mjs) and reads
// their text for English left in German and German in English (Z3, tools/lib/screens.mjs).
// On its way through all pages of Settings it notes every row (<out dir>/settings-rows.json), so that
// tools/compare-settings.mjs can tell whether a change to the menu lost a setting.
// A feature its feature.json does not name this system for ("platforms") is not tried out: its page has to say so.
// VOID_UNTRANSLATED names the build's list of texts without German.
// Nothing of the real installation is used (tools/lib/isolated-app.mjs): home, AppData and data folder are temporary,
// T3CODE_* is dropped, and off GitHub the copy's services get their own ports, so it can run next to the user's own
// Void Code without ever reaching it. Afterwards the tripwire checks that nothing of the real app changed.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { ask } from './ask.mjs'
import { isolatedEnv, assertPortsFree, realAppState, realAppChanges } from './isolated-app.mjs'
import { HEIGHT, VIEWS, WIDTHS, germanTexts, languageFindings, serverTexts, shotName, textMatcher } from './screens.mjs'
import { AREAS, EXTENSION_WORD, OLD_LINKS, OWN_PAGES, READ_MENU, SCOPE_SENTENCE, SETTINGS_TEXT, featureIcon, menuProblems, openLink, openTab, walkAreas } from './settings-menu.mjs'
import { OPEN_FOLDS, settledRows } from './settings-rows.mjs'
import { addTaskList } from './fixture-tasks.mjs'
import { START_PROJECTS, addStartProjects } from './fixture-projects.mjs'

const FEATURES = new URL('../../void/features/', import.meta.url)
/** The systems a feature runs on; undefined when it runs on every one. */
export const featurePlatforms = id => JSON.parse(fs.readFileSync(new URL(`${id}/feature.json`, FEATURES), 'utf8')).platforms

/** What stands in the place of a feature this system does not have yet. */
export const NOT_YET = { de: 'Unter Linux noch nicht verfügbar', en: 'Not available on Linux yet' }

/** `node <starter> <exe> <seed statev2.sqlite> <out dir> [de|en]` */
export const smokeArguments = (argv = process.argv) => {
  const [exe, seed, outDir] = argv.slice(2, 5).map(p => path.resolve(p))
  return { exe, seed, outDir, LANG: argv[5] ?? 'de' }
}

/**
 * Runs the walk; true when every check is fine.
 * @param {{ exe: string, seed: string, outDir: string, LANG: string }} what
 * @param {object} system
 * @param {string} system.platform          the name feature.json knows it by
 * @param {string[]} system.paintSwitches   what keeps a covered window painting there
 * @param {object} system.spawnOptions
 * @param {(child: import('node:child_process').ChildProcess, root: string) => Promise<void>} system.stop  ends the copy with everything it started, and nothing else
 * @param {(copy: { exe: string, outDir: string, env: object, isolatedPorts: boolean }) => { check(check: Function): void }} system.traces  notes the links before the start, checks them after the end
 */
export async function smoke({ exe, seed, outDir, LANG }, system) {
  fs.mkdirSync(outDir, { recursive: true })
  const offered = id => featurePlatforms(id)?.includes(system.platform) ?? true
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-smoke-'))
  const realBefore = realAppState()
  const { env, voidHome, userdata, ports, isolatedPorts } = await isolatedEnv(root)
  const EXT = `http://127.0.0.1:${ports.extensions}`, BAR = `http://127.0.0.1:${ports.bar}`, CU = `http://127.0.0.1:${ports.computerUse}`, CLOUD = `http://127.0.0.1:${ports.cloudSync}`
  console.log(`INFO services of the test copy: ${ports.base}-${ports.base + 4}${isolatedPorts ? ' (own block, the standard ports are blocked for its window)' : ''}`)
  fs.copyFileSync(seed, path.join(userdata, 'statev2.sqlite'))
  // The copy's thread gets an agent's task list, so the pictures show where it goes (V1, V2).
  let taskListAdded = false
  try {
    addTaskList(path.join(userdata, 'statev2.sqlite'))
    taskListAdded = true
  } catch (error) {
    console.log(`INFO no task list in the thread: ${error?.message ?? error}`)
  }
  // Three more projects whose default model is Claude, Gemini and another one, for the start screen (V11).
  let startProjectsAdded = false
  try {
    addStartProjects(path.join(userdata, 'statev2.sqlite'))
    startProjectsAdded = true
  } catch (error) {
    console.log(`INFO no extra projects: ${error?.message ?? error}`)
  }
  // Marks first launch as done, so the app never touches the real PATH.
  fs.writeFileSync(path.join(userdata, 'cli-command-first-launch'), '')
  // The copy's Codex knows the extra projects' model names, so it keeps them as they are (V11).
  const EXTRA_MODELS = [{ slug: 'claude-opus-5-5', name: 'Opus 5.5' }, { slug: 'gemini-3-pro', name: 'Gemini 3 Pro' }, { slug: 'kimi-k3', name: 'Kimi K3' }]
  fs.writeFileSync(path.join(userdata, 'settings.json'), JSON.stringify({ providerInstances: { codex: { driver: 'codex', config: { customModels: EXTRA_MODELS } } } }))
  fs.writeFileSync(path.join(userdata, 'client-settings.json'), JSON.stringify({ settings: { language: LANG, onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))

  // The links and whatever else the system keeps for an app, as they are before the start.
  const traces = system.traces({ exe, outDir, env, isolatedPorts })

  await assertPortsFree(ports)
  // Chromium counts a window as hidden while the display is off and then paints nothing, so no picture could be taken.
  // These switches keep the test copy painting; they apply to this copy only.
  const PAINT_WHILE_HIDDEN = [...system.paintSwitches, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding']
  const child = spawn(exe, ['--remote-debugging-port=0', ...PAINT_WHILE_HIDDEN], { env, stdio: ['ignore', 'pipe', 'pipe'], ...system.spawnOptions })
  child.once('error', error => { log += `the app did not start: ${error.message}\n` })
  let log = ''
  for (const s of [child.stdout, child.stderr]) s.on('data', b => { log += b })
  const until = async (what, fn, ms = 60_000) => {
    let last = ''
    for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 400))) {
      const v = await Promise.resolve().then(fn).catch(error => { last = ` (${String(error?.message ?? error).slice(0, 200)})`; return null })
      if (v) return v
      if (child.exitCode !== null || child.signalCode) throw new Error(`the app exited (${child.exitCode ?? child.signalCode}) while ${what}`)
    }
    throw new Error(`timeout while ${what}${last}`)
  }
  /** What one of the copy's services says, as { error } when it says nothing: each question has its time limit. */
  const service = async (url, init, ms) => {
    try {
      const { status, body } = await ask(url, init, ms)
      return body ?? { error: `the answer ${status} of ${new URL(url).pathname} is no JSON` }
    } catch (error) {
      return { error: String(error?.message ?? error) }
    }
  }
  const FROM_WINDOW = { headers: { Origin: 't3code://app' } }

  const results = []
  const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${detail}`) }
  let ws
  try {
    const port = await until('waiting for DevTools', () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)?.[1])
    const page = await until('waiting for the window', async () => (await ask(`http://127.0.0.1:${port}/json`, {}, 10_000)).body?.find(t => t.type === 'page' && !t.url.startsWith('devtools')))
    ws = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j })
    let id = 0
    const waiting = new Map()
    const events = new Map()
    ws.onmessage = m => { const d = JSON.parse(m.data); if (d.method) events.get(d.method)?.(d.params); else waiting.get(d.id)?.(d.result) }
    // No answer within a minute counts as none (a minimized window renders no frames, so a screenshot would wait forever).
    const cdp = (method, params = {}) => new Promise(r => {
      const n = ++id
      const timer = setTimeout(() => { waiting.delete(n); console.log(`INFO no answer to ${method} within 60 s`); r(null) }, 60_000)
      waiting.set(n, v => { clearTimeout(timer); waiting.delete(n); r(v) })
      ws.send(JSON.stringify({ id: n, method, params }))
    })
    const js = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value
    const shot = async name => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); if (r?.data) fs.writeFileSync(path.join(outDir, name), Buffer.from(r.data, 'base64')); return Boolean(r?.data) }
    globalThis.shot = shot
    const thread = `[...document.querySelectorAll('li[data-thread-item]')].find(e => e.textContent.includes('Release launch check'))`
    await until('finding the seeded thread', () => js(`!!${thread}`))
    check('app starts and migrates an older database', true)
    // A test copy's window talks to its own services only; a normal start hands nothing over.
    const handed = await js('window.voidPorts ? window.voidPorts.base : null')
    check(isolatedPorts ? 'the window got the test copy\'s own ports' : 'the window keeps the standard ports', isolatedPorts ? handed === ports.base : handed === null, String(handed))
    // "New in Void Code": once after the start with what this version brings, gone for good after "Got it".
    // Its texts may name T3 Code (what changed there), so it is closed before the check for visible "T3 Code".
    const newTitle = LANG === 'de' ? 'Neu in Void Code' : 'New in Void Code'
    const newDialog = `[...document.querySelectorAll('[role=dialog]')].find(d => d.innerText.includes(${JSON.stringify(newTitle)}))`
    const expected = await until('asking the extension host what is new', async () => {
      const { body } = await ask(`${EXT}/v1/whats-new`)
      return body?.ok ? body : null
    }, 60_000).catch(error => ({ error: String(error?.message ?? error) }))
    check('the extension host knows what is new', expected.ok && typeof expected.current === 'string', JSON.stringify(expected).slice(0, 300))
    if (expected.entries?.length) {
      const shown = await until('waiting for "New in Void Code"', () => js(`!!${newDialog}`), 45_000).catch(() => false)
      await shot('whats-new.png')
      check('"New in Void Code" shows what this version brings', shown, expected.current)
      await js(`[...${newDialog}.querySelectorAll('button')].find(b => ['Got it', 'Verstanden'].includes(b.textContent.trim()))?.click()`)
      const closed = await until('closing "New in Void Code"', () => js(`!${newDialog}`), 10_000).catch(() => false)
      const after = await service(`${EXT}/v1/whats-new`)
      check('and stays closed once seen', closed && after.ok && after.entries.length === 0, JSON.stringify(after).slice(0, 300))
    } else {
      console.log(`INFO "New in Void Code" has nothing to show: ${JSON.stringify(expected).slice(0, 160)}`)
    }
    await js(`${thread}.querySelector('a,button,[role=button]')?.click() ?? ${thread}.click()`)
    const opened = await until('opening the thread', () => js(`document.body.innerText.includes('The release opens and shows this thread.')`), 20_000).catch(() => false)
    check('the thread opens', opened)
    const threadHash = await js('location.hash')
    {
      // V4: with this one computer only, the sidebar names none.
      const sidebarText = await js(`document.querySelector('[data-sidebar="sidebar"]')?.innerText ?? ''`) ?? ''
      check('the sidebar names no computer while there is only one', !sidebarText.includes(os.hostname()), os.hostname())
    }
    await new Promise(r => setTimeout(r, 6000))
    if (taskListAdded) {
      // V1, V2: the list stays above the composer; the chat shows neither the grey list row nor the tool calls that filled it.
      const chat = await js('document.body.innerText') ?? ''
      check('the task list sits above the composer', await js(`!!document.querySelector('[data-void-task-dock]')`))
      check('no task tool rows in the chat', !/\bTask(?:Create|Update)\b/.test(chat), (chat.match(/.{0,30}Task(?:Create|Update).{0,30}/) ?? [''])[0])
    }
    {
      // V13: "… is not signed in" sits in the stack above the composer, on top of the task list, not over the chat.
      const notice = await js(`(() => {
        const n = document.querySelector('[data-void-sign-in-notice]')
        if (!n) return null
        const dock = document.querySelector('[data-void-task-dock]')
        return { inStack: !!n.closest('[data-chat-composer-form]'), aboveTasks: !dock || !!(n.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING) }
      })()`)
      const lane = await js(`[...document.querySelectorAll('.chat-banner-lane')].map(l => l.innerText).join(' ')`) ?? ''
      if (notice) check('the sign-in notice sits above the composer, over the task list', notice.inStack && notice.aboveTasks, JSON.stringify(notice))
      else console.log('INFO no sign-in notice in this copy (no provider to set up)')
      check('no sign-in notice over the chat', !/is not (?:signed in|set up) on|ist auf .* nicht (?:angemeldet|eingerichtet)/.test(lane), lane.slice(0, 120))
      await shot('thread-stack.png')
    }
    check('wordmark is VOID', await js(`!!document.querySelector('svg[aria-label="Void"]')`))
    // The search field's placeholder; it is not part of innerText.
    const search = LANG === 'de' ? 'Suchen' : 'Search'
    check(`interface language ${LANG}`, await js(`[...document.querySelectorAll('input')].some(i => i.placeholder === ${JSON.stringify(search)})`))
    check('no old wordmark', await js(`!document.querySelector('svg[aria-label="T3"]')`))
    await js(`[...document.querySelectorAll('a,button')].find(e => /^(Einstellungen|Settings)$/.test(e.getAttribute('aria-label') ?? e.textContent.trim()))?.click()`)
    await new Promise(r => setTimeout(r, 2500))
    await shot('settings.png')
    const settingsText = await js(`document.body.innerText`) ?? ''
    {
      // The menu: seven areas, each opens its first tab. Tabs that need something of the server may be missing here.
      const seen = await walkAreas(js)
      const problems = menuProblems(seen)
      const tabs = seen.reduce((n, area) => n + area.tabs.length, 0)
      check('settings have their seven areas with all their tabs', problems.length === 0 && tabs >= AREAS.flatMap(area => area.tabs).filter(tab => !tab.needs).length, problems.join(' | ') || `${tabs} tabs`)
      // Pages for one computer only show no scope sentence, and this proves that the check below would see one.
      await openTab(js, '/settings/threads')
      check('a page of T3 Code says for which projects it counts', (await until('reading the scope sentence', () => js(SCOPE_SENTENCE), 10_000).catch(() => js(SCOPE_SENTENCE))) === true)
    }
    // Chat → Usage display: the page of Token Optimizer.
    const usageDisplay = await openTab(js, '/settings/token-optimizer')
    const listed = await until('opening Token Optimizer', () => js(`!!document.querySelector('[data-void-extension-page="token-optimizer"]')`), 20_000).catch(() => false)
    check('Chat → Usage display opens Token Optimizer', listed && usageDisplay?.active === '/settings/token-optimizer', JSON.stringify(usageDisplay))
    const hosted = await service(`${EXT}/v1/extensions`)
    // Found by id: the list is sorted by folder name, and more extensions come along.
    const byId = (list, id) => list?.extensions?.find(e => e.id === id)
    const cloudSync = async on => {
      const answer = await service(`${EXT}/v1/extensions/cloud-sync/enabled`, { method: 'POST', body: JSON.stringify({ enabled: on }) }, 60_000)
      if (answer.error) console.log(`INFO switching Cloud Sync ${on ? 'on' : 'off'}: ${answer.error}`)
    }
    check('extension host answers', hosted.ok && byId(hosted, 'token-optimizer'), JSON.stringify(hosted).slice(0, 200))
    if (offered('computer-use')) {
      // Computer Use: listed and off, its service answers, and its engine builds with the C# compiler of Windows.
      const computerUse = byId(hosted, 'computer-use')
      check('Computer Use is listed and off by default', computerUse && computerUse.enabled === false && !computerUse.loadError, JSON.stringify({ loadError: computerUse?.loadError ?? null, checks: computerUse?.checks?.map(c => `${c.id}:${c.state}`) ?? null }))
      const cuHealth = await service(`${CU}/v1/health`)
      check('Computer Use service answers', cuHealth.ok && cuHealth.enabled === false && cuHealth.active === false, JSON.stringify(cuHealth))
      const cuView = async () => (await ask(`${EXT}/v1/extensions/computer-use`)).body?.extension
      const cuAsked = await service(`${EXT}/v1/extensions/computer-use/actions/build-engine`, { method: 'POST' })
      const cuBuilt = await until('building the Computer Use engine', async () => {
        const v = await cuView()
        return v?.operation?.phase && v.operation.phase !== 'running' ? v : null
      }, 180_000).catch(error => { console.log(`INFO ${error.message}`); return null })
      const engineCheck = cuBuilt?.checks?.find(c => c.id === 'engine')
      check('the Computer Use engine builds on Windows', engineCheck?.state === 'ok', `${cuAsked.error ?? ''} ${cuBuilt?.operation?.phase} ${(cuBuilt?.operation?.log ?? []).slice(-3).join(' / ')}`)
      const selftest = cuBuilt?.checks?.find(c => c.id === 'selftest')
      // The real engine starts, counts the screens, takes a picture and waits for a quiet screen (service.mjs, selfTest).
      check('the Computer Use engine passes its self-test', selftest?.state === 'ok', `${selftest?.state} ${JSON.stringify(selftest?.detail ?? null)} ${JSON.stringify(selftest?.notes ?? [])}`)
    }
    await new Promise(r => setTimeout(r, 1500))
    await shot('token-optimizer-off.png')
    check('the page of Token Optimizer shows no scope sentence', (await js(SCOPE_SENTENCE)) === false)
    // V5: the symbol is grey while off and gold while on. The golden dot at the tab says the same.
    const iconState = () => js(featureIcon('token-optimizer'))
    const tabMark = async path => (await js(READ_MENU))?.marks[path] ?? null
    check('the symbol of a feature that is off is grey', (await iconState()) === 'off', String(await iconState()))
    check('and its tab has no golden dot', (await tabMark('/settings/token-optimizer')) === null, String(await tabMark('/settings/token-optimizer')))
    // The switch: straight on when everything is in place, else the setup dialog opens.
    const turnOn = LANG === 'de' ? 'Token Optimizer einschalten' : 'Turn on Token Optimizer'
    const clickSwitch = () => js(`document.querySelector('[aria-label=${JSON.stringify(turnOn)}]')?.click()`)
    await clickSwitch()
    await new Promise(r => setTimeout(r, 2500))
    // Settings is a dialog itself; the setup dialog is the one with the marker (its words may change, the marker stays).
    const setupDialog = `document.querySelector('[data-void-setup]')?.closest('[role=dialog]')`
    const dialog = await js(`!!${setupDialog}`)
    await shot(dialog ? 'token-optimizer-setup.png' : 'token-optimizer-on.png')
    const button = (...labels) => `[...${setupDialog}.querySelectorAll('button')].find(b => ${JSON.stringify(labels)}.includes(b.textContent.trim()))`
    const extensionOn = async () => {
      const list = await service(`${EXT}/v1/extensions`)
      if (list.error) console.log(`INFO ${list.error}`)
      return byId(list, 'token-optimizer')?.enabled
    }
    if (dialog) {
      check('the setup dialog opens', true)
      // Everything happens in this run's own home folder: Claude Code installs the plugin there, not for the user.
      await js(`${button(LANG === 'de' ? 'Alles einrichten' : 'Set up everything')}?.click()`)
      const ready = await until('setting everything up', () => js(`!!document.querySelector('[data-void-setup-ready]')`), 180_000).catch(() => false)
      await shot('token-optimizer-ready.png')
      check('"set up everything" gets every step in place', ready)
      // T3 Code already translates "Turn on" ("Aktivieren"); ours only adds what it lacks.
      // "Everything is in place" shows up while the last check still runs and every button is still disabled.
      await until('the buttons to come back', () => js(`${button('Turn on', 'Aktivieren', 'Einschalten')}?.disabled === false`), 60_000).catch(() => false)
      await js(`${button('Turn on', 'Aktivieren', 'Einschalten')}?.click()`)
      check('"turn on" switches Token Optimizer on', await until('switching on', () => extensionOn(), 15_000).catch(() => false))
    } else {
      check('the switch turns Token Optimizer on', await extensionOn())
    }
    await new Promise(r => setTimeout(r, 1500))
    await shot('token-optimizer-on.png')
    check('and gold once it is on', (await until('the symbol turning gold', async () => (await iconState()) === 'on', 10_000).catch(() => false)))
    check('the tab gets its golden dot', (await until('the dot at the tab', async () => (await tabMark('/settings/token-optimizer')) === 'on', 10_000).catch(() => false)))
    {
      await clickSwitch()
      await new Promise(r => setTimeout(r, 2000))
      const off = await service(`${EXT}/v1/extensions`)
      check('and off again', byId(off, 'token-optimizer')?.enabled === false, off.error ?? '')
      check('and grey again', (await until('the symbol turning grey', async () => (await iconState()) === 'off', 10_000).catch(() => false)))
      check('and the dot is gone', (await until('the dot going', async () => (await tabMark('/settings/token-optimizer')) === null, 10_000).catch(() => false)))
    }
    {
      // V7, V6: each feature's own page, opened through the menu.
      for (const page of ['computer-use', 'telegram', 'cloud-sync', 'token-optimizer']) {
        await openTab(js, `/settings/${page}`)
        const shown = await until(`opening the page of ${page}`, () => js(`!!document.querySelector('[data-void-extension-page="${page}"]')`), 15_000).catch(() => false)
        check(`the page of ${page} opens`, shown)
        if (offered(page)) continue
        // A feature this system does not have yet: its page says so in one line, and there is nothing to switch or set up.
        const notYet = await js(`(() => {
          const page = document.querySelector('[data-void-extension-page="${page}"]')
          const line = page?.querySelector('[data-void-not-available]')
          return line ? { line: line.innerText.trim(), switchLocked: [...(page.closest('section') ?? page).querySelectorAll('[role=switch]')].every(s => s.disabled || s.getAttribute('aria-disabled') === 'true' || s.hasAttribute('data-disabled')), setup: !!page.querySelector('[data-void-open-setup-details]') } : null
        })()`)
        check(`${page} says that it is not there yet`, notYet?.line === NOT_YET[LANG] && notYet.switchLocked && !notYet.setup, JSON.stringify(notYet))
        const inHost = byId(await service(`${EXT}/v1/extensions`), page)
        check(`${page} is locked in the extension host`, inHost?.unsupported === true && inHost.enabled === false, JSON.stringify({ unsupported: inHost?.unsupported, enabled: inHost?.enabled }))
        const refused = await ask(`${EXT}/v1/extensions/${page}/enabled`, { method: 'POST', body: JSON.stringify({ enabled: true }) }).then(({ status, body }) => ({ status, ok: body?.ok }), error => ({ error: String(error?.message ?? error) }))
        check(`and nothing can switch ${page} on`, refused.ok === false && byId(await service(`${EXT}/v1/extensions`), page)?.enabled === false, JSON.stringify(refused))
        await shot(`${page}-not-yet.png`)
      }
      if (offered('cloud-sync')) {
        // Cloud Sync answers only Void Code's own window, by the headers Chromium puts on its questions. So the window
        // itself asks here, for the state and with an order: a look at an empty folder of this run, which writes nothing.
        check('Cloud Sync is listed and off by default', byId(await service(`${EXT}/v1/extensions`), 'cloud-sync')?.enabled === false)
        await cloudSync(true)
        const inWindow = (path, init) => js(`fetch(${JSON.stringify(`${CLOUD}/v1/cloud-sync/${path}`)}, ${JSON.stringify(init ?? {})}).then(async r => ({ status: r.status, ...(await r.json()) }), e => ({ error: String(e) }))`)
        let state = null
        await until('Cloud Sync answering the window', async () => (state = await inWindow('state'))?.state === 'ready', 30_000).catch(() => false)
        check('the window reaches the service of Cloud Sync', state?.ok && state.state === 'ready' && state.connected === false, JSON.stringify(state).slice(0, 300))
        const folder = path.join(root, 'cloud')
        fs.mkdirSync(folder)
        const looked = await inWindow('look', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ access: { kind: 'folder', folder } }) })
        check('and may give it orders', looked?.ok && looked.vault === false && fs.readdirSync(folder).length === 0, JSON.stringify(looked).slice(0, 300))
        const stranger = await ask(`${CLOUD}/v1/cloud-sync/state`, { headers: { Origin: 'http://127.0.0.1:8080' } }).then(({ status }) => status, error => String(error?.message ?? error))
        check('another page in a browser gets nothing from it', stranger === 403, String(stranger))
        await openTab(js, '/settings/cloud-sync')
        const setupButton = `document.querySelector('[data-void-cloud-status="not_connected"] button')`
        check('its page offers the setup', await until('the page of Cloud Sync', () => js(`!!${setupButton}`), 20_000).catch(() => false))
        await js(`${setupButton}?.click()`)
        check('and the setup asks which cloud', await until('the setup of Cloud Sync', () => js(`document.querySelector('[data-void-setup="cloud-sync"]')?.closest('[role=dialog]').querySelectorAll('[role=radio]').length >= 3`), 20_000).catch(() => false))
        await shot('cloud-sync-setup.png')
        for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await new Promise(r => setTimeout(r, 900))
        // It stays on for the pictures below, so they show it at work.
      }
      // Skills & Plugins, under Agents: the host reads this copy's folders, which hold no skill, and the page shows its three lists.
      await openTab(js, '/settings/skills')
      const skills = await until('opening Skills & Plugins', () => js(`(() => { const p = document.querySelector('[data-void-skills]'); const tabs = p?.querySelectorAll('[role=tab]').length; return tabs ? { tabs, state: p.querySelector('[data-void-skills-state]')?.dataset.voidSkillsState ?? null } : null })()`), 20_000).catch(() => null)
      check('Agents → Skills & Plugins lists the skills of this computer, here none', skills?.tabs === 3 && skills.state === 'empty', JSON.stringify(skills ?? await js(`document.querySelector('[data-void-skills]')?.innerText.slice(0, 200) ?? null`)))
      // The list to discover is part of the app: it is there without the net as well.
      await js(`document.querySelectorAll('[data-void-skills] [role=tab]')[1]?.click()`)
      const found = await until('the skills to discover', () => js(`document.querySelectorAll('[data-void-discover]').length`), 20_000).catch(() => 0)
      check('Skills & Plugins has skills to discover', found > 0, found ? `${found} shown` : await js(`document.querySelector('[data-void-skills]')?.innerText.slice(0, 200) ?? null`))
      await shot('skills-discover.png')
      // Z6, Z5: About Void Code names this version; Void Code sends no usage data, so there is no switch for it.
      await openTab(js, '/settings/void-about')
      const about = await until('opening About Void Code', () => js(`(() => { const v = document.querySelector('[data-void-about-version]'); return v && v.dataset.voidAboutVersion ? { version: v.dataset.voidAboutVersion, usage: document.querySelector('[data-void-usage-data]')?.dataset.voidUsageData } : null })()`), 20_000).catch(() => null)
      check('About Void Code names this version', !!about && about.version === expected.current, JSON.stringify(about))
      check('About Void Code has no usage data switch', !!about && about.usage === undefined, String(about?.usage))
      await shot('void-about.png')
      {
        // Void Code's own pages act on this computer only, so none shows T3 Code's scope sentence; and its features are
        // parts of the app, so none calls itself an extension.
        const scoped = [], named = []
        for (const page of OWN_PAGES) {
          await openTab(js, page)
          await new Promise(r => setTimeout(r, 1200))
          if ((await js(SCOPE_SENTENCE)) !== false) scoped.push(page)
          const text = await js(SETTINGS_TEXT)
          if (!text || EXTENSION_WORD.test(text)) named.push(`${page}: ${text ? EXTENSION_WORD.exec(text)[0] : 'no text'}`)
        }
        check('Void Code\'s own pages show no scope sentence', scoped.length === 0, scoped.join(', '))
        check('and none calls a feature an extension', named.length === 0, named.join(' | '))
      }
      {
        // Links from before the seven areas, in bookmarks, messages and older versions.
        const wrong = []
        for (const [link, page] of OLD_LINKS) {
          await js(`location.hash = '#/settings/maintenance'`)
          await new Promise(r => setTimeout(r, 800))
          const landed = await openLink(js, link, page)
          if (landed !== page) wrong.push(`${link} opens ${landed}, not ${page}`)
        }
        check('old links lead to the right pages', wrong.length === 0, wrong.join(' | '))
      }
      // V10: the Void Code design has its gold ring in both orbs.
      await js(`location.hash = '#/settings/appearance'`)
      const rings = await until('opening Appearance', () => js(`document.querySelectorAll('[data-void-theme-ring]').length || null`), 15_000).catch(() => 0)
      check('the Void Code design shows its gold ring in both orbs', rings === 2, String(rings))
    }
    // One page of our own once more: like the rest of Settings it names no T3 Code (About Void Code does, on purpose).
    await js(`location.hash = '#/settings/computer-use'`)
    await new Promise(r => setTimeout(r, 2500))
    const text = settingsText + String.fromCharCode(10) + (await js(`document.body.innerText`) ?? '')
    check('no visible "T3 Code"', !/T3 Code/.test(text), (text.match(/.{0,30}T3 Code.{0,30}/) ?? [''])[0])
    const status = await service(`${BAR}/status`, FROM_WINDOW)
    check('bar service answers', status.ok, JSON.stringify(status).slice(0, 160))
    const pics = await service(`${BAR}/clawd.json`, FROM_WINDOW)
    check('pictures ship with the app', Object.keys(pics).length > 80, pics.error ?? `${Object.keys(pics).length}`)
    check('window can read the service', await js(`fetch(${JSON.stringify(`${BAR}/status`)}).then(r => r.ok, () => false)`))
    // The switch decides whether the bar is there. This copy's own services answer here, also next to the user's app.
    // Turning it on goes through every check again, so it may take longer than a question.
    const setSwitch = async on => {
      const answer = await service(`${EXT}/v1/extensions/token-optimizer/enabled`, { method: 'POST', body: JSON.stringify({ enabled: on }) }, 120_000)
      if (answer.error) console.log(`INFO switching Token Optimizer ${on ? 'on' : 'off'}: ${answer.error}`)
      return answer
    }
    const barShown = () => js(`!!document.querySelector('[data-void-token-bar]')`)
    const pause = ms => new Promise(r => setTimeout(r, ms))
    const key = async (key, code, vk, modifiers = 0) => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, modifiers }) }
    await js(`location.hash = ${JSON.stringify(threadHash)}`)
    await pause(2500)
    await setSwitch(false)
    check('the bar is hidden while the switch is off', await until('hiding the bar', async () => !(await barShown()), 15_000).catch(() => false))
    await shot('window-off.png')
    const barOn = (await setSwitch(true)).extension?.enabled
    if (barOn) {
      check('the bar comes back with the switch', await until('showing the bar', () => barShown(), 20_000).catch(() => false))
      await shot('window-on.png')
      check('the bar shows a figure', await js(`!!document.querySelector('[data-void-token-bar] [data-void-token-open="figure"] :is(img,svg)')`))
      // C, D1: every state of the bar, from the service's real answer with this thread's figures put in (they are made
      // up: a fresh copy has measured nothing). The answer is changed in this window only, on its way from the service.
      const threadId = decodeURIComponent(String(threadHash).split('/').filter(Boolean).pop() ?? '')
      const H = 3_600_000, MIN = 60_000
      const claude = { instance: 'claudeAgent', driver: 'claudeAgent', provider: 'Claude', model: 'claude-opus-5-5', modelName: 'Opus 5.5', scored: true }
      const limits = (now, five, week) => ({ kind: 'limits', family: 'claude', source: 'claude', checkedAt: now, windows: [
        { id: 'fiveHour', kind: 'session', mins: 300, pct: five, resetsAt: now + 2 * H },
        { id: 'week', kind: 'weekly', mins: 10080, pct: week, resetsAt: now + 74 * H },
      ] })
      const base = now => ({ ...claude, pose: 'idle', mood: 'calm', working: false, quality: { score: 86, grade: 'A' },
        context: { pct: 26, tokens: 52_000, window: 200_000 }, cache: { expiresAt: now + 52 * MIN, lifetimeS: 3600 },
        tokens: { input: 52_000, output: 8_400, cached: 47_000 }, limits: limits(now, 12, 41),
        details: { startedAt: now - 47 * MIN, toolCalls: 38, compactions: 0, checkpointAt: now - 12 * MIN } })
      const STATES = [
        { id: 'ok', kind: 'clawd', warning: null, make: now => base(now) },
        { id: 'cachesoon', kind: 'clawd', warning: 'cacheSoon', focus: 'cache', make: now => ({ ...base(now), mood: 'worried', context: { pct: 64, tokens: 128_000, window: 200_000 }, cache: { expiresAt: now + 192_000, lifetimeS: 3600 } }) },
        { id: 'cold', kind: 'clawd', warning: 'cold', focus: 'cache', make: now => ({ ...base(now), pose: 'cold', cache: { expiresAt: now - 4 * MIN, lifetimeS: 3600 } }) },
        { id: 'limit', kind: 'clawd', warning: 'limit', focus: 'limit:week', make: now => ({ ...base(now), mood: 'worried', limits: limits(now, 38, 91) }) },
        { id: 'quality', kind: 'clawd', warning: 'quality', focus: 'quality', make: now => ({ ...base(now), pose: 'think', mood: 'worried', quality: { score: 62, grade: 'C' }, context: { pct: 81, tokens: 162_000, window: 200_000 } }) },
        { id: 'codex', kind: 'prompti', warning: null, make: now => ({ ...base(now), instance: 'codex', driver: 'codex', provider: 'Codex', model: 'gpt-5.5', modelName: 'GPT-5.5', scored: false, quality: null, cache: null, cacheHit: { pct: 72, cached: 36_000, input: 50_000 }, limits: { ...limits(now, 22, 35), family: 'codex', source: 'codex' } }) },
        { id: 'gemini', kind: 'funkel', warning: null, make: now => ({ ...base(now), instance: 'antigravity', driver: 'antigravity', provider: 'Antigravity', model: 'gemini-3-pro', modelName: 'Gemini 3 Pro', scored: false, quality: null, cache: null, limits: { ...limits(now, 9, 18), family: 'gemini', source: 'antigravity' } }) },
        { id: 'other', kind: 'voidf', warning: null, make: now => ({ ...base(now), instance: 'opencode', driver: 'opencode', provider: 'Venice', model: 'kimi-k3', modelName: 'Kimi K3', scored: false, quality: null, cache: null, limits: { kind: 'none' } }) },
      ]
      let state = STATES[0]
      events.set('Fetch.requestPaused', async e => {
        try {
          const raw = await cdp('Fetch.getResponseBody', { requestId: e.requestId })
          const body = JSON.parse(raw?.base64Encoded ? Buffer.from(raw.body, 'base64').toString('utf8') : raw?.body ?? '{}')
          if (body.enabled !== false && threadId) body.threads = { ...(body.threads ?? {}), [threadId]: { threadId, ...state.make(Date.now()) } }
          const responseHeaders = (e.responseHeaders ?? []).filter(h => !/^content-length$/i.test(h.name))
          await cdp('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: e.responseStatusCode ?? 200, responseHeaders, body: Buffer.from(JSON.stringify(body)).toString('base64') })
        } catch {
          await cdp('Fetch.continueRequest', { requestId: e.requestId })
        }
      })
      await cdp('Fetch.enable', { patterns: [{ urlPattern: `${BAR}/status*`, requestStage: 'Response' }] })
      // Where the bar's parts sit: values whole inside the pill, nothing over the figure, no strip or frame around it.
      const geometry = `(() => {
        const bar = document.querySelector('[data-void-token-bar]')
        if (!bar) return null
        const r = e => e.getBoundingClientRect()
        const seen = e => { const b = r(e), cs = getComputedStyle(e); return b.width > 0 && b.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05 }
        const inside = (a, b, t = 1) => a.left >= b.left - t && a.right <= b.right + t && a.top >= b.top - t && a.bottom <= b.bottom + t
        const overlap = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
        const pill = bar.querySelector('[data-void-token-pill]'), lane = bar.querySelector('[data-vtb="lane"]'), fig = bar.querySelector('[data-void-token-open="figure"]')
        const chips = [...pill.querySelectorAll('[data-void-token-chip]')].filter(seen)
        const bubble = bar.querySelector('[data-vtb="bubble"]')
        const scroll = [...document.querySelectorAll('[data-scroll-to-end]')].find(seen)
        const parts = [r(pill), r(fig), ...(bubble ? [r(bubble)] : [])]
        return {
          kind: bar.dataset.voidTokenFigureKind,
          chips: chips.map(c => c.dataset.voidTokenChip),
          chipsInside: chips.every(c => inside(r(c), r(pill))),
          pillInLane: inside(r(pill), r(lane), 2),
          noOverflow: pill.scrollWidth <= pill.clientWidth + 1,
          warning: bubble?.dataset.voidTokenWarning ?? null,
          bubbleClear: !bubble || !overlap(r(bubble), r(fig)),
          bubbleInView: !bubble || inside(r(bubble), { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, 2),
          scrollClear: !scroll || parts.every(p => !overlap(r(scroll), p)),
          // Nothing behind the bar, and the composer's card (its frame is drawn around the host) starts below it.
          noStrip: getComputedStyle(bar).backgroundImage === 'none' && getComputedStyle(bar).backgroundColor === 'rgba(0, 0, 0, 0)',
          noFrame: Math.abs(r(bar.closest('[data-slot="composer-host"]')).top - r(bar).bottom) <= 1,
          // The bar's height still counts as composer height, so the chat's end stops above it.
          roomKept: r(bar.closest('[data-chat-composer-overlay]')).top <= r(bar).top + 1,
        }
      })()`
      fs.mkdirSync(path.join(outDir, 'bar'), { recursive: true })
      const problems = []
      const rightPanelOpen = () => js(`!!document.querySelector('[data-right-panel-tabbar]')`)
      for (const s of STATES) {
        state = s
        for (const width of [...WIDTHS, 'panel']) {
          await cdp('Emulation.setDeviceMetricsOverride', { width: width === 'panel' ? WIDTHS[0] : width, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
          if (width === 'panel' && !(await rightPanelOpen())) {
            await js(`document.activeElement?.blur?.()`)
            await key('b', 'KeyB', 66, 3)
            await until('opening the right panel', () => rightPanelOpen(), 5_000).catch(() => false)
          }
          // The bar asks every 3 seconds; a state counts once the bar shows it.
          await until(`showing the bar state ${s.id}`, async () => {
            const v = await js(geometry)
            return v && v.kind === s.kind && v.warning === s.warning
          }, 12_000).catch(() => false)
          // Measured where the bubble comes to rest: it moves in, over the figure for a moment.
          await pause(700)
          const g = await js(geometry)
          await shot(path.join('bar', `bar-${s.id}-${width}.png`))
          const where = `${s.id} ${width}`
          if (!g) { problems.push(`${where}: no bar`); continue }
          if (g.kind !== s.kind) problems.push(`${where}: figure ${g.kind}, expected ${s.kind}`)
          if (g.warning !== s.warning) problems.push(`${where}: warning ${g.warning}, expected ${s.warning}`)
          for (const k of ['chipsInside', 'pillInLane', 'noOverflow', 'bubbleClear', 'bubbleInView', 'scrollClear', 'noStrip', 'noFrame', 'roomKept']) if (!g[k]) problems.push(`${where}: ${k}`)
          if (g.chips.length === 0) problems.push(`${where}: no value in the pill`)
          if (s.focus && !g.chips.includes(s.focus)) problems.push(`${where}: ${s.focus} not shown (${g.chips.join(',')})`)
        }
        if (await rightPanelOpen()) {
          await key('b', 'KeyB', 66, 3)
          await until('closing the right panel', async () => !(await rightPanelOpen()), 5_000).catch(() => false)
          await js(`document.activeElement?.blur?.()`)
        }
      }
      {
        // For the eye: the bar on the bare composer, with the task list out of the way.
        state = STATES[0]
        await cdp('Emulation.setDeviceMetricsOverride', { width: WIDTHS[1], height: HEIGHT, deviceScaleFactor: 1, mobile: false })
        const attached = (from, to) => js(`document.querySelectorAll('[data-chat-composer-stack] [data-composer-banner-surface="${from}"]').forEach(e => { e.dataset.composerBannerSurface = '${to}' })`)
        await until('showing the plain bar', async () => { const g = await js(geometry); return g?.kind === 'clawd' && g.warning === null }, 12_000).catch(() => false)
        await attached('attached', 'away')
        await pause(700)
        await shot(path.join('bar', 'bar-no-tasks.png'))
        const g = await js(geometry)
        for (const k of ['noStrip', 'noFrame', 'roomKept']) if (!g?.[k]) problems.push(`no tasks: ${k}`)
        await attached('away', 'attached')
      }
      check('the bar fits every state in three widths and next to the right panel', problems.length === 0, problems.slice(0, 8).join(' | '))
      {
        // A tap on the bubble puts it away for as long as that warning lasts; a new warning brings it back.
        await cdp('Emulation.setDeviceMetricsOverride', { width: WIDTHS[1], height: HEIGHT, deviceScaleFactor: 1, mobile: false })
        state = STATES.find(x => x.id === 'quality')
        const bubbleIs = warning => async () => ((await js(`document.querySelector('[data-vtb="bubble"]:not([data-leaving])')?.dataset.voidTokenWarning ?? null`)) === warning ? true : null)
        const shown = await until('showing the quality bubble', bubbleIs('quality'), 12_000).catch(() => false)
        await js(`document.querySelector('[data-vtb="bubble"] [data-vtb="say"]')?.click()`)
        const leaving = await js(`document.querySelector('[data-vtb="bubble"]')?.dataset.leaving ?? null`)
        const gone = await until('hiding the bubble', async () => ((await js(`!document.querySelector('[data-vtb="bubble"]')`)) ? true : null), 3_000).catch(() => false)
        await pause(7_000)
        const stays = await js(`!document.querySelector('[data-vtb="bubble"]')`)
        await shot(path.join('bar', 'bubble-hidden.png'))
        state = STATES.find(x => x.id === 'limit')
        const back = await until('a new warning speaks up', bubbleIs('limit'), 12_000).catch(() => false)
        check('a tap puts the bubble away, a new warning brings it back', shown && leaving === 'true' && gone && stays && back, JSON.stringify({ shown, leaving, gone, stays, back }))
      }
      check('the right panel opened for the pictures', fs.existsSync(path.join(outDir, 'bar', 'bar-ok-panel.png')) && !problems.some(p => p.includes('panel: no bar')))
      // D1: a tap on the figure opens the details, inside the window in every width; Escape closes them.
      state = STATES[0]
      const detailsProblems = []
      for (const width of WIDTHS) {
        await cdp('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
        await until('showing the plain bar', async () => { const g = await js(geometry); return g?.kind === 'clawd' && g.warning === null && g.chips.length > 0 }, 12_000).catch(() => false)
        await js(`document.querySelector('[data-void-token-open="figure"]')?.click()`)
        const d = await until('opening the details', () => js(`(() => {
          const el = document.querySelector('[data-void-token-details]')
          if (!el) return null
          const b = el.getBoundingClientRect()
          // The inside scrolls, inset from the panel's round corners, so its scrollbar stays within the panel.
          const s = el.querySelector('[data-vtb="in"]').getBoundingClientRect()
          return { text: el.innerText, tiles: el.querySelectorAll('[data-void-token-tile]').length, inView: b.left >= -1 && b.top >= -1 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1,
            inset: s.top - b.top >= 6 && b.bottom - s.bottom >= 6 && b.right - s.right >= 3 }
        })()`), 5_000).catch(() => null)
        await pause(500)
        await shot(path.join('bar', `details-${width}.png`))
        const words = LANG === 'de' ? ['Kontext', 'Token Optimizer in den Einstellungen'] : ['Context', 'Token Optimizer in settings']
        if (!d) detailsProblems.push(`${width}: no details`)
        else {
          if (!d.inView) detailsProblems.push(`${width}: outside the window`)
          if (!d.inset) detailsProblems.push(`${width}: the scrolling part reaches the panel's edge`)
          if (d.tiles < 4) detailsProblems.push(`${width}: ${d.tiles} values`)
          for (const w of words) if (!d.text.includes(w)) detailsProblems.push(`${width}: "${w}" missing`)
        }
        await key('Escape', 'Escape', 27)
        if (!(await until('closing the details', async () => !(await js(`!!document.querySelector('[data-void-token-details]')`)), 5_000).catch(() => false))) detailsProblems.push(`${width}: Escape left them open`)
      }
      check('a tap on the figure opens the details in every width, Escape closes them', detailsProblems.length === 0, detailsProblems.slice(0, 6).join(' | '))
      events.delete('Fetch.requestPaused')
      await cdp('Fetch.disable')
      await cdp('Emulation.clearDeviceMetricsOverride')
    } else {
      console.log('INFO the switch did not turn on here, so the bar was not checked')
    }
    if (barOn) {
      // V11: the start screen of a new thread (the index starts a draft in the latest project). The figure of the
      // picked model above the question, its limits below the composer, no bar there; switched off it is T3 Code's.
      fs.mkdirSync(path.join(outDir, 'start'), { recursive: true })
      const hero = `(() => {
        const f = document.querySelector('[data-void-start="figure"]')
        if (!f) return null
        const r = e => e.getBoundingClientRect()
        const bar = document.querySelector('[data-void-token-bar]')
        const lim = document.querySelector('[data-void-start="limits"]')
        const fig = f.querySelector('[data-void-figure]')
        const composer = document.querySelector('[data-chat-composer-form]')
        const label = document.querySelector('[data-chat-provider-model-picker-label]')?.innerText ?? ''
        return {
          kind: fig?.dataset.voidFigure ?? null,
          label,
          limits: lim && getComputedStyle(lim).display !== 'none' ? lim.innerText : null,
          barHidden: !bar || getComputedStyle(bar).display === 'none',
          figureAbove: !fig || !composer || r(fig).bottom <= r(composer).top + 1,
          limitsBelow: !lim || !composer || r(lim).top >= r(composer).bottom - 1,
          limitsInView: !lim || (r(lim).bottom <= innerHeight + 1 && r(lim).left >= -1 && r(lim).right <= innerWidth + 1),
        }
      })()`
      // The same rule as figureFor in voidTokenBar.ts: by model, not by provider.
      const expectedKind = text => /claude|opus|sonnet|haiku|fable/i.test(text) ? 'clawd' : /gpt|codex|openai|(^|[\s/_-])o\d/i.test(text) ? 'prompti' : /gemini/i.test(text) ? 'funkel' : 'voidf'
      await cdp('Emulation.clearDeviceMetricsOverride')
      await js(`location.hash = '#/'`)
      const first = await until('opening the start screen', async () => { const h = await js(hero); return h?.kind ? h : null }, 20_000).catch(() => null)
      check('the start screen shows the figure of the picked model', !!first && first.kind === expectedKind(first.label), JSON.stringify(first))
      const startProblems = []
      const startShots = async name => {
        for (const width of WIDTHS) {
          await cdp('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
          await pause(1200)
          await shot(path.join('start', `start-${name}-${width}.png`))
          const h = await js(hero)
          const where = `${name} ${width}`
          if (!h?.kind) { startProblems.push(`${where}: no figure`); continue }
          if (h.kind !== expectedKind(h.label)) startProblems.push(`${where}: ${h.kind} for "${h.label}"`)
          if (!h.limits) startProblems.push(`${where}: no limits line`)
          for (const k of ['barHidden', 'figureAbove', 'limitsBelow', 'limitsInView']) if (!h[k]) startProblems.push(`${where}: ${k}`)
        }
        await cdp('Emulation.clearDeviceMetricsOverride')
      }
      await startShots(first?.kind ?? 'first')
      // The new thread moved to each extra project starts with that project's model (the project picker in the question).
      const seen = new Set(first?.kind ? [first.kind] : [])
      for (const project of startProjectsAdded ? START_PROJECTS : []) {
        await cdp('Emulation.clearDeviceMetricsOverride')
        await key('Escape', 'Escape', 27)
        // The list is virtual, so the name goes into its search field first.
        await js(`(async () => {
          document.querySelector('[data-draft-project-trigger]')?.click()
          await new Promise(r => setTimeout(r, 900))
          const input = document.querySelector('[data-slot=combobox-input] input, input[data-slot=combobox-input]'); input?.focus(); input?.select?.()
        })()`)
        await cdp('Input.insertText', { text: project.title })
        const clicked = await js(`(async () => {
          const wait = ms => new Promise(r => setTimeout(r, ms))
          await wait(900)
          const options = [...document.querySelectorAll('[role=option]')]
          const option = options.find(o => o.innerText.includes(${JSON.stringify(project.title)}))
          option?.click()
          await wait(900)
          return option ? true : options.map(o => o.innerText.trim()).join(' | ') || 'no picker'
        })()`)
        if (clicked !== true) { startProblems.push(`${project.title}: not in the project picker (${clicked})`); continue }
        const h = await until(`the start screen of ${project.title}`, async () => { const v = await js(hero); return v?.kind === project.kind ? v : null }, 12_000).catch(async () => js(hero))
        console.log(`INFO start screen in ${project.title}: ${JSON.stringify(h)}`)
        if (h?.kind !== project.kind || h.kind !== expectedKind(h.label)) startProblems.push(`${project.title}: ${h?.kind} for "${h?.label}"`)
        else if (!seen.has(h.kind)) { seen.add(h.kind); await startShots(h.kind) }
      }
      check('the start screen shows each figure for its model', ['clawd', 'prompti', 'funkel', 'voidf'].every(k => seen.has(k)), [...seen].join(', '))
      console.log(`INFO figures seen on the start screen: ${[...seen].join(', ')}`)
      check('the start screen follows the picked model, fits three widths and shows no bar', startProblems.length === 0, startProblems.slice(0, 8).join(' | '))
      // Switched off: no figure, no line, T3 Code's start screen.
      await setSwitch(false)
      const plain = await until('the start screen without Token Optimizer', async () => { const h = await js(hero); return h && !h.kind && !h.limits ? h : null }, 15_000).catch(() => null)
      for (const width of WIDTHS) {
        await cdp('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
        await pause(1000)
        await shot(path.join('start', `start-off-${width}.png`))
      }
      await cdp('Emulation.clearDeviceMetricsOverride')
      check('switched off, the start screen is T3 Code\'s', !!plain, JSON.stringify(plain))
      await setSwitch(true)
      await until('Token Optimizer back on', async () => (await js(hero))?.kind, 15_000).catch(() => null)
    }
    // The switch stays on: the pictures of the thread below show the bar as a user sees it.
    await shot('window.png')

    // Z2 and Z3: the main views in three widths, and the text of each view (at the widest) read for leftovers.
    fs.mkdirSync(path.join(outDir, 'screens'), { recursive: true })
    const listFile = process.env.VOID_UNTRANSLATED
    const untranslatedList = listFile && fs.existsSync(listFile) ? JSON.parse(fs.readFileSync(listFile, 'utf8')) : []
    const language = { untranslatedMatch: textMatcher(untranslatedList), serverMatch: textMatcher(serverTexts()), german: germanTexts() }
    const failures = [], report = [], skipped = []
    let pictures = 0
    const missing = []
    const sidebarOpen = () => js(`(() => { const r = document.querySelector('[data-sidebar="sidebar"]')?.getBoundingClientRect(); return !!r && r.width > 40 && r.right > 40 })()`)
    for (const view of VIEWS.filter(({ setup }) => !setup || offered(setup))) {
      const hash = view.thread ? threadHash : view.hash
      if (!hash) { skipped.push(view.id); continue }
      for (const width of WIDTHS) {
        await cdp('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false })
        await js(`location.hash = ${JSON.stringify(hash)}`)
        await new Promise(r => setTimeout(r, 1800))
        let opened = false
        if (view.sidebar && !(await sidebarOpen())) {
          await js(`document.querySelector('[data-sidebar="trigger"]')?.click()`)
          await new Promise(r => setTimeout(r, 900))
          opened = true
        }
        if (view.setup) {
          const id = JSON.stringify(view.setup)
          const found = await until(`finding the setup of ${view.setup}`, () => js(`(() => { const b = document.querySelector('[data-void-open-setup-details=' + ${JSON.stringify(id)} + ']'); b?.click(); return !!b })()`), 15_000).catch(() => false)
          if (!found) { skipped.push(`${view.id}-${width}`); continue }
          await new Promise(r => setTimeout(r, 1800))
        }
        // A window that does not paint (display off, locked screen) answers no screenshot: only real pictures count.
        if (await shot(path.join('screens', shotName(view.id, width)))) pictures++
        else missing.push(shotName(view.id, width))
        if (width === WIDTHS[0]) {
          const found = languageFindings({ lang: LANG, view, visible: await js('document.body.innerText'), ...language })
          failures.push(...found.failures)
          report.push(...found.report)
        }
        if (opened) {
          await js(`document.querySelector('[data-sidebar="trigger"]')?.click()`)
          await new Promise(r => setTimeout(r, 600))
        }
        if (view.setup) {
          // Closes the setup window only; the settings around it stay.
          for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
          await new Promise(r => setTimeout(r, 900))
        }
      }
    }
    if (offered('cloud-sync')) await cloudSync(false)
    check(offered('cloud-sync') ? 'Cloud Sync is silent again once it is off' : 'Cloud Sync is silent', await until('Cloud Sync going silent', async () => Boolean((await service(`${CLOUD}/v1/cloud-sync/state`)).error), 15_000).catch(() => false))
    await cdp('Emulation.clearDeviceMetricsOverride')
    check('pictures of the main views in three widths', pictures > 0 && missing.length === 0, `${pictures} pictures${missing.length ? `, no picture: ${missing.join(', ')}` : ''}${skipped.length ? `, skipped (not there yet): ${skipped.join(', ')}` : ''}`)
    check(LANG === 'de' ? 'no English left on Void Code pages or in server texts' : 'no German on Void Code pages', failures.length === 0, failures.slice(0, 6).join(' | '))
    const languageReport = [
      `### Sprachprüfung im Rauchtest (${LANG})`, '',
      `${untranslatedList.length} Texte ohne Deutsch im Katalog, ${language.german.length} deutsche Texte von Void Code bekannt.`,
      ...(skipped.length ? [`Übersprungen (gibt es noch nicht): ${skipped.join(', ')}`] : []),
      '', failures.length ? '**Fehler:**' : 'Keine Fehler.', ...failures.map(f => `- ${f}`),
      ...(report.length ? ['', 'Englisch auf Ansichten von T3 Code (nur Bericht):', ...report.map(r => `- ${r}`)] : []), '',
    ].join('\n')
    fs.writeFileSync(path.join(outDir, 'language.md'), languageReport)
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, languageReport + '\n')
    {
      // The brand sweep: every page of Settings and the Welcome page, read for "T3" (T3 Code, T3 Connect, t3.codes …),
      // with placeholders, tooltips and the labels screen readers read. Findings go to <out dir>/brand.json.
      await js(`location.hash = '#/settings/general'`)
      await until('opening Settings for the brand sweep', async () => (await js(READ_MENU))?.areas.length, 15_000).catch(() => 0)
      const routes = [...new Set((await walkAreas(js)).flatMap(area => area.tabs))]
      const read = `(() => {
        const hit = s => /\\bT3\\b|t3\\.(codes|chat)/i.test(s)
        const lines = (document.body.innerText ?? '').split(String.fromCharCode(10)).map(l => l.trim()).filter(hit)
        const attrs = [...document.querySelectorAll('[placeholder],[aria-label],[title]')]
          .flatMap(e => ['placeholder', 'aria-label', 'title'].map(a => e.getAttribute(a)).filter(v => v && hit(v)).map(v => '@' + v))
        const links = [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')).filter(h => /t3\\.(codes|chat)|pingdotgg/.test(h)).map(h => 'link ' + h)
        return [...new Set([...lines, ...attrs, ...links])]
      })()`
      const found = {}
      // The inventory of Settings, read on the same way: every row of every page, the "Advanced" folds opened first.
      const inventory = { lang: LANG, pages: {} }
      let folds = 0
      const takeInventory = async route => {
        folds += await js(OPEN_FOLDS) ?? 0
        inventory.pages[route] = await settledRows(js)
      }
      for (const route of [...routes, '/welcome']) {
        await js(`location.hash = ${JSON.stringify('#' + route)}`)
        await new Promise(r => setTimeout(r, 2500))
        const hits = await js(read) ?? []
        if (hits.length) found[route] = hits
        if (route !== '/welcome') await takeInventory(route)
      }
      // Diagnostics has no entry of its own in the menu; Maintenance leads there.
      if (!routes.includes('/settings/diagnostics')) {
        await js(`location.hash = '#/settings/diagnostics'`)
        await new Promise(r => setTimeout(r, 2500))
        await takeInventory('/settings/diagnostics')
      }
      fs.writeFileSync(path.join(outDir, 'settings-rows.json'), JSON.stringify(inventory, null, 2))
      // Without the keyboard shortcuts: that page alone has more rows than the check asks for.
      const rowCount = Object.entries(inventory.pages).reduce((n, [route, page]) => route === '/settings/keybindings' ? n : n + page.rows.length, 0)
      check('the inventory of Settings holds the rows of its pages', rowCount >= 60 && folds > 0, `${rowCount} rows besides the shortcuts on ${Object.keys(inventory.pages).length} pages, ${folds} folds opened`)
      fs.writeFileSync(path.join(outDir, 'brand.json'), JSON.stringify({ routes: [...routes, '/welcome'], found }, null, 2))
      for (const [route, hits] of Object.entries(found)) console.log(`INFO brand ${route}: ${hits.join(' | ').slice(0, 400)}`)
      check('the brand sweep read every page of Settings', routes.length >= AREAS.flatMap(area => area.tabs).filter(tab => !tab.needs).length, String(routes.length))
      // What may name T3: T3's own service (T3 Connect, T3 Chat), the file t3.json, and the licence rows that credit
      // T3 Code (About Void Code and the open-source licences); and the folders of this copy's own test projects (/tmp/t3-…).
      // Everything else says Void Code.
      const allowed = (route, hit) => /T3 Connect|T3 Chat|t3\.chat|\bt3\.json\b/i.test(hit) || /^\/tmp\/t3-/.test(hit) ||
        (/void-about|licen/i.test(route) && /T3 Tools|T3 Code|pingdotgg|t3\.codes/i.test(hit))
      const left = Object.entries(found).flatMap(([route, hits]) => hits.filter(h => !allowed(route, h)).map(h => `${route}: ${h}`))
      check('every page says Void Code, not T3 (beyond T3 Connect, T3 Chat and the licence)', left.length === 0, left.slice(0, 6).join(' | '))
    }
  } catch (error) {
    check('run', false, String(error?.message ?? error))
    await globalThis.shot?.('failure.png').catch(() => {})
  } finally {
    ws?.close()
    fs.writeFileSync(path.join(outDir, 'app.log'), log)
    if (fs.existsSync(path.join(userdata, 'logs'))) fs.cpSync(path.join(userdata, 'logs'), path.join(outDir, 'logs'), { recursive: true })
    // What the extension host noted: what it started, what took long, which program did not answer (extensions/log.mjs).
    const hostLog = path.join(voidHome, 'void', 'host.log')
    if (fs.existsSync(hostLog)) fs.copyFileSync(hostLog, path.join(outDir, 'host.log'))
    await system.stop(child, root)
    await new Promise(r => setTimeout(r, 2000))
    traces.check(check)
    // The test copy's window found nothing at the user's app: its desktop app logs every request it had to block.
    const blocked = log.split(/\r?\n/).filter(line => line.includes("blocked a request to the user's app"))
    check('the test copy never asked the user\'s app', blocked.length === 0, blocked.slice(0, 3).join(' | '))
    // Tripwire: nothing of the real installation on this computer changed.
    const changed = realAppChanges(realBefore)
    check('the real Void Code on this computer is untouched', changed.length === 0, changed.join(' | '))
    // A straggling child can hold a file for a moment; leftovers in Temp never fail the check.
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 1000 }) } catch (e) { console.log(`left behind: ${root} (${e.code})`) }
  }
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2))
  return results.every(r => r.ok)
}
