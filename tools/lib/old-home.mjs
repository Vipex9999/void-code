// An old Void Code's data the way a user has it, and the check that all of it came along: ~/.t3 with threads in
// scratch folders and git worktrees, and the entries other programs keep about it (Claude Code, Codex, Gemini). The
// update test and the fault test seed it before the move and look at every place afterwards.
//
// Every folder is passed in (see `places` below), so void/tests/old-home.test.mjs runs the same code in a temp folder.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

export const WORKTREE_THREAD = 'launch-check-other'
export const SCRATCH_THREAD = 'void-test-scratch-thread'
const REPO_PROJECT = 'void-test-repo'
const NOTE = 'void-test-note'
const BRANCH = 'void/move-test'
const SCRATCH = '2026-12-01-move-test'

/**
 * Where everything is. `home` is the user's folder, `data` the app's (~/.t3 before, ~/.void after), `exe` the app.
 * The user's own repository lies outside, its worktree inside `data`.
 */
export const oldHomePlaces = (home, data, exe) => ({
  home,
  data,
  exe,
  database: path.join(data, 'userdata', 'statev2.sqlite'),
  repo: path.join(home, 'void-test', 'My Project'),
  worktree: path.join(data, 'worktrees', 'My Project', 'move-test'),
  scratchRoot: path.join(data, 'scratch'),
  scratch: path.join(data, 'scratch', SCRATCH),
  marketplace: path.join(data, 'void', 'marketplace'),
  mcp: path.join(data, 'void', 'computer-use', 'mcp.mjs'),
  launcher: path.join(data, 'void', 'computer-use', 'void-computer-agents.cmd'),
  keep: path.join(data, 'void', 'void-test', 'keep.json'),
  computerUse: path.join(data, 'void', 'computer-use', 'state.json'),
  extensions: path.join(data, 'void', 'extensions.json'),
  known: path.join(home, '.claude', 'plugins', 'known_marketplaces.json'),
  claudeSettings: path.join(home, '.claude', 'settings.json'),
  pluginCopy: path.join(home, '.claude', 'plugins', 'cache', 'void-code', 'void-computer', '1.0.0-3c1771b3', '.mcp.json'),
  installed: path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
  codex: path.join(home, '.codex', 'config.toml'),
  gemini: path.join(home, '.gemini', 'config', 'mcp_config.json'),
  transcripts: path.join(home, '.claude', 'projects', claudeFolder(path.join(data, 'scratch', SCRATCH))),
})
/** How Claude Code names the folder of a project's transcripts. */
export const claudeFolder = cwd => cwd.replace(/[^a-zA-Z0-9]/g, '-')

const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n')
}
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Void Code test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
/**
 * What git would throw away as a worktree that is gone, '' when nothing: a worktree whose link in the repository still
 * names the old place. The server prunes like that on its own. git says it on stderr.
 */
export function wouldPrune(repo) {
  const r = spawnSync('git', ['worktree', 'prune', '--dry-run', '--verbose'], { cwd: repo, encoding: 'utf8', windowsHide: true })
  if (r.error) throw r.error
  return `${r.stdout}${r.stderr}`.trim()
}
const slashes = file => file.split(path.sep).join('/')

