// The seed and the checks of the update tests (tools/lib/old-home.mjs), tried on a temporary home: with a plain copy of
// the move, and with the real one, killed at the points where the fault test on GitHub kills it. Before the move the
// checks have to fail, after it all of them have to pass.
//   node --test void/tests/old-home.test.mjs
import { voidHome } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { SCRATCH_THREAD, WORKTREE_THREAD, killPoint, movedHomeChecks, notCutOff, oldHomePlaces, seedOldHome, wouldPrune } from '../../tools/lib/old-home.mjs'
import { cloneTree, decideFor, run, startMove } from './fixtures/move-world.mjs'

const { STEPS } = createRequire(import.meta.url)('../desktop/move-steps.cjs')

const AT = '2026-10-27T10:00:00.000Z'
/** The four tables the seed writes to, with what it finds in them (T3 Code's fixture statev2.sqlite has the same). */
function database(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, scripts_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_checkpoint_scopes (scope_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT, node_id TEXT NOT NULL, parent_scope_id TEXT, provider_thread_id TEXT, kind TEXT NOT NULL, ordinal_within_parent INTEGER NOT NULL, advances_app_run_count INTEGER NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);`)
  db.prepare('INSERT INTO projection_projects VALUES (?, ?, ?, ?, ?, ?, NULL)').run('launch-check-project', 'Launch Check', '/tmp/t3-launch-check-workspace', '[]', AT, AT)
  db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, ?, ?, ?, ?, ?)').run(WORKTREE_THREAD, 'launch-check-project', 'Second thread', AT, AT, JSON.stringify({ id: WORKTREE_THREAD, projectId: 'launch-check-project', branch: null, worktreePath: null, lineage: { parentThreadId: null } }))
  db.prepare('INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?)').run('launch-check-other-user', WORKTREE_THREAD, AT, AT, JSON.stringify({ id: 'launch-check-other-user', threadId: WORKTREE_THREAD, text: 'hi' }))
  db.close()
}

/** A temporary home as the earlier Void Code and the seed leave it, with its old and its new places. */
function filledHome(t) {
  // The long name: git would write C:\Users\RUNNER~1 out in full.
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'void-old-home-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const programs = path.join(home, 'AppData', 'Local', 'Programs')
  const before = oldHomePlaces(home, path.join(home, '.t3'), path.join(programs, 't3code', 'Void Code.exe'))
  const now = oldHomePlaces(home, path.join(home, '.void'), path.join(programs, 'void-code', 'Void Code.exe'))
  const real = process.env.T3_CHECKOUT && path.join(process.env.T3_CHECKOUT, 'scripts/fixtures/desktop-launch/statev2.sqlite')
  if (real && fs.existsSync(real)) {
    fs.mkdirSync(path.dirname(before.database), { recursive: true })
    fs.copyFileSync(real, before.database)
  } else database(before.database)
  seedOldHome(before)
  return { home, before, now, failed: () => movedHomeChecks(before, now).filter(c => !c.ok) }
}

test('the checks fail before the move and pass after it', t => {
  const { before, now, failed } = filledHome(t)
  // The registrations are looked at where they are; everything else is not there yet. Every single check has to notice.
  assert.equal(failed().length, movedHomeChecks(before, now).length, `passed too early: ${movedHomeChecks(before, now).filter(c => c.ok).map(c => c.name)}`)

  fs.renameSync(before.data, now.data)
  assert.ok(failed().length >= 7, 'the folder alone is not the move')
  // Swapped as text: plain, and the way JSON and TOML write a backslash.
  const swaps = [[before.data, now.data], [path.dirname(before.exe), path.dirname(now.exe)]].flatMap(([a, b]) => [[a, b], [JSON.stringify(a).slice(1, -1), JSON.stringify(b).slice(1, -1)]])
  const moved = text => swaps.reduce((all, [a, b]) => all.replaceAll(a, b), text)
  for (const file of [now.known, now.claudeSettings, now.pluginCopy, now.codex, now.gemini]) fs.writeFileSync(file, moved(fs.readFileSync(file, 'utf8')))
  fs.renameSync(before.transcripts, now.transcripts)
  const db = new DatabaseSync(now.database)
  for (const [table, id, column] of [['projection_projects', 'project_id', 'workspace_root'], ['orchestration_v2_projection_threads', 'thread_id', 'payload_json'], ['orchestration_v2_projection_checkpoint_scopes', 'scope_id', 'payload_json']]) {
    for (const row of db.prepare(`SELECT ${id} AS id, ${column} AS value FROM ${table}`).all()) db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${id} = ?`).run(moved(row.value), row.id)
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orchestration_v2_projection_threads WHERE thread_id = ?').get(SCRATCH_THREAD).n, 1)
  db.close()
  assert.deepEqual(failed().map(c => c.name), ['the git worktree works'], JSON.stringify(failed()))
  assert.match(wouldPrune(now.repo), /move-test/, 'the link in the repository still names the old place')
  execFileSync('git', ['worktree', 'repair', now.worktree], { cwd: now.repo, stdio: 'ignore' })
  assert.equal(wouldPrune(now.repo), '')
  assert.deepEqual(failed(), [])
})

