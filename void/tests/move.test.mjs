// The move of an earlier Void Code's data to its own folder, on a made-up user account in a temp folder (fixtures/
// move-world.mjs): the whole run, every step failing, every step cut off, folders in use, and what must stay alone.
// T3_CHECKOUT=<checkout> uses T3 Code's own test database. Run: node --test void/tests/move.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, describe, test } from 'node:test'
import { DESKTOP, buildWorld, claudeName, decideFor, endApps, git, journal, json, openApp, pointer, run, snapshot, startMove, steps, windows, withEnv, wouldPrune } from './fixtures/move-world.mjs'

const require = createRequire(import.meta.url)
const { STEPS } = require(path.join(DESKTOP, 'move-steps.cjs'))
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'void-move-')))
after(() => {
  endApps()
  for (const child of agents) child.kill('SIGKILL')
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})
const agents = new Set()
const needsWindows = windows ? false : 'only Windows refuses to rename a folder in use'

let worlds = 0
const world = options => {
  const root = path.join(base, String(++worlds))
  fs.mkdirSync(root)
  return buildWorld(root, options)
}
const moved = (w, p) => p.replace(w.t3, w.to)
const read = file => fs.readFileSync(file, 'utf8')
const planOf = dir => path.join(dir, 'plan.json')
const query = (file, sql) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db.prepare(sql).all().map(row => Object.values(row)[0])
  } finally {
    db.close()
  }
}
const database = w => path.join(w.to, 'userdata', 'statev2.sqlite')
const payloads = (w, table, where = '1') => query(database(w), `SELECT payload_json FROM orchestration_v2_projection_${table} WHERE ${where}`).map(t => JSON.parse(t))
const threadPaths = w => Object.fromEntries(payloads(w, 'threads').map(t => [t.id, t.worktreePath]))

function assertDatabase(w) {
  const file = database(w)
  const one = sql => query(file, sql)[0]
  assert.equal(one('PRAGMA integrity_check'), 'ok')
  const root = id => one(`SELECT workspace_root FROM projection_projects WHERE project_id = '${id}'`)
  assert.deepEqual(['none', 'big', 'other'].map(root), [path.join(w.to, 'scratch'), w.code, path.join(w.user, '.t3code', 'x')])
  assert.deepEqual(JSON.parse(one("SELECT tracked_folders_json FROM projection_projects WHERE project_id = 'big'")), [{ path: path.join(w.to, 'projects', 'made'), name: 'made' }, { path: w.code, name: 'big' }])
  assert.equal(JSON.parse(one("SELECT scripts_json FROM projection_projects WHERE project_id = 'big'"))[0].command, `node "${path.join(w.to, 'tools', 'x.js')}" --all`)
  const threads = Object.fromEntries(payloads(w, 'threads').map(t => [t.id, t]))
  assert.deepEqual(['t1', 't2', 't3', 't4', 'gone', 'root', 'away'].map(id => threads[id].worktreePath), [
    ...[w.w1, w.w2, w.w3, w.inner].map(p => moved(w, p)), path.join(w.to, 'scratch', '2026-01-01-deleted'), null, w.code,
  ])
  assert.deepEqual([threads.t1.branch, threads.t1.n], ['fix-a', 1.5])
  assert.equal(threads.t1.title, `about ${path.join(w.t3, 'x')}`, 'a title is history')
  assert.equal(payloads(w, 'provider_sessions', "provider_session_id = 's1'")[0].cwd, moved(w, w.w1))
  assert.equal(payloads(w, 'checkpoint_scopes', "scope_id = 'c1'")[0].cwd.toLowerCase(), moved(w, w.w1).toLowerCase())
  assert.equal(payloads(w, 'runs', "run_id = 'r1'")[0].workspacePreparation.worktreePath, moved(w, w.w2))
  for (const column of ['root', 'real_root', 'anchor', 'project_path', 'repositories_json']) assert.ok(!one(`SELECT ${column} FROM task_folders`).includes('.t3'), column)
  assert.equal(one("SELECT gate_script FROM scheduled_tasks WHERE task_id = 'k1'"), `test -d "${moved(w, w.w1)}" && echo ${path.join(w.to, 'x')}`)
  assert.equal(JSON.parse(one("SELECT workspace_strategy_json FROM scheduled_tasks WHERE task_id = 'k1'")).path, moved(w, w.w1))
  assert.equal(JSON.parse(one('SELECT input_json FROM workflow_runs')).cwd, moved(w, w.w1))
  assert.equal(one("SELECT worktree_path FROM projection_threads WHERE thread_id = 'v1'"), moved(w, w.w1))
  assert.equal(one("SELECT worktree_path FROM orchestration_v2_thread_launch_workflows WHERE command_id = 'l1'"), moved(w, w.w1))
  const outbox = id => JSON.parse(one(`SELECT payload_json FROM orchestration_v2_effect_outbox WHERE effect_id = '${id}'`)).cwd
  assert.deepEqual([outbox('e1'), outbox('e2')], [moved(w, w.w1), w.w1], 'work to do is changed, work done is history')
  const [picture] = payloads(w, 'turn_items', "turn_item_id = 'i1'")
  assert.equal(picture.viewedImagePath, path.join(w.to, 'scratch', 'shot.png').replaceAll('\\', '/'))
  assert.match(picture.output.text, /\.t3[\\/]/, 'what a tool said is history')
  const transcripts = path.join(w.projects, claudeName(moved(w, w.w1)), 'session', 'subagents')
  assert.equal(payloads(w, 'turn_items', "turn_item_id = 'i3'")[0].output.transcriptDir, transcripts)
  assert.equal(payloads(w, 'subagents', "subagent_id = 'a1'")[0].workflow.runHandles.transcriptDir, transcripts)
  assert.equal(payloads(w, 'messages', "message_id = 'm1'")[0].text, `look into ${w.w1}`)
}

