// A whole user account as an earlier Void Code leaves it, in one throwaway folder: data folder, profile, database with
// a write-ahead log, real git repositories and worktrees, the settings of other programs, a registry (a JSON file).
// Everything the move could touch is inside `root`; the move itself refuses anything else (VOID_MOVE_TEST_ROOT).
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DESKTOP = path.resolve(HERE, '../../desktop')
export const STEPS_FILE = path.join(DESKTOP, 'move-steps.cjs')
export const windows = process.platform === 'win32'
const require = createRequire(import.meta.url)
export const home = require(path.join(DESKTOP, 'home.cjs'))
export const journal = require(path.join(DESKTOP, 'move-journal.cjs'))

/** T3 Code's own test database when its checkout is there (GitHub, T3_CHECKOUT); else the tables the move knows. */
const T3_FIXTURE = process.env.T3_CHECKOUT && path.join(process.env.T3_CHECKOUT, 'scripts/fixtures/desktop-launch/statev2.sqlite')
const NAMES = 'title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL'
const TABLES = `
CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, ${NAMES}, workspace_root TEXT NOT NULL, scripts_json TEXT NOT NULL, favicon_path TEXT);
CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, ${NAMES}, worktree_path TEXT);
CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, ${NAMES}, payload_json TEXT NOT NULL);
CREATE INDEX threads_by_worktree ON orchestration_v2_projection_threads (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END);
CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, status TEXT NOT NULL, payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_provider_sessions (provider_session_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_checkpoint_scopes (scope_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_subagents (subagent_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, type TEXT NOT NULL, payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL, payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_thread_launch_workflows (command_id TEXT PRIMARY KEY, worktree_path TEXT);
CREATE TABLE orchestration_v2_effect_outbox (effect_id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, status TEXT NOT NULL);
CREATE TABLE scheduled_tasks (task_id TEXT PRIMARY KEY, workspace_strategy_json TEXT NOT NULL);
`
// Newer than the fixture.
const LATER = `
CREATE TABLE IF NOT EXISTS task_folders (root TEXT PRIMARY KEY, real_root TEXT NOT NULL, project_id TEXT NOT NULL, project_root TEXT NOT NULL, anchor TEXT NOT NULL, project_path TEXT NOT NULL, project_is_worktree INTEGER NOT NULL, repositories_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS workflow_runs (run_id TEXT PRIMARY KEY, title TEXT NOT NULL, input_json TEXT);
`

export const json = file => JSON.parse(fs.readFileSync(file, 'utf8'))

