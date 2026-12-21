// The seed and the checks of the update tests (tools/lib/old-home.mjs), tried on a temporary home with a plain copy of
// the move: before it the checks have to fail, after it all of them have to pass.
//   node --test void/tests/old-home.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { SCRATCH_THREAD, WORKTREE_THREAD, movedHomeChecks, oldHomePlaces, seedOldHome } from '../../tools/lib/old-home.mjs'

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

test('the checks fail before the move and pass after it', t => {
  // The long name: git would write C:\Users\RUNNER~1 out in full.
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'void-old-home-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const programs = path.join(home, 'AppData', 'Local', 'Programs')
  const before = oldHomePlaces(home, path.join(home, '.t3'), path.join(programs, 't3code', 'Void Code.exe'))
  const now = oldHomePlaces(home, path.join(home, '.void'), path.join(programs, 'void-code', 'Void Code.exe'))
  const failed = () => movedHomeChecks(before, now).filter(c => !c.ok)

  const real = process.env.T3_CHECKOUT && path.join(process.env.T3_CHECKOUT, 'scripts/fixtures/desktop-launch/statev2.sqlite')
  if (real && fs.existsSync(real)) {
    fs.mkdirSync(path.dirname(before.database), { recursive: true })
    fs.copyFileSync(real, before.database)
  } else database(before.database)
  seedOldHome(before)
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
  execFileSync('git', ['worktree', 'repair', now.worktree], { cwd: now.repo, stdio: 'ignore' })
  assert.deepEqual(failed(), [])
})
