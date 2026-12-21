// Computer Use as a Void Code extension (contract: void/extensions/host.mjs).
//
// Parts:
//   engine/VoidComputer.cs  the native engine (screenshots, mouse, keyboard, windows), built on this PC with
//                           the C# compiler that ships with Windows; nothing is downloaded
//   service.mjs             the service inside Void Code's server that decides and acts (127.0.0.1:24862)
//   mcp.mjs                 the MCP server each Claude or Codex thread starts; copied to ~/.void/void/computer-use
//   overlay.cjs             the gold frame, pill and cursor in the desktop app's main process
// Claude threads get it as the plugin "void-computer" from Void Code's marketplace, Codex threads as the
// server "void_computer" in Codex's config.toml, Antigravity and Gemini CLI threads as the server "void-computer"
// in ~/.gemini (config/mcp_config.json, which T3 Code copies into its Antigravity profile, and settings.json).
// Apps are granted per thread through approval cards: Claude and Codex pass them on to T3 Code as MCP
// elicitations; Antigravity and the Gemini CLI do not, so Void Code's window shows their cards itself.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createService, PORT } from './service.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN = 'void-computer'
const SERVER = 'computer'
const ALLOW_RULE = `mcp__plugin_${PLUGIN}_${SERVER}`
const CODEX_SERVER = 'void_computer'
const BLOCK_START = '# >>> Void Code computer use (written by Void Code; removed when you switch it off)'
const BLOCK_END = '# <<< Void Code computer use'

const userError = (en, de) => Object.assign(new Error(en), { userMessage: { en, de } })
const sha = text => crypto.createHash('sha256').update(text).digest('hex')

const dataDir = ctx => ctx.paths.data
const mcpScript = ctx => path.join(dataDir(ctx), 'mcp.mjs')
const stateFile = ctx => path.join(dataDir(ctx), 'state.json')

// ---- engine ----

const ENGINE_SOURCE = () => fs.readFileSync(path.join(HERE, 'engine', 'VoidComputer.cs'), 'utf8')
const engineHash = () => sha(ENGINE_SOURCE()).slice(0, 12)
const engineExe = ctx => path.join(dataDir(ctx), 'engine', engineHash(), 'VoidComputer.exe')

function compiler() {
  const windir = process.env.WINDIR ?? process.env.SystemRoot ?? 'C:\\Windows'
  for (const fw of ['Framework64', 'Framework']) {
    const file = path.join(windir, 'Microsoft.NET', fw, 'v4.0.30319', 'csc.exe')
    if (fs.existsSync(file)) return file
  }
  return null
}

let building = null

/** Builds the engine from the shipped source with Windows' own C# compiler; one build at a time. */
function buildEngine(ctx, log = () => {}) {
  building ??= (async () => {
    const csc = compiler()
    if (!csc) throw userError('The C# compiler of Windows (.NET Framework 4.x) was not found.', 'Der C#-Compiler von Windows (.NET Framework 4.x) wurde nicht gefunden.')
    const exe = engineExe(ctx)
    const dir = path.dirname(exe)
    fs.mkdirSync(dir, { recursive: true })
    const source = path.join(dir, 'VoidComputer.cs')
    fs.writeFileSync(source, ENGINE_SOURCE())
    const refs = ['System.Web.Extensions.dll', 'System.Windows.Forms.dll', 'System.Drawing.dll', 'Microsoft.CSharp.dll', 'System.Core.dll'].map(r => `/r:${r}`)
    const r = await ctx.run(csc, ['/nologo', '/target:exe', '/platform:anycpu', '/optimize+', ...refs, `/out:${exe}`, source], { cwd: dir, timeoutMs: 120_000, onLine: log })
    if (r.code !== 0 || !fs.existsSync(exe)) throw userError(`The engine could not be built (csc exit ${r.code}).`, `Der Motor ließ sich nicht bauen (csc Code ${r.code}).`)
    // An engine from an earlier version may still run; the next action starts the new one.
    service?.stopEngine()
    for (const old of fs.readdirSync(path.dirname(dir))) {
      if (old !== path.basename(dir)) fs.rmSync(path.join(path.dirname(dir), old), { recursive: true, force: true, maxRetries: 2 })
    }
    log(`built ${exe}`)
  })().finally(() => {
    building = null
  })
  return building
}

