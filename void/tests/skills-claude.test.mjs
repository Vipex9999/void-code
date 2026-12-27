// Skills & Plugins, Claude's side (void/extensions/skills/claude.mjs): skillOverrides and plugins, with a stand-in for
// the Claude CLI. Claude's settings hold much more than this, so most of it is about leaving that alone.
//   node --test void/tests/skills-claude.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { claudeJson as realClaudeJson } from '../extensions/runtime.mjs'
import { fakeClaude, open, shakyDisk, signIn, skill, newPlaces, write } from './lib/skills-world.mjs'

const settingsOf = places => path.join(places.claude, 'settings.json')
const textOf = places => fs.readFileSync(settingsOf(places), 'utf8')
const ok = results => results.map(({ id, ok, error }) => `${id} ${ok ? 'ok' : error}`)

const PLUGINS = ['book-search', 'law', 'numbers', 'drawing', 'daily', 'building', 'plugin-maker', 'my-desktop']
const SKILLS = ['widget-a', 'widget-b', 'memories', 'good-morning', 'office', 'study']

/** claude.ai skills and plugins as Claude syncs them, plugins under an identifier for a folder name. */
function cloud(places = newPlaces(), plugins = PLUGINS, skills = SKILLS) {
  const folder = signIn(places)
  for (const name of skills) skill(path.join(folder, name))
  write(path.join(folder, 'manifest.json'), { skills: skills.map(name => ({ name, isOwn: false })) })
  const synced = signIn(places, path.join(places.claude, 'plugins', 'synced'))
  plugins.forEach((name, i) => {
    const code = `4444444${i}-4444-4444-8444-444444444444`
    write(path.join(synced, `${code}~g2`, '.claude-plugin', 'plugin.json'), { name })
    skill(path.join(synced, `${code}~g2`, 'skills', 'brief'))
  })
  write(path.join(synced, 'manifest.json'), { plugins: plugins.map((name, i) => ({ pluginId: `p${i}`, name: `4444444${i}-4444-4444-8444-444444444444`, generation: 2 })) })
  return places
}

test('eight plugins and six skills from claude.ai, switched off by hand: shown as off, and all of them come back', async () => {
  const places = cloud()
  const off = {
    cleanupPeriodDays: 9, env: { A: '1' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] },
    enabledPlugins: { 'token-optimizer@elsewhere': false, 'token-optimizer@void-code': true, ...Object.fromEntries(PLUGINS.map(name => [`${name}@synced`, false])) },
    skillOverrides: Object.fromEntries(SKILLS.map(name => [`anthropic-skills:${name}`, 'off'])),
  }
  write(settingsOf(places), off)
  const asked = []
  const app = open(places, { claudeJson: fakeClaude(places, asked), usage: { at: 1, skill: () => ({ uses: 0, lastUsedAt: null }), plugin: () => 0 } })
  const view = await app.view()
  assert.deepEqual(view.plugins.map(p => [p.id, p.on]), PLUGINS.map(name => [`${name}@synced`, false]))
  assert.deepEqual(view.skills.map(s => [s.id, s.on, s.loaded]), [...SKILLS].sort().map(name => [`claude-cloud:${name}`, false, false]))
  assert.deepEqual([view.totals.tokens, view.totals.pluginTokens, view.totals.on, view.totals.pluginsOn], [0, 0, 0, 0])
  assert.deepEqual(view.problems, [])
  // Nothing is proposed again that is off already.
  assert.deepEqual(new Set((await app.changes.setupView()).groups.flatMap(group => group.items).map(item => `${item.suggestion} ${item.reason}`)), new Set(['keep already-off']))
  // Off again changes nothing, neither the file nor the CLI's day.
  const before = textOf(places)
  const all = [...PLUGINS.map(name => `${name}@synced`), ...SKILLS.map(name => `claude-cloud:${name}`)]
  assert.ok((await app.changes.switch(all, false)).every(result => result.ok))
  assert.equal(textOf(places), before)
  assert.deepEqual(asked, [])

  assert.ok((await app.changes.switch(all, true)).every(result => result.ok))
  const now = await app.view()
  assert.ok(now.plugins.every(p => p.on) && now.skills.every(s => s.on && s.loaded))
  assert.deepEqual(asked, PLUGINS.map(name => `plugin enable ${name}@synced`))
  const settings = JSON.parse(textOf(places))
  assert.equal('skillOverrides' in settings, false)
  assert.deepEqual({ ...settings, enabledPlugins: 0 }, { cleanupPeriodDays: 9, env: off.env, hooks: off.hooks, enabledPlugins: 0 })
  assert.deepEqual([settings.enabledPlugins['token-optimizer@elsewhere'], settings.enabledPlugins['token-optimizer@void-code']], [false, true])
  // And off once more gives the same entries as before.
  assert.ok((await app.changes.switch(all, false)).every(result => result.ok))
  assert.deepEqual(JSON.parse(textOf(places)), off)
})