/** Everything a finished move has to have reached, and everything it had to leave alone. */
function assertMoved(w, before) {
  assert.ok(!fs.existsSync(w.t3), 'the old data folder is gone')
  const now = snapshot(w.to)
  // Changed on purpose; everything else has to be there exactly as it was.
  const changed = /^userdata[\\/](statev2\.sqlite|settings\.json$|server-|shell-environment-cache|cli-command-path-entry|device|providers[\\/]antigravity[\\/]abc[\\/]config[\\/]mcp_config\.json|client-settings\.json$)|^void[\\/]marketplace[\\/].*\.mcp\.json$|^bin|^caches|[\\/]\.git$|[\\/]worktrees[\\/][^\\/]+[\\/]gitdir$/
  for (const [full, value] of Object.entries(before)) {
    const name = full.startsWith(`.t3${path.sep}`) ? full.slice(4) : null
    if (name && !changed.test(name)) assert.equal(now[name], value, name)
  }
  assert.ok(!fs.existsSync(path.join(w.appData, 't3code-v2')))
  assert.equal(json(path.join(w.appData, 'void-code', 'Local State')).os_crypt.encrypted_key, 'abc')
  assertDatabase(w)

  const settings = json(path.join(w.to, 'userdata', 'settings.json'))
  assert.equal(settings.addProjectBaseDirectory, path.join(w.to, 'projects'))
  assert.equal(settings.providerInstances.claude_work.launchArgs, `--settings "${path.join(w.to, 'userdata', 'x.json')}" --flag`)
  assert.equal(settings.mcpServers[0].cwd, w.to.replaceAll('\\', '/'))
  assert.equal(settings.theme, '.t3code')
  assert.deepEqual(settings.previousWorktreesDirectories ?? [], [])
  const groups = json(path.join(w.to, 'userdata', 'client-settings.json')).settings.sidebarProjectGroupingOverrides
  const spelled = p => (windows ? p.toLowerCase() : p)
  assert.deepEqual(groups, { [`env-1234:${spelled(path.join(w.to, 'projects', 'made'))}`]: 'separate', [`env-1234:${spelled(w.code)}`]: 'repository' })
  assert.equal(json(path.join(w.to, 'caches', 'acp-registry', 'package-installs', 'one.json')).packageRoot, path.join(w.to, 'tools', 'one'))
  assert.equal(read(path.join(w.to, 'userdata', 'cli-command-path-entry')), path.join(w.to, 'bin'))
  for (const name of ['bin', 'userdata/server-runtime.json', 'userdata/shell-environment-cache.json', 'userdata/device/bin']) assert.ok(!fs.existsSync(path.join(w.to, name)), name)
  assert.equal(read(path.join(w.user, '.gemini', 'config', 'skills', 'mine.md')), 'my skill')

  for (const [tree, branch] of [[moved(w, w.w1), 'fix-a'], [moved(w, w.w2), 'fix-b'], [moved(w, w.w3), 'side'], [w.w4, 'out'], [moved(w, w.inner), 'main'], [w.code, 'main']]) {
    assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), branch)
  }
  assert.equal(git(moved(w, w.w1), 'status', '--porcelain'), '?? changed.txt')
  // What the server does on its own after the start: with a wrong link it would throw the worktrees away here.
  for (const repo of [w.code, moved(w, w.inner)]) assert.equal(wouldPrune(repo), '')

  for (const file of ['.claude/settings.json', '.claude/plugins/known_marketplaces.json', '.codex/config.toml', '.gemini/config/mcp_config.json', '.claude/plugins/cache/void-code/void-computer/1.0.0-3c1771b3/.mcp.json', '.void/void/marketplace/plugins/void-computer/.mcp.json']) {
    const text = read(path.join(w.user, file))
    assert.ok(!text.includes('.t3') && text.includes('.void'), file)
    if (/toml$|\.mcp\.json$/.test(file)) assert.ok(text.includes(JSON.stringify(w.newExe)) && !text.includes(JSON.stringify(w.oldExe)), file)
  }
  const folders = fs.readdirSync(w.projects)
  assert.ok(folders.includes(claudeName(moved(w, w.w1))) && folders.includes(claudeName(moved(w, w.inner))))
  assert.ok(folders.includes(claudeName(path.join(w.t3, 'scratch', 'not-in-database'))), 'not a thread of ours')
  assert.deepEqual(fs.readdirSync(path.join(w.projects, claudeName(moved(w, w.w2)))), ['new.jsonl'], 'never onto an existing folder')
  assert.ok(fs.existsSync(path.join(w.user, '.claude-work', 'projects', claudeName(moved(w, w.w1)), 'work.jsonl')))

  const mark = json(path.join(w.to, 'void', 'moved-from-t3.json'))
  assert.deepEqual([mark.version, mark.from, mark.to, mark.leftovers, mark.announced], [1, w.t3, w.to, [], false])
  const registry = json(w.registry)
  assert.deepEqual(registry.Environment.Path, { type: 'REG_EXPAND_SZ', data: `C:\\one;${windows ? '%HOME_OF_USER%\\.void\\bin' : path.join(w.to, 'bin')};;C:\\two` })
  assert.ok(!('Software\\Classes\\t3code' in registry))
  assert.ok(!fs.existsSync(path.join(w.localAppData, 't3code-updater')))
  assert.ok(['committed', 'done'].includes(pointer(w).state))
}

/** A program that sits in `dir`, as a terminal of the user's does. Returns how to end it. */
async function sitIn(dir) {
  const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] })
  agents.add(child)
  await new Promise(resolve => child.stdout.once('data', resolve))
  return () => new Promise(resolve => {
    child.once('close', resolve)
    child.kill('SIGKILL')
  })
}

const change = (w, patch) => withEnv(w, () => journal.updatePointer(w.localAppData, patch))