/** The seeded home as an account the real move may work on: everything it reads or writes is inside `home`. */
function account(t) {
  const seeded = filledHome(t)
  const { home, before, now } = seeded
  const put = (file, content) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    return file
  }
  const appData = path.join(home, 'AppData', 'Roaming')
  const localAppData = path.join(home, 'AppData', 'Local')
  put(path.join(before.data, 'userdata', 'desktop-last-started-version'), '0.1.16-void.8')
  put(path.join(appData, 't3code-v2', 'Local State'), '{}')
  put(before.exe, 'program')
  put(now.exe, 'new program')
  const temp = path.join(home, 'tmp')
  fs.mkdirSync(temp)
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, XDG_CONFIG_HOME: appData, XDG_STATE_HOME: localAppData, TEMP: temp, TMP: temp, TMPDIR: temp,
    VOID_MOVE_TEST: '1', VOID_MOVE_TEST_ROOT: home, VOID_MOVE_TEST_REGISTRY: put(path.join(home, 'registry.json'), '{}'), VOID_MOVE_TEST_PATIENCE: '250',
  }
  for (const name of ['VOIDCODE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME']) delete env[name]
  return { ...seeded, world: { env, user: home, root: home, newExe: now.exe, localAppData }, pointer: path.join(localAppData, 'void-code-backup', 't3-move.json') }
}

// As tools/move-faults-windows.mjs does it with the installed app. A kill point this seed never comes to shows up here,
// not after 40 minutes on GitHub.
test('the real move, killed at each kill point of the fault test, really stops there and the next start finishes it', async t => {
  const { home, failed, world, pointer } = account(t)
  assert.ok(!home.startsWith(voidHome))
  assert.match(notCutOff(pointer), /no move began/)
  // The same home for every round, under the same name: git writes full paths.
  const aside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'void-old-home-aside-')))
  t.after(() => fs.rmSync(aside, { recursive: true, force: true, maxRetries: 5 }))
  cloneTree(home, path.join(aside, 'home'))
  for (const [i, name] of STEPS.entries()) {
    await t.test(name, async () => {
      if (i) {
        for (const entry of fs.readdirSync(home)) fs.rmSync(path.join(home, entry), { recursive: true, force: true, maxRetries: 5 })
        cloneTree(path.join(aside, 'home'), home)
      }
      const at = killPoint(name)
      const dir = startMove(world)
      const killed = await run(world, dir, { VOID_MOVE_TEST_KILL: at })
      assert.ok(killed.signal === 'SIGKILL' || killed.code !== 0, killed.out)
      assert.equal(notCutOff(pointer, at), '')
      // Without a point: before the commit, as a kill from outside has to hit it.
      if (name === 'commit') assert.match(notCutOff(pointer), /^committed after/)
      else assert.equal(notCutOff(pointer), '')
      const other = killPoint(STEPS[(i + 1) % STEPS.length])
      assert.match(notCutOff(pointer, other), /never came to/, 'a kill that did not happen is noticed')
      assert.equal(decideFor(world).reason, 'resume')
      const second = await run(world, dir, { VOID_MOVE_TEST_KILL: at })
      assert.equal(second.code, 0, second.out)
      assert.match(notCutOff(pointer, at), /the move ended/)
      assert.deepEqual(failed(), [])
    })
  }
})
