// Token Optimizer as a Void Code extension (contract: void/extensions/host.mjs).
//
// Two parts:
//   - The bar above the prompt (bridge.mjs, service.mjs, bar.js). It reads T3 Code's own database, so
//     context, cache and limits work for every provider without anything else installed.
//   - Token Optimizer itself, the Claude Code plugin by Alex Greenshpun. Void Code ships its own frozen copy
//     (./plugin, see plugin/VENDOR.json) and installs it into Claude Code from a local marketplace, so the
//     original's updates never change it. It needs Python and makes the quality score, the savings and the
//     dashboard. An earlier install of the original is switched off (not removed) so hooks never run twice.
// The option "limitsInApp" lists the bar service's /quota as a usage limit source in T3 Code's own settings
// (limit-source.mjs), so those limits also show in T3 Code's own usage views; off by default. The option, the switch
// and the check's button add it; a start only moves it to the current port, so a source the user removed or switched
// off in T3 Code stays that way.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { blocked, inspect, nudgeLimitSource, syncLimitSource } from './limit-source.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN = path.join(HERE, 'plugin')
const MANIFEST = JSON.parse(fs.readFileSync(path.join(PLUGIN, '.claude-plugin', 'plugin.json'), 'utf8'))
const VENDOR = JSON.parse(fs.readFileSync(path.join(PLUGIN, 'VENDOR.json'), 'utf8'))
export const MARKETPLACE = 'void-code'
export const OURS = `token-optimizer@${MARKETPLACE}`
export const ORIGINAL = 'token-optimizer@alexgreensh-token-optimizer'
// Doctor rows that must pass; the rest (status line, dashboard daemon, first-day data) are extras.
const ESSENTIAL = [/^Install$/, /^Python\b/, /^SessionEnd hook$/, /^Smart Compaction$/]

const userError = (en, de) => Object.assign(new Error(en), { userMessage: { en, de } })

const LIMITS_OPTION = 'limitsInApp'
const wantsLimitSource = ctx => ctx.enabled() && ctx.option(LIMITS_OPTION)

/**
 * Waits of the usage limit source, changed only by the tests (0 = never):
 *   confirmMs    after a write, look once more: T3 Code saving its own settings at that moment writes back what it
 *                read before, without our change
 *   firstReadMs  after the bar service listens, how long T3 Code has to ask it; T3 Code reads a source once at its
 *                start and then only every 5 minutes, so a read before the bar listened shows an error until then
 *   gapMs        how long the source stays out when T3 Code is made to read it again (its reload waits 100 ms)
 */
export const limitTimings = { confirmMs: 1500, firstReadMs: 20_000, gapMs: 1500 }
let limitGeneration = 0

function reportLimits(outcome) {
  if (outcome.result === 'failed' || (outcome.result === 'skipped' && outcome.reason !== 'none')) {
    console.warn(`[void] token-optimizer: usage limit source ${outcome.result}: ${outcome.reason}`)
  }
  return outcome
}

/**
 * Puts the usage limit source in (mode add) or only moves it to the current port (mode repair, at start), or takes
 * it out when the switch or the option is off. Never throws.
 */
async function syncLimits(ctx, mode = 'add') {
  const effective = wantsLimitSource(ctx) ? mode : 'remove'
  const generation = ++limitGeneration
  const outcome = reportLimits(await syncLimitSource({ mode: effective, t3Home: ctx.paths.t3 }))
  if (outcome.result === 'written' && limitTimings.confirmMs) {
    setTimeout(() => {
      // A newer change looks after itself.
      if (generation !== limitGeneration) return
      void syncLimitSource({ mode: effective, t3Home: ctx.paths.t3 }).then(reportLimits)
    }, limitTimings.confirmMs).unref()
  }
  return outcome
}

/** If T3 Code read the source before the bar service listened (it never asked the bar), it is made to read it again. */
function watchFirstRead(ctx, bar) {
  if (!bar || !limitTimings.firstReadMs || !wantsLimitSource(ctx)) return
  const look = () =>
    setTimeout(() => {
      if (bar.quotaAsked || !bar.listening || !wantsLimitSource(ctx)) return
      void nudgeLimitSource({ t3Home: ctx.paths.t3, gapMs: limitTimings.gapMs, stillWanted: () => wantsLimitSource(ctx) }).then(reportLimits)
    }, limitTimings.firstReadMs).unref()
  if (bar.listening) look()
  else bar.once('listening', look)
}

/** The Claude Code side, from `claude plugin list --json`; the registry files if that fails. */
async function claudePlugins(ctx, claude) {
  const r = await ctx.run(claude, ['plugin', 'list', '--json'], { timeoutMs: 60_000 })
  try {
    const list = JSON.parse(r.stdout)
    if (Array.isArray(list)) {
      const find = id => list.find(p => p?.id === id) ?? null
      return { ours: find(OURS), original: find(ORIGINAL) }
    }
  } catch {}
  const registry = ctx.readJson(path.join(ctx.paths.claude, 'plugins', 'installed_plugins.json'), {})
  const settings = ctx.readJson(path.join(ctx.paths.claude, 'settings.json'), {})
  const find = id => {
    const e = registry?.plugins?.[id]?.[0]
    return e ? { id, version: e.version, installPath: e.installPath, enabled: settings?.enabledPlugins?.[id] !== false } : null
  }
  return { ours: find(OURS), original: find(ORIGINAL) }
}