describe('the move', { concurrency: 6 }, () => {
  test('takes everything along, once', async () => {
    const w = world()
    const before = snapshot(w.user)
    const dir = startMove(w)
    const result = await run(w, dir)
    assert.equal(result.code, 0, result.out)
    assert.deepEqual(result.events.filter(e => e.type === 'step').map(e => e.step), [...STEPS, 'cleanup'])
    assertMoved(w, before)
    assert.equal(decideFor(w).reason, 'has-data')
    // The copies are complete, without what a junction led to.
    assert.equal(json(path.join(dir, 'data', 'userdata', 'settings.json')).addProjectBaseDirectory, path.join(w.t3, 'projects'))
    for (const name of ['data/userdata/secrets/key.bin', 'data/userdata/environment-id', 'data/void/telegram/secret.dpapi', 'profile/Local State', 'database/statev2.sqlite-wal']) assert.ok(fs.existsSync(path.join(dir, name)), name)
    assert.ok(!fs.existsSync(path.join(dir, 'data', 'void', 'linked-skills')))
    // Again changes nothing, and what is moved is never taken back.
    const now = snapshot(w.user)
    assert.equal((await run(w, dir)).code, 0)
    assert.equal((await steps(w, ['rollback', planOf(dir)])).code, 0)
    assert.deepEqual(snapshot(w.user), now)
  })

  test('works in a folder with a space and an umlaut in its name', async () => {
    const w = world({ userName: 'Jörg Müller' })
    const before = snapshot(w.user)
    const result = await run(w, startMove(w))
    assert.equal(result.code, 0, result.out)
    assertMoved(w, before)
  })

  const moments = STEPS.flatMap(step => [
    `${step}:before`,
    ...(['wait', 'backup'].includes(step) ? [] : [`${step}:begun`, `${step}:mid`]),
    ...(step === 'commit' ? [] : [`${step}:after`]),
  ])

  for (const moment of moments) {
    test(`fails at ${moment}: everything back, byte for byte, and the next try goes through`, async () => {
      const w = world()
      const before = snapshot(w.user)
      const registry = read(w.registry)
      const time = fs.statSync(path.join(w.t3, 'userdata', 'statev2.sqlite')).mtimeMs
      const dir = startMove(w)
      const result = await run(w, dir, { VOID_MOVE_TEST_FAIL: moment })
      assert.equal(result.code, 3, result.out)
      assert.equal(result.types.at(-1), 'rolledback')
      assert.deepEqual(snapshot(w.user), before)
      assert.equal(read(w.registry), registry)
      assert.ok(Math.abs(fs.statSync(path.join(w.t3, 'userdata', 'statev2.sqlite')).mtimeMs - time) < 2000)
      assert.deepEqual([pointer(w).state, pointer(w).failures], ['rolledback', 1])
      assert.ok(!fs.existsSync(path.join(dir, 'database')), 'no gigabyte stays behind')
      assert.equal((await run(w, startMove(w))).code, 0)
      assertMoved(w, before)
    })
  }

  for (const moment of [...moments, 'commit:after']) {
    test(`cut off at ${moment}: the next start finishes it`, async () => {
      const w = world()
      const before = snapshot(w.user)
      const dir = startMove(w)
      const cut = await run(w, dir, { VOID_MOVE_TEST_KILL: moment })
      assert.notEqual(cut.code, 0, cut.out)
      assert.ok(!cut.types.includes('done') && !cut.types.includes('failed'), cut.out)
      assert.equal(decideFor(w).reason, 'resume')
      const result = await run(w, dir)
      assert.equal(result.code, 0, result.out)
      assertMoved(w, before)
    })
  }

  for (const moment of ['home:after', 'database:mid', 'database:after', 'registrations:mid', 'claude:mid', 'commit:before']) {
    test(`cut off at ${moment} and then taken back, itself cut off twice: byte for byte`, async () => {
      const w = world()
      const before = snapshot(w.user)
      const dir = startMove(w)
      await run(w, dir, { VOID_MOVE_TEST_KILL: moment })
      for (const at of ['rollback:begun', 'rollback:mid']) assert.notEqual((await steps(w, ['rollback', planOf(dir)], { VOID_MOVE_TEST_KILL: at })).code, 3)
      // Once it goes back it goes back, also when the next start asks to go on.
      const result = await run(w, dir)
      assert.equal(result.code, 3, result.out)
      assert.deepEqual(snapshot(w.user), before)
    })
  }

  test('a busy worktree stays behind and follows later', { skip: needsWindows }, async () => {
    const w = world()
    const before = snapshot(w.user)
    const leave = await sitIn(w.w1)
    const result = await run(w, startMove(w))
    assert.equal(result.code, 0, result.out)
    const left = [{ from: w.w1, to: moved(w, w.w1) }]
    assert.deepEqual(pointer(w).leftovers, left)
    assert.deepEqual(json(path.join(w.to, 'void', 'moved-from-t3.json')).leftovers, left)
    assert.ok(fs.existsSync(path.join(w.w1, 'changed.txt')) && fs.existsSync(moved(w, w.w2)) && fs.existsSync(moved(w, w.inner)))
    const paths = threadPaths(w)
    assert.deepEqual([paths.t1, paths.t2, paths.gone], [w.w1, moved(w, w.w2), path.join(w.to, 'scratch', '2026-01-01-deleted')])
    assert.deepEqual(json(path.join(w.to, 'userdata', 'settings.json')).previousWorktreesDirectories, [path.join(w.t3, 'worktrees')])
    assert.equal(git(w.w1, 'status', '--porcelain'), '?? changed.txt')
    assert.equal(wouldPrune(w.code), '')

    // Still in use; then beside a running server; then cut off in the middle; then done.
    const retry = env => steps(w, ['leftovers', w.localAppData], env)
    assert.equal(decideFor(w).retry.leftovers, false)
    change(w, { leftoversAt: 0 })
    assert.equal(decideFor(w).retry.leftovers, true)
    assert.equal((await retry()).code, 0)
    assert.deepEqual(pointer(w).leftovers, left)
    assert.equal(decideFor(w).retry.leftovers, false)
    await leave()
    const server = new DatabaseSync(path.join(w.to, 'userdata', 'server-owner.sqlite'))
    server.exec('BEGIN EXCLUSIVE')
    await retry()
    assert.ok(fs.existsSync(w.w1), 'never while a server has the data')
    server.close()
    assert.notEqual((await retry({ VOID_MOVE_TEST_KILL: 'leftovers:mid' })).code, 0)
    assert.equal(decideFor(w).retry.leftovers, true)
    assert.equal((await retry()).code, 0)
    assert.deepEqual(pointer(w).leftovers, [])
    assertMoved(w, before)
  })

  test('in use while it is cut off, free at the next start', { skip: needsWindows }, async () => {
    const w = world()
    const before = snapshot(w.user)
    const leave = await sitIn(w.w1)
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'home:after' })
    const state = json(path.join(dir, 'journal.json'))
    assert.deepEqual([state.state, state.leftovers.length], ['running', 1])
    await leave()
    const result = await run(w, dir)
    assert.equal(result.code, 0, result.out)
    change(w, { leftoversAt: 0 })
    assert.equal((await steps(w, ['leftovers', w.localAppData])).code, 0)
    assertMoved(w, before)
  })

  test('taken apart, and a failure later: everything back', { skip: needsWindows }, async () => {
    const w = world()
    const before = snapshot(w.user)
    const leave = await sitIn(w.w1)
    const result = await run(w, startMove(w), { VOID_MOVE_TEST_FAIL: 'claude:after' })
    assert.equal(result.code, 3, result.out)
    assert.deepEqual(snapshot(w.user), before)
    await leave()
  })

  test('user data in use stops the move and changes nothing', { skip: needsWindows }, async () => {
    const w = world()
    const before = snapshot(w.user)
    const leave = await sitIn(path.join(w.t3, 'userdata', 'attachments'))
    const result = await run(w, startMove(w))
    assert.equal(result.code, 3, result.out)
    assert.equal(result.events.find(e => e.type === 'failed').code, 'busy')
    assert.deepEqual(snapshot(w.user), before)
    await leave()
  })

  test('a server of another program is not stopped but named', async () => {
    const w = world()
    const owner = new DatabaseSync(path.join(w.t3, 'userdata', 'server-owner.sqlite'))
    owner.exec('BEGIN EXCLUSIVE')
    const result = await run(w, startMove(w))
    owner.close()
    assert.equal(result.code, 3, result.out)
    assert.deepEqual(result.events.find(e => e.type === 'failed'), { type: 'failed', code: 'busy', message: `another program uses ${w.t3}`, details: { pid: 1 } })
    assert.ok(fs.existsSync(path.join(w.t3, 'userdata', 'statev2.sqlite')))
  })

  test('what is left of the old program is ended, by its folder', async () => {
    const w = world()
    const before = snapshot(w.user)
    fs.rmSync(w.oldExe)
    fs.copyFileSync(process.execPath, w.oldExe)
    fs.chmodSync(w.oldExe, 0o755)
    const script = path.join(w.root, 'server.mjs')
    fs.writeFileSync(script, "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(process.argv[2]); db.exec('BEGIN EXCLUSIVE'); console.log('up'); setInterval(() => db, 1000)")
    const server = spawn(w.oldExe, [script, path.join(w.t3, 'userdata', 'server-owner.sqlite')], { stdio: ['ignore', 'pipe', 'ignore'], cwd: w.t3 })
    const ended = new Promise(resolve => server.once('close', resolve))
    await new Promise(resolve => server.stdout.once('data', resolve))
    const result = await run(w, startMove(w))
    server.kill('SIGKILL')
    assert.equal(result.code, 0, result.out)
    assert.match(result.out, /stopping Void Code\.exe/)
    await ended
    assertMoved(w, before)
  })

  test('two at once: the second waits and finds it done', async () => {
    const w = world()
    const before = snapshot(w.user)
    const dir = startMove(w)
    const both = await Promise.all([run(w, dir), run(w, dir)])
    assert.deepEqual(both.map(r => r.code), [0, 0])
    assert.equal(both.filter(r => r.events.some(e => e.step === 'home')).length, 1)
    assertMoved(w, before)
  })

  test('an early ~/.void without data and a profile already there are put aside, not deleted', async () => {
    const w = world()
    fs.mkdirSync(path.join(w.to, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(w.to, 'bin', 'early.cmd'), 'early')
    fs.mkdirSync(path.join(w.appData, 'void-code'))
    fs.writeFileSync(path.join(w.appData, 'void-code', 'Local State'), 'other')
    const before = snapshot(w.user)
    const failed = await run(w, startMove(w), { VOID_MOVE_TEST_FAIL: 'commit:before' })
    assert.equal(failed.code, 3, failed.out)
    assert.deepEqual(snapshot(w.user), before)
    const dir = startMove(w)
    assert.equal((await run(w, dir)).code, 0)
    assertMoved(w, before)
    const aside = fs.readdirSync(path.join(dir, 'aside')).map(n => n.replace(/^\d+-/, ''))
    assert.ok(aside.includes('.void') && aside.includes('void-code'))
  })

  test('a broken settings file of another program does not hold the data back', async () => {
    const w = world()
    const file = path.join(w.user, '.claude', 'settings.json')
    const claude = json(file)
    const result = await run(w, startMove(w), { VOID_MOVE_TEST_REGISTRATIONS: path.join(DESKTOP, '..', 'tests', 'fixtures', 'move-registrations.cjs'), VOID_MOVE_TEST_REGISTRATIONS_BROKEN: '1' })
    assert.equal(result.code, 0, result.out)
    assert.equal(json(file).model, claude.model)
    assert.ok(read(path.join(w.user, '.codex', 'config.toml')).includes('.t3'), 'the one after it is still open')
    assert.ok(pointer(w).pending.includes('registrations'))
    assert.equal(decideFor(w).retry.jobs, false)
    change(w, { retryAt: 0 })
    assert.equal(decideFor(w).retry.jobs, true)
    await steps(w, ['later', w.localAppData])
    assert.ok(!pointer(w).pending.includes('registrations'))
    assert.ok(!read(file).includes('.t3'))
  })

  test("another program's change to its settings survives the way back", async () => {
    const w = world()
    const file = path.join(w.user, '.claude', 'settings.json')
    const before = json(file)
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'claude:before' })
    fs.writeFileSync(file, JSON.stringify({ ...json(file), added: 'by Claude' }))
    assert.equal((await steps(w, ['rollback', planOf(dir)])).code, 3)
    assert.deepEqual(json(file), { ...before, added: 'by Claude' })
  })

  test('work done on half-moved data is never overwritten by the copy', async () => {
    const w = world()
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'git:before' })
    // home.cjs gave up for a while and started the app on it.
    withEnv(w, () => journal.markStarted(pointer(w)))
    const db = new DatabaseSync(database(w))
    db.exec("UPDATE projection_projects SET title = 'renamed since' WHERE project_id = 'big'")
    db.close()
    assert.equal((await steps(w, ['rollback', planOf(dir)])).code, 3)
    const file = path.join(w.t3, 'userdata', 'statev2.sqlite')
    assert.deepEqual(query(file, "SELECT title FROM projection_projects WHERE project_id = 'big'"), ['renamed since'])
    assert.deepEqual(query(file, "SELECT workspace_root FROM projection_projects WHERE project_id = 'none'"), [path.join(w.t3, 'scratch')])
    assert.equal(json(path.join(w.t3, 'userdata', 'settings.json')).addProjectBaseDirectory, path.join(w.t3, 'projects'))
  })

  test('the old program used the data again after a cut before the first change: copied anew', async () => {
    const w = world()
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'home:before' })
    const db = new DatabaseSync(path.join(w.t3, 'userdata', 'statev2.sqlite'))
    db.exec("UPDATE projection_projects SET title = 'renamed since' WHERE project_id = 'big'")
    db.close()
    const result = await run(w, dir, { VOID_MOVE_TEST_FAIL: 'commit:before' })
    assert.equal(result.code, 3, result.out)
    assert.deepEqual(query(path.join(w.t3, 'userdata', 'statev2.sqlite'), "SELECT title FROM projection_projects WHERE project_id = 'big'"), ['renamed since'])
  })

  test('cut off three times before the first change: the app runs on the old folder, and its work counts', async () => {
    const w = world()
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'backup:after' })
    change(w, { entries: 3, enteredAt: Date.now() })
    const app = openApp(w)
    const up = await app.ready
    assert.deepEqual([up.type, up.reason, up.home, up.profile], ['app', 'gave-up', w.t3, 't3code-v2'], app.out)
    await app.close()
    const file = path.join(w.t3, 'userdata', 'statev2.sqlite')
    const db = new DatabaseSync(file)
    db.exec("UPDATE projection_projects SET title = 'renamed since' WHERE project_id = 'big'")
    db.close()
    const before = snapshot(w.t3)
    assert.equal((await run(w, dir, { VOID_MOVE_TEST_FAIL: 'commit:before' })).code, 3)
    assert.deepEqual(snapshot(w.t3), before)
    assert.equal((await run(w, startMove(w))).code, 0)
  })

  test('a folder the old program makes anew during the move does not block the way back', async () => {
    const w = world()
    const before = snapshot(w.user)
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'profile:after' })
    fs.mkdirSync(path.join(w.t3, 'userdata'), { recursive: true })
    fs.writeFileSync(path.join(w.t3, 'userdata', 'new.txt'), 'x')
    assert.equal((await steps(w, ['rollback', planOf(dir)])).code, 3)
    assert.equal(fs.readdirSync(w.user).filter(n => n.startsWith('.t3.made-during-move')).length, 1)
    assert.deepEqual(Object.fromEntries(Object.entries(snapshot(w.user)).filter(([name]) => !name.startsWith('.t3.made'))), before)
  })
})

