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

/**
 * The original's dashboard server (a scheduled task on Windows) keeps serving the original's data after
 * the switch. When it belongs to the original in this Claude folder, it is handed over to our copy.
 * Never fatal: our copy's own start-up check brings the dashboard server back on its own as well.
 */
async function moveDashboardDaemon(ctx, op, claude, original) {
  const python = await ctx.findPython()
  const { ours } = await claudePlugins(ctx, claude)
  if (!python || !ours?.installPath || !original?.installPath) return
  const report = await doctor(ctx, python, ours.installPath)
  const row = report.checks?.find(c => c.name === 'Dashboard daemon')
  const target = /owned by another install:.*?->\s*(.+?dashboard-server\.py)/.exec(row?.detail ?? '')?.[1]
  const originalData = path.join(ctx.paths.claude, 'plugins', 'data', 'token-optimizer-alexgreensh-token-optimizer')
  if (!target || !path.resolve(target).toLowerCase().startsWith(originalData.toLowerCase() + path.sep)) return
  op.progress({ en: 'Moving the dashboard server to the Void edition…', de: 'Der Dashboard-Dienst zieht zur Void-Fassung um…' })
  const steps = [
    [measurePy(original.installPath), ['setup-daemon', '--uninstall', '--this-install-only'], measureEnv(ctx, original.installPath, 'alexgreensh-token-optimizer')],
    [measurePy(ours.installPath), ['setup-daemon'], measureEnv(ctx, ours.installPath, MARKETPLACE)],
  ]
  for (const [script, args, env] of steps) {
    const r = await ctx.run(python.executable, [script, ...args], { env, timeoutMs: 120_000, onLine: line => op.log(line) })
    if (r.code !== 0) {
      op.log(`dashboard server: ${args.join(' ')} exit ${r.code}; it comes back with the next Claude session`)
      return
    }
  }
}

