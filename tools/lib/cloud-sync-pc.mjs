// One of the two PCs of tools/cloud-sync-two-pcs.mjs: a Void Code of its own with its own home, data folder, database,
// services and agent, and what somebody at that PC does in its window. Everything is done with the window's own mouse
// and keyboard; the database and the service are only read, to see what has become of it.
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { ask } from './ask.mjs'
import { promptsOf, writeCommand } from './fake-agent.mjs'
import { isolatedEnv } from './isolated-app.mjs'
import { CLOSE_NEWS, COMPOSER, openThread, shown } from './native-page.mjs'
import { openTab } from './settings-menu.mjs'
import { fillDatabase, threadsIn } from './two-pcs.mjs'
import { connect, onlyOnGitHub, until, wait } from './windows-app.mjs'

export const MODEL = { instanceId: 'fx', model: 'default' }
/** The first look of a thread, or a computer that does much else at the time. */
const PATIENT = 60_000
const PAGE = '/settings/cloud-sync'
// Chromium counts a window behind another one as hidden and then paints nothing, and one of the two is always behind.
const PAINT_WHILE_HIDDEN = ['--disable-features=CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding']

/** German for the words of the page: ours from void/i18n/de.json, and those T3 Code itself translates. */
const german = {
  ...JSON.parse(fs.readFileSync(new URL('../../void/i18n/de.json', import.meta.url), 'utf8')),
  Cancel: 'Abbrechen', Confirm: 'Bestätigen', Connect: 'Verbinden', Continue: 'Weiter', 'Delete…': 'Löschen…', Done: 'Fertig', Settings: 'Einstellungen', Stop: 'Stoppen', 'Try again': 'Erneut versuchen',
}

const all = (selector, within = 'document') => `[...(${within}?.querySelectorAll(${JSON.stringify(selector)}) ?? [])]`
export const SETUP = `document.querySelector('[data-void-setup="cloud-sync"]')?.closest('[role=dialog]')`
export const CHOICE = `document.querySelector('[data-void-cloud-restore]')`
export const NEW_PASSWORD = `document.querySelector('[data-void-cloud-password]')`
const STATUS = `document.querySelector('[data-void-cloud-status]')`
const QUESTION = `document.querySelector('[role=alertdialog]')`

export class Pc {
  /**
   * @param {object} how
   * @param {string} how.name     what it is called on the other PC
   * @param {'de'|'en'} how.lang  of its window
   * @param {string} how.root     its folder: home, AppData and data folder lie in there
   * @param {string} how.agent    the folder of its agent
   * @param {string} how.exe
   * @param {string} how.out      for pictures and logs
   * @param {number} how.port     for looking into the window
   * @param {number} how.services from where on to look for ports for its services
   * @param {object} how.env      added to its environment
   */
  constructor(how) {
    Object.assign(this, how)
    this.home = path.join(this.root, 'home')
    this.voidHome = path.join(this.root, 'void')
    this.userdata = path.join(this.voidHome, 'userdata')
    this.database = path.join(this.userdata, 'statev2.sqlite')
    this.log = path.join(this.out, `app-${this.key}.log`)
  }

  t(text, values = {}) {
    const said = this.lang === 'de' ? german[text] ?? (() => { throw new Error(`no German for ${text}`) })() : text
    return said.replace(/\{(\w+)\}/g, (_, name) => values[name])
  }

  /** What is on the PC before Void Code starts there for the first time. */
  async prepare(seed, { projects, threads, attachments = {} }) {
    onlyOnGitHub()
    const { env, ports } = await isolatedEnv(this.root, {}, { own: `void-code-test-${this.key}`, from: this.services })
    for (const name of Object.keys(env)) if (/^OneDrive/i.test(name)) delete env[name]
    this.isolated = { ...env, ...this.env }
    this.ports = ports
    fs.mkdirSync(this.agent, { recursive: true })
    fs.copyFileSync(seed, this.database)
    fillDatabase(this.database, { projects, threads, model: MODEL })
    fs.mkdirSync(path.join(this.userdata, 'attachments'), { recursive: true })
    for (const [name, bytes] of Object.entries(attachments)) fs.writeFileSync(path.join(this.userdata, 'attachments', name), bytes)
    fs.writeFileSync(path.join(this.userdata, 'cli-command-first-launch'), '')
    fs.writeFileSync(path.join(this.userdata, 'client-settings.json'), JSON.stringify({ settings: { language: this.lang, onboardingCompletedAt: '2026-11-01T00:00:00.000Z' } }))
    fs.writeFileSync(path.join(this.userdata, 'settings.json'), JSON.stringify({ providerInstances: { fx: { driver: 'fx', enabled: true, config: { enabled: true, binaryPath: writeCommand(path.join(this.agent, 'bin'), { memory: this.agent }) } } } }))
  }

  // ---- the app ----

