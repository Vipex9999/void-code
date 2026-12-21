// Where other programs know Void Code by its place (void/extensions/registrations.cjs), and the Claude CLI's
// marketplace (runtime.mjs, ensureClaudeMarketplace), whose removal would delete Token Optimizer's data.
//   node --test void/tests/registrations.test.mjs
import { home as testHome, voidHome } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import * as runtime from '../extensions/runtime.mjs'

const { rewriteRegistrations, jsonStrings } = createRequire(import.meta.url)('../extensions/registrations.cjs')

const OLD_EXE = path.join(testHome, 'Programs', 't3code', 'Void Code.exe')
const NEW_EXE = path.join(testHome, 'Programs', 'void-code', 'Void Code.exe')

const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
  return file
}
const json = value => JSON.stringify(value, null, 2) + '\n'
const read = file => fs.readFileSync(file, 'utf8')
const q = value => JSON.stringify(value)

/** A user's home with every registration as Void Code and the CLIs write them, all naming `data` and `exe`. */
function household({ data: dataName = '.t3', exe = OLD_EXE, claudeDir, codexDir } = {}) {
  const home = fs.mkdtempSync(path.join(testHome, 'Jörg Ä '))
  const from = path.join(home, dataName)
  const to = path.join(home, '.void')
  const claude = claudeDir ? path.join(home, claudeDir) : path.join(home, '.claude')
  const codex = codexDir ? path.join(home, codexDir) : path.join(home, '.codex')
  const plugin = { mcpServers: { computer: { command: exe, args: [path.join(from, 'void', 'computer-use', 'mcp.mjs')], env: { ELECTRON_RUN_AS_NODE: '1' } } } }
  const agent = { command: 'cmd.exe', args: ['/d', '/c', path.join(from, 'void', 'computer-use', 'void-computer-agents.cmd')] }
  const files = {
    known: put(path.join(claude, 'plugins', 'known_marketplaces.json'), json({
      'claude-plugins-official': { source: { source: 'github', repo: 'anthropics/claude-plugins-official' }, installLocation: path.join(claude, 'plugins', 'marketplaces', 'x') },
      'void-code': { source: { source: 'directory', path: path.join(from, 'void', 'marketplace') }, installLocation: path.join(from, 'void', 'marketplace'), lastUpdated: '2026-12-01T00:00:00.000Z' },
    })),
    // A byte order mark, Windows line endings, tabs and a comment: whatever the user's editor left.
    settings: put(path.join(claude, 'settings.json'), `\ufeff{\r\n\t// mine\r\n\t"model": "opus",\r\n\t"extraKnownMarketplaces": {"void-code": {"source": {"source": "directory", "path": ${q(path.join(from, 'void', 'marketplace'))}}}},\r\n\t"permissions": {"allow": ["Bash(ls ${from.replaceAll('\\', '/')})"]},\r\n}`),
    cached: put(path.join(claude, 'plugins', 'cache', 'void-code', 'void-computer', '1.0.0-aaaaaaaa', '.mcp.json'), json(plugin)),
    cachedOlder: put(path.join(claude, 'plugins', 'cache', 'void-code', 'void-computer', '1.0.0-bbbbbbbb', '.mcp.json'), JSON.stringify(plugin)),
    market: put(path.join(from, 'void', 'marketplace', 'plugins', 'void-computer', '.mcp.json'), json(plugin)),
    codex: put(path.join(codex, 'config.toml'), `model = "gpt"\r\n# the user's own\r\n[mcp_servers.other]\r\ncommand = ${q(exe)}\r\nargs = [${q(from)}]\r\n\r\n# >>> Void Code computer use (managed)\r\n[mcp_servers.void_computer]\r\ncommand = ${q(exe)}\r\nargs = [${q(path.join(from, 'void', 'computer-use', 'mcp.mjs'))}]\r\nenv = { ELECTRON_RUN_AS_NODE = "1" }\r\n# <<< Void Code computer use\r\n\r\n[tail]\r\nx = 1\r\n`),
    antigravity: put(path.join(home, '.gemini', 'config', 'mcp_config.json'), json({ mcpServers: { mine: { command: 'node', args: [from] }, 'void-computer': agent } })),
    gemini: put(path.join(home, '.gemini', 'settings.json'), json({ theme: 'x', mcpServers: { 'void-computer': { ...agent, trust: true } } })),
    profile: put(path.join(from, 'userdata', 'providers', 'antigravity', 'main', 'config', 'mcp_config.json'), json({ mcpServers: { 'void-computer': agent } })),
  }
  put(path.join(from, 'void', 'marketplace', '.claude-plugin', 'marketplace.json'), json({ name: 'void-code', plugins: [] }))
  put(path.join(from, 'void', 'computer-use', 'mcp.mjs'), '')
  put(path.join(from, 'void', 'computer-use', 'void-computer-agents.cmd'), '')
  return { home, from, to, claude, codex, files, env: { ...(claudeDir ? { CLAUDE_CONFIG_DIR: claude } : {}), ...(codexDir ? { CODEX_HOME: codex } : {}) } }
}
/** The same files after the data folder was renamed. */
function rename(h) {
  fs.renameSync(h.from, h.to)
  for (const key of ['market', 'profile']) h.files[key] = h.files[key].replace(h.from, h.to)
}
const snapshot = h => Object.fromEntries(Object.entries(h.files).map(([key, file]) => [key, read(file)]))
/** What a text must look like after the move: only the paths inside Void Code's folder and the program differ. */
const expected = (h, text) => {
  const raw = p => q(p).slice(1, -1)
  return text.replaceAll(raw(path.join(h.from, 'void') + path.sep), raw(path.join(h.to, 'void') + path.sep))
}

