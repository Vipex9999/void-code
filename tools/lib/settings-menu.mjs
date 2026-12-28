// The menu of Settings as the smoke test walks through it: seven areas on the left, their tabs above the page. What
// belongs where is read from the app's own list (VOID_AREAS), so moving a page needs no change here. The rules are
// tested without starting the app (void/tests/settings-menu.test.mjs).
import fs from 'node:fs'

const PLACES = new URL('../../void/web/apps/web/src/components/settings/void/voidSettingsPlaces.ts', import.meta.url)

/** VOID_AREAS as plain data: [{ id, icon, tabs: [{ path, needs?, switch? }] }]. */
export function menuOf(source) {
  const list = /export const VOID_AREAS: readonly VoidArea\[\] = (\[[\s\S]*?\n\]);/.exec(source)?.[1]
  if (!list) throw new Error('voidSettingsPlaces.ts has no VOID_AREAS')
  return new Function(`return ${list}`)()
}
export const AREAS = menuOf(fs.readFileSync(PLACES, 'utf8'))

/** Old links and where they lead: pages that are gone, renamed or divided, and single settings that moved. */
export const OLD_LINKS = [
  ['/settings/extensions', '/settings/computer-use'],
  ['/settings/extensions#telegram', '/settings/telegram'],
  ['/settings/extensions#token-optimizer', '/settings/token-optimizer'],
  ['/settings/about', '/settings/void-about'],
  ['/settings/appearance#chat-width', '/settings/chat'],
  ['/settings/general#usage-limits-show-used', '/settings/token-optimizer'],
]

/** Void Code's own pages. */
export const OWN_PAGES = ['/settings/skills', '/settings/computer-use', '/settings/telegram', '/settings/cloud-sync', '/settings/token-optimizer', '/settings/void-about']
/** The word our features no longer go by, in the window's two languages. */
export const EXTENSION_WORD = /[^\n]{0,40}(?:Erweiterung|\bExtensions?\b)[^\n]{0,40}/i

// ---- What runs in the window: plain expressions.

// Settings is a dialog over the chat, whose <main> comes first in the page. Its tabs are only in there.
const WINDOW = `document.querySelector('[data-settings-tabs]')?.closest('[role=dialog]')`
/** Everything one can read in the settings window, or null while it is closed. */
export const SETTINGS_TEXT = `(${WINDOW}?.innerText ?? null)`
/** Whether the page says for which projects and computers its settings count; null while Settings is closed. */
export const SCOPE_SENTENCE = `(t => t === null ? null : /Applying settings for|Einstellungen gelten für/.test(t))(${SETTINGS_TEXT})`

export const areaButton = area => `document.querySelector('[data-settings-section="${area}"]')`
export const tabButton = path => `document.querySelector('[data-settings-tab="${path}"]')`
/** The areas on the left, and the area, tabs, active tab and marks above the page. */
export const READ_MENU = `(() => {
  const tabs = [...document.querySelectorAll('[data-settings-tab]')]
  return {
    areas: [...document.querySelectorAll('[data-settings-section]')].map(e => e.dataset.settingsSection),
    area: document.querySelector('[data-settings-tabs]')?.dataset.settingsTabs ?? null,
    tabs: tabs.map(e => e.dataset.settingsTab),
    active: tabs.find(e => e.getAttribute('aria-current') === 'page')?.dataset.settingsTab ?? null,
    marks: Object.fromEntries(tabs.filter(e => e.dataset.voidSwitch).map(e => [e.dataset.settingsTab, e.dataset.voidSwitch])),
  }
})()`
/** The symbol beside a feature's heading: "on" (gold), "off" (grey) or null. */
export const featureIcon = id => `(document.querySelector('[data-void-extension-page="${id}"]')?.closest('section')?.querySelector('[data-void-icon]')?.dataset.voidIcon ?? null)`

// ---- The walk.

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function settled(js, done, ms) {
  let menu = null
  for (const end = Date.now() + ms; ; await sleep(150)) {
    menu = await js(READ_MENU)
    if ((menu && done(menu)) || Date.now() > end) return menu
  }
}

/** Opens the page as a user does: its area on the left, then its tab. The menu afterwards; `active` says where one is. */
export async function openTab(js, path, { ms = 15_000 } = {}) {
  const area = AREAS.find(({ tabs }) => tabs.some(tab => tab.path === path))
  if (!area) throw new Error(`${path} is no tab`)
  await js(`${areaButton(area.id)}?.click()`)
  await settled(js, menu => menu.area === area.id && menu.tabs.includes(path), ms)
  await js(`${tabButton(path)}?.click()`)
  return settled(js, menu => menu.active === path, ms)
}

/** Opens an address, such as an old link, and says which tab it ended on. */
export async function openLink(js, link, expected, { ms = 15_000 } = {}) {
  await js(`location.hash = ${JSON.stringify(`#${link}`)}`)
  return (await settled(js, menu => menu.active === expected, ms))?.active ?? null
}

/** Clicks through the areas: [{ id, tabs, active }], each with what stood above the page after the click. */
export async function walkAreas(js, { ms = 15_000 } = {}) {
  const seen = []
  for (const id of (await settled(js, menu => menu.areas.length > 0, ms))?.areas ?? []) {
    await js(`${areaButton(id)}?.click()`)
    const menu = await settled(js, m => m.area === id && m.active !== null && m.active === m.tabs[0], ms)
    seen.push({ id, tabs: menu?.area === id ? menu.tabs : [], active: menu?.active ?? null })
  }
  return seen
}

/** What is wrong with the menu one walked through. A tab that needs something of the server may be missing. */
export function menuProblems(seen, areas = AREAS) {
  const problems = []
  const ids = seen.map(({ id }) => id).join(', ')
  const expected = areas.map(({ id }) => id).join(', ')
  if (ids !== expected) problems.push(`areas: ${ids || 'none'}, expected: ${expected}`)
  for (const { id, tabs } of areas) {
    const found = seen.find(area => area.id === id)
    if (!found) continue
    const wanted = tabs.filter(tab => !tab.needs || found.tabs.includes(tab.path)).map(tab => tab.path)
    if (found.tabs.join() !== wanted.join()) problems.push(`${id}: ${found.tabs.join(', ') || 'no tabs'}, expected: ${wanted.join(', ')}`)
    else if (found.active !== wanted[0]) problems.push(`${id} opens ${found.active}, not its first tab`)
  }
  return problems
}
