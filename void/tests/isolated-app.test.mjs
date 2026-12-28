// Starting a copy of Void Code for a test (tools/lib/isolated-app.mjs): nothing of the user's own setup reaches it,
// and whatever it might change in the user's real apps is noticed. Nothing is started here; the "real" folders of
// this file are the throwaway ones of lib/isolate.mjs.
//   node --test void/tests/isolated-app.test.mjs
import { home, root, voidHome } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

delete process.env.GITHUB_ACTIONS
const { endCopy, isolatedEnv, linuxFolders, realAppState, realAppChanges, LINKS } = await import('../../tools/lib/isolated-app.mjs')
const { SERVICES } = await import('../extensions/ports.mjs')

const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}

test('the copy gets folders of its own, and none of the variables that name the user\'s', async () => {
  const theirs = {
    T3CODE_HOME: path.join(home, '.t3'), T3CODE_THREAD_ID: 'thread', VOID_THREAD_ID: 'thread', VOIDCODE_HOME: voidHome, VOIDCODE_CLI_PATH: 'x', VOIDCODE_PROFILE: 'void-code',
    CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CLAUDE_CODE_ENTRYPOINT: 'x', GEMINI_CLI_HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), OPENCODE_CONFIG_DIR: 'x', ELECTRON_RUN_AS_NODE: '1',
  }
  const saved = { ...process.env }
  Object.assign(process.env, theirs)
  let copy
  try {
    copy = await isolatedEnv(path.join(root, 'copy'))
  } finally {
    for (const name of Object.keys(theirs)) if (saved[name] === undefined) delete process.env[name]
    Object.assign(process.env, saved)
  }
  const { env } = copy
  for (const name of ['T3CODE_HOME', 'T3CODE_THREAD_ID', 'VOID_THREAD_ID', 'VOIDCODE_CLI_PATH', 'CLAUDE_CODE_ENTRYPOINT', 'OPENCODE_CONFIG_DIR', 'ELECTRON_RUN_AS_NODE']) assert.equal(env[name], undefined, name)
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'VOIDCODE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XDG_CONFIG_HOME']) {
    assert.ok(env[name].startsWith(path.join(root, 'copy') + path.sep), `${name}=${env[name]}`)
  }
  assert.equal(copy.userdata, path.join(env.VOIDCODE_HOME, 'userdata'))
  assert.notEqual(env.VOIDCODE_PROFILE, 'void-code')
  assert.match(env.VOID_PORT_BASE, /^\d+$/)
  assert.notEqual(copy.ports.base, 24860)
  // One for each service of void/extensions/ports.mjs, or two of them would meet on the user's PC.
  const { base, ...services } = copy.ports
  assert.deepEqual(services, Object.fromEntries(Object.entries(SERVICES).map(([name, at]) => [name, base + at])))
  assert.equal(env.VOIDCODE_DISABLE_AUTO_UPDATE, 'true')
  assert.ok(!fs.existsSync(copy.legacyT3))
})