test('the move: every registration names the new folder and program, everything around it stays, byte for byte', () => {
  const h = household()
  const before = snapshot(h)
  rename(h)
  const saved = []
  const asked = { home: h.home, from: h.from, to: h.to, oldExe: OLD_EXE, newExe: NEW_EXE, env: h.env, save: file => saved.push([file, read(file)]) }
  const { changed } = rewriteRegistrations(asked)
  assert.deepEqual([...changed].sort(), Object.values(h.files).sort())
  const after = snapshot(h)
  const exe = text => text.replaceAll(q(OLD_EXE), q(NEW_EXE))
  for (const key of ['known', 'settings', 'antigravity', 'gemini', 'profile']) assert.equal(after[key], expected(h, before[key]), key)
  for (const key of ['cached', 'cachedOlder', 'market']) assert.equal(after[key], exe(expected(h, before[key])), key)
  // In Codex's file only our own block: the user's entry above it keeps the old program.
  const at = before.codex.indexOf('# >>>')
  assert.equal(after.codex, before.codex.slice(0, at) + exe(expected(h, before.codex.slice(at))))
  // A copy could be kept of every file as it was, once.
  assert.deepEqual(saved.map(([, text]) => text).sort(), Object.values(before).sort())

  // Again: nothing. The other way round: exactly as before.
  assert.deepEqual(rewriteRegistrations(asked).changed, [])
  rewriteRegistrations({ ...asked, from: h.to, to: h.from, oldExe: NEW_EXE, newExe: OLD_EXE })
  assert.deepEqual(snapshot(h), before)
  assert.deepEqual(fs.readdirSync(h.claude).filter(name => name.endsWith('.tmp')), [])
})

test('CLAUDE_CONFIG_DIR and CODEX_HOME are honoured, and the usual folders then left alone', () => {
  const h = household({ claudeDir: 'my claude', codexDir: 'my codex' })
  const decoy = put(path.join(h.home, '.codex', 'config.toml'), read(h.files.codex))
  const decoyText = read(decoy)
  rename(h)
  const { changed } = rewriteRegistrations({ home: h.home, from: h.from, to: h.to, oldExe: OLD_EXE, newExe: NEW_EXE, env: h.env })
  assert.ok(changed.includes(h.files.known) && changed.includes(h.files.codex))
  assert.equal(read(decoy), decoyText)
})