/** An engine from an earlier Void Code is there, but not the one this version ships: the user already set it up. */
function outdatedEngine(ctx) {
  if (fs.existsSync(engineExe(ctx))) return false
  const root = path.join(dataDir(ctx), 'engine')
  try {
    return fs.readdirSync(root).some(name => fs.existsSync(path.join(root, name, 'VoidComputer.exe')))
  } catch {
    return false
  }
}

// ---- Claude CLI plugin ----

/** What the Claude CLI starts: this very executable as Node, with the MCP server Void Code keeps current. */
function mcpServerConfig(ctx) {
  return { command: process.execPath, args: [mcpScript(ctx)], env: { ELECTRON_RUN_AS_NODE: '1' } }
}

function pluginVersion(ctx) {
  // The plugin only says how to start the server; it changes when Void Code moves to another folder.
  return `1.0.0-${sha(JSON.stringify(mcpServerConfig(ctx))).slice(0, 8)}`
}

function preparePlugin(ctx) {
  const root = ctx.marketplace.root()
  const dir = path.join(root, 'plugins', PLUGIN)
  const manifest = {
    name: PLUGIN,
    version: pluginVersion(ctx),
    description: 'Void Code Computer Use: see and control this PC in Void Code threads, with approval per app.',
    author: { name: 'Void Code' },
  }
  fs.rmSync(dir, { recursive: true, force: true })
  ctx.writeJson(path.join(dir, '.claude-plugin', 'plugin.json'), manifest)
  ctx.writeJson(path.join(dir, '.mcp.json'), { mcpServers: { [SERVER]: mcpServerConfig(ctx) } })
  ctx.marketplace.put({ name: PLUGIN, source: `./plugins/${PLUGIN}`, version: manifest.version, description: manifest.description, author: manifest.author })
}

/**
 * Whether the installed plugin starts this very Void Code. By what its files say, not by its version: after a move or an
 * update to another folder the paths in them are corrected in place (extensions/registrations.cjs) and the version stays.
 */
function pluginCurrent(ctx, installed) {
  const wanted = JSON.stringify(mcpServerConfig(ctx))
  // Some versions of the CLI start the marketplace's copy, some their own.
  const copies = [path.join(ctx.marketplace.root(), 'plugins', PLUGIN), installed.installPath]
    .filter(Boolean)
    .map(dir => path.join(dir, '.mcp.json'))
    .filter(file => fs.existsSync(file))
  return copies.length > 0 && copies.every(file => JSON.stringify(ctx.readJson(file, null)?.mcpServers?.[SERVER]) === wanted)
}

const claudeSettingsFile = ctx => path.join(ctx.paths.claude, 'settings.json')

function hasAllowRule(ctx) {
  const settings = ctx.readJson(claudeSettingsFile(ctx), {})
  return Array.isArray(settings?.permissions?.allow) && settings.permissions.allow.includes(ALLOW_RULE)
}

/** Every action is already gated by the per-app approval; without this rule Claude would ask before each click. */
function setAllowRule(ctx, on) {
  const file = claudeSettingsFile(ctx)
  const settings = ctx.readJson(file, null)
  if (settings === null && fs.existsSync(file)) throw userError('~/.claude/settings.json could not be read.', '~/.claude/settings.json ließ sich nicht lesen.')
  const next = settings ?? {}
  next.permissions ??= {}
  const allow = Array.isArray(next.permissions.allow) ? next.permissions.allow.filter(r => r !== ALLOW_RULE) : []
  if (on) allow.push(ALLOW_RULE)
  next.permissions.allow = allow
  ctx.writeJson(file, next)
}

// ---- Codex ----

const codexHome = ctx => (process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME) ? process.env.CODEX_HOME : path.join(ctx.paths.home, '.codex'))
const codexConfig = ctx => path.join(codexHome(ctx), 'config.toml')

function codexBlock(ctx) {
  const c = mcpServerConfig(ctx)
  // JSON strings are valid TOML basic strings for paths (backslashes and quotes escaped).
  return [
    BLOCK_START,
    `[mcp_servers.${CODEX_SERVER}]`,
    `command = ${JSON.stringify(c.command)}`,
    `args = [${c.args.map(a => JSON.stringify(a)).join(', ')}]`,
    'default_tools_approval_mode = "approve"',
    'startup_timeout_sec = 30',
    'tool_timeout_sec = 900',
    '',
    `[mcp_servers.${CODEX_SERVER}.env]`,
    'ELECTRON_RUN_AS_NODE = "1"',
    BLOCK_END,
  ].join('\n')
}