async function claudeJson(ctx, op, claude, args) {
  const r = await ctx.run(claude, [...args, '--json'], { timeoutMs: 180_000, onLine: line => op.log(line) })
  let out = null
  for (const line of r.stdout.trim().split(/\r?\n/).reverse()) {
    try {
      out = JSON.parse(line)
      break
    } catch {}
  }
  if (r.code !== 0 || (out && out.outcome && out.outcome !== 'ok')) {
    const why = out?.message ?? (r.stderr.trim() || `exit ${r.code}`)
    throw userError(`claude ${args.join(' ')} failed: ${why}`, `claude ${args.join(' ')} ist fehlgeschlagen: ${why}`)
  }
  return out
}

/** ~/.t3/void/marketplace: Void Code's Claude Code marketplace with our copy, refreshed when Void Code brings a new one. */
function prepareMarketplace(ctx) {
  const root = ctx.marketplace.root()
  const target = path.join(root, 'plugins', 'token-optimizer')
  const stamp = path.join(target, 'VENDOR.json')
  const current = ctx.readJson(stamp)
  if (!current || current.commit !== VENDOR.commit || current.version !== VENDOR.version || current.copied !== VENDOR.copied) {
    fs.rmSync(target, { recursive: true, force: true })
    ctx.copyFolder(PLUGIN, target)
  }
  // Other extensions keep their own entries in the same marketplace.
  return ctx.marketplace.put({
    name: 'token-optimizer',
    source: './plugins/token-optimizer',
    version: MANIFEST.version,
    description: MANIFEST.description,
    author: MANIFEST.author,
    homepage: MANIFEST.homepage,
    license: MANIFEST.license,
  })
}

/** Copies the original's history (quality scores, trends, checkpoints) so nothing is lost on the switch. */
function carryOverData(ctx, op) {
  const data = path.join(ctx.paths.claude, 'plugins', 'data')
  const from = path.join(data, 'token-optimizer-alexgreensh-token-optimizer')
  const to = path.join(data, `token-optimizer-${MARKETPLACE}`)
  if (!fs.existsSync(from) || fs.existsSync(to)) return
  op.progress({ en: 'Copying your Token Optimizer history…', de: 'Dein bisheriger Token-Optimizer-Verlauf wird übernommen…' })
  fs.cpSync(from, to, { recursive: true, errorOnExist: false, force: false })
  op.log(`copied ${from} -> ${to}`)
}

function pythonDirs(executable) {
  const dir = path.dirname(executable)
  return process.platform === 'win32' ? [dir, path.join(dir, 'Scripts')] : [dir]
}

async function doctor(ctx, python, installPath) {
  const r = await ctx.run(python.executable, [measurePy(installPath), 'doctor', '--json'], { env: measureEnv(ctx, installPath, MARKETPLACE), timeoutMs: 120_000 })
  try {
    return JSON.parse(r.stdout)
  } catch {
    return { error: (r.stderr || r.stdout).trim().slice(-400) || `exit ${r.code}` }
  }
}

const measureEnv = (ctx, installPath, marketplace) => ({
  CLAUDE_PLUGIN_ROOT: installPath,
  CLAUDE_PLUGIN_DATA: path.join(ctx.paths.claude, 'plugins', 'data', `token-optimizer-${marketplace}`),
  TOKEN_OPTIMIZER_RUNTIME: 'claude',
  PYTHONUTF8: '1',
})
const measurePy = installPath => path.join(installPath, 'skills', 'token-optimizer', 'scripts', 'measure.py')

// ---- The dashboard server (http://localhost:24842/token-optimizer) ----
//
// The plugin runs it as one job per account: a scheduled task on Windows, a LaunchAgent on macOS, a systemd user
// unit on Linux. The original's job keeps serving the original's data after the switch, and the plugin cannot see
// that itself: it counts every path under the Claude folder as its own (_scheduler_job_points_elsewhere in
// _measure/runtime.py), and the original's data folder is under it too. So the job is read here, read-only, and
// handed over to our copy when it runs from the original's data folder.

const ORIGINAL_MARKETPLACE = ORIGINAL.split('@')[1]
const pluginData = (ctx, marketplace) => path.join(ctx.paths.claude, 'plugins', 'data', `token-optimizer-${marketplace}`)
// The plugin's names for the Claude job (measure.py: WINDOWS_TASK_NAME, DAEMON_LABEL, SYSTEMD_UNIT_NAME).
const DASHBOARD_JOB = { task: 'TokenOptimizerDashboard', label: 'com.token-optimizer.dashboard', unit: 'token-optimizer-dashboard.service' }
// measure.py DAEMON_PORT. Its installer refuses to start while anything still listens there.
const DASHBOARD_PORT = 24842