test("entries of someone else stay, whatever they are called", () => {
  const h = household()
  const elsewhere = path.join(h.home, 'work', 'void', 'marketplace')
  put(h.files.known, json({ 'void-code': { source: { source: 'directory', path: elsewhere }, installLocation: elsewhere } }))
  put(h.files.settings, json({ extraKnownMarketplaces: { 'void-code': { source: { source: 'github', repo: 'someone/void-code' } } } }))
  put(h.files.gemini, json({ mcpServers: { 'void-computer': { command: 'node', args: ['my-own-server.js'] } } }))
  put(h.files.codex, `[mcp_servers.void_computer]\ncommand = ${q(OLD_EXE)}\nargs = [${q(path.join(h.from, 'void', 'computer-use', 'mcp.mjs'))}]\n`)
  put(h.files.cachedOlder, json({ mcpServers: { computer: { command: OLD_EXE, args: ['other.mjs'] } } }))
  const before = snapshot(h)
  rename(h)
  rewriteRegistrations({ home: h.home, from: h.from, to: h.to, oldExe: OLD_EXE, newExe: NEW_EXE, env: h.env })
  for (const key of ['known', 'settings', 'gemini', 'codex', 'cachedOlder']) assert.equal(read(h.files[key]), before[key], key)
})

test('files that cannot be read as what they should be are left alone; a failing backup stops everything', () => {
  const h = household()
  put(h.files.known, '{ "void-code": ')
  fs.writeFileSync(h.files.settings, Buffer.concat([Buffer.from('{"a":"'), Buffer.from([0xff, 0xfe, 0xe4]), Buffer.from('"}')]))
  put(h.files.antigravity, '') // the CLI's own empty file
  fs.unlinkSync(h.files.codex)
  rename(h)
  const log = []
  const before = [h.files.known, h.files.settings].map(file => fs.readFileSync(file))
  rewriteRegistrations({ home: h.home, from: h.from, to: h.to, oldExe: OLD_EXE, newExe: NEW_EXE, env: h.env, log: line => log.push(line) })
  assert.deepEqual([h.files.known, h.files.settings].map(file => fs.readFileSync(file)), before)
  assert.equal(log.length, 2)
  assert.ok(!fs.existsSync(h.files.codex))
  assert.equal(read(h.files.antigravity), '')

  const other = household()
  const untouched = snapshot(other)
  const save = () => {
    throw new Error('disk full')
  }
  assert.throws(() => rewriteRegistrations({ home: other.home, from: other.from, to: other.to, oldExe: OLD_EXE, newExe: NEW_EXE, env: {}, save }), /disk full/)
  assert.deepEqual(snapshot(other), untouched)
})

test('another program saves the same file meanwhile: its change stays and ours is added', () => {
  const h = household()
  rename(h)
  const save = file => {
    if (file === fs.realpathSync(h.files.gemini)) put(h.files.gemini, read(h.files.gemini).replace('"theme": "x"', '"theme": "changed meanwhile"'))
  }
  rewriteRegistrations({ home: h.home, from: h.from, to: h.to, oldExe: OLD_EXE, newExe: NEW_EXE, env: h.env, save })
  const now = JSON.parse(read(h.files.gemini))
  assert.equal(now.theme, 'changed meanwhile')
  assert.equal(now.mcpServers['void-computer'].args[2], path.join(h.to, 'void', 'computer-use', 'void-computer-agents.cmd'))
})