const GIT_SETTINGS = { 'user.name': 'Test', 'user.email': 'test@example.invalid', 'init.defaultBranch': 'main', 'core.autocrlf': 'false' }
export const git = (cwd, ...args) =>
  execFileSync('git', [...Object.entries(GIT_SETTINGS).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()

/**
 * What `git worktree prune` in this repository would throw away, '' for nothing. Git says it on stderr, so the text of
 * git() alone would always be empty.
 */
export function wouldPrune(repository) {
  const result = spawnSync('git', ['worktree', 'prune', '--dry-run', '-v'], {
    cwd: repository, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (result.status !== 0) throw new Error(result.stderr || String(result.error))
  return (result.stdout + result.stderr).trim()
}

let inserted = 0
/** Fills in the columns a table wants without the test having to know them all. */
function insert(db, table, row) {
  const full = {}
  const number = ++inserted
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) {
    if (c.name in row) full[c.name] = row[c.name]
    else if (c.notnull && c.dflt_value === null) full[c.name] = /INT/i.test(c.type) ? number : /_json$/.test(c.name) ? '{}' : `x${number}`
  }
  db.prepare(`INSERT INTO ${table} (${Object.keys(full).join(', ')}) VALUES (${Object.keys(full).map(() => '?').join(', ')})`).run(...Object.values(full))
}

export const claudeName = p => p.replace(/[^a-zA-Z0-9]/g, '-')

/** The launcher as T3's DesktopCliShim.ts writes it. */
export const shim = exe => ['@echo off', "rem Written by T3 Code: runs the desktop app's bundled t3 CLI.", 'setlocal EnableExtensions DisableDelayedExpansion', `if exist "${exe.replaceAll('%', '%%')}" goto run`, 'echo moved', ':run', ''].join('\r\n')

const UNINSTALL = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\e9197887-efb3-55e0-985e-d6d3b5dd594a'

/** dataHome: a data folder of the user's own (default ~/.t3); version: what the marker of the last start says. */
export function buildWorld(root, { dataHome, version = '0.1.16-void.8', userName = 'user' } = {}) {
  const user = path.join(root, userName)
  const t3 = dataHome ?? path.join(user, '.t3')
  const appData = path.join(user, 'AppData', 'Roaming')
  const localAppData = path.join(user, 'AppData', 'Local')
  const put = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content) ? content : `${JSON.stringify(content, null, 2)}\n`)
    return file
  }
  const in3 = (...p) => path.join(t3, ...p)
  const oldDir = path.join(localAppData, 'Programs', 't3code')
  const oldExe = path.join(oldDir, 'Void Code.exe')
  const newExe = path.join(localAppData, 'Programs', 'void-code', 'Void Code.exe')

  // Git: a repository outside with two worktrees in the data folder; one inside with a worktree inside and one outside.
  const repository = (dir, file) => {
    fs.mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-q')
    put(path.join(dir, file), 'one\n')
    git(dir, 'add', '.')
    git(dir, 'commit', '-qm', 'first')
    return dir
  }
  const worktree = (repo, branch, dir) => {
    fs.mkdirSync(path.dirname(dir), { recursive: true })
    git(repo, 'worktree', 'add', '-q', '-b', branch, dir)
    return dir
  }
  const code = repository(path.join(user, 'code', 'Big Project'), 'a.txt')
  const w1 = worktree(code, 'fix-a', in3('worktrees', 'Big Project', 'fix-a'))
  const w2 = worktree(code, 'fix-b', in3('worktrees', 'Big Project', 'fix-b'))
  const inner = repository(in3('scratch', '2026-11-30-idea', 'Inner'), 'b.txt')
  const w3 = worktree(inner, 'side', in3('worktrees', 'Inner', 'side'))
  const w4 = worktree(inner, 'out', path.join(user, 'elsewhere', 'inner-out'))
  put(path.join(w1, 'changed.txt'), 'not committed\n')

  put(in3('userdata', 'desktop-last-started-version'), version)
  put(in3('userdata', 'environment-id'), 'env-1234')
  put(in3('userdata', 'secrets', 'key.bin'), crypto.randomBytes(64))
  put(in3('userdata', 'clerk', 'session.json'), { token: 'x' })
  // Projects are named by their folder there, on Windows in lower case.
  const projectKey = dir => `env-1234:${windows ? dir.toLowerCase() : dir}`
  put(in3('userdata', 'client-settings.json'), {
    settings: { language: 'de', sidebarProjectGroupingOverrides: { [projectKey(in3('projects', 'made'))]: 'separate', [projectKey(path.join(user, 'code', 'Big Project'))]: 'repository' } },
  })
  put(in3('userdata', 'server-runtime.json'), { pid: 1, port: 3773 })
  put(in3('userdata', 'shell-environment-cache.json'), { PATH: in3('bin') })
  put(in3('userdata', 'cli-command-path-entry'), in3('bin'))
  put(in3('userdata', 'device', 'bin', 'agent-device.cmd'), 'x')
  put(in3('userdata', 'device', 'agent-device', 'hub.json'), { cli: in3('tools', 'hub', 'cli.mjs') })
  put(in3('userdata', 'attachments', 'picture.png'), crypto.randomBytes(2000))
  put(in3('userdata', 'settings.json'), {
    worktreesDirectory: '', addProjectBaseDirectory: in3('projects'), theme: '.t3code',
    providerInstances: { claude_work: { driver: 'claude', homePath: '~/.claude-work', launchArgs: `--settings "${in3('userdata', 'x.json')}" --flag` } },
    mcpServers: [{ command: 'node', args: [in3('void', 'computer-use', 'mcp.mjs')], cwd: t3.replaceAll('\\', '/') }],
  })
  const agents = { mcpServers: { 'void-computer': { command: 'cmd.exe', args: ['/d', '/c', in3('void', 'computer-use', 'void-computer-agents.cmd')] } } }
  put(in3('userdata', 'providers', 'antigravity', 'abc', 'config', 'mcp_config.json'), agents)
  put(in3('void', 'extensions.json'), { computerUse: true })
  put(in3('void', 'telegram', 'secret.dpapi'), crypto.randomBytes(100))
  put(in3('void', 'marketplace', 'plugin.json'), { name: 'void-code' })
  const plugin = { mcpServers: { computer: { command: oldExe, args: [in3('void', 'computer-use', 'mcp.mjs')], env: { ELECTRON_RUN_AS_NODE: '1' } } } }
  put(in3('void', 'marketplace', 'plugins', 'void-computer', '.mcp.json'), plugin)
  put(path.join(user, '.claude', 'plugins', 'cache', 'void-code', 'void-computer', '1.0.0-3c1771b3', '.mcp.json'), plugin)
  put(in3('tools', 'cloudflared', 'readme.txt'), 'tool')
  put(in3('caches', 'acp-registry', 'package-installs', 'one.json'), { packageRoot: in3('tools', 'one'), executablePath: in3('tools', 'one', 'run.exe') })
  put(in3('projects', 'made', 'index.html'), '<p>')
  put(in3('bin', 't3.cmd'), shim(oldExe))
  put(in3('bin', 'void.cmd'), shim(oldExe))
  // Junctions in the data folder: copies must not go through them, what they lead to must stay.
  const skills = path.dirname(put(path.join(user, '.gemini', 'config', 'skills', 'mine.md'), 'my skill'))
  fs.symlinkSync(skills, in3('userdata', 'providers', 'antigravity', 'abc', 'config', 'skills'), 'junction')
  fs.symlinkSync(skills, in3('void', 'linked-skills'), 'junction')
  const owner = new DatabaseSync(in3('userdata', 'server-owner.sqlite'))
  owner.exec('BEGIN EXCLUSIVE; COMMIT')
  owner.close()

  put(path.join(appData, 't3code-v2', 'Local State'), { os_crypt: { encrypted_key: 'abc' } })
  put(path.join(appData, 't3code-v2', 'Local Storage', 'leveldb', '000003.log'), crypto.randomBytes(500))

  const marketplace = { source: { source: 'directory', path: in3('void', 'marketplace') } }
  const quoted = p => JSON.stringify(p)
  put(path.join(user, '.claude', 'settings.json'), { model: 'x', extraKnownMarketplaces: { 'void-code': marketplace } })
  put(path.join(user, '.claude', 'plugins', 'known_marketplaces.json'), { 'void-code': { ...marketplace, installLocation: in3('void', 'marketplace') } })
  // The block as void/features/computer-use writes it.
  put(path.join(user, '.codex', 'config.toml'), [
    'model = "x"', '', '# >>> Void Code computer use (written by Void Code; removed when you switch it off)', '[mcp_servers.void_computer]',
    `command = ${quoted(oldExe)}`, `args = [${quoted(in3('void', 'computer-use', 'mcp.mjs'))}]`, 'default_tools_approval_mode = "approve"', '',
    '[mcp_servers.void_computer.env]', 'ELECTRON_RUN_AS_NODE = "1"', '# <<< Void Code computer use', '',
  ].join('\n'))
  put(path.join(user, '.gemini', 'config', 'mcp_config.json'), agents)

  const projects = path.join(user, '.claude', 'projects')
  for (const cwd of [w1, inner, code, in3('scratch', 'not-in-database')]) put(path.join(projects, claudeName(cwd), 'session.jsonl'), `${cwd}\n`)
  // Someone already worked in the new place of the second one: that folder must not be overwritten.
  put(path.join(projects, claudeName(w2), 'old.jsonl'), 'old')
  put(path.join(projects, claudeName(w2.replace(t3, path.join(user, '.void'))), 'new.jsonl'), 'new')
  put(path.join(user, '.claude-work', 'projects', claudeName(w1), 'work.jsonl'), 'work')

  put(oldExe, 'program')
  put(path.join(oldDir, 'Uninstall Void Code.exe'), 'uninstaller')
  put(path.join(oldDir, 'resources', 'app.asar'), 'asar')
  put(path.join(localAppData, 't3code-updater', 'pending', 'setup.exe'), 'setup')
  put(newExe, 'new program')
  const text = data => ({ type: 'REG_SZ', data })
  const registry = put(path.join(root, 'registry.json'), {
    Environment: { Path: { type: 'REG_EXPAND_SZ', data: `C:\\one;%HOME_OF_USER%${path.sep}.t3${path.sep}bin;;${in3('bin')}${path.sep};C:\\two` } },
    'Software\\Void Code': { ReplacedInstall: text(oldDir) },
    'Software\\e9197887-efb3-55e0-985e-d6d3b5dd594a': { InstallLocation: text(oldDir) },
    [UNINSTALL]: { DisplayName: text('Void Code 0.1.16-void.8') },
    'Software\\Classes\\t3code': { '': text('URL:t3code') },
    'Software\\Classes\\t3code\\shell\\open\\command': { '': text(`"${oldExe}" "%1"`) },
  })

  const world = {
    root, user, t3, appData, localAppData, oldDir, oldExe, newExe, code, w1, w2, w3, w4, inner, registry, projects,
    to: dataHome ?? path.join(user, '.void'),
    pointer: path.join(localAppData, 'void-code-backup', 't3-move.json'),
  }
  fillDatabase(world)
  const temp = path.join(root, 'tmp')
  fs.mkdirSync(temp, { recursive: true })
  world.env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VOID|T3CODE_|CLAUDE|CODEX_HOME|ELECTRON_|XDG_|GIT_|NODE_)/i.test(k))),
    HOME: user, USERPROFILE: user, APPDATA: appData, LOCALAPPDATA: localAppData, XDG_CONFIG_HOME: appData, XDG_STATE_HOME: localAppData, HOME_OF_USER: user,
    TEMP: temp, TMP: temp, TMPDIR: temp,
    VOID_MOVE_TEST: '1', VOID_MOVE_TEST_ROOT: root, VOID_MOVE_TEST_REGISTRY: registry, VOID_MOVE_TEST_PATIENCE: '250',
    ...(dataHome ? { T3CODE_HOME: dataHome } : {}),
  }
  return world
}