/** Whether the usage limit source is in T3 Code's settings, for the checks (only while the option is on). */
function limitSourceCheck(ctx) {
  const t = ctx.text
  const base = {
    id: 'limits-source',
    icon: 'check',
    required: false,
    title: t('Limits in the usage views', 'Limits in den Nutzungsansichten'),
    description: t('Void Code as a usage source in the settings.', 'Void Code als Nutzungsquelle in den Einstellungen.'),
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
      return { ...base, state: 'warning', detail: t('Another usage source already uses the id "void-code"; nothing was changed.', 'Eine andere Nutzungsquelle hat schon die Kennung „void-code“; nichts wurde geändert.') }
    case 'unreadable':
      return { ...base, state: 'warning', detail: t('The settings file (userdata/settings.json) could not be read, so it was left as it is.', 'Die Einstellungsdatei (userdata/settings.json) ließ sich nicht lesen und bleibt deshalb, wie sie ist.') }
    case 'none':
      return { ...base, state: 'skipped', detail: t('T3 Code\'s data folder (userdata) was not found.', 'Der Datenordner von T3 Code (userdata) wurde nicht gefunden.') }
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
      title: t('Python', 'Python'),
      description: t("Token Optimizer's scripts run on Python 3.9 or newer.", 'Die Skripte des Token Optimizers laufen mit Python 3.9 oder neuer.'),
      state: python ? 'ok' : 'missing',
      detail: python ? t(`Python ${python.version}`, `Python ${python.version}`) : t('Not found on this computer.', 'Auf diesem Computer nicht gefunden.'),
      action: python || process.platform !== 'win32' ? null : 'install-python',
    })

    const claude = ctx.findClaude()
    const plugin = {
      id: 'plugin',
      icon: 'plugin',
      title: t('Token Optimizer in the Claude CLI', 'Token Optimizer in der Claude-CLI'),
      // Void Code's Claude threads run on the Claude CLI, which keeps its plugins in ~/.claude.
      description: t(
        "The edition that ships with Void Code, in the Claude CLI's folder (~/.claude). Your Claude threads run on it; it saves tokens and scores their quality.",
        'Die Fassung, die mit Void Code kommt, im Ordner der Claude-CLI (~/.claude). Darüber laufen deine Claude-Threads; sie spart Tokens und bewertet die Qualität.',
      ),
    }
    let installed = null
    if (!claude) {
      checks.push({
        ...plugin,
        required: false,
        state: 'skipped',
        detail: t(
          'The Claude CLI is not set up in Void Code yet (Settings → Providers). The bar works without it.',
          'Die Claude-CLI ist in Void Code noch nicht eingerichtet (Einstellungen → Anbieter). Die Leiste läuft auch ohne.',
        ),
      })
    } else {
      const { ours, original } = await claudePlugins(ctx, claude)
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
            ? t(`Void edition ${MANIFEST.version} is installed and turns on with this switch.`, `Void-Fassung ${MANIFEST.version} ist installiert und geht mit diesem Schalter an.`)
            : t(`Void edition ${MANIFEST.version} is active.`, `Void-Fassung ${MANIFEST.version} ist aktiv.`)
          : originalActive && !ours
            ? t(
                'The original from GitHub is active. Switch to the edition that ships with Void Code; your history is kept.',
                'Das Original von GitHub ist aktiv. Wechsle zur Fassung, die mit Void Code kommt; dein Verlauf bleibt erhalten.',
              )
            : ours && ours.version !== MANIFEST.version
              ? t(`Version ${ours.version} is installed; Void Code brings ${MANIFEST.version}.`, `Version ${ours.version} ist installiert; Void Code bringt ${MANIFEST.version} mit.`)
              : ours && ours.enabled === false
                ? t('Set up, but switched off in the Claude CLI.', 'Eingerichtet, aber in der Claude-CLI ausgeschaltet.')
                : originalActive
                  ? t('The original from GitHub is still on as well; hooks would run twice.', 'Das Original von GitHub ist zusätzlich noch an; die Hooks liefen doppelt.')
                  : t('Not set up in the Claude CLI yet.', 'Noch nicht in der Claude-CLI eingerichtet.'),
      })
    }

    const selftest = {
      id: 'selftest',
      icon: 'check',
      required: false,
      title: t('Self-test', 'Selbsttest'),
      description: t("Token Optimizer's own check of its hooks and data.", 'Die eigene Prüfung des Token Optimizers für seine Hooks und Daten.'),
    }
    if (!installed || !python) {
      checks.push({ ...selftest, state: 'skipped', detail: t('Runs once Token Optimizer is set up in the Claude CLI.', 'Läuft, sobald Token Optimizer in der Claude-CLI eingerichtet ist.') })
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
      label: { en: 'Install Python', de: 'Python installieren' },
      kind: 'primary',
      placement: 'check',
      async run(ctx, op) {
        op.progress({ en: 'Installing Python 3.12 with winget. Windows may ask for permission.', de: 'Python 3.12 wird mit winget installiert. Windows fragt eventuell nach.' })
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
            'winget is not available. Install Python 3.12 from python.org, then check again.',
            'winget ist nicht verfügbar. Installiere Python 3.12 von python.org und prüfe dann erneut.',
          )
        }
        const python = await ctx.findPython()
        if (!python) {
          throw userError(
            `Python could not be installed (winget exit ${r.code}). Install it from python.org, then check again.`,
            `Python ließ sich nicht installieren (winget Code ${r.code}). Installiere es von python.org und prüfe dann erneut.`,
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
        if (!claude) throw userError('The Claude CLI was not found.', 'Die Claude-CLI wurde nicht gefunden.')
        op.progress({ en: 'Preparing the Void edition…', de: 'Die Void-Fassung wird vorbereitet…' })
        prepareMarketplace(ctx)
        op.progress({ en: 'Adding it to the Claude CLI…', de: 'Sie wird in der Claude-CLI eingetragen…' })
        await ctx.marketplace.ensureInClaude(claude, line => op.log(line))
        carryOverData(ctx, op)
        op.progress({ en: 'Installing Token Optimizer…', de: 'Token Optimizer wird installiert…' })
        const before = await claudePlugins(ctx, claude)
        if (!before.ours) await claudeJson(ctx, op, claude, ['plugin', 'install', OURS, '--scope', 'user'])
        else if (before.ours.version !== MANIFEST.version) await claudeJson(ctx, op, claude, ['plugin', 'update', OURS])
        if (before.ours?.enabled === false) await claudeJson(ctx, op, claude, ['plugin', 'enable', OURS])
        if (before.original && before.original.enabled !== false) {
          op.progress({ en: 'Switching off the original…', de: 'Das Original wird ausgeschaltet…' })
          await claudeJson(ctx, op, claude, ['plugin', 'disable', ORIGINAL])
        }
        await moveDashboardDaemon(ctx, op, claude, before.original)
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
      label: { en: 'Remove from the Claude CLI', de: 'Aus der Claude-CLI entfernen' },
      kind: 'danger',
      confirm: {
        en: 'Remove Token Optimizer from the Claude CLI? Its history stays on this computer, and the bar keeps working.',
        de: 'Token Optimizer aus der Claude-CLI entfernen? Sein Verlauf bleibt auf diesem Computer, und die Leiste läuft weiter.',
      },
      available: view => view.checks.some(c => c.id === 'plugin' && c.facts?.installed),
      async run(ctx, op) {
        const claude = ctx.findClaude()
        if (!claude) throw userError('The Claude CLI was not found.', 'Die Claude-CLI wurde nicht gefunden.')
        op.progress({ en: 'Removing Token Optimizer from the Claude CLI…', de: 'Token Optimizer wird aus der Claude-CLI entfernt…' })
        const { ours } = await claudePlugins(ctx, claude)
        if (ours) await claudeJson(ctx, op, claude, ['plugin', 'uninstall', OURS])
      },
    },
  },
}