test('settings.json keeps its order, its indentation, its line ends; a copy of every version before is kept', async () => {
  const places = cloud(newPlaces(), [], ['office'])
  const text = '\uFEFF{\r\n\t"z": 1,\r\n\t"skillOverrides": {\r\n\t\t"mine": "name-only"\r\n\t},\r\n\t"a": [\r\n\t\t1\r\n\t]\r\n}'
  write(settingsOf(places), text)
  const app = open(places)
  await app.changes.switch(['claude-cloud:office'], false)
  assert.equal(textOf(places), text.replace('"name-only"', '"name-only",\r\n\t\t"anthropic-skills:office": "off"'))
  await app.changes.switch(['claude-cloud:office'], true)
  assert.equal(textOf(places), text)
  const kept = fs.readdirSync(path.join(places.data, 'backup', 'files'))
  assert.equal(kept.length, 2)
  assert.equal(fs.readFileSync(path.join(places.data, 'backup', 'files', kept.sort()[0]), 'utf8'), text)
})

test('settings.json that is no plain JSON is never written over', async () => {
  const places = cloud(newPlaces(), ['law'], ['office'])
  for (const text of ['{ "a": 1, // mine\n }', '{ broken', '[]', '{ "skillOverrides": ["x"] }']) {
    write(settingsOf(places), text)
    assert.deepEqual(ok(await open(places).changes.switch(['claude-cloud:office'], false)), ['claude-cloud:office settings-unreadable'], text)
    assert.equal(textOf(places), text)
  }
})

test('one entry Claude does not know makes it ignore them all: that is said instead of switching without effect', async () => {
  const places = cloud(newPlaces(), [], ['office'])
  write(settingsOf(places), { skillOverrides: { mine: 'never' } })
  assert.deepEqual(ok(await open(places).changes.switch(['claude-cloud:office'], false)), ['claude-cloud:office overrides-ignored'])
  assert.deepEqual(JSON.parse(textOf(places)), { skillOverrides: { mine: 'never' } })
})

test('there is no settings.json yet; and one that a link leads to stays a link', async t => {
  const places = cloud(newPlaces(), [], ['office'])
  const app = open(places)
  await app.changes.switch(['claude-cloud:office'], false)
  assert.deepEqual(JSON.parse(textOf(places)), { skillOverrides: { 'anthropic-skills:office': 'off' } })
  const elsewhere = path.join(path.dirname(places.claude), 'dotfiles', 'settings.json')
  fs.mkdirSync(path.dirname(elsewhere))
  fs.renameSync(settingsOf(places), elsewhere)
  try {
    fs.symlinkSync(elsewhere, settingsOf(places), 'file')
  } catch {
    return t.diagnostic('this account may not create links to files')
  }
  await app.changes.switch(['claude-cloud:office'], true)
  assert.ok(fs.lstatSync(settingsOf(places)).isSymbolicLink())
  assert.deepEqual(JSON.parse(fs.readFileSync(elsewhere, 'utf8')), {})
})