function fillDatabase({ t3, user, w1, w2, w3, inner, code, projects }) {
  const file = path.join(t3, 'userdata', 'statev2.sqlite')
  const fixture = Boolean(T3_FIXTURE) && fs.existsSync(T3_FIXTURE)
  if (fixture) fs.copyFileSync(T3_FIXTURE, file)
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false })
  if (!fixture) db.exec(TABLES)
  db.exec(LATER)
  for (const [table, column, type] of [['projection_projects', 'tracked_folders_json', "TEXT NOT NULL DEFAULT '[]'"], ['scheduled_tasks', 'gate_script', 'TEXT']]) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }
  db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA wal_checkpoint(TRUNCATE)')
  const p = (...parts) => path.join(t3, ...parts)
  const add = (table, row) => insert(db, table, Object.fromEntries(Object.entries(row).map(([k, v]) => [k, /_json$/.test(k) ? JSON.stringify(v) : v])))
  add('projection_projects', { project_id: 'none', workspace_root: p('scratch'), scripts_json: [] })
  add('projection_projects', {
    project_id: 'big', workspace_root: code, favicon_path: p('userdata', 'icon.png'), scripts_json: [{ command: `node "${p('tools', 'x.js')}" --all` }],
    tracked_folders_json: [{ path: p('projects', 'made'), name: 'made' }, { path: code, name: 'big' }],
  })
  add('projection_projects', { project_id: 'other', workspace_root: path.join(user, '.t3code', 'x'), scripts_json: [] })
  add('projection_threads', { thread_id: 'v1', worktree_path: w1 })
  const threads = { t1: w1, t2: w2, t3: w3, t4: inner, gone: p('scratch', '2026-01-01-deleted'), root: null, away: code }
  for (const [id, worktreePath] of Object.entries(threads)) {
    add('orchestration_v2_projection_threads', { thread_id: id, project_id: 'big', payload_json: { id, title: `about ${p('x')}`, branch: 'fix-a', worktreePath, n: 1.5 } })
  }
  add('orchestration_v2_projection_provider_sessions', { provider_session_id: 's1', payload_json: { cwd: w1 } })
  add('orchestration_v2_projection_checkpoint_scopes', { scope_id: 'c1', payload_json: { cwd: windows ? w1.replace(/^C:/, 'c:') : w1 } })
  add('orchestration_v2_projection_runs', { run_id: 'r1', status: 'completed', payload_json: { workspacePreparation: { type: 'worktree', worktreePath: w2 } } })
  add('orchestration_v2_projection_runs', { run_id: 'r2', status: 'completed', payload_json: { workspacePreparation: { type: 'none' } } })
  const task = p('worktrees', 'tasks', 'one')
  add('task_folders', { root: task, real_root: task, project_root: code, anchor: p('worktrees', 'tasks'), project_path: path.join(task, 'big'), repositories_json: [{ path: path.join(task, 'big'), source: code }] })
  add('orchestration_v2_thread_launch_workflows', { command_id: 'l1', worktree_path: w1 })
  add('scheduled_tasks', { task_id: 'k1', workspace_strategy_json: { type: 'existing', path: w1 }, gate_script: `test -d "${w1}" && echo ${p('x')}` })
  add('workflow_runs', { run_id: 'f1', input_json: { cwd: w1, prompt: 'hello' } })
  add('orchestration_v2_effect_outbox', { effect_id: 'e1', status: 'pending', payload_json: { cwd: w1 } })
  add('orchestration_v2_effect_outbox', { effect_id: 'e2', status: 'succeeded', payload_json: { cwd: w1 } })
  const item = (id, type, payload) => add('orchestration_v2_projection_turn_items', { turn_item_id: id, type, payload_json: payload })
  item('i1', 'dynamic_tool', { viewedImagePath: p('scratch', 'shot.png').replaceAll('\\', '/'), output: { text: `saw ${p('scratch', 'shot.png')}` } })
  item('i2', 'file_change', { fileName: path.join(w1, 'a.txt'), diff: `--- ${w1}` })
  const transcripts = path.join(projects, claudeName(w1), 'session', 'subagents')
  item('i3', 'dynamic_tool', { output: { transcriptDir: transcripts, scriptPath: path.join(transcripts, 'x.js') } })
  add('orchestration_v2_projection_subagents', { subagent_id: 'a1', payload_json: { workflow: { runHandles: { transcriptDir: transcripts } } } })
  add('orchestration_v2_projection_messages', { message_id: 'm1', thread_id: 't1', role: 'user', payload_json: { text: `look into ${w1}` } })
  // As the app leaves it on Windows: killed, with everything new still in the -wal file.
  const parts = ['', '-wal', '-shm'].map(suffix => file + suffix)
  for (const part of parts) fs.copyFileSync(part, `${part}.left`)
  db.close()
  for (const part of parts) {
    fs.rmSync(part, { force: true })
    fs.renameSync(`${part}.left`, part)
  }
}

