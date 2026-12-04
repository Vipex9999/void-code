// Computer Use as a Void Code extension (contract: void/extensions/host.mjs).
//
// Parts:
//   engine/VoidComputer.cs  the native engine (screenshots, mouse, keyboard, windows), built on this PC with
//                           the C# compiler that ships with Windows; nothing is downloaded
//   service.mjs             the service inside Void Code's server that decides and acts (127.0.0.1:24862)
//   mcp.mjs                 the MCP server each Claude or Codex thread starts; copied to ~/.t3/void/computer-use
//   overlay.cjs             the gold frame, pill and cursor in the desktop app's main process
// Claude threads get it as the plugin "void-computer" from Void Code's marketplace, Codex threads as the
// server "void_computer" in Codex's config.toml. Apps are granted per thread through approval cards.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createService } from './service.mjs'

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
      t3Db: path.join(ctx.paths.t3, 'userdata', 'statev2.sqlite'),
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
        'A small Windows program for screenshots, mouse and keyboard. Void Code builds it on this PC from its own source with the C# compiler that is part of Windows; nothing is downloaded.',
        'Ein kleines Windows-Programm für Screenshots, Maus und Tastatur. Void Code baut es auf diesem PC aus eigenem Quelltext mit dem C#-Compiler, der zu Windows gehört; es wird nichts heruntergeladen.',
      ),
      state: built ? 'ok' : 'missing',
      action: built ? null : 'build-engine',
      detail: built
        ? t('Built and current.', 'Gebaut und aktuell.')
        : compiler()
          ? t('Not built yet (or Void Code brings a newer one).', 'Noch nicht gebaut (oder Void Code bringt einen neueren mit).')
          : t('The C# compiler of Windows (.NET Framework 4) is missing.', 'Der C#-Compiler von Windows (.NET Framework 4) fehlt.'),
    })

    const claude = ctx.findClaude()
    const claudeCheck = {
      id: 'claude',
      icon: 'plugin',
      title: t('In Claude threads', 'In Claude-Threads'),
      description: t(
        'The tools for Claude threads, as the plugin "void-computer" in the Claude CLI (~/.claude). Each click needs no extra prompt; each app needs your approval in the thread.',
        'Die Werkzeuge für Claude-Threads, als Plugin „void-computer“ in der Claude-CLI (~/.claude). Klicks brauchen keine eigene Nachfrage; jede App braucht deine Freigabe im Thread.',
      ),
    }
    if (!claude) {
      checks.push({ ...claudeCheck, required: false, state: 'skipped', detail: t('The Claude CLI is not set up in Void Code.', 'Die Claude-CLI ist in Void Code nicht eingerichtet.') })
    } else {
      const ours = await ctx.claudePlugin(claude, `${PLUGIN}@${ctx.marketplace.name}`)
      const resting = ours?.enabled === false && !ctx.enabled()
      const ok = Boolean(ours && ours.version === pluginVersion(ctx) && (ours.enabled !== false || resting) && hasAllowRule(ctx))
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
            : t('Not set up in the Claude CLI yet.', 'Noch nicht in der Claude-CLI eingerichtet.'),
      })
    }

    const codexCheck = {
      id: 'codex',
      icon: 'plugin',
      required: false,
      title: t('In Codex threads', 'In Codex-Threads'),
      description: t('The same tools for Codex threads, as the server "void_computer" in ~/.codex/config.toml.', 'Dieselben Werkzeuge für Codex-Threads, als Server „void_computer“ in ~/.codex/config.toml.'),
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
          ? t('config.toml already has a server named void_computer that Void Code did not write.', 'config.toml hat schon einen Server void_computer, den nicht Void Code geschrieben hat.')
          : ok
            ? resting
              ? t('Set up; turns on with this switch.', 'Eingerichtet; geht mit diesem Schalter an.')
              : t('Set up.', 'Eingerichtet.')
            : codex.present
              ? t('Set up for an older Void Code; set it up again.', 'Für eine ältere Void Code eingerichtet; neu einrichten.')
              : t('Optional: set up to use it in Codex threads too.', 'Optional: einrichten, um es auch in Codex-Threads zu nutzen.'),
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
        if (!claude) throw userError('The Claude CLI was not found.', 'Die Claude-CLI wurde nicht gefunden.')
        copyMcpServer(ctx)
        op.progress({ en: 'Adding the plugin to the Claude CLI…', de: 'Das Plugin wird in der Claude-CLI eingetragen…' })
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
        op.progress({ en: 'Adding the server to Codex…', de: 'Der Server wird in Codex eingetragen…' })
        writeState(ctx, { codex: true })
        writeCodex(ctx, ctx.enabled())
        op.log(`${codexConfig(ctx)}: ${ctx.enabled() ? 'added' : 'kept off until the switch is on'}`)
      },
    },

    remove: {
      label: { en: 'Remove from Claude and Codex', de: 'Aus Claude und Codex entfernen' },
      kind: 'danger',
      confirm: {
        en: 'Remove computer use from the Claude CLI and Codex? You can set it up again at any time.',
        de: 'Computer Use aus der Claude-CLI und aus Codex entfernen? Du kannst es jederzeit neu einrichten.',
      },
      available: view => view.checks.some(c => (c.id === 'claude' || c.id === 'codex') && c.facts?.installed),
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
      },
    },
  },
}