test('Claude writes its settings between reading and writing: both changes are in the file', async () => {
  const places = cloud(newPlaces(), [], ['office'])
  write(settingsOf(places), { model: 'a' })
  let times = 0
  // Right when Void Code has its version ready.
  const disk = new Proxy(shakyDisk().fs, {
    get: (target, name) => {
      if (name !== 'open') return target[name]
      return async (...args) => {
        const handle = await target.open(...args)
        return { ...handle, writeFile: async content => {
          if (String(content).includes('anthropic-skills:office') && !String(content).includes('pending') && times++ < 2) write(settingsOf(places), { model: `b${times}` })
          return handle.writeFile(content)
        } }
      }
    },
  })
  assert.deepEqual(ok(await open(places, { fs: disk }).changes.switch(['claude-cloud:office'], false)), ['claude-cloud:office ok'])
  assert.deepEqual(JSON.parse(textOf(places)), { model: 'b2', skillOverrides: { 'anthropic-skills:office': 'off' } })
})

test('a plugin: the CLI says "ok" without doing it, fails, is not there; Void Code\'s own are not switched here', async () => {
  const places = cloud(newPlaces(), ['law'], [])
  write(settingsOf(places), {})
  const one = async more => ok(await open(places, more).changes.switch(['law@synced'], false))[0]
  assert.equal(await one({ claudeJson: async () => ({ outcome: 'ok' }) }), 'law@synced no-effect')
  assert.equal(await one({ claudeJson: async () => { throw new Error('exit 1') } }), 'law@synced claude-failed')
  assert.equal(await one({ findClaude: () => null }), 'law@synced claude-missing')
  // It complains because someone else was faster: what counts is that it is off.
  assert.equal(await one({ claudeJson: async (...args) => { await fakeClaude(places)(...args); throw new Error('already disabled') } }), 'law@synced ok')
  const own = path.join(places.claude, 'plugins', 'cache', 'x')
  write(path.join(own, '.claude-plugin', 'plugin.json'), { name: 'token-optimizer' })
  write(path.join(places.claude, 'plugins', 'installed_plugins.json'), { plugins: { 'token-optimizer@void-code': [{ scope: 'user', installPath: own }] } })
  write(settingsOf(places), { enabledPlugins: { 'token-optimizer@void-code': true } })
  assert.deepEqual(ok(await open(places).changes.switch(['token-optimizer@void-code'], false)), ['token-optimizer@void-code managed'])
})

test('the real call: a program that answers over several lines and writes the setting', async () => {
  const places = cloud(newPlaces(), ['law'], [])
  write(settingsOf(places), { model: 'a' })
  const script = write(path.join(places.data, 'cli.mjs'), `
    import fs from 'node:fs'
    const [file, ...args] = process.argv.slice(2)
    const settings = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (args.join(' ') !== 'plugin disable law@synced --json') process.exit(3)
    settings.enabledPlugins = { 'law@synced': false }
    fs.writeFileSync(file, JSON.stringify(settings))
    console.log('Working…\\n' + JSON.stringify({ outcome: 'ok' }))`)
  const claudeJson = (program, args) => realClaudeJson(program, [script, settingsOf(places), ...args])
  const app = open(places, { findClaude: () => process.execPath, claudeJson })
  assert.deepEqual(ok(await app.changes.switch(['law@synced'], false)), ['law@synced ok'])
  assert.equal((await app.view()).plugins[0].on, false)
  assert.deepEqual((await app.store.ledger()).map(line => [line.kind, line.skill]), [['switched-off', 'law@synced']])
})

test('cut off after Claude\'s settings were written: what the user has set there since stays', async () => {
  let kept = 0
  for (let at = 1; at < 40; at++) {
    const places = cloud(newPlaces(), [], ['office'])
    write(settingsOf(places), { model: 'a' })
    await open(places, { fs: shakyDisk({ at }).fs }).changes.switch(['claude-cloud:office'], false).catch(() => null)
    if (!textOf(places).includes('office') || !fs.readFileSync(path.join(places.data, 'state.json'), 'utf8').includes('pending')) continue
    write(settingsOf(places), { model: 'a', skillOverrides: { 'anthropic-skills:office': 'name-only' } })
    await open(places).changes.start()
    assert.deepEqual(JSON.parse(textOf(places)), { model: 'a', skillOverrides: { 'anthropic-skills:office': 'name-only' } }, `write ${at}`)
    kept++
  }
  assert.ok(kept > 0)
})
