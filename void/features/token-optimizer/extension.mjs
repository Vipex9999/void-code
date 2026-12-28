// Token Optimizer as a Void Code extension (contract: void/extensions/host.mjs).
//
// Two parts:
//   - The figures of the bar above the composer (bridge.mjs, service.mjs; the bar itself is part of Void Code's window,
//     void/web/…/VoidTokenBar.tsx). They come from T3 Code's own database, so context, cache and limits work for every
//     provider without anything else installed.
//   - Token Optimizer itself, the Claude Code plugin by Alex Greenshpun. Void Code ships its own frozen copy
//     (./plugin, see plugin/VENDOR.json) and installs it into Claude Code from a local marketplace, so the
//     original's updates never change it. It needs Python and makes the quality score and the savings; its always-on
//     dashboard server is switched off (W1, below). An earlier install of the original is switched off (not removed)
//     so hooks never run twice.
// The option "limitsInApp" lists the bar service's /quota as a usage limit source in T3 Code's own settings
// (limit-source.mjs), so those limits also show in T3 Code's own usage views; off by default. The option, the switch
// and the check's button add it; a start only moves it to the current port, so a source the user removed or switched
// off in T3 Code stays that way.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { blocked, inspect, nudgeLimitSource, syncLimitSource } from './limit-source.mjs'
import { ownLinux } from '../../extensions/platform.mjs'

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
  const outcome = reportLimits(await syncLimitSource({ mode: effective, t3Home: ctx.paths.base }))
  if (outcome.result === 'written' && limitTimings.confirmMs) {
    setTimeout(() => {
      // A newer change looks after itself.
      if (generation !== limitGeneration) return
      void syncLimitSource({ mode: effective, t3Home: ctx.paths.base }).then(reportLimits)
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
      void nudgeLimitSource({ t3Home: ctx.paths.base, gapMs: limitTimings.gapMs, stillWanted: () => wantsLimitSource(ctx) }).then(reportLimits)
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

/** ~/.void/void/marketplace: Void Code's Claude Code marketplace with our copy, refreshed when Void Code brings a new one. */
async function prepareMarketplace(ctx) {
  const root = ctx.marketplace.root()
  const target = path.join(root, 'plugins', 'token-optimizer')
  const stamp = path.join(target, 'VENDOR.json')
  const current = ctx.readJson(stamp)
  if (!current || current.commit !== VENDOR.commit || current.version !== VENDOR.version || current.copied !== VENDOR.copied) {
    // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut.
    await fs.promises.rm(target, { recursive: true, force: true })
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
async function carryOverData(ctx, op) {
  const data = path.join(ctx.paths.claude, 'plugins', 'data')
  const from = path.join(data, 'token-optimizer-alexgreensh-token-optimizer')
  const to = path.join(data, `token-optimizer-${MARKETPLACE}`)
  if (!fs.existsSync(from) || fs.existsSync(to)) return
  op.progress({ en: 'Copying your Token Optimizer history…', de: 'Dein bisheriger Token-Optimizer-Verlauf wird übernommen…' })
  // Not cpSync: in Node 24.13 it ends the whole program without a word when an umlaut is in the path.
  await fs.promises.cp(from, to, { recursive: true, errorOnExist: false, force: false })
  op.log(`copied ${from} -> ${to}`)
}

function pythonDirs(executable) {
  const dir = path.dirname(executable)
  return process.platform === 'win32' ? [dir, path.join(dir, 'Scripts')] : [dir]
}

/** The row for Python. Void Code installs it on Windows; on Linux every system has its own way, so the user does. */
export function pythonCheck({ text: t }, python, system) {
  const row = { id: 'python', icon: 'python', required: true, title: t('Helper program', 'Hilfsprogramm'), state: python ? 'ok' : 'missing' }
  const found = python ? { detail: t('Installed.', 'Installiert.'), tech: t(`Python ${python.version}: ${python.executable}`, `Python ${python.version}: ${python.executable}`), action: null } : null
  if (ownLinux(system)) {
    return {
      ...row,
      description: t('Token Optimizer needs a free helper program on this PC.', 'Token Optimizer braucht ein kostenloses Hilfsprogramm auf diesem PC.'),
      ...(found ?? {
        detail: t('Python 3 is missing. Install it with your package manager.', 'Python 3 fehlt. Installiere es über deine Paketverwaltung.'),
        tech: t('Needs Python 3.9 or newer.', 'Braucht Python 3.9 oder neuer.'),
        action: null,
      }),
    }
  }
  return {
    ...row,
    description: t(
      'Token Optimizer needs a free helper program on this PC. Void Code installs it for you.',
      'Token Optimizer braucht ein kostenloses Hilfsprogramm auf diesem PC. Void Code installiert es für dich.',
    ),
    ...(found ?? {
      detail: t('Not on this PC yet.', 'Noch nicht auf diesem PC.'),
      tech: t('Needs Python 3.9 or newer; Void Code installs Python 3.12 with winget.', 'Braucht Python 3.9 oder neuer; Void Code installiert Python 3.12 mit winget.'),
      action: (system?.platform ?? process.platform) === 'win32' ? 'install-python' : null,
    }),
  }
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
// W1: Void Code shows the figures in its own bar, so the plugin's dashboard server, a job per account that runs all
// the time (a scheduled task on Windows, a LaunchAgent on macOS, a systemd user unit on Linux), goes. The plugin's
// own command does it: `setup-daemon --uninstall` removes the job and writes the sticky opt-out `daemon_disabled`,
// so its SessionStart self-heal never sets the server up again (_measure/daemon.py, setup_daemon). Opening the
// dashboard once on request (`measure.py dashboard`) stays possible; it needs no server.
// The job is read here, read-only, to see whose it is: only a job that runs from a data folder of this Claude folder
// is removed. The plugin cannot tell that itself: it counts every path under the Claude folder as its own
// (_scheduler_job_points_elsewhere in _measure/runtime.py).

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
 * What the removal runs on; tests swap it. portWaitMs: how long the server may take to let go of the dashboard port
 * once its job is removed. testCopy: a copy of the app started next to the user's own for a test (it gets its own port
 * block, tools/lib/isolated-app.mjs); scheduled tasks belong to the Windows account, so a test copy never removes one.
 */
export const retireSystem = {
  platform: process.platform,
  env: process.env,
  portFree,
  port: DASHBOARD_PORT,
  portWaitMs: 15_000,
  portPollMs: 500,
  testCopy: () => Boolean(process.env.VOID_PORT_BASE),
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Waits until the dashboard port is free; false when it is still taken after portWaitMs. */
async function waitForDashboardPort() {
  const { port, portWaitMs, portPollMs } = retireSystem
  const deadline = Date.now() + portWaitMs
  for (;;) {
    if (await retireSystem.portFree(port)) return true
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
export async function dashboardJobPaths(ctx, { platform = retireSystem.platform, env = retireSystem.env } = {}) {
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
export function dashboardJobOwner(ctx, jobPaths, platform = retireSystem.platform) {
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
// still registered in Claude Code; for an original that was removed, the plugin would fall back to our folder
// (plugin_env.resolve_plugin_data_dir).
const pinnedEnv = (ctx, installPath, marketplace) => ({
  ...measureEnv(ctx, installPath, marketplace),
  TOKEN_OPTIMIZER_PLUGIN_DATA: pluginData(ctx, marketplace),
})

const optedOut = (ctx, marketplace) => ctx.readJson(path.join(pluginData(ctx, marketplace), 'config', 'config.json'), {})?.daemon_disabled === true
// A real folder, not a link: the plugin refuses anything else and would fall back to our folder (see pinnedEnv).
const realFolder = dir => {
  try {
    return fs.lstatSync(dir).isDirectory()
  } catch {
    return false
  }
}

let retireQueue = Promise.resolve()

/**
 * Removes the dashboard server and keeps it from coming back. Both steps run our own copy of measure.py with
 * `setup-daemon --uninstall --this-install-only` (only Claude's job and only that data folder's files, never another
 * runtime's job): first for the original's data folder when there is one (its job, its opt-out), then for ours (our
 * job, our opt-out). Nothing runs when the job is someone else's, in a test copy (it only reports), or when everything
 * is already gone. One removal at a time; never throws. Returns what happened, for the log and the tests.
 */
export function retireDashboard(ctx, plugins, { log = () => {}, progress = () => {} } = {}) {
  const run = retireQueue.then(() => retire(ctx, plugins, log, progress)).catch(error => {
    log(`dashboard server: removal failed: ${error?.message ?? error}`)
    return 'failed'
  })
  retireQueue = run
  return run
}

async function retire(ctx, { ours } = {}, log, progress) {
  const { platform } = retireSystem
  const owner = dashboardJobOwner(ctx, await dashboardJobPaths(ctx), platform)
  const originalData = pluginData(ctx, ORIGINAL_MARKETPLACE)
  const originalOpen = realFolder(originalData) && (owner === 'original' || !optedOut(ctx, ORIGINAL_MARKETPLACE))
  const oursOpen = owner !== null || !optedOut(ctx, MARKETPLACE)
  if (owner === 'other') {
    log(`dashboard server: the scheduled job runs from outside this Claude folder; it is not this installation's, so it stays`)
    return 'not-ours'
  }
  if (!originalOpen && !oursOpen) return 'gone'
  if (retireSystem.testCopy()) {
    log(`dashboard server: a test copy leaves the job alone (job: ${owner ?? 'none'}, would switch it off)`)
    return 'test-copy'
  }
  if (!ours?.installPath) return 'ours-not-installed'
  const python = await ctx.findPython()
  if (!python) return 'no-python'
  progress({ en: 'Switching off the dashboard server…', de: 'Der Dashboard-Dienst wird abgeschaltet…' })
  const script = measurePy(ours.installPath)
  const step = marketplace =>
    ctx.run(python.executable, [script, 'setup-daemon', '--uninstall', '--this-install-only'], {
      env: pinnedEnv(ctx, ours.installPath, marketplace),
      timeoutMs: 120_000,
      onLine: log,
    })
  if (originalOpen) {
    const r = await step(ORIGINAL_MARKETPLACE)
    log(`dashboard server: the original's data folder: exit ${r?.code}`)
  }
  const r = await step(MARKETPLACE)
  log(`dashboard server: the Void edition's data folder: exit ${r?.code}`)
  const after = dashboardJobOwner(ctx, await dashboardJobPaths(ctx), platform)
  if (after === 'ours' || after === 'original') {
    log('dashboard server: the scheduled job is still there; the next start tries again')
    return 'remove-failed'
  }
  if (!optedOut(ctx, MARKETPLACE)) {
    log('dashboard server: the job is gone, but the opt-out was not written; the next start tries again')
    return 'opt-out-missing'
  }
  if (owner !== null && !(await waitForDashboardPort())) {
    log(`dashboard server: port ${retireSystem.port} is still in use; it frees up when that server stops`)
  }
  log('dashboard server: removed; Token Optimizer will not set it up again')
  return 'removed'
}

let autoRetire = null
// Outcomes the user can change within the same app start (Python installed, our copy set up) are tried again by the
// next checks, and so is a removal that did not finish; everything else is settled for this start.
const RETRY_LATER = new Set(['no-python', 'ours-not-installed', 'remove-failed', 'opt-out-missing', 'failed'])

/** Once per app start, from the first checks that know the plugins: in the background, never fatal; logged. */
export function autoRetireDashboard(ctx, plugins) {
  if (!autoRetire) {
    const run = retireDashboard(ctx, plugins, { log: line => console.log(`[void] token-optimizer: ${line}`) })
    autoRetire = run
    run.then(result => {
      if (RETRY_LATER.has(result) && autoRetire === run) autoRetire = null
    })
  }
  return autoRetire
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
  const state = blocked({ t3Home: ctx.paths.base }) ?? inspect({ t3Home: ctx.paths.base })
  switch (state) {
    case 'present':
      return { ...base, state: 'ok', detail: t('Listed under Settings → Agents → Providers → Usage providers.', 'Unter Einstellungen → Agenten → Anbieter → Nutzungsanbieter eingetragen.') }
    case 'duplicate':
      return { ...base, state: 'ok', detail: t('You added this source yourself already; Void Code adds no second one.', 'Du hast diese Quelle schon selbst eingetragen; Void Code trägt keine zweite ein.') }
    case 'off':
      return { ...base, state: 'warning', action: 'add-limits-source', detail: t('Switched off under Settings → Agents → Providers → Usage providers. Void Code leaves it that way until you restore it.', 'Unter Einstellungen → Agenten → Anbieter → Nutzungsanbieter ausgeschaltet. Void Code lässt das so, bis du sie wiederherstellst.') }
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

export default {
  version: MANIFEST.version,

  async start(ctx) {
    const { startBridge } = await import('./bridge.mjs')
    const bar = startBridge({ enabled: ctx.enabled })
    await syncLimits(ctx, 'repair')
    watchFirstRead(ctx, bar)
    // A Python found in a folder this server's PATH misses (a fresh install) is handed to every Claude thread. In the
    // background: the other extensions start after this one and need not wait for a slow Python.
    void ctx.findPython().then(python => {
      if (python) pythonDirs(python.executable).forEach(ctx.addToPath)
    }, () => {})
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
        en: 'Shows limits that only Void Code can read, such as those of Codex, on the Usage page and in the thread details too. For this it enters itself as a usage provider (Settings → Agents → Providers). Switch it off before you uninstall Void Code, so that no empty entry stays behind.',
        de: 'Zeigt Limits, die nur Void Code lesen kann, etwa die von Codex, auch auf der Seite „Nutzung“ und in den Thread-Details. Dafür trägt es sich als Nutzungsanbieter ein (Einstellungen → Agenten → Anbieter). Schalte es aus, bevor du Void Code deinstallierst, damit kein leerer Eintrag zurückbleibt.',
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
    checks.push(pythonCheck(ctx, python))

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
          'Claude is not set up in Void Code yet (Settings → Agents → Providers). The bar works without it.',
          'Claude ist in Void Code noch nicht eingerichtet (Einstellungen → Agenten → Anbieter). Die Leiste läuft auch ohne.',
        ),
      })
    } else {
      const { ours, original } = await claudePlugins(ctx, claude)
      // W1: the dashboard server goes (once per start, in the background). The host checks switched-off extensions too;
      // those leave the system alone.
      if (ctx.enabled()) void autoRetireDashboard(ctx, { ours, original })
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
      available: () => !ownLinux(),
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
        await prepareMarketplace(ctx)
        op.progress({ en: 'Connecting it to Claude…', de: 'Wird mit Claude verbunden…' })
        await ctx.marketplace.ensureInClaude(claude, line => op.log(line))
        await carryOverData(ctx, op)
        op.progress({ en: 'Installing Token Optimizer…', de: 'Token Optimizer wird installiert…' })
        const before = await claudePlugins(ctx, claude)
        if (!before.ours) await claudeJson(ctx, op, claude, ['plugin', 'install', OURS, '--scope', 'user'])
        else if (before.ours.version !== MANIFEST.version) await claudeJson(ctx, op, claude, ['plugin', 'update', OURS])
        if (before.ours?.enabled === false) await claudeJson(ctx, op, claude, ['plugin', 'enable', OURS])
        if (before.original && before.original.enabled !== false) {
          op.progress({ en: 'Switching off the version from GitHub…', de: 'Die Fassung von GitHub wird ausgeschaltet…' })
          await claudeJson(ctx, op, claude, ['plugin', 'disable', ORIGINAL])
        }
        await retireDashboard(ctx, await claudePlugins(ctx, claude), { log: line => op.log(line), progress: message => op.progress(message) })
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

    'remove-plugin': {
      label: { en: 'Remove', de: 'Entfernen' },
      title: { en: 'Remove from Claude', de: 'Aus Claude entfernen' },
      description: { en: 'Its history stays on this computer, and the bar keeps working.', de: 'Sein Verlauf bleibt auf diesem Computer, und die Leiste läuft weiter.' },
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
