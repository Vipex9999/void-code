// Skills & Plugins, reading what is there (void/extensions/skills/library.mjs): every source, broken files, links,
// two accounts and two versions of a plugin, and the form the settings page builds on (its fixtures/skills.json).
//   node --test void/tests/skills-library.test.mjs
import { home, root } from './lib/isolate.mjs'
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { contentHash, defaultPlaces, parseSkill, readItem, readLibrary, safeName, totalsOf } from '../extensions/skills/library.mjs'
import { createUsage } from '../extensions/skills/usage.mjs'

const fixtures = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'web/apps/web/src/components/settings/void/skills/fixtures/skills.json'), 'utf8'))
const ORG = '11111111-1111-4111-8111-111111111111'
const USER = '22222222-2222-4222-8222-222222222222'
const ACCOUNT = `${ORG}_${USER}`

let places
let run = 0
beforeEach(() => {
  const base = path.join(root, `run-${++run}`)
  places = {
    library: path.join(base, '.agents', 'skills'), claude: path.join(base, '.claude'), claudeAccount: path.join(base, '.claude.json'), codex: path.join(base, '.codex', 'skills'),
    antigravity: path.join(base, '.gemini', 'config', 'skills'), 'gemini-cli': path.join(base, '.gemini', 'skills'), opencode: path.join(base, '.config', 'opencode', 'skills'), data: path.join(base, '.void', 'void', 'skills'),
  }
})