/** Every folder a thread works in, as the database in `home` names it, that is not there. */
const lostFolders = home => query(path.join(home, 'userdata', 'statev2.sqlite'), "SELECT json_extract(payload_json, '$.worktreePath') FROM orchestration_v2_projection_threads WHERE thread_id <> 'gone'")
  .filter(p => p && !fs.existsSync(p))
const alive = pid => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** A program that runs out of the data folder, as agents and cloudflared do. */
function agentIn(home) {
  const exe = path.join(home, 'caches', 'acp-registry', windows ? 'agent.exe' : 'agent')
  try {
    fs.linkSync(process.execPath, exe)
  } catch {
    fs.copyFileSync(process.execPath, exe)
  }
  fs.chmodSync(exe, 0o755)
  const child = spawn(exe, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  agents.add(child)
  return { child, end: () => new Promise(resolve => (child.once('close', resolve), child.kill('SIGKILL'))) }
}
const dataLock = w => path.join(w.localAppData, 'void-code-backup', 'data.sqlite')

describe('a Void Code that runs on the data', { concurrency: 4 }, () => {
  const LINK = 't3code://app/?__clerk_oauth_attempt=1'
  /** The move failed once, the app runs on the old folder. */
  const fallenBack = async (w, env) => {
    const app = openApp(w, { env: { VOID_MOVE_TEST_FAIL: 'git:after', VOID_MOVE_TEST_ANSWER: 'start', ...env } })
    const up = await app.ready
    assert.deepEqual([up.type, up.home, up.profile], ['app', w.t3, 't3code-v2'], app.out)
    return app
  }

  test('every further start goes to it: nothing is moved, stopped or counted, the link arrives', async () => {
    const w = world()
    const before = snapshot(w.t3)
    const app = await fallenBack(w)
    const agent = agentIn(w.t3)
    // Its server does not have the data yet; a click is quicker.
    for (const args of [[], [LINK], ['voidcode://open']]) {
      const second = openApp(w, { args })
      const event = await second.ready
      assert.deepEqual([event.type, event.home, event.profile, event.args], ['handed-over', w.t3, 't3code-v2', args], second.out)
      assert.ok(!second.events.some(e => e.type === 'relaunch'), 'without the window of the move')
    }
    assert.deepEqual([pointer(w).state, pointer(w).failures], ['rolledback', 1])
    assert.ok(alive(agent.child.pid) && agent.child.exitCode === null, 'its agent goes on')
    await agent.end()
    fs.rmSync(path.join(w.t3, 'caches', 'acp-registry', windows ? 'agent.exe' : 'agent'))
    assert.deepEqual(snapshot(w.t3), before)

    // Crashed or ended: free at once, also when its number belongs to another program by now.
    await app.close()
    const note = path.join(w.localAppData, 'void-code-backup', 'data.json')
    fs.writeFileSync(note, JSON.stringify({ ...json(note), pid: process.pid }))
    const next = openApp(w)
    const up = await next.ready
    assert.deepEqual([up.type, up.home, up.profile], ['app', w.to, 'void-code'], next.out)
    await next.close()
    assert.deepEqual(lostFolders(w.to), [])
    assert.equal(wouldPrune(w.code), '')
  })

  test('also after three failures and after half a day', async () => {
    const w = world()
    const app = await fallenBack(w)
    for (const patch of [{ failures: 3, failedAt: Date.now() }, { failures: 3, failedAt: 0 }]) {
      change(w, patch)
      const second = await openApp(w, { args: [LINK] }).ready
      assert.deepEqual([second.type, second.home, second.profile, second.args], ['handed-over', w.t3, 't3code-v2', [LINK]])
      assert.equal(pointer(w).failures, 3)
    }
    await app.close()
  })

  test('a start between the failed move and the app on the old folder does not move under it', async () => {
    const w = world()
    let quicker
    const app = openApp(w, {
      env: { VOID_MOVE_TEST_FAIL: 'git:after', VOID_MOVE_TEST_ANSWER: 'start' },
      // It finds nothing running yet and begins; whoever has the data first keeps it, the other one joins.
      between: () => (quicker = openApp(w, { args: [LINK] })),
    })
    const both = [await app.ready, await quicker.ready]
    const up = both.filter(e => e.type === 'app')
    assert.equal(up.length, 1, app.out + quicker.out)
    for (const event of both) assert.ok(['app', 'handed-over', 'exit'].includes(event.type), event.type)
    assert.deepEqual(lostFolders(up[0].home), [])
    assert.ok(fs.existsSync(path.join(up[0].home, 'userdata', 'statev2.sqlite')) && !fs.existsSync(path.join(up[0].home === w.to ? w.t3 : w.to, 'userdata')))
    await Promise.all([app.close(), quicker.close()])
  })

  test('the steps change nothing while an app has the data', async () => {
    const w = world()
    const app = await fallenBack(w)
    const before = snapshot(w.t3)
    const dir = withEnv(w, () => journal.createMove({ ...json(planOf(pointer(w).dir)) }))
    for (const command of ['run', 'rollback']) {
      const result = await steps(w, [command, planOf(dir)])
      assert.deepEqual([result.code, result.types], [5, ['in-use']], result.out)
    }
    assert.deepEqual(json(path.join(dir, 'journal.json')).ops, [])
    assert.deepEqual(snapshot(w.t3), before)
    await app.close()
    assert.equal((await run(w, dir)).code, 0)
  })

  test('an app that wants the old folder waits its turn while the steps work', async () => {
    const w = world()
    const lock = path.dirname(dataLock(w))
    fs.mkdirSync(lock, { recursive: true })
    const steps = new DatabaseSync(dataLock(w))
    steps.exec('BEGIN EXCLUSIVE')
    fs.writeFileSync(path.join(lock, 'data.json'), JSON.stringify({ kind: 'steps', pid: process.pid }))
    change(w, { state: 'running', mode: 'move', from: w.t3, to: w.to, entries: 3, enteredAt: Date.now(), usable: true })
    assert.deepEqual([decideFor(w).moving, decideFor(w).reason], [true, 'resume'])
    assert.equal(decideFor(w, { VOID_MOVE_SKIP: '1', VOIDCODE_HOME: w.t3 }).moving, true)
    steps.close()
    assert.equal(decideFor(w).reason, 'gave-up')
  })

  const STUCK = 'claude:before,rollback:home'
  test('the way back stops at the folder: the app gets data that fits together, and its work comes along later', async () => {
    const w = world()
    const before = snapshot(w.user)
    const app = openApp(w, { env: { VOID_MOVE_TEST_FAIL: STUCK, VOID_MOVE_TEST_ANSWER: 'start', VOID_MOVE_TEST_SERVER_AFTER: '0' } })
    const up = await app.ready
    assert.deepEqual([up.type, up.home, up.profile], ['app', w.to, 't3code-v2'], app.out)
    assert.deepEqual([pointer(w).state, pointer(w).usable], ['running', true])
    assert.deepEqual(lostFolders(w.to), [])
    for (const repo of [w.code, moved(w, w.inner)]) assert.equal(wouldPrune(repo), '')
    assert.equal(git(moved(w, w.w1), 'status', '--porcelain'), '?? changed.txt')
    assert.equal(json(path.join(w.to, 'userdata', 'settings.json')).addProjectBaseDirectory, path.join(w.to, 'projects'))
    assert.equal(payloads(w, 'threads', "thread_id = 't1'")[0].worktreePath, moved(w, w.w1))

    // A click at once and one half a day later: never under the running app, never its database.
    for (const patch of [{}, { entries: 3, enteredAt: 0 }]) {
      change(w, patch)
      const second = openApp(w, { args: [LINK] })
      const event = await second.ready
      assert.deepEqual([event.type, event.home, event.profile, event.args], ['handed-over', w.to, 't3code-v2', [LINK]], second.out)
      assert.deepEqual(lostFolders(w.to), [])
    }

    // What is made meanwhile: a project, and a thread in a new worktree.
    const tree = path.join(w.to, 'worktrees', 'Big Project', 'made-since')
    git(w.code, 'worktree', 'add', '-q', '-b', 'made-since', tree)
    fs.mkdirSync(path.join(w.to, 'scratch', 'made-since'))
    await app.close()
    const db = new DatabaseSync(database(w))
    db.exec(`UPDATE projection_projects SET workspace_root = '${path.join(w.to, 'scratch', 'made-since')}' WHERE project_id = 'other';
      UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.worktreePath', '${tree}') WHERE thread_id = 'away'`)
    db.close()
    change(w, { entries: 1 })
    const back = openApp(w, { env: { VOID_MOVE_TEST_ANSWER: 'start' } })
    const old = await back.ready
    assert.deepEqual([old.type, old.home, pointer(w).state], ['app', w.t3, 'rolledback'], back.out)
    await back.close()
    const file = path.join(w.t3, 'userdata', 'statev2.sqlite')
    assert.deepEqual(query(file, "SELECT workspace_root FROM projection_projects WHERE project_id = 'other'"), [path.join(w.t3, 'scratch', 'made-since')])
    assert.deepEqual(lostFolders(w.t3), [])
    assert.equal(wouldPrune(w.code), '')
    assert.equal(git(path.join(w.t3, 'worktrees', 'Big Project', 'made-since'), 'rev-parse', '--abbrev-ref', 'HEAD'), 'made-since')
    const settings = json(path.join(w.t3, 'userdata', 'settings.json'))
    assert.equal(settings.addProjectBaseDirectory, path.join(w.t3, 'projects'))
    for (const name of ['.claude/settings.json', '.codex/config.toml', '.gemini/config/mcp_config.json']) assert.equal(snapshot(w.user)[path.normalize(name)], before[path.normalize(name)], name)
    // And then everything moves after all, the new work too.
    const last = openApp(w)
    assert.equal((await last.ready).home, w.to, last.out)
    await last.close()
    assert.deepEqual(lostFolders(w.to), [])
    assert.equal(wouldPrune(w.code), '')
  })

  test('the way back is cut off after an app ran on it: conversations are found again, deleted worktrees stay away', async () => {
    const w = world()
    const app = openApp(w, { env: { VOID_MOVE_TEST_FAIL: STUCK, VOID_MOVE_TEST_ANSWER: 'start' } })
    assert.equal((await app.ready).home, w.to, app.out)
    const tree = path.join(w.to, 'worktrees', 'Big Project', 'made-since')
    git(w.code, 'worktree', 'add', '-q', '-b', 'made-since', tree)
    fs.mkdirSync(path.join(w.projects, claudeName(tree)))
    git(w.code, 'worktree', 'remove', '--force', moved(w, w.w2))
    await app.close()
    const db = new DatabaseSync(database(w))
    db.exec(`UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.worktreePath', '${tree}') WHERE thread_id = 'away'`)
    db.close()
    const { dir } = pointer(w)
    fs.rmSync(path.join(dir, 'test-FAIL-rollback-home'))
    // The database has its old paths again by then, so the second way back finds nothing to change in it.
    assert.notEqual((await steps(w, ['rollback', planOf(dir)], { VOID_MOVE_TEST_KILL: 'rollback:home' })).code, 3)
    assert.equal((await steps(w, ['rollback', planOf(dir)])).code, 3)
    const old = path.join(w.t3, 'worktrees', 'Big Project', 'made-since')
    assert.equal(git(old, 'rev-parse', '--abbrev-ref', 'HEAD'), 'made-since')
    assert.ok(fs.existsSync(path.join(w.projects, claudeName(old))), 'its conversation')
    assert.equal(query(path.join(w.t3, 'userdata', 'statev2.sqlite'), "SELECT json_extract(payload_json, '$.output.transcriptDir') FROM orchestration_v2_projection_turn_items WHERE turn_item_id = 'i3'")[0], path.join(w.projects, claudeName(w.w1), 'session', 'subagents'))
    for (const gone of [w.w2, path.join(w.code, '.git', 'worktrees', 'fix-b')]) assert.ok(!fs.existsSync(gone), gone)
    assert.equal(wouldPrune(w.code), '')
  })

  test("cut off right after a step went back, then stopped: it is done anew, and T3 Code's own files stay with it", async () => {
    const w = world()
    fs.mkdirSync(path.join(w.t3, 'runtime', 'versions'), { recursive: true })
    fs.writeFileSync(path.join(w.t3, 'runtime', 'versions', 't3.exe'), 't3')
    fs.writeFileSync(path.join(w.t3, 'service.env'), 'A=1')
    const dir = startMove(w)
    const cut = await run(w, dir, { VOID_MOVE_TEST_FAIL: 'profile:before', VOID_MOVE_TEST_KILL: 'rollback:mid' })
    assert.ok(!cut.types.includes('rolledback') && !cut.types.includes('stuck'), cut.out)
    assert.equal((await steps(w, ['rollback', planOf(dir)], { VOID_MOVE_TEST_FAIL: 'rollback:home' })).code, 4)
    assert.equal(pointer(w).usable, true)
    assert.deepEqual(['service.env', 'runtime'].map(name => [fs.existsSync(path.join(w.t3, name)), fs.existsSync(path.join(w.to, name))]), [[true, false], [true, false]])
    assert.deepEqual(lostFolders(w.to), [])
  })

  test('the way back stops twice: settings changed in between are kept', async () => {
    const w = world()
    let settings = path.join(w.to, 'userdata', 'settings.json')
    for (const [n, fail] of [STUCK, 'rollback:mid'].entries()) {
      const app = openApp(w, { env: { VOID_MOVE_TEST_FAIL: fail, VOID_MOVE_TEST_ANSWER: 'start' } })
      assert.equal((await app.ready).home, w.to, app.out)
      if (n === 0) fs.writeFileSync(settings, JSON.stringify({ ...json(settings), made: 'since' }))
      await app.close()
    }
    assert.equal((await steps(w, ['rollback', planOf(pointer(w).dir)])).code, 3)
    settings = path.join(w.t3, 'userdata', 'settings.json')
    assert.deepEqual([json(settings).made, json(settings).addProjectBaseDirectory], ['since', path.join(w.t3, 'projects')])
  })

  test('data that does not fit together is not started on', async () => {
    const w = world()
    // Cut off in the middle of the way back, three times: neither folder is whole.
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_FAIL: 'claude:before', VOID_MOVE_TEST_KILL: 'rollback:home' })
    assert.ok(lostFolders(w.to).length > 0, 'the database names the old folder again, the data is in the new one')
    change(w, { entries: 3, enteredAt: Date.now() })
    assert.deepEqual([decideFor(w).moving, decideFor(w).reason], [true, 'resume'])
    // The way back stops once more, and making it fit fails as well.
    const app = openApp(w, { env: { VOID_MOVE_TEST_FAIL: 'rollback:home,database:begun', VOID_MOVE_TEST_ANSWER: 'start' } })
    assert.equal((await app.ready).type, 'exit', app.out)
    const next = openApp(w, { env: { VOID_MOVE_TEST_ANSWER: 'start' } })
    const up = await next.ready
    assert.deepEqual([up.type, up.home], ['app', w.t3], next.out)
    assert.deepEqual(lostFolders(w.t3), [])
    await next.close()
  })

  test('really in use while it goes back', { skip: needsWindows }, async () => {
    const w = world()
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'git:after' })
    const leave = await sitIn(path.join(w.to, 'userdata', 'attachments'))
    const result = await steps(w, ['rollback', planOf(dir)])
    assert.equal(result.code, 4, result.out)
    assert.deepEqual([pointer(w).usable, fs.existsSync(w.t3)], [true, false])
    assert.deepEqual(lostFolders(w.to), [])
    assert.equal(wouldPrune(w.code), '')
    await leave()
    assert.equal((await steps(w, ['rollback', planOf(dir)])).code, 3)
    assert.deepEqual(lostFolders(w.t3), [])
  })

  test('a folder that stayed behind comes along when the way back stops a second time', { skip: needsWindows }, async () => {
    const w = world()
    const dir = startMove(w)
    let leave = await sitIn(w.w1)
    assert.equal((await run(w, dir, { VOID_MOVE_TEST_FAIL: STUCK })).code, 4)
    assert.deepEqual([lostFolders(w.to), json(path.join(dir, 'journal.json')).leftovers.length], [[], 1])
    await leave()
    leave = await sitIn(path.join(w.to, 'userdata', 'attachments'))
    const result = await steps(w, ['rollback', planOf(dir)])
    await leave()
    assert.deepEqual([result.code, pointer(w).usable], [4, true], result.out)
    assert.deepEqual([lostFolders(w.to), wouldPrune(w.code)], [[], ''])
    assert.equal((await steps(w, ['rollback', planOf(dir)])).code, 3)
    assert.deepEqual(lostFolders(w.t3), [])
  })

  test('cut off while a folder was in use, and the way back stops at once: the folder comes along with its thread', { skip: needsWindows }, async () => {
    const w = world()
    const dir = startMove(w)
    let leave = await sitIn(w.w1)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'registrations:mid' })
    await leave()
    leave = await sitIn(path.join(w.to, 'userdata', 'attachments'))
    const result = await run(w, dir, { VOID_MOVE_TEST_FAIL: 'claude:before,rollback:begun' })
    await leave()
    assert.deepEqual([result.code, pointer(w).usable], [4, true], result.out)
    assert.deepEqual([lostFolders(w.to), wouldPrune(w.code)], [[], ''])
    assert.ok(fs.existsSync(path.join(w.projects, claudeName(moved(w, w.w1)))), 'its conversation')
  })

  test('moved piece by piece: a worktree made between the pieces goes back with them', { skip: needsWindows }, async () => {
    const w = world()
    const leave = await sitIn(w.w1)
    const app = openApp(w, { env: { VOID_MOVE_TEST_FAIL: STUCK, VOID_MOVE_TEST_ANSWER: 'start' } })
    assert.equal((await app.ready).home, w.to, app.out)
    const made = home => path.join(home, 'worktrees', 'Big Project', 'made-since')
    git(w.code, 'worktree', 'add', '-q', '-b', 'made-since', made(w.to))
    fs.writeFileSync(path.join(made(w.to), 'work.txt'), 'not committed')
    fs.mkdirSync(path.join(w.to, 'new'))
    fs.writeFileSync(path.join(w.to, 'new', 'x.txt'), 'x')
    await Promise.all([leave(), app.close()])
    assert.equal((await steps(w, ['rollback', planOf(pointer(w).dir)])).code, 3)
    assert.equal(read(path.join(made(w.t3), 'work.txt')), 'not committed')
    assert.ok(fs.existsSync(path.join(w.t3, 'new', 'x.txt')) && !fs.existsSync(w.to), 'the next move would put aside what is still there')
    assert.equal(git(made(w.t3), 'rev-parse', '--abbrev-ref', 'HEAD'), 'made-since')
    assert.equal(wouldPrune(w.code), '')
  })

  test('a server that outlived its app: the way back and the way on wait for it and change nothing', async () => {
    const w = world()
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'git:before' })
    const server = new DatabaseSync(path.join(w.to, 'userdata', 'server-owner.sqlite'))
    server.exec('BEGIN EXCLUSIVE')
    const state = read(path.join(dir, 'journal.json'))
    for (const command of ['run', 'rollback']) {
      const result = await steps(w, [command, planOf(dir)])
      assert.deepEqual([result.code, result.events.find(e => e.type === 'failed')?.code], [5, 'busy'], result.out)
      assert.equal(read(path.join(dir, 'journal.json')), state)
    }
    server.close()
    assert.equal((await run(w, dir)).code, 0)
  })

  test('programs in the data folder are left alone when someone else has the database', async () => {
    const w = world()
    fs.rmSync(w.oldDir, { recursive: true })
    const agent = agentIn(w.t3)
    const owner = new DatabaseSync(path.join(w.t3, 'userdata', 'server-owner.sqlite'))
    owner.exec('BEGIN EXCLUSIVE')
    const result = await run(w, startMove(w))
    assert.equal(result.code, 3, result.out)
    assert.equal(agent.child.exitCode ?? agent.child.signalCode, null, 'not stopped')
    owner.close()
    await agent.end()
  })

  test('the window dies with its steps in a test, and the next start goes on', async () => {
    const w = world()
    const before = snapshot(w.user)
    const cut = openApp(w, { env: { VOID_MOVE_TEST_KILL: 'database:mid' } })
    assert.equal((await cut.ready).type, 'died', cut.out)
    assert.equal(decideFor(w).reason, 'resume')
    const next = openApp(w)
    assert.deepEqual([(await next.ready).type, next.events.at(-1).home], ['app', w.to], next.out)
    await next.close()
    fs.rmSync(path.join(w.appData, 'void-code', 'instance.sqlite'))
    // The program's place in what other programs know is this test's Node here.
    assert.deepEqual(lostFolders(w.to), [])
    assert.ok(Object.keys(before).length > 0)
  })
})