/** Every file with its content, every folder and link. Left out: what the move keeps for itself, what
 * PowerShell notes about its own starts. */
export function snapshot(dir, skip = ['void-code-backup', 'Microsoft']) {
  const found = {}
  const walk = folder => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (skip.includes(entry.name)) continue
      const file = path.join(folder, entry.name)
      const name = path.relative(dir, file)
      if (entry.isSymbolicLink()) found[name] = `link to ${fs.readlinkSync(file)}`
      else if (entry.isDirectory()) {
        found[name] = 'folder'
        walk(file)
      } else found[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16)
    }
  }
  walk(dir)
  return found
}

/** A copy that keeps links as links, to begin again from the same world without building it anew. */
export function cloneTree(from, to) {
  const stat = fs.lstatSync(from)
  if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to, 'junction')
  else if (stat.isDirectory()) {
    fs.mkdirSync(to, { recursive: true })
    for (const name of fs.readdirSync(from)) cloneTree(path.join(from, name), path.join(to, name))
  } else {
    fs.copyFileSync(from, to)
    fs.utimesSync(to, stat.atimeMs / 1000, stat.mtimeMs / 1000)
  }
}

/** The functions that run in the test's own process obey the same limits as the steps. */
export function withEnv(world, act, more = {}) {
  const before = { ...process.env }
  Object.assign(process.env, world.env, more)
  try {
    return act()
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key]
    Object.assign(process.env, before)
  }
}