/** Puts everything into a home whose app has run once and is closed (its database has today's tables then). */
export function seedOldHome(p) {
  fs.mkdirSync(p.repo, { recursive: true })
  git(p.repo, 'init', '-q', '-b', 'main')
  write(path.join(p.repo, 'README.md'), '# My Project\n')
  git(p.repo, 'add', '.')
  git(p.repo, 'commit', '-q', '-m', 'Start')
  fs.mkdirSync(path.dirname(p.worktree), { recursive: true })
  git(p.repo, 'worktree', 'add', '-q', '-b', BRANCH, p.worktree)
  // Uncommitted work: the one thing git could not bring back.
  write(path.join(p.worktree, 'unsaved.txt'), 'not committed yet\n')
  write(path.join(p.scratch, 'notes.md'), 'No project thread\n')
  seedThreads(p)

  write(p.keep, { from: 'the old Void Code' })
  // Computer Use on and connected, as the entries below say.
  const extensions = fs.existsSync(p.extensions) ? json(p.extensions) : {}
  write(p.extensions, { ...extensions, extensions: { ...extensions.extensions, 'computer-use': { ...extensions.extensions?.['computer-use'], enabled: true, used: true } } })
  write(p.computerUse, { codex: true, antigravity: true })
  if (!fs.existsSync(p.mcp)) write(p.mcp, '// the MCP server the app keeps here\n')
  write(path.join(p.marketplace, '.claude-plugin', 'marketplace.json'), {
    name: 'void-code',
    owner: { name: 'Void Code' },
    metadata: { description: 'Extensions that ship with Void Code' },
    plugins: [{ name: 'void-computer', source: './plugins/void-computer', version: '1.0.0-3c1771b3' }],
  })
  const server = { mcpServers: { computer: { command: p.exe, args: [p.mcp], env: { ELECTRON_RUN_AS_NODE: '1' } } } }
  write(path.join(p.marketplace, 'plugins', 'void-computer', '.claude-plugin', 'plugin.json'), { name: 'void-computer', version: '1.0.0-3c1771b3' })
  write(path.join(p.marketplace, 'plugins', 'void-computer', '.mcp.json'), server)

  write(p.known, {
    'claude-plugins-official': { source: { source: 'github', repo: 'anthropics/claude-plugins-official' }, installLocation: path.join(p.home, '.claude', 'plugins', 'marketplaces', 'claude-plugins-official'), lastUpdated: '2026-11-20T10:00:00.000Z' },
    'void-code': { source: { source: 'directory', path: p.marketplace }, installLocation: p.marketplace, lastUpdated: '2026-12-01T10:00:00.000Z' },
  })
  write(p.claudeSettings, {
    model: 'opus',
    permissions: { allow: ['Bash(git status)', 'mcp__plugin_void-computer_computer'] },
    enabledPlugins: { 'void-computer@void-code': true },
    extraKnownMarketplaces: { 'void-code': { source: { source: 'directory', path: p.marketplace } } },
    env: { DOCS: 'https://docs.t3.codes' },
  })
  write(p.pluginCopy, server)
  write(p.installed, { version: 2, plugins: { 'void-computer@void-code': [{ scope: 'user', installPath: path.dirname(p.pluginCopy), version: '1.0.0-3c1771b3', installedAt: '2026-12-01T10:00:00.000Z', lastUpdated: '2026-12-01T10:00:00.000Z' }] } })
  write(p.codex, [
    'model = "gpt-5.5"',
    '',
    '# my own note',
    '[mcp_servers.docs]',
    'command = "npx"',
    '',
    '# >>> Void Code computer use (written by Void Code; removed when you switch it off)',
    '[mcp_servers.void_computer]',
    `command = ${JSON.stringify(p.exe)}`,
    `args = [${JSON.stringify(p.mcp)}]`,
    'default_tools_approval_mode = "approve"',
    'startup_timeout_sec = 30',
    'tool_timeout_sec = 900',
    '',
    '[mcp_servers.void_computer.env]',
    'ELECTRON_RUN_AS_NODE = "1"',
    '# <<< Void Code computer use',
    '',
  ].join('\n'))
  write(p.gemini, { mcpServers: { docs: { command: 'npx', args: ['docs'] }, 'void-computer': { command: 'C:\\Windows\\System32\\cmd.exe', args: ['/d', '/c', p.launcher] } } })
  write(path.join(p.transcripts, '3f1c1a52-0000-4000-8000-000000000001.jsonl'), JSON.stringify({ type: 'user', cwd: p.scratch, message: { role: 'user', content: 'hello' } }) + '\n')
}

const columnsOf = row => Object.keys(row)
const insert = (db, table, row) => db.prepare(`INSERT INTO ${table} (${columnsOf(row).join(', ')}) VALUES (${columnsOf(row).map(() => '?').join(', ')})`).run(...Object.values(row))