test('at a start only the present places are known: older ones are brought up to date, but never towards missing files', () => {
  const h = household()
  const before = snapshot(h)
  // The new data folder is still empty: whatever the registrations name is better than nothing.
  fs.mkdirSync(h.to)
  assert.deepEqual(rewriteRegistrations({ home: h.home, to: h.to, newExe: NEW_EXE, env: h.env }).changed, [])
  assert.deepEqual(snapshot(h), before)
  fs.rmdirSync(h.to)
  rename(h)
  const { changed } = rewriteRegistrations({ home: h.home, to: h.to, newExe: NEW_EXE, env: h.env })
  assert.deepEqual([...changed].sort(), Object.values(h.files).sort())
  assert.equal(JSON.parse(read(h.files.cached)).mcpServers.computer.command, NEW_EXE)
  assert.deepEqual(rewriteRegistrations({ home: h.home, to: h.to, newExe: NEW_EXE, env: h.env }).changed, [])
  // Only the program moved (an update to another folder).
  const again = rewriteRegistrations({ home: h.home, to: h.to, newExe: path.join(h.home, 'third', 'Void Code.exe'), env: h.env })
  assert.deepEqual([...again.changed].sort(), [h.files.cached, h.files.cachedOlder, h.files.market, h.files.codex].sort())
  // On a system without that program path (macOS, Linux) the program stays.
  assert.deepEqual(rewriteRegistrations({ home: h.home, to: h.to, env: h.env }).changed, [])
})

test('a linked cache folder is not followed', { skip: process.platform !== 'win32' }, () => {
  const h = household()
  const outside = path.join(h.home, 'outside')
  put(path.join(outside, '.mcp.json'), read(h.files.cached))
  fs.symlinkSync(outside, path.join(h.claude, 'plugins', 'cache', 'void-code', 'void-computer', 'linked'), 'junction')
  const before = read(path.join(outside, '.mcp.json'))
  rename(h)
  rewriteRegistrations({ home: h.home, from: h.from, to: h.to, oldExe: OLD_EXE, newExe: NEW_EXE, env: h.env })
  assert.equal(read(path.join(outside, '.mcp.json')), before)
})

test('the JSON reader finds strings by their place, in what editors write', () => {
  const text = '\ufeff{ /* c */ "a": [1, "x", {"b": "\\u00e4\\\\"}], // t\n "a2": "}", }'
  const found = Object.fromEntries(jsonStrings(text, () => true).map(s => [s.path.join('.'), s.value]))
  assert.deepEqual(found, { 'a.1': 'x', 'a.2.b': 'ä\\', a2: '}' })
  for (const s of jsonStrings(text, () => true)) assert.equal(JSON.parse(text.slice(s.start, s.end)), s.value)
  assert.deepEqual(jsonStrings('{"a":{"b":"1"},"a":{"c":"2"}}', () => true).map(s => s.path.join('.')), ['a.c'])
  for (const bad of ['', '{', '{"a" 1}', '{"a":"x', '[1 2]', '{}x', 'nope']) assert.equal(jsonStrings(bad, () => true), null, bad)
})

// ---- the Claude CLI ----

/**
 * A stand-in for `claude`: keeps its marketplaces in the same file as the real one, and does what the real one does on
 * `marketplace remove`: uninstalls the plugins and deletes their data.
 */