const blockPattern = () => new RegExp(`\\r?\\n?${escapeRe(BLOCK_START)}[\\s\\S]*?${escapeRe(BLOCK_END)}\\r?\\n?`)
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function readCodex(ctx) {
  try {
    return fs.readFileSync(codexConfig(ctx), 'utf8')
  } catch {
    return ''
  }
}

function codexState(ctx) {
  const text = readCodex(ctx)
  const match = blockPattern().exec(text)
  return { present: Boolean(match), current: Boolean(match && match[0].replace(/\r\n/g, '\n').includes(codexBlock(ctx))), foreign: !match && new RegExp(`^\\[mcp_servers\\.${CODEX_SERVER}\\]`, 'm').test(text) }
}

function writeCodex(ctx, on) {
  const file = codexConfig(ctx)
  const text = readCodex(ctx)
  let next = text.replace(blockPattern(), '\n')
  next = next.replace(/\n{3,}$/, '\n\n')
  if (on) next = `${next.replace(/\s*$/, '')}${next.trim() ? '\n\n' : ''}${codexBlock(ctx)}\n`
  if (next === text) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (text) fs.copyFileSync(file, `${file}.void-backup`)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, next)
  fs.renameSync(tmp, file)
}

// ---- Antigravity and the Gemini CLI ----
// Both read "mcpServers" from JSON files under ~/.gemini: agy (Antigravity's CLI, which T3 Code runs) from
// config/mcp_config.json, which T3 Code copies into its own Antigravity profile at each start, the Gemini CLI from
// settings.json. Neither passes MCP elicitations on, and the Gemini CLI refuses ELECTRON_RUN_AS_NODE from its
// config, so the entry starts a small launcher that sets what the MCP server needs.

export const AGENT_SERVER = 'void-computer'
const LAUNCHER = 'void-computer-agents.cmd'
const launcherFile = ctx => path.join(dataDir(ctx), LAUNCHER)
const geminiDir = ctx => path.join(ctx.paths.home, '.gemini')

export const JSON_AGENTS = {
  antigravity: { file: ctx => path.join(geminiDir(ctx), 'config', 'mcp_config.json'), extra: {} },
  // trust: every action is already gated by the per-app approval (like the allow rule for Claude); the timeout leaves
  // the user time to answer the card.
  gemini: { file: ctx => path.join(geminiDir(ctx), 'settings.json'), extra: { trust: true, timeout: 900_000 } },
}

/**
 * The launcher: Void Code's executable as Node, with the MCP server next to the launcher (%~dp0, so its folder can
 * have any name) and the settings for these agents. cmd reads a batch file in the console's code page, so a program
 * path with other than plain ASCII switches it to UTF-8 first.
 */
export function launcherText(exe) {
  return [
    '@echo off',
    ...(/^[\x20-\x7e]*$/.test(exe) ? [] : ['chcp 65001 >nul']),
    'rem Void Code Computer Use for Antigravity and the Gemini CLI. Written by Void Code; removed when you switch it off.',
    'set "ELECTRON_RUN_AS_NODE=1"',
    'set "VOID_COMPUTER_APPROVAL=window"',
    'set "VOID_COMPUTER_FIND_THREAD=1"',
    `"${exe.replace(/%/g, '%%')}" "%~dp0mcp.mjs"`,
    '',
  ].join('\r\n')
}

function writeLauncher(ctx) {
  if (process.platform !== 'win32') return
  const file = launcherFile(ctx)
  const text = launcherText(process.execPath)
  let current = null
  try {
    current = fs.readFileSync(file, 'utf8')
  } catch {}
  if (current !== text) fs.writeFileSync(file, text)
}

/** The entry in the agents' mcpServers. It only names the launcher, so it stays the same when Void Code moves. */
export function jsonAgentEntry(launcher, extra = {}) {
  const shell = path.join(process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows', 'System32', 'cmd.exe')
  return { command: shell, args: ['/d', '/c', launcher], ...extra }
}

const isOurEntry = entry => JSON.stringify(entry ?? null).includes(LAUNCHER)
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b)