describe('what a failed or finished move leaves', { concurrency: 4 }, () => {
  test('taken back, but the copy cannot be deleted: it still counts as taken back', { skip: windows ? false : 'only Windows refuses to delete a file in use' }, async () => {
    const w = world()
    const dir = startMove(w)
    await run(w, dir, { VOID_MOVE_TEST_KILL: 'git:after' })
    const scanner = new DatabaseSync(path.join(dir, 'database', 'statev2.sqlite'), { readOnly: true })
    scanner.prepare('SELECT count(*) FROM sqlite_master').get()
    const result = await steps(w, ['rollback', planOf(dir)])
    scanner.close()
    assert.deepEqual([result.code, result.types.at(-1)], [3, 'rolledback'], result.out)
    assert.deepEqual([pointer(w).state, pointer(w).failures], ['rolledback', 1])
    assert.equal(decideFor(w).reason, 'move')
    assert.equal((await run(w, startMove(w))).code, 0)
  })

  test('cut off right after everything is back: the next start knows, whichever way it asks', async () => {
    for (const command of ['run', 'rollback']) {
      const w = world()
      const dir = startMove(w)
      await run(w, dir, { VOID_MOVE_TEST_FAIL: 'git:after', VOID_MOVE_TEST_KILL: 'rollback:after' })
      assert.deepEqual([json(path.join(dir, 'journal.json')).state, pointer(w).state], ['rolledback', 'running'])
      assert.equal((await steps(w, [command, planOf(dir)])).code, 3)
      assert.deepEqual([pointer(w).state, pointer(w).failures], ['rolledback', 1])
      assert.equal((await steps(w, [command, planOf(dir)])).code, 3)
      assert.equal(pointer(w).failures, 1, 'counted once')
      assert.equal((await run(w, startMove(w))).code, 0)
    }
  })

  test("folders left behind: a T3 Code that lives there by now keeps what is its own", async () => {
    const w = world()
    assert.equal((await run(w, startMove(w))).code, 0)
    const at = (...p) => path.join(w.t3, ...p)
    const put = file => {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'x')
    }
    for (const file of [at('worktrees', 'P', 'left', 'a.txt'), at('caches2', 'b.txt'), at('userdata', 'statev2.sqlite')]) put(file)
    fs.mkdirSync(at('scratch', '2026-12-30-t3-thread'), { recursive: true })
    fs.mkdirSync(at('projects'))
    const leftovers = [at('worktrees', 'P', 'left'), at('caches2')].map(from => ({ from, to: moved(w, from) }))
    change(w, { leftovers, leftoversAt: 0 })
    assert.equal((await steps(w, ['leftovers', w.localAppData])).code, 0)
    assert.deepEqual(pointer(w).leftovers, [])
    assert.ok(fs.existsSync(moved(w, at('worktrees', 'P', 'left', 'a.txt'))), 'our worktree comes along')
    assert.ok(!fs.existsSync(at('worktrees')), 'its empty folders go')
    for (const own of [at('caches2', 'b.txt'), at('scratch', '2026-12-30-t3-thread'), at('projects'), at('userdata', 'statev2.sqlite')]) assert.ok(fs.existsSync(own), own)
  })

  test('the test for lost worktrees sees one', () => {
    const w = world()
    assert.equal(wouldPrune(w.code), '')
    fs.renameSync(w.w1, path.join(w.root, 'away'))
    assert.match(wouldPrune(w.code), /fix-a/)
  })

  test('installed packages whose links lead into the old folder are named in the log', async () => {
    const w = world()
    const modules = path.join(w.w1, 'node_modules')
    fs.mkdirSync(path.join(modules, '.pnpm', 'left-pad'), { recursive: true })
    fs.symlinkSync(path.join(modules, '.pnpm', 'left-pad'), path.join(modules, 'left-pad'), 'junction')
    fs.mkdirSync(path.join(modules, '@scope'))
    fs.symlinkSync(path.join(modules, '.pnpm', 'left-pad'), path.join(modules, '@scope', 'pad'), 'junction')
    fs.symlinkSync(w.code, path.join(modules, 'elsewhere'), 'junction')
    const dir = startMove(w)
    assert.equal((await run(w, dir)).code, 0)
    const lines = read(path.join(dir, 'move.log')).split('\n').filter(l => l.includes('node_modules'))
    assert.equal(lines.length, 1)
    assert.ok(lines[0].includes(moved(w, modules)) && /\b2 links\b/.test(lines[0]), lines[0])
  })
})