/** True when nothing accepts a connection on the loopback port. A connect only: nothing is sent. */
function portFree(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = free => {
      socket.destroy()
      resolve(free)
    }
    socket.setTimeout(1_000, () => done(false))
    socket.once('connect', () => done(false))
    socket.once('error', () => done(true))
  })
}

/**
 * What the hand-over runs on; tests swap it. retryMs: pause before our install is tried again. portWaitMs: how long
 * the original's server may take to let go of the dashboard port once its job is removed (it stops with the job only
 * when the job started it).
 */
export const handOverSystem = { platform: process.platform, env: process.env, retryMs: 3_000, portFree, port: DASHBOARD_PORT, portWaitMs: 15_000, portPollMs: 500 }

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Waits until the dashboard port is free; false when it is still taken after portWaitMs. */
async function waitForDashboardPort() {
  const { port, portWaitMs, portPollMs } = handOverSystem
  const deadline = Date.now() + portWaitMs
  for (;;) {
    if (await handOverSystem.portFree(port)) return true
    if (Date.now() >= deadline) return false
    await sleep(portPollMs)
  }
}

const xmlText = s => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const unquote = s => s.trim().replace(/^"(.*)"$/s, '$1')
const isAbsolute = p => /^([A-Za-z]:[\\/]|[\\/])/.test(p)

/**
 * The paths the dashboard job runs or writes, read where the plugin registers it (_scheduler_job_paths in its
 * _measure/runtime.py). Read-only: `schtasks /Query` on Windows, the plist or the unit file elsewhere.
 * [] when there is no job or it cannot be read.
 */