/** The second thread of the seed moves into the worktree; a third one gets a scratch folder under "No project". */
function seedThreads(p) {
  const db = new DatabaseSync(p.database)
  try {
    const threads = 'orchestration_v2_projection_threads'
    const thread = db.prepare(`SELECT * FROM ${threads} WHERE thread_id = ?`).get(WORKTREE_THREAD)
    const project = db.prepare('SELECT * FROM projection_projects WHERE project_id = ?').get(thread.project_id)
    const at = new Date().toISOString()
    insert(db, 'projection_projects', { ...project, project_id: REPO_PROJECT, title: 'My Project', workspace_root: p.repo, created_at: at, updated_at: at })
    // The app may have made its "No project" already; a second one would hide the threads of the first.
    let scratch = db.prepare('SELECT project_id FROM projection_projects WHERE workspace_root = ?').get(p.scratchRoot)?.project_id
    if (!scratch) {
      scratch = 'void-test-no-project'
      insert(db, 'projection_projects', { ...project, project_id: scratch, title: 'No project', workspace_root: p.scratchRoot, created_at: at, updated_at: at })
    }

    const payload = JSON.parse(thread.payload_json)
    db.prepare(`UPDATE ${threads} SET project_id = ?, updated_at = ?, payload_json = ? WHERE thread_id = ?`)
      .run(REPO_PROJECT, at, JSON.stringify({ ...payload, projectId: REPO_PROJECT, branch: BRANCH, worktreePath: p.worktree, updatedAt: at }), WORKTREE_THREAD)
    insert(db, threads, {
      ...thread, thread_id: SCRATCH_THREAD, project_id: scratch, title: 'Notes without a project', created_at: at, updated_at: at,
      payload_json: JSON.stringify({ ...payload, id: SCRATCH_THREAD, projectId: scratch, title: 'Notes without a project', worktreePath: p.scratch, lineage: { ...payload.lineage, rootThreadId: SCRATCH_THREAD }, createdAt: at, updatedAt: at }),
    })
    insert(db, 'orchestration_v2_projection_checkpoint_scopes', {
      scope_id: 'void-test-scope', thread_id: WORKTREE_THREAD, run_id: null, node_id: 'void-test-node', parent_scope_id: null, provider_thread_id: null, kind: 'manual', ordinal_within_parent: 0, advances_app_run_count: 0, created_at: at,
      payload_json: JSON.stringify({ id: 'void-test-scope', threadId: WORKTREE_THREAD, runId: null, nodeId: 'void-test-node', parentScopeId: null, providerThreadId: null, kind: 'manual', ordinalWithinParent: 0, advancesAppRunCount: false, cwd: p.worktree, createdAt: at }),
    })
    // What was said stays as it was said, also when it names the old folder.
    const messages = 'orchestration_v2_projection_messages'
    const message = db.prepare(`SELECT * FROM ${messages} WHERE thread_id = ? ORDER BY created_at LIMIT 1`).get(WORKTREE_THREAD)
    insert(db, messages, { ...message, message_id: NOTE, created_at: at, updated_at: at, payload_json: JSON.stringify({ ...JSON.parse(message.payload_json), id: NOTE, text: noteText(p), createdAt: at, updatedAt: at }) })
  } finally {
    db.close()
  }
}
const noteText = p => `Please look into ${p.worktree}`

// ---- the move, killed ----

/**
 * The value of VOID_MOVE_TEST_KILL that ends the move in the middle of a step. With this seed some steps have no
 * middle (they only look, copy, or find nothing to change), and after the last one the data is over, but nothing is
 * tidied up yet: those end right after.
 */
export const killPoint = step => `${step}:${['wait', 'backup', 'files', 'commit'].includes(step) ? 'after' : 'mid'}`

/**
 * '' when a move was begun and cut off, otherwise what happened instead, by what it wrote down (move-journal.cjs):
 * `pointerFile` is t3-move.json. With `at`, a killPoint(), it also has to be cut off exactly there. Without this a kill
 * that never came would pass as a move that survived it.
 */
export function notCutOff(pointerFile, at = null) {
  const read = file => (fs.existsSync(file) ? json(file) : null)
  const pointer = read(pointerFile)
  if (!pointer?.dir) return 'no move began'
  if (pointer.state !== 'running') return `the move ended: ${pointer.state}`
  const journal = read(path.join(pointer.dir, 'journal.json'))
  const done = Object.keys(journal?.steps ?? {})
  if (!at) return journal?.state === 'running' && done.length ? '' : `${journal?.state} after ${done.join(', ') || 'nothing'}`
  const [step, moment] = at.split(':')
  if (!fs.existsSync(path.join(pointer.dir, `test-KILL-${step}-${moment}`))) return `it never came to ${at}; done: ${done.join(', ')}`
  return done.includes(step) === (moment === 'after') && (moment !== 'after' || done.at(-1) === step) ? '' : `killed at ${at}, but it went on; done: ${done.join(', ')}`
}

// ---- after the move ----

/**
 * Looks at every place `seedOldHome` filled. `before` are the old places, `now` the new ones. Reads only. Returns one
 * { name, ok, detail } per place, so the caller can wait until all are right and then report each.
 */
