// How the smoke test walks through the menu of Settings and what it calls wrong (tools/lib/settings-menu.mjs).
//   node --test void/tests/settings-menu.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AREAS, EXTENSION_WORD, OLD_LINKS, OWN_PAGES, READ_MENU, SCOPE_SENTENCE, SETTINGS_TEXT, areaButton, featureIcon, menuOf, menuProblems, openLink,
  openTab, tabButton, walkAreas,
} from '../../tools/lib/settings-menu.mjs'

const paths = AREAS.flatMap(area => area.tabs.map(tab => tab.path))
const inWindow = (code, document) => new Function('document', 'location', `return ${code}`)(document, {})

/** A menu that does what is clicked, as the app's does; `hidden` tabs are the ones no server offers. */
function fakeMenu({ hidden = ['/settings/tools', '/settings/secrets'], areas = AREAS, redirect = {} } = {}) {
  const shown = areas.map(area => ({ id: area.id, tabs: area.tabs.map(tab => tab.path).filter(path => !hidden.includes(path)) }))
  let active = '/settings/general'
  return async code => {
    if (code === READ_MENU) {
      const area = shown.find(({ tabs }) => tabs.includes(active))
      return { areas: shown.map(({ id }) => id), area: area?.id ?? null, tabs: area?.tabs ?? [], active, marks: {} }
    }
    const link = /^location\.hash = "#([^#"]+)/.exec(code)?.[1]
    if (link) { active = redirect[link] ?? link; return null }
    for (const { id, tabs } of shown) {
      if (code === `${areaButton(id)}?.click()`) active = tabs[0]
      for (const tab of tabs) if (code === `${tabButton(tab)}?.click()`) active = tab
    }
    return null
  }
}

test('the menu is read from the app: seven areas, every page once', () => {
  assert.deepEqual(AREAS.map(area => area.id), ['general', 'appearance', 'chat', 'agents', 'projects', 'connections', 'system'])
  assert.equal(new Set(paths).size, paths.length)
  assert.equal(AREAS.flatMap(area => area.tabs).filter(tab => !tab.needs).length, 29)
  assert.throws(() => menuOf('export const OTHER = []'), /VOID_AREAS/)
  for (const page of OWN_PAGES) assert.ok(paths.includes(page), page)
})

test('old links lead to tabs, from addresses that are none any more or that a setting left', () => {
  assert.ok(OLD_LINKS.length >= 6)
  for (const [link, page] of OLD_LINKS) {
    assert.ok(paths.includes(page), page)
    assert.notEqual(link.split('#')[0], page)
  }
})

test('the walk finds nothing wrong in a menu as it should be', async () => {
  const seen = await walkAreas(fakeMenu(), { ms: 300 })
  assert.deepEqual(menuProblems(seen), [])
  assert.equal(seen.flatMap(area => area.tabs).length, 29)
  assert.deepEqual(menuProblems(await walkAreas(fakeMenu({ hidden: [] }), { ms: 300 })), [])
})

test('a missing tab, a missing area and another order are noticed', async () => {
  const lost = await walkAreas(fakeMenu({ hidden: ['/settings/tools', '/settings/secrets', '/settings/skills'] }), { ms: 300 })
  assert.match(menuProblems(lost).join(), /^agents: .*expected: .*\/settings\/skills/)
  assert.match(menuProblems(await walkAreas(fakeMenu({ areas: AREAS.slice(1) }), { ms: 300 })).join(), /^areas: appearance, /)
  const turned = AREAS.map(area => ({ ...area, tabs: [...area.tabs].reverse() }))
  assert.equal(menuProblems(await walkAreas(fakeMenu({ areas: turned }), { ms: 300 })).length, 7)
  const opened = (await walkAreas(fakeMenu(), { ms: 300 })).map(area => (area.id === 'chat' ? { ...area, active: '/settings/threads' } : area))
  assert.deepEqual(menuProblems(opened), ['chat opens /settings/threads, not its first tab'])
  assert.match(menuProblems([]).join(), /^areas: none/)
})

test('a page is opened through its area and its tab; a dead link says where it ended', async () => {
  const js = fakeMenu({ redirect: { '/settings/extensions': '/settings/computer-use' } })
  assert.equal((await openTab(js, '/settings/skills', { ms: 300 })).active, '/settings/skills')
  assert.equal(await openLink(js, '/settings/extensions', '/settings/computer-use', { ms: 300 }), '/settings/computer-use')
  assert.equal(await openLink(js, '/settings/about', '/settings/void-about', { ms: 300 }), '/settings/about')
  await assert.rejects(openTab(js, '/settings/extensions'), /is no tab/)
})

test('the scope sentence is looked for in the settings window, not in the chat behind it', () => {
  const page = (settings, chat = '') => ({
    querySelector: selector => {
      if (selector === 'main') return { innerText: chat }
      assert.equal(selector, '[data-settings-tabs]')
      return settings === null ? null : { closest: () => ({ innerText: settings }) }
    },
  })
  assert.equal(inWindow(SCOPE_SENTENCE, page('Applying settings for All projects')), true)
  assert.equal(inWindow(SCOPE_SENTENCE, page('Einstellungen gelten für\nAlle Projekte')), true)
  assert.equal(inWindow(SCOPE_SENTENCE, page('Computer Use', 'Applying settings for')), false)
  // Closed settings are no proof of anything.
  assert.equal(inWindow(SCOPE_SENTENCE, page(null, 'the chat')), null)
  assert.equal(inWindow(SETTINGS_TEXT, page(null)), null)
})

test('what runs in the window answers in a window without settings', () => {
  const none = { querySelector: () => null, querySelectorAll: () => [] }
  assert.deepEqual(inWindow(READ_MENU, none), { areas: [], area: null, tabs: [], active: null, marks: {} })
  assert.equal(inWindow(featureIcon('telegram'), none), null)
})

test('the old word is noticed in both languages, in any form', () => {
  for (const text of ['Erweiterungen', 'Diese Erweiterung ließ sich nicht laden', 'Every extension has a switch', 'Extensions']) assert.ok(EXTENSION_WORD.test(text), text)
  for (const text of ['Erweitert', 'Advanced', 'extended']) assert.ok(!EXTENSION_WORD.test(text), text)
})