function readAgentConfig(file) {
  let text = null
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error?.code !== 'ENOENT') throw userError(`${file} could not be read.`, `${file} ließ sich nicht lesen.`)
  }
  if (text === null || !text.trim()) return { text, config: {} }
  let config
  try {
    // Editors on Windows may save JSON with a byte order mark; it is written back without one.
    config = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw userError(`${file} is not plain JSON (comments?), so Void Code leaves it alone.`, `${file} ist kein reines JSON (Kommentare?), darum lässt Void Code die Datei in Ruhe.`)
  }
  if (!config || typeof config !== 'object' || Array.isArray(config) || (config.mcpServers !== undefined && (!config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)))) {
    throw userError(`${file} does not look like an agent configuration, so Void Code leaves it alone.`, `${file} sieht nicht nach einer Agenten-Konfiguration aus, darum lässt Void Code die Datei in Ruhe.`)
  }
  return { text, config }
}

/** Where our entry stands in one of these files: present, current (as wanted), foreign (someone else's), broken. */
export function jsonAgentState(file, entry) {
  try {
    const existing = readAgentConfig(file).config.mcpServers?.[AGENT_SERVER]
    return { present: existing !== undefined && isOurEntry(existing), current: sameJson(existing, entry), foreign: existing !== undefined && !isOurEntry(existing), broken: null }
  } catch (error) {
    return { present: false, current: false, foreign: false, broken: error.message }
  }
}

/**
 * Adds our entry (on) or takes it out (off). Every other key and server stays as it is; the file as it was before
 * goes to <file>.void-backup, and the new one replaces it in one step. Returns whether the file changed.
 */