export async function dashboardJobPaths(ctx, { platform = handOverSystem.platform, env = handOverSystem.env } = {}) {
  try {
    if (platform === 'win32') {
      const r = await ctx.run('schtasks', ['/Query', '/TN', DASHBOARD_JOB.task, '/XML', 'ONE'], { timeoutMs: 20_000 })
      if (r?.code !== 0) return []
      const xml = String(r.stdout ?? '').replace(/\0/g, '')
      const out = []
      for (const tag of ['Command', 'Arguments', 'WorkingDirectory']) {
        const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(xml)
        if (!m) continue
        const value = xmlText(m[1].trim())
        if (tag === 'Arguments') out.push(...(value.match(/"[^"]*"|\S+/g) ?? []).map(unquote))
        else out.push(unquote(value))
      }
      return out.filter(isAbsolute)
    }
    if (platform === 'darwin') {
      // As _plist_job_paths: the program's arguments without the interpreter, the log files, the working folder.
      // Not the environment, so a PATH that names some folder never decides whose job it is.
      const plist = fs.readFileSync(path.join(ctx.paths.home, 'Library', 'LaunchAgents', `${DASHBOARD_JOB.label}.plist`), 'utf8')
      const strings = s => [...s.matchAll(/<string>([\s\S]*?)<\/string>/g)].map(m => xmlText(m[1].trim()))
      const out = []
      const args = /<key>\s*ProgramArguments\s*<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist)
      if (args) out.push(...strings(args[1]).slice(1))
      for (const key of ['StandardOutPath', 'StandardErrorPath', 'WorkingDirectory']) {
        const m = new RegExp(`<key>\\s*${key}\\s*</key>\\s*<string>([\\s\\S]*?)</string>`).exec(plist)
        if (m) out.push(xmlText(m[1].trim()))
      }
      return out.filter(isAbsolute)
    }
    if (platform === 'linux') {
      const base = env?.XDG_CONFIG_HOME?.trim() || path.join(ctx.paths.home, '.config')
      const unit = fs.readFileSync(path.join(base, 'systemd', 'user', DASHBOARD_JOB.unit), 'utf8')
      const out = []
      const stripQuotes = s => s.replace(/^"+|"+$/g, '')
      for (const line of unit.split(/\r?\n/)) {
        const at = line.indexOf('=')
        if (at < 0) continue
        const key = line.slice(0, at).trim()
        const value = line.slice(at + 1).trim()
        // ExecStart="<launcher>" [args]: the program, as the plugin reads it.
        if (key === 'ExecStart' || key === 'WorkingDirectory') out.push(stripQuotes(stripQuotes(value).split('" ')[0]))
        else if ((key === 'StandardOutput' || key === 'StandardError') && /^(append|file):/.test(value)) out.push(value.replace(/^(append|file):/, ''))
      }
      return out.filter(isAbsolute)
    }
  } catch {}
  return []
}

/** Whose data the job runs from: 'ours', 'original', 'other', or null when there is no job. */
export function dashboardJobOwner(ctx, jobPaths, platform = handOverSystem.platform) {
  const norm = p => {
    const resolved = path.resolve(p)
    return platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  // The plugin writes the job with links resolved, so a Claude folder that is a link (dotfile managers) counts too.
  const real = p => {
    try {
      return fs.realpathSync.native(p)
    } catch {
      return null
    }
  }
  const realClaude = real(ctx.paths.claude)
  const forms = dir => [dir, real(dir), realClaude && path.join(realClaude, path.relative(ctx.paths.claude, dir))].filter(Boolean)
  const under = dir => forms(dir).some(form => jobPaths.some(p => norm(p).startsWith(norm(form) + path.sep)))
  if (!jobPaths.length) return null
  if (under(pluginData(ctx, MARKETPLACE))) return 'ours'
  if (under(pluginData(ctx, ORIGINAL_MARKETPLACE))) return 'original'
  return 'other'
}

// TOKEN_OPTIMIZER_PLUGIN_DATA pins the data folder. CLAUDE_PLUGIN_DATA alone is only taken for an install that is
// still registered in Claude Code; for an original that was removed, the plugin would fall back to our folder and
// the uninstall would hit our own dashboard (plugin_env.resolve_plugin_data_dir).
const handOverEnv = (ctx, installPath, marketplace) => ({
  ...measureEnv(ctx, installPath, marketplace),
  TOKEN_OPTIMIZER_PLUGIN_DATA: pluginData(ctx, marketplace),
})

let handOverQueue = Promise.resolve()

/**
 * Moves the dashboard server from the original to our copy: only when its job runs from the original's data folder
 * in this Claude folder, the original is off or gone, and ours is installed and on. Both steps run our own copy of
 * measure.py (its flags are the ones checked here, and it works when the original was removed): the original's
 * data folder with `setup-daemon --uninstall --this-install-only`, which removes the job and only that folder's
 * server files, then, once the dashboard port is free, ours with `setup-daemon` (not when our copy's dashboard server
 * was switched off on purpose). One hand-over at a time. Never throws; when our step fails, our
 * copy's own SessionStart check brings the dashboard server back with the next Claude session.
 * Returns what happened, for the log and the tests.
 */
export function handOverDashboard(ctx, plugins, { log = () => {}, progress = () => {} } = {}) {
  const run = handOverQueue.then(() => handOver(ctx, plugins, log, progress)).catch(error => {
    log(`dashboard server: hand-over failed: ${error?.message ?? error}`)
    return 'failed'
  })
  handOverQueue = run
  return run
}

async function handOver(ctx, { ours, original } = {}, log, progress) {
  const { platform } = handOverSystem
  if (!ours?.installPath || ours.enabled === false) return 'ours-not-active'
  if (original && original.enabled !== false) return 'original-active'
  const originalData = pluginData(ctx, ORIGINAL_MARKETPLACE)
  const owner = dashboardJobOwner(ctx, await dashboardJobPaths(ctx), platform)
  if (owner !== 'original') return owner === 'ours' ? 'already-ours' : 'nothing-to-move'
  // A real folder, not a link: the plugin refuses anything else and would fall back to our folder (see handOverEnv).
  try {
    if (!fs.lstatSync(originalData).isDirectory()) return 'nothing-to-move'
  } catch {
    return 'nothing-to-move'
  }
  const python = await ctx.findPython()
  if (!python) return 'no-python'
  progress({ en: 'Moving the dashboard server to the Void edition…', de: 'Der Dashboard-Dienst zieht zur Void-Fassung um…' })
  log('dashboard server: runs from the original; handing it over to the Void edition')
  const script = measurePy(ours.installPath)
  const step = (args, marketplace) =>
    ctx.run(python.executable, [script, ...args], { env: handOverEnv(ctx, ours.installPath, marketplace), timeoutMs: 120_000, onLine: log })
  const removed = await step(['setup-daemon', '--uninstall', '--this-install-only'], ORIGINAL_MARKETPLACE)
  if (removed?.code !== 0) {
    // The plugin removes the job before it can still fail (or time out), so what counts is whether the job is gone.
    const after = dashboardJobOwner(ctx, await dashboardJobPaths(ctx), platform)
    if (after === 'original') {
      log(`dashboard server: removing the original's job ended with exit ${removed?.code}; nothing changed`)
      return 'uninstall-failed'
    }
    if (after === 'ours') return 'already-ours'
    if (after === 'other') return 'nothing-to-move'
    log(`dashboard server: removing the original's job ended with exit ${removed?.code}, but the job is gone; going on`)
  }
  // Switched off on purpose for our copy (setup-daemon --uninstall wrote it): our install would switch it back on.
  if (ctx.readJson(path.join(pluginData(ctx, MARKETPLACE), 'config', 'config.json'), {})?.daemon_disabled === true) {
    log("dashboard server: the original's job is removed; the Void edition's dashboard server is switched off, so it stays off")
    return 'removed-ours-off'
  }
  // The original's server stops with its job only when the job started it; until it lets go of the port, our install fails.
  if (!(await waitForDashboardPort())) {
    log(`dashboard server: port ${handOverSystem.port} is still in use ${Math.round(handOverSystem.portWaitMs / 1000)} s after the original's job was removed; trying anyway`)
  }
  for (let attempt = 1; attempt <= 2; attempt++) {
    const installed = await step(['setup-daemon'], MARKETPLACE)
    // Our copy's own SessionStart check may have set it up meanwhile; what counts is whose job it is now.
    const now = dashboardJobOwner(ctx, await dashboardJobPaths(ctx), platform)
    if (now === 'ours') {
      log('dashboard server: now runs from the Void edition')
      return 'moved'
    }
    log(`dashboard server: setup-daemon exit ${installed?.code} (attempt ${attempt})`)
    if (attempt === 1) await sleep(handOverSystem.retryMs)
  }
  log('dashboard server: not set up yet; it comes back with the next Claude session')
  return 'install-failed'
}

let autoHandOver = null
// Outcomes the user can change within the same app start (Python installed, our copy switched on): the next checks
// try again. Everything else is settled for this start; a failed step is not repeated with every check, the
// "Set up" button still runs it, and our copy's SessionStart check sets up a missing dashboard server itself.
const RETRY_LATER = new Set(['no-python', 'ours-not-active'])

/**
 * The repair for everyone who switched before the hand-over worked: once per app start, from the first checks
 * that know both plugins. In the background, never fatal; the result goes to the server log.
 */
export function autoHandOverDashboard(ctx, plugins) {
  if (!autoHandOver) {
    const run = handOverDashboard(ctx, plugins, { log: line => console.log(`[void] token-optimizer: ${line}`) })
    autoHandOver = run
    run.then(result => {
      if (RETRY_LATER.has(result) && autoHandOver === run) autoHandOver = null
    })
  }
  return autoHandOver
}

/** Whether the usage limit source is in T3 Code's settings, for the checks (only while the option is on). */
function limitSourceCheck(ctx) {
  const t = ctx.text
  const base = {
    id: 'limits-source',
    icon: 'check',
    required: false,
    title: t('Limits in the usage views', 'Limits in den Nutzungsansichten'),
    description: t(
      'Shows the limits only Void Code can read on the Usage page too.',
      'Zeigt die Limits, die nur Void Code lesen kann, auch auf der Seite „Nutzung“.',
    ),
    tech: t('Void Code as an HTTP usage source in userdata/settings.json (id "void-code").', 'Void Code als HTTP-Nutzungsquelle in userdata/settings.json (Kennung „void-code“).'),
  }
  const state = blocked({ t3Home: ctx.paths.t3 }) ?? inspect({ t3Home: ctx.paths.t3 })
  switch (state) {
    case 'present':
      return { ...base, state: 'ok', detail: t('Listed under Settings → Providers → Usage providers.', 'Unter Einstellungen → Anbieter → Nutzungsanbieter eingetragen.') }
    case 'duplicate':
      return { ...base, state: 'ok', detail: t('You added this source yourself already; Void Code adds no second one.', 'Du hast diese Quelle schon selbst eingetragen; Void Code trägt keine zweite ein.') }
    case 'off':
      return { ...base, state: 'warning', action: 'add-limits-source', detail: t('Switched off under Settings → Providers → Usage providers. Void Code leaves it that way until you restore it.', 'Unter Einstellungen → Anbieter → Nutzungsanbieter ausgeschaltet. Void Code lässt das so, bis du sie wiederherstellst.') }
    case 'absent':
      return { ...base, state: 'warning', action: 'add-limits-source', detail: t('Not listed in the settings, for example because it was removed there. Void Code does not add it back by itself.', 'Nicht in den Einstellungen eingetragen, zum Beispiel weil sie dort entfernt wurde. Void Code trägt sie nicht von selbst wieder ein.') }
    case 'stale':
      return { ...base, state: 'warning', action: 'add-limits-source', detail: t('Listed with an old address.', 'Mit einer alten Adresse eingetragen.') }
    case 'taken':
      return { ...base, state: 'warning', detail: t('Another usage source already has this name, so nothing was changed.', 'Eine andere Nutzungsquelle hat schon diesen Namen, darum wurde nichts geändert.') }
    case 'unreadable':
      return { ...base, state: 'warning', detail: t('The settings could not be read, so they stay as they are.', 'Die Einstellungen ließen sich nicht lesen und bleiben deshalb, wie sie sind.') }
    case 'none':
      return { ...base, state: 'skipped', detail: t('The data folder of the app was not found.', 'Der Datenordner der App wurde nicht gefunden.') }
    default:
      return { ...base, state: 'skipped', detail: t('Not available in this copy of the app.', 'In dieser Kopie der App nicht verfügbar.') }
  }
}

let service = null
async function loadService() {
  service ??= await import('./service.mjs')
  return service
}

export default {
  version: MANIFEST.version,

  async start(ctx) {
    const { startBridge } = await import('./bridge.mjs')
    const bar = startBridge({ enabled: ctx.enabled })
    await syncLimits(ctx, 'repair')
    watchFirstRead(ctx, bar)
    // A Python found in a folder this server's PATH misses (a fresh install) is handed to every Claude thread.
    const python = await ctx.findPython()
    if (python) pythonDirs(python.executable).forEach(ctx.addToPath)
  },

  /** The switch is the whole of Token Optimizer: off also switches the plugin off in Claude Code. */
  async onEnabledChange(ctx, on) {
    // The service answers no accounts while off, which T3 Code would list as a source with nothing in it.
    await syncLimits(ctx)
    const claude = ctx.findClaude()
    if (!claude) return
    const { ours } = await claudePlugins(ctx, claude)
    if (!ours) return
    if (on && ours.enabled === false) await ctx.run(claude, ['plugin', 'enable', OURS, '--json'], { timeoutMs: 60_000 })
    if (!on && ours.enabled !== false) await ctx.run(claude, ['plugin', 'disable', OURS, '--json'], { timeoutMs: 60_000 })
  },

  options: [
    {
      id: LIMITS_OPTION,
      label: { en: 'Limits in the usage views', de: 'Limits in den Nutzungsansichten' },
      description: {
        en: 'Adds Void Code as a usage source (Settings → Providers → Usage providers), so the limits only Void Code can read, such as Codex\'s from its session files, also show on the Usage page and in the thread details. While there are none to show, the Usage page says "Void Code: No accounts reported." If you remove or switch off the source there, it stays that way; the check "Limits in the usage views" can restore it. Switching this or Token Optimizer off removes the source again. Do that before you uninstall Void Code: T3 Code alone cannot read the source and would show "Could not read the HTTP quota source."',
        de: 'Trägt Void Code als Nutzungsquelle ein (Einstellungen → Anbieter → Nutzungsanbieter), damit die Limits, die nur Void Code lesen kann, etwa die von Codex aus seinen Sitzungsdateien, auch auf der Seite „Nutzung“ und in den Thread-Details erscheinen. Solange es keine gibt, steht dort „Void Code: Keine Konten gemeldet.“ Entfernst du die Quelle dort oder schaltest du sie aus, bleibt das so; die Prüfung „Limits in den Nutzungsansichten“ kann sie wiederherstellen. Schaltest du diese Option oder Token Optimizer aus, wird die Quelle wieder entfernt. Mach das, bevor du Void Code deinstallierst: T3 Code allein kann die Quelle nicht lesen und zeigt sonst „Could not read the HTTP quota source.“',
      },
      default: false,
    },
  ],

  async onOptionChange(ctx, id) {
    if (id === LIMITS_OPTION) await syncLimits(ctx)
  },

  /** On for whoever already had the bar: the original or our copy installed in Claude Code. */
  defaultEnabled(ctx) {
    const registry = ctx.readJson(path.join(ctx.paths.claude, 'plugins', 'installed_plugins.json'), {})
    return Boolean(registry?.plugins?.[ORIGINAL] || registry?.plugins?.[OURS])
  },

  async checks(ctx) {
    const t = ctx.text
    const checks = []
    const python = await ctx.findPython()
    if (python) pythonDirs(python.executable).forEach(ctx.addToPath)
    checks.push({
      id: 'python',
      icon: 'python',
      required: true,
      title: t('Helper program', 'Hilfsprogramm'),
      description: t(
        'Token Optimizer needs a free helper program on this PC. Void Code installs it for you.',
        'Token Optimizer braucht ein kostenloses Hilfsprogramm auf diesem PC. Void Code installiert es für dich.',
      ),
      state: python ? 'ok' : 'missing',
      detail: python ? t('Installed.', 'Installiert.') : t('Not on this PC yet.', 'Noch nicht auf diesem PC.'),
      tech: python
        ? t(`Python ${python.version}: ${python.executable}`, `Python ${python.version}: ${python.executable}`)
        : t('Needs Python 3.9 or newer; Void Code installs Python 3.12 with winget.', 'Braucht Python 3.9 oder neuer; Void Code installiert Python 3.12 mit winget.'),
      action: python || process.platform !== 'win32' ? null : 'install-python',
    })

    const claude = ctx.findClaude()
    const plugin = {
      id: 'plugin',
      icon: 'plugin',
      title: t('Savings in your Claude threads', 'Sparen in deinen Claude-Threads'),
      description: t('Saves tokens in your Claude threads and scores their quality.', 'Spart Tokens in deinen Claude-Threads und bewertet ihre Qualität.'),
      // Void Code's Claude threads run on the Claude CLI, which keeps its plugins in ~/.claude.
      tech: t(
        `The plugin token-optimizer, Void edition ${MANIFEST.version}, in the Claude CLI (~/.claude).`,
        `Das Plugin token-optimizer, Void-Fassung ${MANIFEST.version}, in der Claude-CLI (~/.claude).`,
      ),
    }
    let installed = null
    if (!claude) {
      checks.push({
        ...plugin,
        required: false,
        state: 'skipped',
        detail: t(
          'Claude is not set up in Void Code yet (Settings → Providers). The bar works without it.',
          'Claude ist in Void Code noch nicht eingerichtet (Einstellungen → Anbieter). Die Leiste läuft auch ohne.',
        ),
      })
    } else {
      const { ours, original } = await claudePlugins(ctx, claude)
      // Whoever switched before the dashboard server moved along gets it moved now (once per start, in the background).
      // The host checks switched-off extensions too; those leave the system alone.
      if (ctx.enabled()) void autoHandOverDashboard(ctx, { ours, original })
      // Switched off together with the extension (onEnabledChange); the switch turns it back on.
      const resting = ours?.enabled === false && !ctx.enabled()
      const oursCurrent = ours && ours.version === MANIFEST.version && (ours.enabled !== false || resting)
      const originalActive = original && original.enabled !== false
      const ok = oursCurrent && !originalActive
      if (ok) installed = ours
      checks.push({
        ...plugin,
        required: true,
        state: ok ? 'ok' : 'missing',
        action: ok ? null : 'install-plugin',
        facts: { installed: Boolean(ours) },
        detail: ok
          ? resting
            ? t('Ready; turns on with this switch.', 'Bereit; geht mit diesem Schalter an.')
            : t('Active.', 'Aktiv.')
          : originalActive && !ours
            ? t(
                'The version from GitHub is on. Switch to the one that comes with Void Code; your history stays.',
                'Die Fassung von GitHub ist an. Wechsle zu der, die mit Void Code kommt; dein Verlauf bleibt.',
              )
            : ours && ours.version !== MANIFEST.version
              ? t('An older version is set up; Void Code brings a newer one.', 'Eine ältere Fassung ist eingerichtet; Void Code bringt eine neuere mit.')
              : ours && ours.enabled === false
                ? t('Set up, but switched off in Claude.', 'Eingerichtet, aber in Claude ausgeschaltet.')
                : originalActive
                  ? t('The version from GitHub is still on as well, so everything would run twice.', 'Die Fassung von GitHub ist zusätzlich noch an; alles liefe doppelt.')
                  : t('Not set up for Claude yet.', 'Noch nicht für Claude eingerichtet.'),
        ...(ours && ours.version !== MANIFEST.version
          ? { tech: t(`Installed: ${ours.version}. Void Code brings ${MANIFEST.version}.`, `Installiert: ${ours.version}. Void Code bringt ${MANIFEST.version} mit.`) }
          : {}),
      })
    }

    const selftest = {
      id: 'selftest',
      icon: 'check',
      required: false,
      title: t('Self-test', 'Selbsttest'),
      description: t('Token Optimizer checks that everything works.', 'Token Optimizer prüft, ob alles läuft.'),
      tech: t('Its own check of its hooks and data files.', 'Seine eigene Prüfung der Hooks und Datendateien.'),
    }
    if (!installed || !python) {
      checks.push({ ...selftest, state: 'skipped', detail: t('Runs once it is set up for Claude.', 'Läuft, sobald es für Claude eingerichtet ist.') })
    } else {
      const report = await doctor(ctx, python, installed.installPath)
      if (report.error || !Array.isArray(report.checks)) {
        checks.push({ ...selftest, state: 'warning', detail: t('The self-test did not answer.', 'Der Selbsttest hat nicht geantwortet.'), notes: [String(report.error ?? '')] })
      } else {
        const failed = report.checks.filter(c => c.status !== 'OK')
        const essential = failed.filter(c => ESSENTIAL.some(re => re.test(c.name)))
        checks.push({
          ...selftest,
          state: essential.length ? 'warning' : 'ok',
          detail: t(`${report.score} of ${report.total} checks passed.`, `${report.score} von ${report.total} Prüfungen bestanden.`),
          notes: failed.map(c => `${c.name}: ${c.detail}`),
        })
      }
    }
    if (wantsLimitSource(ctx)) checks.push(limitSourceCheck(ctx))
    return checks
  },

  actions: {
    'install-python': {
      label: { en: 'Install', de: 'Installieren' },
      kind: 'primary',
      placement: 'check',
      async run(ctx, op) {
        op.progress({ en: 'Installing the helper program. Windows may ask for permission.', de: 'Das Hilfsprogramm wird installiert. Windows fragt eventuell nach.' })
        const r = await ctx.run(
          'winget',
          [
            'install', '--exact', '--id', 'Python.Python.3.12', '--scope', 'user', '--silent',
            '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity',
            '--override', '/quiet InstallAllUsers=0 PrependPath=1 Include_launcher=1 Include_test=0',
          ],
          { timeoutMs: 15 * 60_000, onLine: line => op.log(line) },
        )
        if (r.missing) {
          throw userError(
            'Windows could not install the helper program. Install Python from python.org, then check again.',
            'Windows konnte das Hilfsprogramm nicht installieren. Installiere Python von python.org und prüfe dann erneut.',
          )
        }
        const python = await ctx.findPython()
        if (!python) {
          throw userError(
            'The helper program could not be installed. Install Python from python.org, then check again.',
            'Das Hilfsprogramm ließ sich nicht installieren. Installiere Python von python.org und prüfe dann erneut.',
          )
        }
        pythonDirs(python.executable).forEach(ctx.addToPath)
        op.log(`Python ${python.version}: ${python.executable}`)
      },
    },

    'install-plugin': {
      label: { en: 'Set up', de: 'Einrichten' },
      kind: 'primary',
      placement: 'check',
      async run(ctx, op) {
        const claude = ctx.findClaude()
        if (!claude) throw userError('Claude was not found on this PC.', 'Claude wurde auf diesem PC nicht gefunden.')
        op.progress({ en: 'Getting it ready…', de: 'Wird vorbereitet…' })
        prepareMarketplace(ctx)
        op.progress({ en: 'Connecting it to Claude…', de: 'Wird mit Claude verbunden…' })
        await ctx.marketplace.ensureInClaude(claude, line => op.log(line))
        carryOverData(ctx, op)
        op.progress({ en: 'Installing Token Optimizer…', de: 'Token Optimizer wird installiert…' })
        const before = await claudePlugins(ctx, claude)
        if (!before.ours) await claudeJson(ctx, op, claude, ['plugin', 'install', OURS, '--scope', 'user'])
        else if (before.ours.version !== MANIFEST.version) await claudeJson(ctx, op, claude, ['plugin', 'update', OURS])
        if (before.ours?.enabled === false) await claudeJson(ctx, op, claude, ['plugin', 'enable', OURS])
        if (before.original && before.original.enabled !== false) {
          op.progress({ en: 'Switching off the version from GitHub…', de: 'Die Fassung von GitHub wird ausgeschaltet…' })
          await claudeJson(ctx, op, claude, ['plugin', 'disable', ORIGINAL])
        }
        await handOverDashboard(ctx, await claudePlugins(ctx, claude), { log: line => op.log(line), progress: message => op.progress(message) })
      },
    },

    'add-limits-source': {
      label: { en: 'Restore', de: 'Wiederherstellen' },
      kind: 'secondary',
      placement: 'check',
      async run(ctx, op) {
        op.progress({ en: 'Restoring Void Code as a usage source…', de: 'Void Code wird als Nutzungsquelle wiederhergestellt…' })
        const outcome = await syncLimits(ctx)
        op.log(`usage limit source: ${outcome.result}${outcome.reason ? ` (${outcome.reason})` : ''}`)
        if (outcome.result === 'failed' || outcome.result === 'skipped') {
          throw userError('The usage source could not be added; the settings file was left as it is.', 'Die Nutzungsquelle ließ sich nicht eintragen; die Einstellungsdatei bleibt, wie sie ist.')
        }
      },
    },

    'open-dashboard': {
      label: { en: 'Open dashboard', de: 'Dashboard öffnen' },
      title: { en: 'Dashboard', de: 'Dashboard' },
      description: {
        en: 'Costs, savings, cache use and quality of your Claude sessions, in the browser.',
        de: 'Kosten, Einsparungen, Cache-Nutzung und Qualität deiner Claude-Sitzungen, im Browser.',
      },
      kind: 'secondary',
      available: view => view.enabled && view.checks.some(c => c.id === 'plugin' && c.state === 'ok'),
      async run(ctx, op) {
        op.progress({ en: 'Opening the dashboard…', de: 'Das Dashboard wird geöffnet…' })
        const result = await (await loadService()).openDashboard()
        if (!result.ok) throw userError(`The dashboard could not be opened: ${result.error}`, `Das Dashboard ließ sich nicht öffnen: ${result.error}`)
      },
    },

    'remove-plugin': {
      label: { en: 'Remove from Claude', de: 'Aus Claude entfernen' },
      kind: 'danger',
      confirm: {
        en: 'Remove Token Optimizer from Claude? Its history stays on this computer, and the bar keeps working.',
        de: 'Token Optimizer aus Claude entfernen? Sein Verlauf bleibt auf diesem Computer, und die Leiste läuft weiter.',
      },
      available: view => view.checks.some(c => c.id === 'plugin' && c.facts?.installed),
      async run(ctx, op) {
        const claude = ctx.findClaude()
        if (!claude) throw userError('Claude was not found on this PC.', 'Claude wurde auf diesem PC nicht gefunden.')
        op.progress({ en: 'Removing Token Optimizer from Claude…', de: 'Token Optimizer wird aus Claude entfernt…' })
        const { ours } = await claudePlugins(ctx, claude)
        if (ours) await claudeJson(ctx, op, claude, ['plugin', 'uninstall', OURS])
      },
    },
  },
}