function fakeClaude() {
  const dir = fs.mkdtempSync(path.join(testHome, 'fake claude '))
  const script = put(path.join(dir, 'claude.mjs'), `
import fs from 'node:fs'
import path from 'node:path'
const root = process.env.CLAUDE_CONFIG_DIR
const file = path.join(root, 'plugins', 'known_marketplaces.json')
const args = process.argv.slice(2).filter(a => a !== '--json')
fs.appendFileSync(${q(path.join(dir, 'calls.log'))}, args.join(' ') + '\\n')
let known = {}
try { known = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
const store = () => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(known)) }
const done = (code, out) => { console.log(JSON.stringify(out)); process.exit(code) }
const [, , verb, what] = args
if (verb === 'list') done(0, Object.entries(known).map(([name, m]) => ({ name, source: m.source.source, path: m.source.path, installLocation: m.installLocation })))
if (verb === 'remove') { delete known[what]; store(); fs.rmSync(path.join(root, 'plugins', 'data'), { recursive: true, force: true }); done(0, { outcome: 'ok' }) }
if (verb === 'update') done(known[what] && fs.existsSync(known[what].source.path) ? 0 : 1, { outcome: known[what] && fs.existsSync(known[what].source.path) ? 'ok' : 'failed', message: 'no such marketplace' })
if (verb === 'add') {
  if (known['void-code']) done(1, { outcome: 'failed', message: 'already installed' })
  known['void-code'] = { source: { source: 'directory', path: what }, installLocation: what }
  store()
  done(0, { outcome: 'ok' })
}
done(2, { outcome: 'failed', message: 'unknown command' })
`)
  const command = process.platform === 'win32' ? put(path.join(dir, 'claude.cmd'), `@"${process.execPath}" "${script}" %*\r\n`) : put(path.join(dir, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  if (process.platform !== 'win32') fs.chmodSync(command, 0o755)
  return { command, calls: () => (fs.existsSync(path.join(dir, 'calls.log')) ? read(path.join(dir, 'calls.log')).trim().split('\n') : []) }
}

const claudeRoot = process.env.CLAUDE_CONFIG_DIR
const knownFile = path.join(claudeRoot, 'plugins', 'known_marketplaces.json')
const root = path.join(voidHome, 'void', 'marketplace')
const marketplaceAt = folder => put(knownFile, json({ 'void-code': { source: { source: 'directory', path: folder }, installLocation: folder } }))

test("the marketplace at its old folder: the path is corrected and Token Optimizer's data survives", async () => {
  runtime.putMarketplacePlugin({ name: 'token-optimizer', source: './plugins/token-optimizer', version: '1' })
  const data = put(path.join(claudeRoot, 'plugins', 'data', 'token-optimizer-void-code', 'history.db'), 'months of it')
  marketplaceAt(path.join(testHome, '.t3', 'void', 'marketplace'))
  const claude = fakeClaude()
  assert.equal(await runtime.ensureClaudeMarketplace(claude.command), root)
  assert.equal(read(data), 'months of it')
  assert.equal(JSON.parse(read(knownFile))['void-code'].source.path, root)
  assert.ok(!claude.calls().some(line => line.includes('remove')), claude.calls().join('; '))
  assert.equal(claude.calls().at(-1), 'plugin marketplace update void-code')
  // At its folder already: read again, nothing else.
  await runtime.ensureClaudeMarketplace(claude.command)
  assert.equal(read(data), 'months of it')
})

test('a marketplace the CLI does not know is added; one of the same name from elsewhere is left alone', async () => {
  fs.rmSync(knownFile)
  const claude = fakeClaude()
  await runtime.ensureClaudeMarketplace(claude.command)
  assert.equal(JSON.parse(read(knownFile))['void-code'].source.path, root)
  const foreign = path.join(testHome, 'someone', 'else')
  marketplaceAt(foreign)
  await assert.rejects(runtime.ensureClaudeMarketplace(claude.command), /somewhere else/)
  assert.equal(JSON.parse(read(knownFile))['void-code'].source.path, foreign)
  assert.ok(!claude.calls().some(line => line.includes('remove')))
})

test('at a start the registrations are refreshed, in a test copy never', () => {
  marketplaceAt(path.join(testHome, '.t3', 'void', 'marketplace'))
  const before = read(knownFile)
  assert.deepEqual(runtime.refreshRegistrations({ env: { ...process.env, VOID_PORT_BASE: '34860' }, log() {} }), { changed: [] })
  assert.equal(read(knownFile), before)
  assert.deepEqual(runtime.refreshRegistrations({ log() {} }).changed, [knownFile])
  assert.equal(JSON.parse(read(knownFile))['void-code'].installLocation, root)
  assert.deepEqual(runtime.refreshRegistrations({ log() {} }).changed, [])
})