/** What home.cjs decides for this account at this moment. */
export const decideFor = (world, env = {}) => withEnv(world, () => home.decideNow({ ...world.env, ...env }, world.user), env)

/** The move's folder with the plan, as move.cjs makes it. */
export function startMove(world, more = {}) {
  const decision = { ...decideFor(world), ...more }
  if (!decision.moving) throw new Error(`does not move: ${decision.reason}`)
  return withEnv(world, () =>
    journal.createMove(home.planFor(decision, { home: world.user, places: home.folders(world.env, world.user), newExe: world.newExe, appVersion: '0.1.16-void.9' })))
}

export function steps(world, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [STEPS_FILE, ...args], { env: { ...world.env, ...env }, cwd: world.root, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (out += d))
    child.on('error', reject)
    child.on('close', (code, signal) => {
      const events = out.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l))
      resolve({ code, signal, out, events, types: events.map(e => e.type) })
    })
  })
}
export const run = (world, dir, env) => steps(world, ['run', path.join(dir, 'plan.json')], env)
export const pointer = world => json(world.pointer)

const APP = path.join(HERE, 'move-electron.cjs')
const running = new Set()
/** After a test that stopped halfway: its apps would run on for good. */
export const endApps = () => running.forEach(child => child.kill('SIGKILL'))

