// Every feature with a switch has a settings page. There is no overview any more that would list a new one by itself, so
// a feature without a place has to stop the build instead of staying out of sight.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { VOID_PAGES, VOID_SEARCH, voidSettingsTexts } from '../settings-pages.mjs'

const VOID = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const WEB = path.join(VOID, 'web/apps/web/src')
const read = file => fs.readFileSync(file, 'utf8')
const features = fs.readdirSync(path.join(VOID, 'features'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => ({ id: entry.name, ...JSON.parse(read(path.join(VOID, 'features', entry.name, 'feature.json'))) }))

test('every feature with a switch has exactly one page, found by its name', () => {
  const switched = features.filter(feature => feature.extension && !feature.unreleased)
  assert.ok(switched.length >= 3)
  for (const { id, name } of switched) {
    const pages = VOID_PAGES.filter(page => page.feature === id)
    assert.equal(pages.length, 1, `${id} needs one line in void/settings-pages.mjs with feature: '${id}', a route, and a tab in voidSettingsPlaces.ts`)
    assert.equal(pages[0].label, name)
    const hit = VOID_SEARCH.find(item => item.page === pages[0].path)
    assert.equal(hit?.title, name)
    assert.ok(hit.terms.some(term => term.includes('extensions') && term.includes('features')), `${id} is not found by the word "extensions"`)
  }
  for (const { path: page, feature } of VOID_PAGES) {
    if (feature) assert.ok(switched.some(({ id }) => id === feature), `the page ${page} belongs to no feature`)
  }
})

test('every page of ours has its route, and every search entry a page', () => {
  for (const { path: page } of VOID_PAGES) {
    const route = read(path.join(WEB, `routes/_chat.settings.${page}.tsx`))
    assert.ok(route.includes(`createFileRoute("/_chat/settings/${page}")`), page)
  }
  for (const { id, page } of VOID_SEARCH) assert.ok(VOID_PAGES.some(({ path: p }) => p === page), id)
  assert.equal(new Set(VOID_PAGES.map(({ path: p }) => p)).size, VOID_PAGES.length)
})

test('the page of the former overview only leads on', () => {
  assert.equal(VOID_PAGES.some(({ path: page }) => page === 'extensions'), false)
  assert.match(read(path.join(WEB, 'routes/_chat.settings.extensions.tsx')), /createFileRoute\("\/_chat\/settings\/extensions"\)\(\{\}\)/)
})

test('every label and search term has its German', () => {
  const german = JSON.parse(read(path.join(VOID, 'i18n/de.json')))
  const names = new Set(features.map(feature => feature.name))
  for (const text of voidSettingsTexts()) assert.ok(names.has(text) || german[text], `no German for "${text}"`)
})