test('the tripwire names every change in the real apps: both data folders, the agents\' files and the profiles', () => {
  const claude = path.join(home, '.claude')
  const place = name => path.join(home, name, 'void', 'marketplace')
  write(path.join(home, '.t3', 'void', 'extensions.json'), { version: 1 })
  write(path.join(claude, 'settings.json'), { extraKnownMarketplaces: { 'void-code': { source: { source: 'directory', path: place('.t3') } } }, theme: 'dark' })
  write(path.join(claude, 'plugins', 'known_marketplaces.json'), { 'void-code': { source: { source: 'directory', path: place('.t3') }, installLocation: place('.t3'), lastUpdated: 'a' } })
  write(path.join(claude, 'plugins', 'cache', 'void-code', 'void-computer', '1.0.0-a', '.mcp.json'), { mcpServers: {} })
  const changedBy = change => {
    const before = realAppState()
    change()
    return realAppChanges(before).map(line => line.split(':')[0])
  }
  assert.deepEqual(changedBy(() => {}), [])
  // The user's own work: not a change.
  assert.deepEqual(changedBy(() => write(path.join(claude, 'settings.json'), { ...JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'), 'utf8')), theme: 'light' })), [])
  assert.deepEqual(changedBy(() => write(path.join(claude, 'plugins', 'known_marketplaces.json'), fs.readFileSync(path.join(claude, 'plugins', 'known_marketplaces.json'), 'utf8').replace('"a"', '"b"'))), [])
  const hits = (change, pattern) => {
    const changed = changedBy(change)
    assert.ok(changed.some(line => pattern.test(line)), `${pattern}: ${changed.join(' | ') || 'nothing noticed'}`)
  }
  hits(() => write(path.join(home, '.t3', 'void', 'extensions.json'), { version: 2 }), /~\/\.t3\/void\/extensions\.json/)
  hits(() => fs.mkdirSync(voidHome), /Data folder ~\/\.void/)
  hits(() => write(path.join(voidHome, 'void', 'extensions.json'), {}), /~\/\.void\/void\/extensions\.json/)
  hits(() => write(path.join(claude, 'plugins', 'known_marketplaces.json'), { 'void-code': { source: { source: 'directory', path: place('.void') }, installLocation: place('.void') } }), /marketplace in the Claude CLI/)
  hits(() => write(path.join(claude, 'plugins', 'cache', 'void-code', 'void-computer', '1.0.0-a', '.mcp.json'), { mcpServers: { computer: {} } }), /\.mcp\.json/)
  hits(() => write(path.join(home, '.codex', 'config.toml'), '# >>> Void Code computer use\nx\n# <<< Void Code computer use'), /Codex/)
  // Skills: a new, changed or missing one, one behind a link, and the switches of any skill or plugin.
  const agents = path.join(home, '.agents', 'skills')
  const settings = change => () => write(path.join(claude, 'settings.json'), { ...JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'), 'utf8')), ...change })
  hits(() => write(path.join(agents, 'invoice', 'SKILL.md'), 'one'), /Skill ~\/\.agents\/skills\/invoice/)
  hits(() => write(path.join(agents, 'invoice', 'SKILL.md'), 'two'), /Skill ~\/\.agents\/skills\/invoice/)
  fs.mkdirSync(path.join(claude, 'skills'))
  hits(() => fs.symlinkSync(path.join(agents, 'invoice'), path.join(claude, 'skills', 'invoice'), 'junction'), /Skill ~\/\.claude\/skills\/invoice/)
  hits(() => fs.unlinkSync(path.join(claude, 'skills', 'invoice')), /Skill ~\/\.claude\/skills\/invoice/)
  hits(() => fs.renameSync(path.join(agents, 'invoice'), path.join(root, 'moved')), /Skill ~\/\.agents\/skills\/invoice/)
  hits(settings({ skillOverrides: { 'anthropic-skills:docx': 'off', slides: 'on' } }), /skillOverrides/)
  hits(settings({ enabledPlugins: { 'legal@synced': false, 'notes@market': true } }), /enabledPlugins/)
  hits(() => write(path.join(home, '.gemini', 'config', 'skills.json'), []), /Antigravity .*skills\.json/)
  // What Claude does on its own: the same switches in another order, the copies from claude.ai and its trash.
  assert.deepEqual(changedBy(settings({ skillOverrides: { slides: 'on', 'anthropic-skills:docx': 'off' }, enabledPlugins: { 'notes@market': true, 'legal@synced': false } })), [])
  assert.deepEqual(changedBy(() => ['synced', '.trash'].forEach(name => write(path.join(claude, 'skills', name, 'docx', 'SKILL.md'), 'x'))), [])
  if (process.platform === 'win32') {
    hits(() => fs.mkdirSync(path.join(process.env.APPDATA, 'void-code')), /void-code/)
    for (const scheme of LINKS) assert.ok(Object.keys(realAppState()).some(name => name.endsWith(`\\${scheme}`)), scheme)
  }
  if (process.platform === 'linux') {
    const applications = path.join(home, '.local', 'share', 'applications')
    hits(() => write(path.join(process.env.XDG_CONFIG_HOME, 'mimeapps.list'), '[Default Applications]'), /mimeapps\.list/)
    hits(() => write(path.join(applications, 'mimeapps.list'), '[Default Applications]'), /applications\/mimeapps\.list/)
    hits(() => write(path.join(applications, 'dev.vpex.voidcode.desktop'), 'x'), /Start entries/)
    hits(() => fs.mkdirSync(path.join(process.env.XDG_CONFIG_HOME, 'void-code')), /Window profile ~\/\.config\/void-code/)
  }
})

test('on Linux every folder XDG names is the copy\'s, and a Wayland screen is still found', () => {
  const place = path.join(root, 'xdg')
  const folders = linuxFolders(place, path.join(place, 'home'), { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: path.resolve('/run/user/1000') })
  for (const name of ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR']) assert.ok(folders[name].startsWith(place + path.sep), name)
  assert.equal(folders.WAYLAND_DISPLAY, path.join(path.resolve('/run/user/1000'), 'wayland-0'))
  assert.equal(linuxFolders(place, place, {}).WAYLAND_DISPLAY, undefined)
})

test('on Linux the end of a copy ends all it started, also what left its group, and nothing else', { skip: process.platform !== 'linux' }, async () => {
  const own = path.join(root, 'ending')
  const script = `
    const { spawn } = require('node:child_process')
    const stays = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log(process.pid)"
    process.on('SIGTERM', () => {})
    spawn(process.execPath, ['-e', stays], { stdio: 'inherit' })
    spawn(process.execPath, ['-e', stays], { stdio: 'inherit', detached: true })
    setInterval(() => {}, 1000)`
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const copy = spawn(process.execPath, ['-e', script], { env: { PATH: process.env.PATH, HOME: own }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  try {
    const pids = []
    for await (const line of createInterface({ input: copy.stdout })) if (pids.push(Number(line)) === 2) break
    // A process that ended but is not yet collected by its parent has no program any more.
    const alive = pid => { try { return Boolean(fs.readlinkSync(`/proc/${pid}/exe`)) } catch { return false } }
    assert.ok(pids.every(alive))
    assert.equal(await endCopy(copy, own, { politeMs: 300 }), true)
    assert.deepEqual([...pids, copy.pid].filter(alive), [])
    assert.ok(alive(other.pid))
  } finally {
    other.kill('SIGKILL')
  }
})