  async open() {
    const log = fs.openSync(this.log, 'a')
    this.child = spawn(this.exe, [`--remote-debugging-port=${++this.port}`, ...PAINT_WHILE_HIDDEN], { env: this.isolated, cwd: this.home, stdio: ['ignore', log, log] })
    fs.closeSync(log)
    this.app = await connect(this.port, this.out)
    // With two windows only one has the keyboard. Both pages are to believe that it is theirs.
    await this.app.cdp('Emulation.setFocusEmulationEnabled', { enabled: true })
    await until(`the list of threads on ${this.name}`, () => this.js(`document.querySelectorAll('li[data-thread-item]').length > 0`), 90_000)
    const news = await until(`the services of ${this.name}`, async () => (await ask(`http://127.0.0.1:${this.ports.extensions}/v1/whats-new`)).body, 90_000)
    if (news.entries?.length) await until('closing "New in Void Code"', () => this.js(CLOSE_NEWS), 45_000).catch(() => {})
  }
  js(expression) {
    return this.app.js(expression)
  }
  shot(name) {
    return this.app.shot(name)
  }
  /** The power goes: no program of it is asked first. */
  async powerOff() {
    this.app?.close()
    this.app = null
    if (!this.child) return
    spawnSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore' })
    await until(`${this.name} to be off`, async () => this.child.exitCode !== null || this.child.signalCode !== null, 30_000, 100)
    // Its services go with it, and a new start needs their ports.
    await until(`the services of ${this.name} to be gone`, () => ask(`http://127.0.0.1:${this.ports.extensions}/v1/extensions`, {}, 2000).then(() => false, () => true), 30_000, 200)
    this.child = null
  }

  // ---- mouse and keyboard ----