export function movedHomeChecks(before, now) {
  const checks = []
  const check = (name, fn) => {
    let wrong
    try {
      wrong = fn()
    } catch (error) {
      wrong = String(error?.message ?? error)
    }
    checks.push({ name, ok: !wrong, detail: wrong || '' })
  }
  // A path into the old data folder or the old program folder, in any spelling; "docs.t3.codes" is neither.
  const stale = new RegExp(`${path.basename(before.data).replace('.', '\\.')}(?=[\\\\/"'\\s]|$)|Programs[\\\\/]+t3code`, 'im')
  const clean = file => {
    const at = stale.exec(fs.readFileSync(file, 'utf8'))
    return at ? `still names an old folder: ${fs.readFileSync(file, 'utf8').slice(Math.max(0, at.index - 60), at.index + 60).replace(/\s+/g, ' ')}` : ''
  }
  const same = (a, b, what) => (JSON.stringify(a) === JSON.stringify(b) ? '' : `${what}: ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`)
  const missing = (...files) => files.filter(f => !fs.existsSync(f)).map(f => `missing: ${f}`).join(', ')

  check('the old data folder is gone', () => (fs.existsSync(before.data) ? `${before.data} still holds: ${fs.readdirSync(before.data, { recursive: true }).slice(0, 12).join(', ') || 'nothing'}` : ''))
  check('the data came along', () => missing(now.database, now.keep, path.join(now.worktree, 'unsaved.txt'), path.join(now.scratch, 'notes.md'), path.join(now.marketplace, '.claude-plugin', 'marketplace.json')))

  check('the threads point into the new folder', () => {
    const db = new DatabaseSync(now.database, { readOnly: true })
    try {
      const thread = id => JSON.parse(db.prepare('SELECT payload_json FROM orchestration_v2_projection_threads WHERE thread_id = ?').get(id).payload_json)
      const work = thread(WORKTREE_THREAD), scratch = thread(SCRATCH_THREAD)
      const roots = db.prepare('SELECT workspace_root FROM projection_projects WHERE deleted_at IS NULL').all().map(r => r.workspace_root)
      const scope = JSON.parse(db.prepare("SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes WHERE scope_id = 'void-test-scope'").get().payload_json)
      const note = JSON.parse(db.prepare('SELECT payload_json FROM orchestration_v2_projection_messages WHERE message_id = ?').get(NOTE).payload_json)
      return [
        same(work.worktreePath, now.worktree, 'worktree thread'),
        same(work.branch, BRANCH, 'its branch'),
        same(scratch.worktreePath, now.scratch, 'scratch thread'),
        same(scope.cwd, now.worktree, 'checkpoint'),
        same(roots.filter(r => stale.test(r)), [], 'projects in the old folder'),
        same(roots.filter(r => r.toLowerCase() === now.scratchRoot.toLowerCase()).length, 1, '"No project" projects'),
        same(roots.includes(now.repo), true, 'the user\'s own project kept its folder'),
        same(note.text, noteText(before), 'an old message'),
      ].filter(Boolean).join('; ')
    } finally {
      db.close()
    }
  })

  check('the git worktree works', () => {
    const status = git(now.worktree, 'status', '--porcelain', '--branch')
    const listed = git(now.repo, 'worktree', 'list', '--porcelain')
    const prune = wouldPrune(now.repo)
    return [
      status.includes(BRANCH) && status.includes('unsaved.txt') ? '' : `status: ${status}`,
      slashes(listed).toLowerCase().includes(slashes(now.worktree).toLowerCase()) ? '' : `list: ${listed}`,
      prune ? `git would throw it away: ${prune}` : '',
    ].filter(Boolean).join('; ')
  })

  check('Claude Code: the marketplace', () => clean(now.known) || same(json(now.known)['void-code'].source.path, now.marketplace, 'path') || same(json(now.known)['void-code'].installLocation, now.marketplace, 'installLocation') || same(Object.keys(json(now.known)).sort(), ['claude-plugins-official', 'void-code'], 'marketplaces'))
  check('Claude Code: the settings', () => {
    const s = json(now.claudeSettings)
    return clean(now.claudeSettings) || same(s.extraKnownMarketplaces['void-code'].source.path, now.marketplace, 'path') || same([s.model, s.env, s.enabledPlugins['void-computer@void-code'], s.permissions.allow.includes('Bash(git status)')], ['opus', { DOCS: 'https://docs.t3.codes' }, true, true], 'the user\'s own settings')
  })
  check('Claude Code: the plugin starts the new app', () => {
    // A newer version of the plugin may have its own folder by now; every copy still there has to be right.
    const dir = path.dirname(path.dirname(now.pluginCopy))
    const copies = fs.readdirSync(dir).map(v => path.join(dir, v, '.mcp.json')).filter(f => fs.existsSync(f))
    if (!copies.length) return 'no copy of the plugin left'
    return copies.map(f => clean(f) || same(json(f).mcpServers.computer.command.toLowerCase(), now.exe.toLowerCase(), 'program') || same(json(f).mcpServers.computer.args, [now.mcp], 'script')).filter(Boolean).join('; ') || missing(now.mcp)
  })
  check('Claude Code: the transcripts', () => missing(now.transcripts))
  check('Codex', () => {
    const text = fs.readFileSync(now.codex, 'utf8')
    const names = file => text.toLowerCase().includes(JSON.stringify(file).toLowerCase())
    return clean(now.codex) || (names(now.exe) && names(now.mcp) ? '' : 'the block does not name the new app') || (text.includes('# my own note') && text.includes('[mcp_servers.docs]') ? '' : 'the user\'s own lines are gone')
  })
  check('Antigravity', () => clean(now.gemini) || same(json(now.gemini).mcpServers['void-computer'].args.at(-1), now.launcher, 'launcher') || same(json(now.gemini).mcpServers.docs, { command: 'npx', args: ['docs'] }, 'the user\'s own server'))
  return checks
}
