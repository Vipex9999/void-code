// Token Optimizer, W1: the plugin's always-on dashboard server goes and stays gone, but only this installation's.
// Everything here is fake: temp folders, a fake ctx.run for schtasks and measure.py, and for the plugin's own command a
// Python run in which every way to start a program is blocked (fixtures/fake-schtasks.py). Nothing touches the machine.
//   node --test void/tests/token-optimizer-dashboard.test.mjs
import './lib/isolate.mjs'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const FEATURE = path.join(import.meta.dirname, '..', 'features', 'token-optimizer')
const EXTENSION = pathToFileURL(path.join(FEATURE, 'extension.mjs')).href
const VERSION = JSON.parse(fs.readFileSync(path.join(FEATURE, 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')).version
let fresh = 0
// A new copy of the module each time: the once-per-start guard and the queue live in the module.
async function load({ testCopy = false } = {}) {
  const mod = await import(`${EXTENSION}?dashboard-${++fresh}`)
  Object.assign(mod.retireSystem, { platform: 'win32', env: {}, portFree: async () => true, portWaitMs: 0, portPollMs: 0, testCopy: () => testCopy })
  return mod
}

const roots = []
after(() => roots.forEach(root => fs.rmSync(root, { recursive: true, force: true })))

const ORIGINAL_ID = 'token-optimizer@alexgreensh-token-optimizer'
const OURS_ID = 'token-optimizer@void-code'
const UNINSTALL = 'setup-daemon --uninstall --this-install-only'

function machine({ job = 'ours', originalData = true, uninstallCode = 0, removes = true, writesOptOut = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-to-dashboard-'))
  roots.push(root)
  const claude = path.join(root, '.claude')
  const data = name => path.join(claude, 'plugins', 'data', `token-optimizer-${name}`)
  fs.mkdirSync(path.join(data('void-code'), 'data'), { recursive: true })
  if (originalData) fs.mkdirSync(path.join(data('alexgreensh-token-optimizer'), 'data'), { recursive: true })
  const server = { original: path.join(data('alexgreensh-token-optimizer'), 'data', 'dashboard-server.py'), ours: path.join(data('void-code'), 'data', 'dashboard-server.py') }
  const state = { job, calls: [], queries: 0 }
  const taskXml = owner =>
    `<?xml version="1.0" encoding="UTF-16"?>\r\n<Task><Actions Context="Author"><Exec>\r\n` +
    `<Command>C:\\Python311\\pythonw.exe</Command>\r\n<Arguments>"${server[owner]}"</Arguments>\r\n</Exec></Actions></Task>\r\n`
  const ctx = {
    paths: { claude, home: root },
    text: (en, de) => ({ en, de }),
    enabled: () => true,
    option: () => false,
    addToPath: () => {},
    readJson(file, fallback = null) {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'))
      } catch {
        return fallback
      }
    },
    findClaude: () => 'claude',
    findPython: async () => ({ executable: 'python', version: '3.12.0' }),
    async run(command, args, options = {}) {
      state.calls.push({ command, args, env: options.env })
      if (command === 'schtasks') {
        // Only ever asked, never told: the plugin's own command removes the job.
        assert.deepEqual(args.slice(0, 1), ['/Query'])
        state.queries++
        if (state.schtasks) return state.schtasks(args)
        return state.job ? { code: 0, stdout: taskXml(state.job), stderr: '' } : { code: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.' }
      }
      if (command === 'claude') {
        if (args[1] === 'disable') {
          state.plugins = (state.plugins ?? []).map(p => (p.id === args[2] ? { ...p, enabled: false } : p))
          return { code: 0, stdout: JSON.stringify({ outcome: 'ok' }), stderr: '' }
        }
        return { code: 0, stdout: JSON.stringify(state.plugins ?? []), stderr: '' }
      }
      const verb = args.slice(1).join(' ')
      if (verb === 'doctor --json') return { code: 0, stdout: JSON.stringify({ score: 1, total: 1, checks: [] }), stderr: '' }
      if (verb === UNINSTALL) {
        if (removes) state.job = null
        if (writesOptOut) {
          const config = path.join(options.env.TOKEN_OPTIMIZER_PLUGIN_DATA, 'config')
          fs.mkdirSync(config, { recursive: true })
          fs.writeFileSync(path.join(config, 'config.json'), JSON.stringify({ daemon_disabled: true }))
        }
        return { code: uninstallCode, stdout: '', stderr: '' }
      }
      throw new Error(`unexpected run: ${command} ${args.join(' ')}`)
    },
  }
  // Which data folder each uninstall was pinned to.
  const steps = () => state.calls.filter(c => c.args.includes('setup-daemon')).map(c => path.basename(c.env.TOKEN_OPTIMIZER_PLUGIN_DATA).replace('token-optimizer-', ''))
  const optOut = name => ctx.readJson(path.join(data(name), 'config', 'config.json'), {})?.daemon_disabled === true
  return { root, ctx, state, data, steps, optOut }
}

const plugins = { ours: { id: OURS_ID, version: VERSION, installPath: '/plugins/void', enabled: true }, original: { id: ORIGINAL_ID, version: '5', installPath: '/plugins/original', enabled: false } }

test('our job goes: both data folders get the plugin\'s own uninstall, pinned, and the opt-out', async () => {
  const mod = await load()
  const m = machine()
  const lines = []
  assert.equal(await mod.retireDashboard(m.ctx, plugins, { log: line => lines.push(line) }), 'removed')
  assert.deepEqual(m.steps(), ['alexgreensh-token-optimizer', 'void-code'])
  const [first, second] = m.state.calls.filter(c => c.args.includes('setup-daemon'))
  // Our own measure.py runs both steps, Claude's job only, with the data folder pinned.
  assert.equal(first.args[0], path.join('/plugins/void', 'skills', 'token-optimizer', 'scripts', 'measure.py'))
  assert.deepEqual(first.args.slice(1), ['setup-daemon', '--uninstall', '--this-install-only'])
  assert.equal(first.env.CLAUDE_PLUGIN_DATA, m.data('alexgreensh-token-optimizer'))
  assert.equal(second.env.TOKEN_OPTIMIZER_PLUGIN_DATA, m.data('void-code'))
  assert.equal(second.env.TOKEN_OPTIMIZER_RUNTIME, 'claude')
  assert.equal(m.state.job, null)
  assert.ok(m.optOut('void-code') && m.optOut('alexgreensh-token-optimizer'))
  assert.ok(lines.some(line => /will not set it up again/.test(line)))
})

test('the original\'s job goes the same way, also when the original was removed from Claude Code', async () => {
  const mod = await load()
  const m = machine({ job: 'original' })
  assert.equal(await mod.retireDashboard(m.ctx, { ours: plugins.ours, original: null }), 'removed')
  assert.deepEqual(m.steps(), ['alexgreensh-token-optimizer', 'void-code'])
  assert.equal(m.state.job, null)
})

test('no job yet: the opt-out is still written, so the plugin never sets one up', async () => {
  const mod = await load()
  const m = machine({ job: null, originalData: false })
  assert.equal(await mod.retireDashboard(m.ctx, plugins), 'removed')
  assert.deepEqual(m.steps(), ['void-code'])
  assert.ok(m.optOut('void-code'))
})

test('once everything is gone nothing runs again', async () => {
  const mod = await load()
  const m = machine()
  assert.equal(await mod.retireDashboard(m.ctx, plugins), 'removed')
  assert.equal(await mod.retireDashboard(m.ctx, plugins), 'gone')
  assert.deepEqual(m.steps(), ['alexgreensh-token-optimizer', 'void-code'])
  // An original data folder with its opt-out written needs nothing either.
  const n = machine({ job: null })
  for (const name of ['void-code', 'alexgreensh-token-optimizer']) {
    fs.mkdirSync(path.join(n.data(name), 'config'), { recursive: true })
    fs.writeFileSync(path.join(n.data(name), 'config', 'config.json'), JSON.stringify({ daemon_disabled: true }))
  }
  assert.equal(await mod.retireDashboard(n.ctx, plugins), 'gone')
  assert.deepEqual(n.steps(), [])
})

test('a job that runs from outside this Claude folder is not this installation\'s and stays', async () => {
  const mod = await load()
  const m = machine()
  m.state.schtasks = () => ({ code: 0, stdout: '<Task><Command>C:\\Python311\\pythonw.exe</Command><Arguments>"D:\\elsewhere\\dashboard-server.py"</Arguments></Task>', stderr: '' })
  const lines = []
  assert.equal(await mod.retireDashboard(m.ctx, plugins, { log: line => lines.push(line) }), 'not-ours')
  assert.deepEqual(m.steps(), [])
  assert.ok(lines.some(line => /not this installation's/.test(line)))
})

test('a test copy only reports, even for a job of its own Claude folder', async () => {
  const mod = await load({ testCopy: true })
  for (const job of ['ours', 'original', null]) {
    const m = machine({ job })
    const lines = []
    assert.equal(await mod.retireDashboard(m.ctx, plugins, { log: line => lines.push(line) }), 'test-copy')
    assert.deepEqual(m.steps(), [])
    assert.ok(lines.some(line => /test copy leaves the job alone/.test(line)))
  }
  // Without the tools' port block the module sees the user's own app.
  const real = await import(`${EXTENSION}?dashboard-real-${++fresh}`)
  const before = process.env.VOID_PORT_BASE
  try {
    process.env.VOID_PORT_BASE = '41230'
    assert.equal(real.retireSystem.testCopy(), true)
    delete process.env.VOID_PORT_BASE
    assert.equal(real.retireSystem.testCopy(), false)
  } finally {
    if (before === undefined) delete process.env.VOID_PORT_BASE
    else process.env.VOID_PORT_BASE = before
  }
})

test('schtasks missing, failing or throwing never breaks anything', async () => {
  const mod = await load()
  for (const answer of [
    () => ({ code: null, missing: true, stdout: '', stderr: 'spawn schtasks ENOENT' }),
    () => ({ code: 1, stdout: '', stderr: 'ERROR: Access is denied.' }),
    () => ({ code: 0, stdout: 'not xml at all', stderr: '' }),
    () => {
      throw new Error('boom')
    },
  ]) {
    const m = machine({ originalData: false })
    m.state.schtasks = answer
    // No job to be seen: only the opt-out, through the plugin's command.
    assert.equal(await mod.retireDashboard(m.ctx, plugins), 'removed')
    assert.deepEqual(m.steps(), ['void-code'])
  }
})

test('a removal that does not finish is logged, not thrown, and tried again by the next checks', async () => {
  const mod = await load()
  const stuck = machine({ removes: false, uninstallCode: 1 })
  const lines = []
  assert.equal(await mod.retireDashboard(stuck.ctx, plugins, { log: line => lines.push(line) }), 'remove-failed')
  assert.ok(lines.some(line => /still there/.test(line)))
  const noOptOut = machine({ writesOptOut: false })
  assert.equal(await mod.retireDashboard(noOptOut.ctx, plugins), 'opt-out-missing')
  const python = machine()
  python.ctx.findPython = async () => null
  assert.equal(await mod.retireDashboard(python.ctx, plugins), 'no-python')
  assert.equal(await mod.retireDashboard(python.ctx, { ours: null }), 'ours-not-installed')
  assert.deepEqual(python.steps(), [])
})

test('two removals at once run one after the other; the second finds nothing left', async () => {
  const mod = await load()
  const m = machine()
  assert.deepEqual(await Promise.all([mod.retireDashboard(m.ctx, plugins), mod.retireDashboard(m.ctx, plugins)]), ['removed', 'gone'])
})

// The removal runs in the background; wait until it has settled (bounded, so a missing start fails instead of hanging).
async function settle(m, calls) {
  for (let i = 0; i < 40 && m.steps().length < calls; i++) await new Promise(resolve => setTimeout(resolve, 5))
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
}

test('the checks remove it on their own, at most once per app start', async () => {
  const mod = await load()
  const m = machine()
  m.state.plugins = [plugins.ours, plugins.original]
  await mod.default.checks(m.ctx)
  await settle(m, 2)
  assert.deepEqual(m.steps(), ['alexgreensh-token-optimizer', 'void-code'])
  // The plugin set it up again behind our back: the next app start removes it, this one does not.
  m.state.job = 'ours'
  await mod.default.checks(m.ctx)
  await settle(m, 4)
  assert.deepEqual(m.steps(), ['alexgreensh-token-optimizer', 'void-code'])
})

test('the checks of a switched-off extension leave the dashboard server alone', async () => {
  const mod = await load()
  const m = machine()
  m.state.plugins = [plugins.ours, plugins.original]
  m.ctx.enabled = () => false
  await mod.default.checks(m.ctx)
  await settle(m, 1)
  assert.equal(m.state.queries, 0)
  assert.equal(m.state.job, 'ours')
})

test('an outcome the user can still change is tried again by the next checks', async () => {
  const mod = await load()
  const m = machine()
  m.state.plugins = [plugins.ours, plugins.original]
  const python = m.ctx.findPython
  m.ctx.findPython = async () => null
  await mod.default.checks(m.ctx)
  await settle(m, 1)
  assert.deepEqual(m.steps(), [])
  m.ctx.findPython = python
  await mod.default.checks(m.ctx)
  await settle(m, 2)
  assert.deepEqual(m.steps(), ['alexgreensh-token-optimizer', 'void-code'])
})

test('"Set up" switches the original off, then removes the dashboard server with the plugin state read again', async () => {
  const mod = await load()
  const m = machine({ job: 'original' })
  m.state.plugins = [plugins.ours, { ...plugins.original, enabled: true }]
  const market = path.join(m.root, 'marketplace')
  Object.assign(m.ctx, {
    marketplace: { root: () => market, put: () => {}, ensureInClaude: async () => {} },
    copyFolder: (from, to) => fs.mkdirSync(to, { recursive: true }),
  })
  await mod.default.actions['install-plugin'].run(m.ctx, { log: () => {}, progress: () => {} })
  assert.ok(m.state.calls.some(c => c.command === 'claude' && c.args.join(' ') === `plugin disable ${ORIGINAL_ID} --json`))
  assert.deepEqual(m.steps(), ['alexgreensh-token-optimizer', 'void-code'])
  assert.equal(m.state.job, null)
  // No dashboard button any more: the bar and its details show the figures.
  assert.equal(mod.default.actions['open-dashboard'], undefined)
})

test('after the job is gone it waits for the dashboard port, and only logs when it stays taken', async () => {
  const mod = await load()
  const m = machine()
  const probes = []
  Object.assign(mod.retireSystem, {
    portWaitMs: 60_000,
    portFree: async port => {
      probes.push({ port, steps: m.steps().length })
      return probes.length >= 2
    },
  })
  assert.equal(await mod.retireDashboard(m.ctx, plugins), 'removed')
  assert.ok(probes.length === 2 && probes.every(p => p.port === 24842 && p.steps === 2))
  const busy = machine()
  Object.assign(mod.retireSystem, { portWaitMs: 0, portFree: async () => false })
  const lines = []
  assert.equal(await mod.retireDashboard(busy.ctx, plugins, { log: line => lines.push(line) }), 'removed')
  assert.ok(lines.some(line => /port 24842 is still in use/.test(line)))
})

test('whose job: letter case on Windows and a Claude folder that is a link', async () => {
  const mod = await load()
  const m = machine()
  const server = path.join(m.data('alexgreensh-token-optimizer'), 'data', 'dashboard-server.py')
  assert.equal(mod.dashboardJobOwner(m.ctx, [server.toUpperCase()], 'win32'), 'original')
  assert.equal(mod.dashboardJobOwner(m.ctx, [path.join(m.root, 'elsewhere', 'dashboard-server.py')], 'win32'), 'other')

  // ~/.claude is a link (a junction on Windows, no admin needed); the job names the real folder.
  const real = path.join(m.root, 'dotfiles', 'claude')
  fs.mkdirSync(path.dirname(real), { recursive: true })
  fs.renameSync(m.ctx.paths.claude, real)
  fs.symlinkSync(real, m.ctx.paths.claude, 'junction')
  const realServer = path.join(fs.realpathSync.native(real), 'plugins', 'data', 'token-optimizer-alexgreensh-token-optimizer', 'data', 'dashboard-server.py')
  const platform = process.platform === 'win32' ? 'win32' : 'linux'
  assert.equal(mod.dashboardJobOwner(m.ctx, [realServer], platform), 'original')
  const ours = path.join(fs.realpathSync.native(real), 'plugins', 'data', 'token-optimizer-void-code', 'data', 'dashboard-server.py')
  assert.equal(mod.dashboardJobOwner(m.ctx, [ours], platform), 'ours')
})

test('macOS and Linux: the job is read from the LaunchAgent plist and the systemd user unit', async () => {
  const mod = await load()
  const m = machine()
  const original = path.join(m.data('alexgreensh-token-optimizer'), 'data')
  const agents = path.join(m.root, 'Library', 'LaunchAgents')
  fs.mkdirSync(agents, { recursive: true })
  fs.writeFileSync(
    path.join(agents, 'com.token-optimizer.dashboard.plist'),
    `<plist version="1.0"><dict><key>ProgramArguments</key><array><string>/usr/bin/python3</string><string>${path.join(original, 'dashboard-server.py')}</string></array>` +
      `<key>EnvironmentVariables</key><dict><key>PATH</key><string>${path.join(m.data('void-code'), 'bin')}</string></dict>` +
      `<key>StandardOutPath</key><string>${path.join(original, 'logs', 'stdout.log')}</string></dict></plist>`,
  )
  const mac = await mod.dashboardJobPaths(m.ctx, { platform: 'darwin' })
  // Not the interpreter, not the environment: a PATH naming our folder must not make the original's job ours.
  assert.deepEqual(mac, [path.join(original, 'dashboard-server.py'), path.join(original, 'logs', 'stdout.log')])
  assert.equal(mod.dashboardJobOwner(m.ctx, mac, 'darwin'), 'original')

  const config = path.join(m.root, 'xdg')
  fs.mkdirSync(path.join(config, 'systemd', 'user'), { recursive: true })
  fs.writeFileSync(
    path.join(config, 'systemd', 'user', 'token-optimizer-dashboard.service'),
    `[Service]\nExecStart="${path.join(original, 'dashboard-launcher.sh')}"\nStandardOutput=append:${path.join(original, 'logs')}/stdout.log\nRestart=on-failure\n`,
  )
  const linux = await mod.dashboardJobPaths(m.ctx, { platform: 'linux', env: { XDG_CONFIG_HOME: config } })
  assert.deepEqual(linux, [path.join(original, 'dashboard-launcher.sh'), `${path.join(original, 'logs')}/stdout.log`])
  assert.equal(mod.dashboardJobOwner(m.ctx, linux, 'linux'), 'original')
  assert.deepEqual(await mod.dashboardJobPaths(m.ctx, { platform: 'linux', env: {} }), [])
  assert.equal(mod.dashboardJobOwner(m.ctx, [], 'linux'), null)
})

// ---- the plugin's own command, with schtasks faked ----

const PYTHON = ['python3', 'python'].find(cmd => spawnSync(cmd, ['--version'], { encoding: 'utf8' }).status === 0) ?? null
const SCRIPTS = path.join(FEATURE, 'plugin', 'skills', 'token-optimizer', 'scripts')

function pluginUninstall({ realHome }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-to-schtasks-'))
  roots.push(root)
  const data = path.join(root, '.claude', 'plugins', 'data', 'token-optimizer-void-code')
  fs.mkdirSync(path.join(data, 'data'), { recursive: true })
  const out = path.join(root, 'result.json')
  // Only what the plugin needs: a throwaway home and data folder, nothing of the machine's own setup.
  const env = {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT ?? '',
    HOME: root,
    USERPROFILE: root,
    CLAUDE_CONFIG_DIR: path.join(root, '.claude'),
    CLAUDE_PLUGIN_ROOT: path.join(FEATURE, 'plugin'),
    CLAUDE_PLUGIN_DATA: data,
    TOKEN_OPTIMIZER_PLUGIN_DATA: data,
    TOKEN_OPTIMIZER_RUNTIME: 'claude',
    PYTHONUTF8: '1',
    // No __pycache__ left in the shipped plugin.
    PYTHONDONTWRITEBYTECODE: '1',
  }
  const r = spawnSync(PYTHON, [path.join(import.meta.dirname, 'fixtures', 'fake-schtasks.py'), SCRIPTS, out, ...(realHome ? ['real-home'] : [])], { env, encoding: 'utf8', timeout: 120_000 })
  assert.equal(r.status, 0, r.stderr)
  const config = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(data, 'config', 'config.json'), 'utf8'))
    } catch {
      return {}
    }
  })()
  return { ...JSON.parse(fs.readFileSync(out, 'utf8')), config }
}

// With the plugin's own guard switched off, only process blocking stands between this test and the account's scheduler:
// so it runs only where no real scheduled task can exist (Linux, or a throwaway GitHub runner), never on a user's PC.
const NO_REAL_TASKS = process.platform !== 'win32' || process.env.GITHUB_ACTIONS === 'true'

test('the plugin\'s own uninstall ends and deletes only Claude\'s scheduled task and writes the opt-out', { skip: !PYTHON ? 'no Python here' : !NO_REAL_TASKS ? 'runs on Linux or GitHub only' : false }, () => {
  const { code, calls, config } = pluginUninstall({ realHome: true })
  assert.equal(code, 0)
  assert.deepEqual(calls, [
    ['schtasks', '/End', '/TN', 'TokenOptimizerDashboard'],
    ['schtasks', '/Delete', '/TN', 'TokenOptimizerDashboard', '/F'],
  ])
  assert.equal(config.daemon_disabled, true)
})

test('from a home that is not the account\'s (a test copy) the plugin itself refuses to touch the scheduler', { skip: PYTHON ? false : 'no Python here' }, () => {
  const { code, calls } = pluginUninstall({ realHome: false })
  assert.equal(code, 1)
  assert.deepEqual(calls, [])
})