describe('whose data it is', { concurrency: 4 }, () => {
  const withoutMark = w => {
    const { 'Software\\Void Code': _, ...rest } = json(w.registry)
    fs.writeFileSync(w.registry, JSON.stringify(rest))
  }

  test("a real T3 Code's folder is never touched", () => {
    for (const version of ['0.1.16', '0.1.17-nightly.3', '']) {
      const w = world({ version })
      withoutMark(w)
      const before = snapshot(w.root, [])
      const decision = decideFor(w)
      assert.deepEqual([decision.moving, decision.reason, decision.home], [false, 't3', w.to])
      assert.deepEqual(snapshot(w.root, []), before)
    }
  })

  test('an earlier Void Code was replaced, but T3 Code used the folder last: ask, once', () => {
    const w = world({ version: '0.1.16' })
    const decision = decideFor(w)
    assert.deepEqual([decision.moving, decision.ask, decision.shared], [true, true, false])
    change(w, { state: 'declined', from: w.t3 })
    assert.equal(decideFor(w).reason, 'declined')
  })

  test('shared with a standalone T3 Code: ask, and leave it its own programs', async () => {
    const w = world()
    const runtime = path.join(w.t3, 'runtime', 'versions', '0.1.16', 't3.exe')
    fs.mkdirSync(path.dirname(runtime), { recursive: true })
    fs.writeFileSync(runtime, 't3')
    fs.writeFileSync(path.join(w.t3, 'service.env'), 'A=1')
    const before = snapshot(w.user)
    const decision = decideFor(w)
    assert.deepEqual([decision.moving, decision.ask, decision.shared], [true, true, true])
    const failed = await run(w, startMove(w), { VOID_MOVE_TEST_FAIL: 'commit:begun' })
    assert.equal(failed.code, 3, failed.out)
    assert.deepEqual(snapshot(w.user), before)
    const result = await run(w, startMove(w))
    assert.equal(result.code, 0, result.out)
    assert.equal(read(runtime), 't3')
    assert.equal(read(path.join(w.t3, 'service.env')), 'A=1')
    assert.deepEqual(fs.readdirSync(w.t3).sort(), ['runtime', 'service.env'])
    assertDatabase(w)
    // Its folder lives on. What it puts there from now on is its own and is not asked about.
    fs.cpSync(path.join(w.to, 'userdata'), path.join(w.t3, 'userdata'), { recursive: true, filter: f => !f.includes('antigravity') })
    fs.writeFileSync(path.join(w.t3, 'userdata', 'desktop-last-started-version'), '0.1.17')
    fs.rmSync(path.join(w.to, 'userdata'), { recursive: true })
    assert.equal(decideFor(w).reason, 't3')
  })

  test("a data folder of the user's own stays where it is", async () => {
    const root = path.join(base, `own-${++worlds}`)
    fs.mkdirSync(root)
    const w = buildWorld(root, { dataHome: path.join(root, 'user', 'my data', 't3 home') })
    const before = snapshot(w.t3)
    const decision = decideFor(w)
    assert.deepEqual([decision.moving, decision.custom, decision.legacy], [true, true, w.t3])
    const failed = await run(w, startMove(w), { VOID_MOVE_TEST_FAIL: 'commit:before' })
    assert.equal(failed.code, 3, failed.out)
    assert.deepEqual(snapshot(w.t3), before)
    assert.ok(fs.existsSync(path.join(w.appData, 't3code-v2', 'Local State')))
    const result = await run(w, startMove(w))
    assert.equal(result.code, 0, result.out)
    // The old launchers go: the app would take them for somebody else's and never write its own.
    const others = found => Object.fromEntries(Object.entries(found).filter(([name]) => !/^bin|\.mcp\.json$/.test(name)))
    assert.deepEqual(others(snapshot(w.t3)), others(before))
    assert.equal(json(path.join(w.t3, 'void', 'marketplace', 'plugins', 'void-computer', '.mcp.json')).mcpServers.computer.command, w.newExe, 'only the program moved')
    assert.ok(!fs.existsSync(path.join(w.t3, 'bin', 'void.cmd')))
    assert.ok(!fs.existsSync(w.user + '/.void'))
    assert.ok(fs.existsSync(path.join(w.appData, 'void-code', 'Local State')))
    assert.deepEqual(json(w.registry).Environment.VOIDCODE_HOME, { type: 'REG_SZ', data: w.t3 })
    // Windows gives the variable only to programs started later; until then the journal says it.
    const next = decideFor(w)
    assert.deepEqual([next.moving, next.reason, next.env, next.home], [false, 'custom-home', { VOIDCODE_HOME: w.t3 }, w.t3])
    assert.equal(decideFor(w, { VOIDCODE_HOME: w.t3 }).reason, 'own-home')
  })
})

test('a test run refuses every path outside its folder', async () => {
  const w = world()
  const dir = startMove(w)
  const outside = path.join(base, 'outside')
  fs.mkdirSync(outside)
  fs.writeFileSync(planOf(dir), JSON.stringify({ ...json(planOf(dir)), from: outside }))
  const result = await run(w, dir)
  assert.equal(result.code, 4)
  assert.match(result.out, /refused to touch/)
  assert.deepEqual(fs.readdirSync(outside), [])
  assert.equal(decideFor(w, { VOID_PORT_BASE: '34860', VOID_MOVE_TEST: '' }).reason, 'test-copy')
  assert.equal(decideFor(w, { CODEX_HOME: outside }).reason, 'test-copy')
})