const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const skill = (folder, description = 'Does something.', name = path.basename(folder)) => {
  write(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`)
  return folder
}
const link = (target, at) => {
  fs.mkdirSync(path.dirname(at), { recursive: true })
  fs.symlinkSync(target, at, 'junction')
}
const read = (options = {}) => readLibrary({ places, env: {}, ...options })
const signIn = (folder = path.join(places.claude, 'skills', 'synced'), account = ACCOUNT) => {
  write(places.claudeAccount, { oauthAccount: { organizationUuid: ORG.toUpperCase(), accountUuid: USER } })
  write(path.join(folder, `.bucket-${account}`), '')
  return path.join(folder, account)
}
const settings = value => write(path.join(places.claude, 'settings.json'), value)
const ids = view => view.skills.map(s => s.id)
const get = (view, id) => view.skills.find(s => s.id === id) ?? view.plugins.find(p => p.id === id)

/** The whole tree with contents, links and times: reading must leave it exactly as it was. */
function snapshot(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const file = path.join(entry.parentPath, entry.name)
    const stat = fs.lstatSync(file)
    out.push([file, stat.mtimeMs, entry.isSymbolicLink() ? fs.readlinkSync(file) : entry.isFile() ? fs.readFileSync(file, 'utf8') : ''].join('|'))
  }
  return out.sort()
}

/** One of everything. */
function world() {
  const cloud = signIn()
  skill(path.join(places.library, 'bread-baking'))
  link(path.join(places.library, 'bread-baking'), path.join(places.claude, 'skills', 'bread-baking'))
  skill(path.join(places.library, 'star-map'))
  skill(path.join(places.claude, 'skills', 'bird-calls'))
  skill(path.join(cloud, 'docx'))
  skill(path.join(cloud, 'club-newsletter'))
  write(path.join(cloud, 'manifest.json'), { skills: [{ name: 'docx', isOwn: false }, { name: 'club-newsletter', isOwn: true }] })
  skill(path.join(places.codex, 'changelog-writer'))
  skill(path.join(places.codex, '.system', 'internal'))
  skill(path.join(places.antigravity, 'bird-calls'))
  skill(path.join(places['gemini-cli'], 'sheet-music'))
  skill(path.join(places.opencode, 'release-check'))
  skill(path.join(places.data, 'disabled', 'garden-planner'))
  skill(path.join(places.data, 'disabled', 'route-notes-2'))
  write(path.join(places.data, 'state.json'), {
    version: 1,
    setup: { state: 'done', backupAt: 5 },
    skills: { 'library:garden-planner': { off: true, folder: 'garden-planner', shared: true }, 'claude-own:route-notes': { off: true, folder: 'route-notes-2' } },
  })
  const plugin = path.join(signIn(path.join(places.claude, 'plugins', 'synced')), 'bookshop')
  write(path.join(plugin, '..', 'manifest.json'), { plugins: [{ pluginId: 'p1', name: 'bookshop' }] })
  write(path.join(plugin, '.claude-plugin', 'plugin.json'), { name: 'bookshop', description: 'Orders.' })
  skill(path.join(plugin, 'skills', 'invoice'))
  settings({ skillOverrides: { 'anthropic-skills:docx': 'off' } })
}

test('the answer has exactly the form of the examples the page builds on, and reading changes nothing', async () => {
  world()
  fs.rmSync(path.join(places.claude, 'skills', 'gone'), { force: true })
  link(path.join(places.claude, 'nowhere'), path.join(places.claude, 'skills', 'gone'))
  const base = path.dirname(places.claude)
  const before = snapshot(base)
  const { view } = await read({ usage: { at: 9, skill: () => ({ uses: 2, lastUsedAt: 7 }), plugin: () => 1 } })
  assert.deepEqual(snapshot(base), before)

  const example = fixtures['GET /v1/skills']
  const shape = value => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'object' ? Object.keys(value).sort().map(key => `${key}:${shape(value[key])}`).join() : typeof value)
  const fields = value => Object.keys(value).join()
  assert.equal(fields(view), fields(example))
  assert.equal(shape(view.totals), shape(example.totals))
  assert.equal(fields(view.setup), fields(example.setup))
  assert.equal(shape(view.problems[0]), shape(example.problems[0]))
  // Every field has a type the examples show for it, so the page never meets one it does not know.
  for (const list of ['skills', 'plugins']) {
    const known = field => new Set(Object.values(fixtures).flatMap(answer => answer[list] ?? []).map(item => shape(item[field])))
    assert.ok(view[list].length > 0)
    for (const item of [...view[list], ...example[list]]) {
      assert.equal(fields(item), fields(example[list][0]))
      for (const field of Object.keys(item)) assert.ok(known(field).has(shape(item[field])), `${list}.${field}: ${shape(item[field])}`)
    }
  }
  // Nothing in it tells the window where something lies.
  assert.ok(!JSON.stringify(view).includes(path.basename(base)))
})

test('the examples agree with themselves: totals, duplicates, ids, sources', () => {
  for (const [name, answer] of Object.entries(fixtures).filter(([key]) => /^GET \/v1\/skills( |$)/.test(key))) {
    assert.deepEqual(answer.totals, totalsOf(answer.skills, answer.plugins), name)
    for (const item of answer.skills) {
      assert.equal(item.id, `${item.source}:${item.name}`)
      if (!item.shared) assert.equal(item.uses, null, item.id)
      if (!item.on || !item.shared) assert.equal(item.loaded, false, item.id)
      if (item.duplicateOf) assert.ok(get(answer, item.duplicateOf), item.id)
    }
  }
  const all = fixtures['GET /v1/skills']
  assert.deepEqual(new Set(all.skills.map(s => s.source)), new Set(['library', 'claude-own', 'claude-cloud', 'codex', 'antigravity', 'gemini-cli', 'opencode']))
  for (const group of fixtures['GET /v1/skills/setup'].groups) for (const item of group.items) assert.ok(get(all, item.id), item.id)
  const item = Object.entries(fixtures).find(([key]) => key.startsWith('GET /v1/skills/item'))[1]
  assert.equal(item.hash, contentHash(item.markdown))
})

test('every source is read, with what belongs to the program itself left out', async () => {
  world()
  const { view, found } = await read()
  assert.deepEqual(ids(view), [
    'library:bread-baking', 'library:garden-planner', 'library:star-map', 'claude-own:bird-calls', 'claude-own:route-notes', 'claude-cloud:club-newsletter', 'claude-cloud:docx',
    'codex:changelog-writer', 'antigravity:bird-calls', 'gemini-cli:sheet-music', 'opencode:release-check',
  ])
  const flags = id => [get(view, id).on, get(view, id).shared, get(view, id).editable].join()
  assert.equal(flags('library:bread-baking'), 'true,true,true')
  assert.equal(flags('library:star-map'), 'true,false,true')
  assert.equal(flags('library:garden-planner'), 'false,true,true')
  assert.equal(flags('claude-own:route-notes'), 'false,true,true')
  assert.equal(flags('claude-cloud:docx'), 'false,true,false')
  assert.equal(flags('codex:changelog-writer'), 'true,false,true')
  assert.equal(get(view, 'antigravity:bird-calls').duplicateOf, 'claude-own:bird-calls')
  assert.equal(found.get('claude-cloud:club-newsletter').isOwn, true)
  assert.equal(found.get('claude-cloud:docx').isOwn, false)
  assert.deepEqual(found.get('library:bread-baking').claudeLinks, [path.join(places.claude, 'skills', 'bread-baking')])
  assert.deepEqual(view.setup, { state: 'done', backupAt: 5 })
  assert.deepEqual(view.problems, [])
  // What a Claude thread loads: on and shared.
  const loaded = ['library:bread-baking', 'claude-own:bird-calls', 'claude-cloud:club-newsletter']
  assert.equal(view.totals.tokens, loaded.reduce((sum, id) => sum + get(view, id).tokens, 0))
  assert.equal(get(view, 'claude-cloud:docx').tokens, Math.round(('anthropic-skills:docx'.length + 'Does something.'.length) / 4))
})

test('nothing there at all, or a file where a folder belongs', async () => {
  const { view } = await read()
  assert.deepEqual([view.skills, view.plugins, view.problems, view.setup.state], [[], [], [], 'open'])
  write(places.library, 'x')
  write(path.join(places.claude, 'settings.json'), '{ broken')
  write(path.join(places.data, 'state.json'), 'broken')
  assert.deepEqual((await read()).view.problems, [{ source: 'library', name: 'state.json', code: 'state-unreadable' }])
})

test('the places come from the environment like the agents\' own', () => {
  const found = defaultPlaces()
  for (const place of Object.values(found)) assert.ok(place.startsWith(home), place)
  assert.equal(found.claudeAccount, path.join(home, '.claude', '.claude.json'))
  assert.equal(defaultPlaces({}).claudeAccount, path.join(home, '.claude.json'))
})

test('a SKILL.md is read forgivingly', () => {
  const description = text => parseSkill(text).description
  assert.equal(description('---\r\nname: a\r\ndescription: Two\r\n  lines.\r\n---\r\nBody'), 'Two lines.')
  assert.equal(description('---\ndescription: >-\n  Folded\n  text.\n\n  More.\nname: b\n---\n'), 'Folded text. More.')
  assert.equal(description('---\ndescription: |\n  # kept\n  as is\n---\n'), '# kept as is')
  assert.equal(description('---\ndescription: [OLD] Use this: never\n---\n'), '[OLD] Use this: never')
  assert.equal(description('---\ndescription: "Says \\"hi\\": now" # note\n---\n'), 'Says "hi": now')
  assert.equal(description("---\ndescription: 'It''s\n  here'\n---\n"), "It's here")
  assert.equal(description('---\ndescription: Plain # a comment\n---\n'), 'Plain')
  assert.equal(description('---\ndescription: "never closed\n---\n'), 'never closed')
  assert.equal(description('\uFEFF---\ndescription: With a mark\n---\n'), 'With a mark')
  assert.equal(description('---\nname: c\ndescription: No end\n\n# Title\n'), 'No end')
  assert.equal(description('---\nmetadata:\n  description: Not this one\nname: d\n---\n\n# Title\n\nThe first\nparagraph.\n\nNext.'), 'The first paragraph.')
  assert.equal(description('---\n---\n'), '')
  assert.equal(description(''), '')
  assert.equal(parseSkill('---\nname: "x"\ndisable-model-invocation: yes\n---\n').userOnly, true)
  assert.equal(parseSkill('---\nname: x\n__proto__: y\n---\n').name, 'x')
})

test('a broken SKILL.md still shows the skill; a folder without one is none', async () => {
  write(path.join(places.claude, 'skills', 'odd', 'SKILL.md'), '---\nname: [\ndescription\n---\nWhat it does.')
  write(path.join(places.claude, 'skills', 'switched-off-by-hand', 'SKILL.md.off'), 'x')
  write(path.join(places.claude, 'skills', 'loose.md'), 'x')
  skill(path.join(places.claude, 'skills', '.trash', 'old'))
  const { view } = await read()
  assert.deepEqual(view.skills.map(s => [s.id, s.description]), [['claude-own:odd', 'What it does.']])
  assert.deepEqual(view.problems, [])
})

test('links: into the library, to another program, to nowhere', async () => {
  const elsewhere = skill(path.join(path.dirname(places.claude), 'other-program', 'robot-arm'))
  link(elsewhere, path.join(places.library, 'robot-arm'))
  link(elsewhere, path.join(places.claude, 'skills', 'robot-arm'))
  link(path.join(places.library, 'robot-arm'), path.join(places.codex, 'robot-arm'))
  const gone = skill(path.join(root, `gone-${run}`))
  link(gone, path.join(places.claude, 'skills', 'gone'))
  fs.rmSync(gone, { recursive: true })
  // The other way round: the library links to a folder of Claude's. That folder is no link anyone may take away.
  skill(path.join(places.claude, 'skills', 'bird-calls'))
  link(path.join(places.claude, 'skills', 'bird-calls'), path.join(places.library, 'bird-calls'))
  const { view, found } = await read()
  assert.deepEqual(ids(view), ['library:bird-calls', 'library:robot-arm'])
  const arm = get(view, 'library:robot-arm')
  assert.deepEqual([arm.link, arm.shared, arm.editable], [true, true, false])
  assert.equal(found.get('library:robot-arm').linkTarget, fs.realpathSync(elsewhere))
  assert.deepEqual(found.get('library:robot-arm').claudeLinks, [path.join(places.claude, 'skills', 'robot-arm')])
  assert.equal(get(view, 'library:bird-calls').shared, true)
  assert.deepEqual(found.get('library:bird-calls').claudeLinks, [])
  assert.deepEqual(view.problems, [{ source: 'claude-own', name: 'gone', code: 'broken-link' }])
})

test('a link to a skill beside it does not take its place', async () => {
  for (const folder of [places.library, path.join(places.claude, 'skills')]) {
    skill(path.join(folder, `z-${path.basename(path.dirname(folder))}`))
    link(path.join(folder, `z-${path.basename(path.dirname(folder))}`), path.join(folder, 'a-link'))
  }
  const { view } = await read()
  assert.deepEqual(view.skills.map(s => [s.id, s.link, s.editable]), [['library:z-.agents', false, true], ['claude-own:z-.claude', false, true]])
})

test('a link that was switched off is read where it led', async () => {
  const elsewhere = skill(path.join(path.dirname(places.claude), 'other-program', 'robot-arm'))
  write(path.join(places.data, 'state.json'), { skills: { 'library:robot-arm': { off: true, link: elsewhere, shared: true } } })
  const { view } = await read()
  assert.deepEqual(view.skills.map(s => [s.id, s.on, s.link, s.shared]), [['library:robot-arm', false, true, true]])
})

test('a link out of a skill is not followed', async t => {
  const secret = path.join(root, `secret-${run}`)
  write(path.join(secret, 'SKILL.md'), '---\ndescription: SECRET\n---\n')
  const good = skill(path.join(places.claude, 'skills', 'good'))
  link(secret, path.join(good, 'more'))
  const { view, found } = await read()
  assert.equal(get(view, 'claude-own:good').sizeBytes, fs.statSync(path.join(good, 'SKILL.md')).size)
  assert.deepEqual((await readItem(found.get('claude-own:good'))).files.map(file => file.path), ['SKILL.md'])
  try {
    fs.mkdirSync(path.join(places.claude, 'skills', 'bad'))
    fs.symlinkSync(path.join(secret, 'SKILL.md'), path.join(places.claude, 'skills', 'bad', 'SKILL.md'), 'file')
  } catch {
    return t.diagnostic('this account may not create links to files')
  }
  const again = (await read()).view
  assert.ok(!JSON.stringify(again).includes('SECRET'))
  assert.deepEqual(again.problems, [{ source: 'claude-own', name: 'bad', code: 'linked-outside' }])
})

test('names from files never lead out of their folder', async () => {
  for (const name of ['..', '.', '../x', 'a/b', 'a\\b', 'C:x', '', 'x.', 'x ', '.hidden', 'a\nb', null]) assert.equal(safeName(name), false, String(name))
  for (const name of ['a', 'a.b', 'Größe', 'my skill']) assert.equal(safeName(name), true, name)
  skill(path.join(places.data, 'outside'))
  skill(path.join(places.data, 'disabled', 'fine'))
  write(path.join(places.data, 'state.json'), {
    skills: {
      'library:../outside': { off: true, folder: 'fine' }, 'library:a': { off: true, folder: '../outside' }, 'library:b': { off: true, folder: '..' }, 'nonsense:c': { off: true, folder: 'fine' },
      'claude-cloud:d': { off: true, folder: 'fine' }, 'library:e': { off: true, link: '../outside' }, 'library:f': null,
    },
  })
  const plugins = signIn(path.join(places.claude, 'plugins', 'synced'))
  write(path.join(plugins, 'manifest.json'), { plugins: [{ pluginId: 'p', name: '..' }, { pluginId: 'q', name: '../../x' }, { pluginId: 'r', name: 'ok' }, null, { name: 'no id' }] })
  write(path.join(plugins, 'ok', '.claude-plugin', 'plugin.json'), { name: '../evil & calc', skills: ['../../..', './leads-out', './own'], mcpServers: '../../secret.json' })
  write(path.join(places.claude, 'plugins', 'secret.json'), { mcpServers: { secret: {} } })
  skill(path.join(plugins, 'ok', 'own', 'inside'))
  // Also not through a link inside the plugin.
  skill(path.join(places.claude, 'plugins', 'elsewhere', 'outside'))
  link(path.join(places.claude, 'plugins', 'elsewhere'), path.join(plugins, 'ok', 'leads-out'))
  const { view } = await read()
  // Without a usable record the skill still shows, as one of the library.
  assert.deepEqual(ids(view), ['library:fine'])
  assert.deepEqual(view.plugins.map(p => [p.id, p.skills, p.mcpServers]), [['ok@synced', ['inside'], []]])
})

test('claude.ai skills: only the signed-in account, only with its mark', async () => {
  const cloud = signIn()
  skill(path.join(cloud, 'docx'))
  const other = path.join(places.claude, 'skills', 'synced', `33333333-3333-4333-8333-333333333333_${USER}`)
  skill(path.join(other, 'not-mine'))
  write(path.join(path.dirname(other), `.bucket-${path.basename(other)}`), '')
  assert.deepEqual(ids((await read()).view), ['claude-cloud:docx'])
  fs.rmSync(path.join(path.dirname(cloud), `.bucket-${ACCOUNT}`))
  assert.deepEqual(ids((await read()).view), [])
  write(path.join(path.dirname(cloud), `.bucket-${ACCOUNT}`), '')
  settings({ syncClaudeAiSkills: false })
  assert.deepEqual(ids((await read()).view), [])
  settings({})
  write(places.claudeAccount, { oauthAccount: { organizationUuid: '..', accountUuid: USER } })
  assert.deepEqual(ids((await read()).view), [])
})

test('skillOverrides: the prefix means the copy from claude.ai, the bare name the own skill if there is one', async () => {
  const cloud = signIn()
  for (const name of ['both', 'cloud-only', 'prefixed']) skill(path.join(cloud, name))
  for (const name of ['both', 'prefixed', 'shorter', 'by-hand']) skill(path.join(places.claude, 'skills', name))
  const state = async () => Object.fromEntries((await read()).view.skills.map(s => [s.id, s.on]))
  // With comments and a comma too many, as Claude accepts it.
  settings('{ // mine\n "skillOverrides": { "both": "off", "cloud-only": "off", "anthropic-skills:prefixed": "off", /* "x": "off" */ "shorter": "name-only", "by-hand": "user-invocable-only", }, "a": "// no comment, }" }')
  assert.deepEqual(await state(), {
    'claude-own:both': false, 'claude-own:by-hand': true, 'claude-own:prefixed': true, 'claude-own:shorter': true, 'claude-cloud:both': true, 'claude-cloud:cloud-only': false, 'claude-cloud:prefixed': false,
  })
  const { view } = await read()
  assert.equal(get(view, 'claude-own:shorter').tokens, Math.round('shorter'.length / 4))
  assert.equal(get(view, 'claude-own:by-hand').tokens, 0)
  // Another program's skill of that name: Claude's switches are not about it.
  skill(path.join(places.codex, 'by-hand'))
  assert.equal(get((await read()).view, 'codex:by-hand').tokens, Math.round('by-handDoes something.'.length / 4))
  fs.rmSync(path.join(places.codex, 'by-hand'), { recursive: true })
  settings({ skillOverrides: { both: 'off', other: false } })
  const ignored = (await read()).view
  assert.equal(get(ignored, 'claude-own:both').on, true)
  assert.deepEqual(ignored.problems, [{ source: 'claude-own', name: 'settings.json', code: 'overrides-ignored' }])
})

test('claude.ai plugins: the version the manifest names, under the name and id of its plugin.json', async () => {
  const plugins = signIn(path.join(places.claude, 'plugins', 'synced'))
  const code = '44444444-4444-4444-8444-444444444444'
  const make = (folder, name, one) => {
    write(path.join(plugins, folder, '.claude-plugin', 'plugin.json'), { name, displayName: `The ${name}`, description: 'Text.' })
    skill(path.join(plugins, folder, 'skills', one))
  }
  make(code, 'bookshop', 'old-skill')
  make(`${code}~g3`, 'bookshop', 'new-skill')
  write(path.join(plugins, `${code}~g3`, '.mcp.json'), { mcpServers: { mail: {}, warehouse: {} } })
  write(path.join(plugins, `${code}~g3`, 'commands', 'refund.md'), '---\ndescription: Pays money back.\n---\n')
  make('one', 'door-guard', 'door-guard')
  write(path.join(plugins, 'one', 'hooks', 'hooks.json'), { description: 'x', hooks: { Stop: [], PreToolUse: [] } })
  make('two', 'Bookshop', 'second-of-that-name')
  write(path.join(plugins, 'manifest.json'), { plugins: [{ pluginId: 'a', name: code, generation: 3 }, { pluginId: 'b', name: 'one', generation: 1 }, { pluginId: 'c', name: 'two' }, { pluginId: 'd', name: 'not-there' }] })
  settings({ enabledPlugins: { 'BOOKSHOP@synced': false } })
  const { view, found } = await read()
  const plugin = (id, name, more) => ({ id, name, description: 'Text.', on: true, managed: false, skills: [], mcpServers: [], hooks: [], uses: null, ...more })
  assert.deepEqual(view.plugins.map(({ tokens, ...rest }) => rest), [
    plugin('bookshop@synced', 'The bookshop', { on: false, skills: ['new-skill', 'refund'], mcpServers: ['mail', 'warehouse'] }),
    plugin('door-guard@synced', 'The door-guard', { skills: ['door-guard'], hooks: ['PreToolUse', 'Stop'] }),
  ])
  assert.equal(view.plugins[0].tokens, Math.round('bookshop:new-skillDoes something.'.length / 4) + Math.round('bookshop:refundPays money back.'.length / 4))
  assert.equal(view.totals.pluginTokens, view.plugins[1].tokens)
  assert.equal(path.basename(found.get('bookshop@synced').folder), `${code}~g3`)
})

test('installed plugins: from the registry, on only when the settings say so, Void Code\'s own marked', async () => {
  const cache = path.join(places.claude, 'plugins', 'cache')
  const market = path.join(places.claude, 'plugins', 'marketplaces', 'market')
  const make = (name, manifest = {}) => {
    write(path.join(cache, name, '1.0.0', '.claude-plugin', 'plugin.json'), { name, ...manifest })
    return path.join(cache, name, '1.0.0')
  }
  const record = (installPath, scope = 'user') => [{ scope, installPath }]
  write(path.join(make('paint-box'), 'SKILL.md'), '---\nname: paint-box:draw\ndescription: Draws.\n---\n')
  skill(path.join(make('token-optimizer'), 'skills', 'coach'))
  make('for-one-project')
  // A marketplace folder that is the plugin itself lists which of its skills belong to it.
  const listed = make('pictures')
  for (const name of ['frames', 'other']) skill(path.join(listed, 'skills', name))
  write(path.join(market, '.claude-plugin', 'marketplace.json'), { plugins: [{ name: 'pictures', source: './', skills: ['./skills/frames'] }] })
  write(path.join(places.claude, 'plugins', 'known_marketplaces.json'), { market: { installLocation: market } })
  write(path.join(places.claude, 'plugins', 'installed_plugins.json'), {
    version: 2,
    plugins: {
      'paint-box@market': record(path.join(cache, 'paint-box', '1.0.0')), 'token-optimizer@void-code': record(path.join(cache, 'token-optimizer', '1.0.0')), 'pictures@market': record(listed),
      'for-one-project@market': record(path.join(cache, 'for-one-project', '1.0.0'), 'project'), 'gone@market': record(path.join(cache, 'gone')), 'inside@builtin': record(listed), 'odd name@market': record(listed),
    },
  })
  // The same plugin from claude.ai: the installed one has the name while it is on.
  const synced = signIn(path.join(places.claude, 'plugins', 'synced'))
  write(path.join(synced, 'manifest.json'), { plugins: [{ pluginId: 'a', name: 'pictures' }, { pluginId: 'b', name: 'paint-box' }] })
  for (const name of ['pictures', 'paint-box']) write(path.join(synced, name, '.claude-plugin', 'plugin.json'), { name })
  settings({ enabledPlugins: { 'token-optimizer@void-code': true, 'pictures@market': true } })
  const { view } = await read()
  assert.deepEqual(view.plugins.map(p => [p.id, p.on, p.managed, p.skills.join()]), [
    ['paint-box@market', false, false, 'draw'], ['pictures@market', true, false, 'frames'], ['token-optimizer@void-code', true, true, 'coach'], ['paint-box@synced', true, false, ''],
  ])
  assert.deepEqual(view.problems, [{ source: 'plugin', name: 'gone@market', code: 'plugin-missing' }])
})

test('uses: under the names Claude writes down, and none for what Claude never could load', async () => {
  const cloud = signIn()
  skill(path.join(cloud, 'docx'))
  skill(path.join(places.library, 'star-map'))
  skill(path.join(places.library, 'club-newsletter'))
  link(path.join(places.library, 'club-newsletter'), path.join(places.claude, 'skills', 'club-newsletter'))
  skill(path.join(places.codex, 'changelog-writer'))
  write(path.join(places.data, 'state.json'), { skills: { 'library:club-newsletter': { adoptedFrom: 'claude-cloud:club-newsletter' } } })
  const asked = []
  const usage = { at: 5, skill: names => (asked.push(names.join()), { uses: 4, lastUsedAt: 3 }), plugin: () => 0 }
  const { view } = await read({ usage })
  assert.deepEqual(view.skills.map(s => [s.name, s.uses, s.lastUsedAt]), [['club-newsletter', 4, 3], ['star-map', null, null], ['docx', 4, 3], ['changelog-writer', null, null]])
  // Taken over from claude.ai: what it was used for there still counts.
  assert.deepEqual(asked.sort(), ['anthropic-skills:docx', 'club-newsletter,anthropic-skills:club-newsletter'])
  assert.equal(view.usageAt, 5)
  assert.equal((await read()).view.skills[0].uses, null)
})

test('loaded: what a Claude thread really gets, so the sum is right also when Claude\'s settings say no', async () => {
  for (const name of ['bread', 'star-map', 'shorter']) {
    skill(path.join(places.library, name))
    link(path.join(places.library, name), path.join(places.claude, 'skills', name))
  }
  skill(path.join(places.library, 'not-shared'))
  settings({ skillOverrides: { bread: 'off', shorter: 'name-only' } })
  const { view } = await read()
  assert.deepEqual(view.skills.map(s => [s.name, s.on, s.shared, s.loaded]), [['bread', true, true, false], ['not-shared', true, false, false], ['shorter', true, true, true], ['star-map', true, true, true]])
  assert.equal(view.totals.tokens, get(view, 'library:shorter').tokens + get(view, 'library:star-map').tokens)
})

test('a name that is not counted: its uses are unknown, not zero', async () => {
  for (const name of ['bird-calls', 'my bird calls']) skill(path.join(places.claude, 'skills', name))
  write(path.join(places.data, 'usage.json'), { version: 1, at: 5, files: {}, seen: [], skills: { 'bird-calls': [2, 3] }, servers: {} })
  const usage = await createUsage({ file: path.join(places.data, 'usage.json') }).counts()
  const { view } = await read({ usage })
  assert.deepEqual(view.skills.map(s => [s.name, s.uses]), [['bird-calls', 2], ['my bird calls', null]])
})

test('switched off and there again: the one that is there counts', async () => {
  skill(path.join(places.library, 'star-map'))
  skill(path.join(places.data, 'disabled', 'star-map'))
  const { view, found } = await read()
  assert.deepEqual(view.skills.map(s => [s.id, s.on]), [['library:star-map', true]])
  assert.equal(found.get('library:star-map').folder, path.join(places.library, 'star-map'))
  assert.deepEqual(view.problems, [{ source: 'library', name: 'star-map', code: 'switched-off-twice' }])
})

test('one skill in full: the text byte for byte, its checksum and its files', async () => {
  const folder = path.join(places.claude, 'skills', 'bird-calls')
  const markdown = '---\r\nname: bird-calls\r\n---\r\nText with ä\r\n'
  write(path.join(folder, 'SKILL.md'), markdown)
  write(path.join(folder, 'references', 'a.md'), 'x')
  const item = await readItem((await read()).found.get('claude-own:bird-calls'))
  assert.deepEqual(item, { markdown, hash: crypto.createHash('sha256').update(markdown).digest('hex'), files: [{ path: 'SKILL.md', size: Buffer.byteLength(markdown) }, { path: 'references/a.md', size: 1 }] })
})