/**
 * Starts the app as a click on its icon does, with the move's window and all restarts (fixtures/move-electron.cjs).
 * `ready` resolves with the last event: { type: 'app' } it is up (end it with close()), 'handed-over', 'exit', or 'died'.
 * between(event): called before a restart, while nothing of it runs.
 */
export function openApp(world, { args = [], env = {}, between } = {}) {
  const opened = { events: [], out: '', child: null }
  const start = (values, given) =>
    new Promise((resolve, reject) => {
      const child = (opened.child = spawn(process.execPath, ['--no-warnings', APP, ...given], { env: values, cwd: world.root, stdio: ['ignore', 'pipe', 'pipe'] }))
      running.add(child)
      let rest = ''
      child.stdout.setEncoding('utf8').on('data', chunk => {
        opened.out += chunk
        const lines = (rest + chunk).split('\n')
        rest = lines.pop()
        for (const line of lines.filter(l => l.startsWith('{'))) {
          const event = JSON.parse(line)
          opened.events.push(event)
          if (event.type !== 'server' && event.type !== 'error-box') resolve(event)
        }
      })
      child.stderr.setEncoding('utf8').on('data', chunk => (opened.out += chunk))
      child.on('error', reject)
      child.on('close', () => {
        running.delete(child)
        resolve({ type: 'died' })
      })
    })
  opened.ready = (async () => {
    let event = await start({ ...world.env, ...env }, args)
    for (let n = 0; event.type === 'relaunch'; n++) {
      if (n > 5) throw new Error(`starts itself over and over: ${opened.out}`)
      await new Promise(resolve => opened.child.once('close', resolve))
      await between?.(event)
      // What the app changed in its environment comes along, nothing else.
      const kept = Object.fromEntries(Object.entries(world.env).filter(([k]) => !/^(VOID|T3CODE_)/i.test(k)))
      event = await start({ ...kept, ...event.env }, event.args)
    }
    return event
  })()
  opened.close = () => new Promise(resolve => {
    if (opened.child.exitCode !== null || opened.child.signalCode !== null) return resolve()
    opened.child.once('close', resolve)
    opened.child.kill('SIGKILL')
  })
  return opened
}
