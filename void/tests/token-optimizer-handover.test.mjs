// Token Optimizer: the dashboard server moves from the original's data folder to the Void edition.
// Everything here is fake: temp folders, a fake ctx.run for schtasks and measure.py. Nothing touches the machine.
//   node --test void/tests/token-optimizer-handover.test.mjs
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const EXTENSION = pathToFileURL(path.join(import.meta.dirname, '..', 'features', 'token-optimizer', 'extension.mjs')).href
const VERSION = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'features', 'token-optimizer', 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')).version
let fresh = 0
// A new copy of the module each time: the once-per-start guard and the queue live in the module.
async function load() {
  const mod = await import(`${EXTENSION}?handover-${++fresh}`)
  Object.assign(mod.handOverSystem, { platform: 'win32', env: {}, retryMs: 0 })
  return mod
}

const roots = []
after(() => roots.forEach(root => fs.rmSync(root, { recursive: true, force: true })))

const ORIGINAL_ID = 'token-optimizer@alexgreensh-token-optimizer'
const OURS_ID = 'token-optimizer@void-code'

function machine({ job = 'original', originalData = true, installFails = 0, uninstallCode = 0 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-to-handover-'))
  roots.push(root)
  const claude = path.join(root, '.claude')
  const data = name => path.join(claude, 'plugins', 'data', `token-optimizer-${name}`)
  fs.mkdirSync(path.join(data('void-code'), 'data'), { recursive: true })
  if (originalData) fs.mkdirSync(path.join(data('alexgreensh-token-optimizer'), 'data'), { recursive: true })
  const server = { original: path.join(data('alexgreensh-token-optimizer'), 'data', 'dashboard-server.py'), ours: path.join(data('void-code'), 'data', 'dashboard-server.py') }
  const state = { job, installFails, calls: [], queries: 0 }
  const taskXml = owner =>
    `<?xml version="1.0" encoding="UTF-16"?>\r\n<Task><Actions Context="Author"><Exec>\r\n` +
    `<Command>C:\\Python311\\pythonw.exe</Command>\r\n<Arguments>"${server[owner]}"</Arguments>\r\n</Exec></Actions></Task>\r\n`
  const ctx = {
    paths: { claude, home: root },
    text: (en, de) => ({ en, de }),
    enabled: () => true,
    addToPath: () => {},
    readJson: () => null,
    findClaude: () => 'claude',
    findPython: async () => ({ executable: 'python', version: '3.12.0' }),
    async run(command, args, options = {}) {
      state.calls.push({ command, args, env: options.env })
      if (command === 'schtasks') {
        state.queries++
        if (state.schtasks) return state.schtasks(args)
        return state.job ? { code: 0, stdout: taskXml(state.job), stderr: '' } : { code: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.' }
      }
      if (command === 'claude') return { code: 0, stdout: JSON.stringify(state.plugins ?? []), stderr: '' }
      const verb = args.slice(1).join(' ')
      if (verb === 'doctor --json') return { code: 0, stdout: JSON.stringify({ score: 1, total: 1, checks: [] }), stderr: '' }
      if (verb === 'setup-daemon --uninstall --this-install-only') {
        if (uninstallCode === 0) state.job = null
        return { code: uninstallCode, stdout: '', stderr: '' }
      }
      if (verb === 'setup-daemon') {
        if (state.installFails > 0) {
          state.installFails--
          return { code: 1, stdout: '[Error] Port 24842 is already bound', stderr: '' }
        }
        state.job = 'ours'
        return { code: 0, stdout: '', stderr: '' }
      }
      throw new Error(`unexpected run: ${command} ${args.join(' ')}`)
    },
  }
  const daemonCalls = () => state.calls.filter(c => c.args.includes('setup-daemon')).map(c => c.args.slice(1).join(' '))
  return { root, ctx, state, data, daemonCalls }
}

const switched = { ours: { id: OURS_ID, version: VERSION, installPath: '/plugins/void', enabled: true }, original: { id: ORIGINAL_ID, version: '5', installPath: '/plugins/original', enabled: false } }

test('a job that runs from the original moves to the Void edition, the uninstall pinned to the original\'s data folder', async () => {
  const mod = await load()
  const m = machine()
  const lines = []
  assert.equal(await mod.handOverDashboard(m.ctx, switched, { log: line => lines.push(line) }), 'moved')
  assert.deepEqual(m.daemonCalls(), ['setup-daemon --uninstall --this-install-only', 'setup-daemon'])
  const [uninstall, install] = m.state.calls.filter(c => c.args.includes('setup-daemon'))
  // Our own measure.py runs both steps; the data folder is pinned so the plugin cannot fall back to ours.
  assert.equal(uninstall.args[0], path.join('/plugins/void', 'skills', 'token-optimizer', 'scripts', 'measure.py'))
  assert.equal(uninstall.env.TOKEN_OPTIMIZER_PLUGIN_DATA, m.data('alexgreensh-token-optimizer'))
  assert.equal(uninstall.env.CLAUDE_PLUGIN_DATA, m.data('alexgreensh-token-optimizer'))
  assert.equal(install.env.TOKEN_OPTIMIZER_PLUGIN_DATA, m.data('void-code'))
  assert.equal(m.state.job, 'ours')
  assert.ok(lines.some(line => /now runs from the Void edition/.test(line)))
})

test('also when the original was removed from Claude Code altogether', async () => {
  const mod = await load()
  const m = machine()
  assert.equal(await mod.handOverDashboard(m.ctx, { ours: switched.ours, original: null }), 'moved')
  assert.equal(m.state.job, 'ours')
})

test('a job that is already ours stays as it is', async () => {
  const mod = await load()
  const m = machine({ job: 'ours' })
  assert.equal(await mod.handOverDashboard(m.ctx, switched), 'already-ours')
  assert.deepEqual(m.daemonCalls(), [])
})

test('nothing moves while the original is still on, or while ours is off or missing', async () => {
  const mod = await load()
  const m = machine()
  assert.equal(await mod.handOverDashboard(m.ctx, { ...switched, original: { ...switched.original, enabled: true } }), 'original-active')
  assert.equal(await mod.handOverDashboard(m.ctx, { ...switched, ours: { ...switched.ours, enabled: false } }), 'ours-not-active')
  assert.equal(await mod.handOverDashboard(m.ctx, { ...switched, ours: null }), 'ours-not-active')
  assert.equal(m.state.queries, 0)
  assert.deepEqual(m.daemonCalls(), [])
})

test('no job, a job of someone else, or no original data folder: nothing moves', async () => {
  const mod = await load()
  const none = machine({ job: null })
  assert.equal(await mod.handOverDashboard(none.ctx, switched), 'nothing-to-move')
  const other = machine()
  other.state.schtasks = () => ({ code: 0, stdout: '<Task><Command>C:\\Python311\\pythonw.exe</Command><Arguments>"D:\\elsewhere\\dashboard-server.py"</Arguments></Task>', stderr: '' })
  assert.equal(await mod.handOverDashboard(other.ctx, switched), 'nothing-to-move')
  // A job naming the original's folder after that folder was deleted: the plugin's own check repairs a dead job.
  const gone = machine({ originalData: false })
  assert.equal(await mod.handOverDashboard(gone.ctx, switched), 'nothing-to-move')
  for (const m of [none, other, gone]) assert.deepEqual(m.daemonCalls(), [])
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
    const m = machine()
    m.state.schtasks = answer
    assert.equal(await mod.handOverDashboard(m.ctx, switched), 'nothing-to-move')
    assert.deepEqual(m.daemonCalls(), [])
  }
})

test('the original\'s step failing changes nothing; ours failing is retried once and stays non-fatal', async () => {
  const mod = await load()
  const refused = machine({ uninstallCode: 1 })
  assert.equal(await mod.handOverDashboard(refused.ctx, switched), 'uninstall-failed')
  assert.deepEqual(refused.daemonCalls(), ['setup-daemon --uninstall --this-install-only'])

  const busy = machine({ installFails: 1 })
  assert.equal(await mod.handOverDashboard(busy.ctx, switched), 'moved')
  assert.deepEqual(busy.daemonCalls(), ['setup-daemon --uninstall --this-install-only', 'setup-daemon', 'setup-daemon'])

  // Ours keeps failing: logged, no throw; the plugin's own SessionStart check sets it up with the next session.
  const broken = machine({ installFails: 5 })
  const lines = []
  assert.equal(await mod.handOverDashboard(broken.ctx, switched, { log: line => lines.push(line) }), 'install-failed')
  assert.deepEqual(broken.daemonCalls(), ['setup-daemon --uninstall --this-install-only', 'setup-daemon', 'setup-daemon'])
  assert.ok(lines.some(line => /next Claude session/.test(line)))

  const python = machine()
  python.ctx.findPython = async () => null
  assert.equal(await mod.handOverDashboard(python.ctx, switched), 'no-python')
})

test('two hand-overs at once run one after the other; the second finds the job already moved', async () => {
  const mod = await load()
  const m = machine()
  const results = await Promise.all([mod.handOverDashboard(m.ctx, switched), mod.handOverDashboard(m.ctx, switched)])
  assert.deepEqual(results, ['moved', 'already-ours'])
  assert.deepEqual(m.daemonCalls(), ['setup-daemon --uninstall --this-install-only', 'setup-daemon'])
})

test('the checks repair it on their own, at most once per app start', async () => {
  const mod = await load()
  const m = machine()
  m.state.plugins = [switched.ours, switched.original]
  const extension = mod.default
  await extension.checks(m.ctx)
  await extension.checks(m.ctx)
  assert.equal(await mod.autoHandOverDashboard(m.ctx, switched), 'moved')
  // The job is ours now; put it back to the original: a second app start would move it again, this one does not.
  m.state.job = 'original'
  await extension.checks(m.ctx)
  assert.equal(await mod.autoHandOverDashboard(m.ctx, switched), 'moved')
  assert.deepEqual(m.daemonCalls(), ['setup-daemon --uninstall --this-install-only', 'setup-daemon'])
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
      `<key>StandardOutPath</key><string>${path.join(original, 'logs', 'stdout.log')}</string></dict></plist>`,
  )
  const mac = await mod.dashboardJobPaths(m.ctx, { platform: 'darwin' })
  assert.deepEqual(mac, ['/usr/bin/python3', path.join(original, 'dashboard-server.py'), path.join(original, 'logs', 'stdout.log')])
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
  // No unit, no plist: no job.
  assert.deepEqual(await mod.dashboardJobPaths(m.ctx, { platform: 'linux', env: {} }), [])
  assert.equal(mod.dashboardJobOwner(m.ctx, [], 'linux'), null)
})