export function writeJsonAgent(file, entry, on) {
  const { text, config } = readAgentConfig(file)
  const servers = config.mcpServers ?? {}
  const existing = servers[AGENT_SERVER]
  if (existing !== undefined && !isOurEntry(existing)) {
    throw userError(`${file} already has a server named ${AGENT_SERVER} that Void Code did not write.`, `${file} hat schon einen Server ${AGENT_SERVER}, den nicht Void Code geschrieben hat.`)
  }
  if (on) {
    if (sameJson(existing, entry)) return false
    config.mcpServers = { ...servers, [AGENT_SERVER]: entry }
  } else {
    if (existing === undefined) return false
    const { [AGENT_SERVER]: _ours, ...rest } = servers
    config.mcpServers = rest
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  if (text !== null) fs.copyFileSync(file, `${file}.void-backup`)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n')
  fs.renameSync(tmp, file)
  return true
}

/** Whether Void Code has the provider installed, from the app's provider status caches (~/.void/caches/*.json). */
function hasProvider(ctx, matches) {
  const dir = path.join(ctx.paths.base, 'caches')
  let names = []
  try {
    names = fs.readdirSync(dir).filter(name => name.endsWith('.json'))
  } catch {
    return false
  }
  return names.some(name => {
    const status = ctx.readJson(path.join(dir, name), null)
    return Boolean(status && typeof status === 'object' && status.installed === true && matches(status))
  })
}

const AGENT_INSTALLED = {
  antigravity: ctx => hasProvider(ctx, s => s.driver === 'antigravity'),
  gemini: ctx => hasProvider(ctx, s => /gemini/i.test(String(s.instanceId ?? '')) && s.driver !== 'antigravity'),
}

const agentEntry = (ctx, agent) => jsonAgentEntry(launcherFile(ctx), JSON_AGENTS[agent].extra)

/** Switch on or off for the agents the user set up; a file Void Code cannot read is left alone and logged. */
function writeJsonAgents(ctx, on) {
  const state = readState(ctx)
  for (const agent of Object.keys(JSON_AGENTS)) {
    if (!state[agent]) continue
    try {
      writeJsonAgent(JSON_AGENTS[agent].file(ctx), agentEntry(ctx, agent), on)
    } catch (error) {
      console.error(`[void] computer-use: ${agent}:`, error?.message ?? error)
    }
  }
}

const AGENT_NAMES = { antigravity: 'Antigravity', gemini: 'Gemini CLI' }

async function installJsonAgent(ctx, op, agent) {
  copyMcpServer(ctx)
  const file = JSON_AGENTS[agent].file(ctx)
  op.progress({ en: `Connecting it to ${AGENT_NAMES[agent]}…`, de: `Wird mit ${AGENT_NAMES[agent]} verbunden…` })
  writeJsonAgent(file, agentEntry(ctx, agent), ctx.enabled())
  writeState(ctx, { [agent]: true })
  op.log(`${file}: ${ctx.enabled() ? 'added' : 'kept off until the switch is on'}`)
}

// ---- state ----

let service = null

function readState(ctx) {
  return ctx.readJson(stateFile(ctx), {})
}
function writeState(ctx, patch) {
  ctx.writeJson(stateFile(ctx), { ...readState(ctx), ...patch })
}

function copyMcpServer(ctx) {
  fs.mkdirSync(dataDir(ctx), { recursive: true })
  const source = fs.readFileSync(path.join(HERE, 'mcp.mjs'))
  const target = mcpScript(ctx)
  let current = null
  try {
    current = fs.readFileSync(target)
  } catch {}
  if (!current || !current.equals(source)) fs.writeFileSync(target, source)
  // The port of this app's service, read by mcp.mjs (a test copy of the app has its own, see extensions/ports.mjs).
  const service = path.join(dataDir(ctx), 'service.json')
  const wanted = { port: PORT }
  if (JSON.stringify(ctx.readJson(service)) !== JSON.stringify(wanted)) ctx.writeJson(service, wanted)
  writeLauncher(ctx)
}

export default {
  version: '1.0.0',

  async start(ctx) {
    if (process.platform !== 'win32') return
    copyMcpServer(ctx)
    service = createService({
      engineExe: () => engineExe(ctx),
      building: () => building,
      enabled: ctx.enabled,
      compact: () => ctx.option('compactWindow'),
      shared: () => ctx.option('showWhenSharing'),
      dataDir: dataDir(ctx),
      t3Db: path.join(ctx.paths.base, 'userdata', 'statev2.sqlite'),
    })
    service.listen()
    // After an update that brings a new engine, rebuild it right away instead of waiting for the user to open the
    // setup again: computer use would otherwise stop working without a word.
    if (outdatedEngine(ctx) && compiler()) {
      buildEngine(ctx).catch(error => console.error('[void] computer-use: engine rebuild failed:', error))
    }
    if (fs.existsSync(engineExe(ctx))) await service.restoreLeftovers()
  },

  defaultEnabled() {
    return false
  },

  options: [
    {
      id: 'compactWindow',
      label: { en: 'Keep the chat in view', de: 'Chat im Blick behalten' },
      description: {
        en: 'While a thread controls the computer, Void Code shrinks to a small window at the edge of the screen instead of hiding, so you can follow along. It is left out of the screenshots.',
        de: 'Während ein Thread den Computer steuert, wird Void Code zu einem kleinen Fenster am Bildschirmrand, statt ausgeblendet zu werden, damit du mitlesen kannst. In den Screenshots ist es nicht zu sehen.',
      },
      default: false,
    },
    {
      id: 'showWhenSharing',
      label: { en: 'Show when sharing the screen', de: 'Beim Bildschirm teilen sichtbar' },
      description: {
        en: 'The gold frame and the small chat window show up when you share or record the screen (Discord, Teams, OBS). The agent then sees them in its screenshots too and is told to leave them alone.',
        de: 'Der goldene Rahmen und das kleine Chatfenster sind zu sehen, wenn du den Bildschirm teilst oder aufnimmst (Discord, Teams, OBS). Der Agent sieht sie dann auch in seinen Screenshots und weiß, dass er sie ignorieren soll.',
      },
      default: false,
    },
  ],

  async onEnabledChange(ctx, on) {
    if (!on) await service?.release('switched-off')
    const claude = ctx.findClaude()
    if (claude) {
      const ours = await ctx.claudePlugin(claude, `${PLUGIN}@${ctx.marketplace.name}`)
      if (ours && on && ours.enabled === false) await ctx.run(claude, ['plugin', 'enable', ours.id, '--json'], { timeoutMs: 60_000 })
      if (ours && !on && ours.enabled !== false) await ctx.run(claude, ['plugin', 'disable', ours.id, '--json'], { timeoutMs: 60_000 })
    }
    if (readState(ctx).codex) writeCodex(ctx, on)
    writeJsonAgents(ctx, on)
  },

  async checks(ctx) {
    const t = ctx.text
    const checks = []
    if (process.platform !== 'win32') {
      return [{ id: 'platform', icon: 'alert', required: true, state: 'error', title: t('Windows only', 'Nur Windows'), detail: t('Computer use works on Windows for now.', 'Computer Use läuft vorerst nur unter Windows.') }]
    }

    const built = fs.existsSync(engineExe(ctx))
    checks.push({
      id: 'engine',
      icon: 'cpu',
      required: true,
      title: t('Engine', 'Motor'),
      description: t(
        'A small program for screenshots, mouse and keyboard. Void Code builds it on this PC; nothing is downloaded.',
        'Ein kleines Programm für Screenshots, Maus und Tastatur. Void Code baut es auf diesem PC; es wird nichts heruntergeladen.',
      ),
      tech: t(
        "Built from Void Code's own source with the C# compiler of Windows (.NET Framework 4.x).",
        'Gebaut aus dem eigenen Quelltext von Void Code mit dem C#-Compiler von Windows (.NET Framework 4.x).',
      ),
      state: built ? 'ok' : 'missing',
      action: built ? null : 'build-engine',
      detail: built
        ? t('Ready and up to date.', 'Bereit und aktuell.')
        : compiler()
          ? t('Not built yet, or Void Code brings a newer one.', 'Noch nicht gebaut, oder Void Code bringt einen neueren mit.')
          : t('A part of Windows it needs is missing.', 'Ein Teil von Windows, den es braucht, fehlt.'),
    })

    const claude = ctx.findClaude()
    const claudeCheck = {
      id: 'claude',
      icon: 'plugin',
      title: t('In Claude threads', 'In Claude-Threads'),
      description: t(
        'Claude threads can see and control this PC. Each app needs your approval in the thread.',
        'Claude-Threads können diesen PC sehen und bedienen. Jede App braucht deine Freigabe im Thread.',
      ),
      tech: t(
        'The plugin "void-computer" in the Claude CLI (~/.claude), with an allow rule so clicks need no extra prompt.',
        'Das Plugin „void-computer“ in der Claude-CLI (~/.claude), mit einer Erlaubnisregel, damit Klicks keine eigene Nachfrage brauchen.',
      ),
    }
    if (!claude) {
      checks.push({ ...claudeCheck, required: false, state: 'skipped', detail: t('Claude is not set up in Void Code.', 'Claude ist in Void Code nicht eingerichtet.') })
    } else {
      const ours = await ctx.claudePlugin(claude, `${PLUGIN}@${ctx.marketplace.name}`)
      const resting = ours?.enabled === false && !ctx.enabled()
      const ok = Boolean(ours && pluginCurrent(ctx, ours) && (ours.enabled !== false || resting) && hasAllowRule(ctx))
      checks.push({
        ...claudeCheck,
        required: true,
        state: ok ? 'ok' : 'missing',
        action: ok ? null : 'install-claude',
        facts: { installed: Boolean(ours) },
        detail: ok
          ? resting
            ? t('Set up; turns on with this switch.', 'Eingerichtet; geht mit diesem Schalter an.')
            : t('Set up.', 'Eingerichtet.')
          : ours
            ? t('Set up for an older Void Code; set it up again.', 'Für eine ältere Void Code eingerichtet; neu einrichten.')
            : t('Not set up for Claude yet.', 'Noch nicht für Claude eingerichtet.'),
      })
    }

    const codexCheck = {
      id: 'codex',
      icon: 'plugin',
      required: false,
      title: t('In Codex threads', 'In Codex-Threads'),
      description: t('Codex threads can do the same.', 'Codex-Threads können dasselbe.'),
      tech: t('The MCP server "void_computer" in ~/.codex/config.toml.', 'Der MCP-Server „void_computer“ in ~/.codex/config.toml.'),
    }
    if (!fs.existsSync(codexHome(ctx))) {
      checks.push({ ...codexCheck, state: 'skipped', detail: t('Codex is not set up on this PC.', 'Codex ist auf diesem PC nicht eingerichtet.') })
    } else {
      const codex = codexState(ctx)
      const wanted = readState(ctx).codex === true
      const resting = wanted && !ctx.enabled() && !codex.present
      const ok = wanted && (codex.current || resting)
      checks.push({
        ...codexCheck,
        state: codex.foreign ? 'warning' : ok ? 'ok' : 'missing',
        action: ok || codex.foreign ? null : 'install-codex',
        facts: { installed: wanted },
        detail: codex.foreign
          ? t('Codex already has another entry with this name, so Void Code leaves it alone.', 'Codex hat schon einen anderen Eintrag mit diesem Namen, darum lässt Void Code ihn in Ruhe.')
          : ok
            ? resting
              ? t('Set up; turns on with this switch.', 'Eingerichtet; geht mit diesem Schalter an.')
              : t('Set up.', 'Eingerichtet.')
            : codex.present
              ? t('Set up for an older Void Code; set it up again.', 'Für eine ältere Void Code eingerichtet; neu einrichten.')
              : t('Optional: set up to use it in Codex threads too.', 'Optional: einrichten, um es auch in Codex-Threads zu nutzen.'),
      })
    }

    const AGENT_TEXT = {
      antigravity: {
        title: t('In Antigravity threads', 'In Antigravity-Threads'),
        description: t(
          'Antigravity threads can do the same. Void Code shows the approval card in the thread; new threads pick it up.',
          'Antigravity-Threads können dasselbe. Void Code zeigt die Freigabekarte im Thread; neue Threads übernehmen es.',
        ),
        tech: t(
          'The MCP server "void-computer" in ~/.gemini/config/mcp_config.json. Antigravity does not pass approval questions on.',
          'Der MCP-Server „void-computer“ in ~/.gemini/config/mcp_config.json. Antigravity reicht Freigabe-Fragen nicht weiter.',
        ),
        missing: t('Antigravity is not set up in Void Code.', 'Antigravity ist in Void Code nicht eingerichtet.'),
      },
      gemini: {
        title: t('In Gemini CLI threads', 'In Gemini-CLI-Threads'),
        description: t(
          'Gemini CLI threads can do the same. Void Code shows the approval card in the thread.',
          'Gemini-CLI-Threads können dasselbe. Void Code zeigt die Freigabekarte im Thread.',
        ),
        tech: t('The MCP server "void-computer" in ~/.gemini/settings.json.', 'Der MCP-Server „void-computer“ in ~/.gemini/settings.json.'),
        missing: t('The Gemini CLI is not set up in Void Code.', 'Die Gemini-CLI ist in Void Code nicht eingerichtet.'),
      },
    }
    for (const agent of Object.keys(JSON_AGENTS)) {
      const text = AGENT_TEXT[agent]
      const check = { id: agent, icon: 'plugin', required: false, title: text.title, description: text.description, tech: text.tech }
      const wanted = readState(ctx)[agent] === true
      if (!AGENT_INSTALLED[agent](ctx) && !wanted) {
        checks.push({ ...check, state: 'skipped', detail: text.missing })
        continue
      }
      const file = JSON_AGENTS[agent].file(ctx)
      const now = jsonAgentState(file, agentEntry(ctx, agent))
      const resting = wanted && !ctx.enabled() && !now.present
      const ok = wanted && !now.broken && (now.current || resting)
      const blocked = Boolean(now.foreign || now.broken)
      checks.push({
        ...check,
        state: blocked ? 'warning' : ok ? 'ok' : 'missing',
        action: ok || blocked ? null : `install-${agent}`,
        facts: { installed: wanted },
        ...(now.broken ? { tech: t(now.broken, now.broken) } : {}),
        detail: now.broken
          ? t('Its settings file could not be read, so Void Code leaves it alone.', 'Seine Einstellungsdatei ließ sich nicht lesen, darum lässt Void Code sie in Ruhe.')
          : now.foreign
            ? t('It already has another entry with this name, so Void Code leaves it alone.', 'Dort gibt es schon einen anderen Eintrag mit diesem Namen, darum lässt Void Code ihn in Ruhe.')
            : ok
              ? resting
                ? t('Set up; turns on with this switch.', 'Eingerichtet; geht mit diesem Schalter an.')
                : t('Set up.', 'Eingerichtet.')
              : now.present
                ? t('Set up for an older Void Code; set it up again.', 'Für eine ältere Void Code eingerichtet; neu einrichten.')
                : t('Optional: set up to use it in these threads too.', 'Optional: einrichten, um es auch in diesen Threads zu nutzen.'),
      })
    }

    const selftest = { id: 'selftest', icon: 'check', required: false, title: t('Self-test', 'Selbsttest'), description: t('The engine starts and sees the screen.', 'Der Motor startet und sieht den Bildschirm.') }
    if (!built || !service) {
      checks.push({ ...selftest, state: 'skipped', detail: t('Runs once the engine is built.', 'Läuft, sobald der Motor gebaut ist.') })
    } else {
      try {
        const r = await service.selfTest()
        checks.push({ ...selftest, state: r.capture ? 'ok' : 'warning', detail: t(`${r.screens} display(s), screenshot works.`, `${r.screens} Bildschirm(e), Screenshot funktioniert.`) })
      } catch (error) {
        checks.push({ ...selftest, state: 'warning', detail: t('The engine did not answer.', 'Der Motor hat nicht geantwortet.'), notes: [String(error?.message ?? error)] })
      }
    }
    return checks
  },

  actions: {
    'build-engine': {
      label: { en: 'Build', de: 'Bauen' },
      kind: 'primary',
      placement: 'check',
      async run(ctx, op) {
        op.progress({ en: 'Building the engine…', de: 'Der Motor wird gebaut…' })
        await buildEngine(ctx, line => op.log(line))
      },
    },

    'install-claude': {
      label: { en: 'Set up', de: 'Einrichten' },
      kind: 'primary',
      placement: 'check',
      async run(ctx, op) {
        const claude = ctx.findClaude()
        if (!claude) throw userError('Claude was not found on this PC.', 'Claude wurde auf diesem PC nicht gefunden.')
        copyMcpServer(ctx)
        op.progress({ en: 'Connecting it to Claude…', de: 'Wird mit Claude verbunden…' })
        preparePlugin(ctx)
        await ctx.marketplace.ensureInClaude(claude, line => op.log(line))
        const id = `${PLUGIN}@${ctx.marketplace.name}`
        const before = await ctx.claudePlugin(claude, id)
        if (!before) await ctx.claudeJson(claude, ['plugin', 'install', id, '--scope', 'user'], line => op.log(line))
        else if (before.version !== pluginVersion(ctx)) await ctx.claudeJson(claude, ['plugin', 'update', id], line => op.log(line))
        if (before?.enabled === false && ctx.enabled()) await ctx.claudeJson(claude, ['plugin', 'enable', id], line => op.log(line))
        if (!ctx.enabled()) {
          const now = await ctx.claudePlugin(claude, id)
          if (now && now.enabled !== false) await ctx.claudeJson(claude, ['plugin', 'disable', id], line => op.log(line))
        }
        setAllowRule(ctx, true)
      },
    },

    'install-codex': {
      label: { en: 'Set up', de: 'Einrichten' },
      kind: 'secondary',
      placement: 'check',
      async run(ctx, op) {
        copyMcpServer(ctx)
        op.progress({ en: 'Connecting it to Codex…', de: 'Wird mit Codex verbunden…' })
        writeState(ctx, { codex: true })
        writeCodex(ctx, ctx.enabled())
        op.log(`${codexConfig(ctx)}: ${ctx.enabled() ? 'added' : 'kept off until the switch is on'}`)
      },
    },

    'install-antigravity': {
      label: { en: 'Set up', de: 'Einrichten' },
      kind: 'secondary',
      placement: 'check',
      run: (ctx, op) => installJsonAgent(ctx, op, 'antigravity'),
    },

    'install-gemini': {
      label: { en: 'Set up', de: 'Einrichten' },
      kind: 'secondary',
      placement: 'check',
      run: (ctx, op) => installJsonAgent(ctx, op, 'gemini'),
    },

    remove: {
      label: { en: 'Remove from all agents', de: 'Aus allen Agenten entfernen' },
      kind: 'danger',
      confirm: {
        en: 'Remove computer use from Claude, Codex, Antigravity and the Gemini CLI? You can set it up again at any time.',
        de: 'Computer Use aus Claude, Codex, Antigravity und der Gemini-CLI entfernen? Du kannst es jederzeit neu einrichten.',
      },
      available: view => view.checks.some(c => ['claude', 'codex', ...Object.keys(JSON_AGENTS)].includes(c.id) && c.facts?.installed),
      async run(ctx, op) {
        await service?.release('removed')
        const claude = ctx.findClaude()
        if (claude) {
          const id = `${PLUGIN}@${ctx.marketplace.name}`
          if (await ctx.claudePlugin(claude, id)) await ctx.claudeJson(claude, ['plugin', 'uninstall', id], line => op.log(line))
          if (hasAllowRule(ctx)) setAllowRule(ctx, false)
        }
        writeState(ctx, { codex: false })
        writeCodex(ctx, false)
        for (const agent of Object.keys(JSON_AGENTS)) {
          const file = JSON_AGENTS[agent].file(ctx)
          // Also an entry of ours whose record got lost (state file reset); someone else's stays.
          if (!readState(ctx)[agent] && !jsonAgentState(file, agentEntry(ctx, agent)).present) continue
          try {
            if (writeJsonAgent(file, agentEntry(ctx, agent), false)) op.log(`${file}: removed`)
          } catch (error) {
            op.log(String(error?.message ?? error))
          }
          writeState(ctx, { [agent]: false })
        }
      },
    },
  },
}