  /** Presses the mouse on something that is shown, in use and not covered, once it stands still. */
  async click(what, element, ms = 20_000) {
    let before = ''
    const at = await until(`${what} on ${this.name}, to click it`, async () => {
      const place = await this.js(`(e => {
        if (!e || e.disabled || e.getAttribute('aria-disabled') === 'true') return null
        e.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
        const hit = r.width && r.height ? document.elementFromPoint(x, y) : null
        return hit && (e.contains(hit) || hit.closest('label')?.contains(e)) ? { x, y } : null
      })(${element})`)
      const same = place && JSON.stringify(place) === before
      before = JSON.stringify(place)
      return same ? place : null
    }, ms, 120)
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await this.app.cdp('Input.dispatchMouseEvent', { type, ...at, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 })
  }
  /** A button by its words, in the window's language. */
  button(text, within) {
    return `${all('button', within)}.find(b => b.getClientRects().length > 0 && b.textContent.trim() === ${JSON.stringify(this.t(text))})`
  }
  press(text, within, ms) {
    return this.click(`the button "${this.t(text)}"`, this.button(text, within), ms)
  }
  async hit(name, code, vk, { modifiers = 0, commands = [] } = {}) {
    await this.app.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code, windowsVirtualKeyCode: vk, modifiers, commands })
    await this.app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, modifiers })
  }
  /** Writes into the field with this label, in place of what is there. */
  async fill(label, text) {
    const field = `(l => l && document.getElementById(l.htmlFor))(${all('label')}.find(l => l.textContent.trim() === ${JSON.stringify(this.t(label))}))`
    await this.click(`the field "${this.t(label)}"`, field)
    await this.hit('a', 'KeyA', 65, { modifiers: 2, commands: ['selectAll'] })
    await this.app.cdp('Input.insertText', { text })
    await until(`the field "${this.t(label)}" to take the text`, () => this.js(`${field}?.value === ${JSON.stringify(text)}`), 10_000)
  }
  /** Says yes to a question of Void Code. */
  async agree() {
    await until(`a question on ${this.name}`, () => this.js(`Boolean(${QUESTION})`), 20_000)
    await this.press('Confirm', QUESTION)
    await until('the question to go', () => this.js(`!${QUESTION}`), 20_000)
  }
  see(what, expression, ms = PATIENT) {
    return until(`${what} on ${this.name}`, () => this.js(expression), ms)
  }

  // ---- the page of Cloud Sync ----

  /** Leaves the thread that is open and goes to the page. A thread behind it would count as open. */
  async toPage({ leave = true } = {}) {
    if (leave) {
      await this.js(`location.hash = '#/'`)
      await this.see('the start screen', `location.hash.startsWith('#/draft/')`)
    }
    await this.click(this.t('Settings'), `${all('a,button')}.find(e => (e.getAttribute('aria-label') ?? e.textContent).trim() === ${JSON.stringify(this.t('Settings'))} && e.getClientRects().length)`)
    await this.see('the settings', `Boolean(document.querySelector('[data-settings-tabs]'))`)
    const menu = await openTab(expression => this.js(expression), PAGE)
    if (menu?.active !== PAGE) throw new Error(`the page of Cloud Sync did not open: ${JSON.stringify(menu)}`)
    await this.see('the page of Cloud Sync', `Boolean(document.querySelector('[data-void-extension-page="cloud-sync"]'))`)
  }
  async turnOn() {
    await this.click('the switch of Cloud Sync', `document.querySelector(${JSON.stringify(`[role=switch][aria-label=${JSON.stringify(this.t('Turn on {name}', { name: 'Cloud Sync' }))}]`)})`)
    await this.see('Cloud Sync ready to be set up', `${STATUS}?.dataset.voidCloudStatus === 'not_connected'`)
  }
  /** What the page says about how it stands: { kind, text }. */
  status() {
    return this.js(`(e => e && { kind: e.dataset.voidCloudStatus, text: e.innerText.replace(/\\s+/g, ' ').trim() })(${STATUS})`)
  }
  report() {
    return this.js(`document.querySelector('[data-void-cloud-report]')?.innerText ?? ''`)
  }
  async pickCloud(title) {
    await this.see('the clouds to choose from', `${all('[role=radio]', SETUP)}.length >= 3`)
    await this.click(`the cloud "${title}"`, `${all('[role=radio]', SETUP)}.find(e => (e.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(title)}))`)
  }
  /** What the service says. It is only asked, never told anything. */
  async cloud(route = 'state') {
    const { body, status } = await ask(`http://127.0.0.1:${this.ports.cloudSync}/v1/cloud-sync/${route}?language=${this.lang}`, { headers: { Origin: 't3code://app' } })
    if (!body?.ok) throw new Error(`the service of ${this.name} says ${status} ${body?.error}`)
    return body
  }
  /** Waits for the end of a run that began after `before`, and for the page to say so. */
  async ended(before, ms = 240_000) {
    const state = await until(`the end of the sync on ${this.name}`, async () => {
      const now = await this.cloud()
      return !now.running && now.report?.endedAt > before && now
    }, ms, 200)
    await until(`the page of ${this.name} to say so`, async () => !['running', 'starting'].includes((await this.status())?.kind), 20_000, 200)
    return { ...(await this.cloud('report')).report, seconds: Math.round((state.report.endedAt - state.report.startedAt) / 100) / 10 }
  }
  /** Presses a button of the page that begins a run and waits for its end. */
  async run(button = 'Sync now') {
    const before = (await this.cloud()).report?.endedAt ?? 0
    await this.press(button)
    return this.ended(before)
  }
  /** Leaves whatever is open and syncs, as somebody would who sits down at the PC. */
  async sync() {
    await this.toPage()
    return this.run()
  }

  // ---- threads ----

  threads() {
    return threadsIn(this.database)
  }
  /** The id of the thread with this title. */
  idOf(title) {
    const found = Object.entries(this.threads()).filter(([, thread]) => thread.title === title)
    if (found.length !== 1) throw new Error(`${found.length} threads on ${this.name} are called ${title}`)
    return found[0][0]
  }
  async show(title) {
    await this.js(`location.hash = '#/'`)
    await this.see(`the thread "${title}" in the list`, shown(`${all('li[data-thread-item]')}.find(e => e.textContent.includes(${JSON.stringify(title)}))`))
    await this.js(openThread(title))
    await this.see(`the thread "${title}"`, `document.querySelectorAll('[data-message-id]').length > 0`)
  }
  /** What the window shows of the open thread, from top to bottom: [{ id, who, text }]. */
  shownMessages() {
    return this.js(`${all('[data-message-id]')}.map(e => ({ id: e.dataset.messageId, who: e.dataset.messageRole === 'user' ? 'user' : 'agent', text: e.innerText.trim() }))`)
  }
  /** Writes a message into the open thread. */
  async write(text) {
    await this.see('the field for a message', shown(COMPOSER))
    for (let i = 0; ; i++) {
      await this.click('the field for a message', COMPOSER)
      await this.app.cdp('Input.insertText', { text })
      await this.hit('Enter', 'Enter', 13)
      // The agent may still be checked for a moment, and then nothing goes out.
      const sent = await until('the message to go out', () => Object.values(this.threads()).some(({ said }) => said.some(one => one.text === text)), 15_000).catch(() => false)
      if (sent) return
      if (i === 2) throw new Error(`the message did not go out on ${this.name}: ${text}`)
      await this.click('the field for a message', COMPOSER)
      await this.hit('a', 'KeyA', 65, { modifiers: 2, commands: ['selectAll'] })
      await this.hit('Delete', 'Delete', 46)
    }
  }
  /** Writes into a thread and waits for the agent's answer. Returns what the agent was told. */
  async say(title, text) {
    await this.show(title)
    await this.write(text)
    await this.answered(text)
    return promptsOf(this.agent).findLast(prompt => prompt.text.includes(text))?.text ?? ''
  }
  async answered(text) {
    await until(`the answer to "${text}" on ${this.name}`, () => Object.values(this.threads()).some(({ said }) => said.some(one => one.who === 'agent' && one.text === `Done with: ${text}`)), 90_000)
    // The run ends a moment after its last word.
    await wait(2500)
  }
}
