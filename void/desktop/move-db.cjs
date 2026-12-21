// The data folder's paths inside the database. Only the values something still works with are changed (where a project
// or thread lives, what a checkpoint restores); messages, tool output and titles are history and stay as written.
// Offline, in one transaction, and only the named keys: a blanket replace would rewrite history and the search index.
const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

// [table, column, kind]. kind: 'path' the value is a path; 'text' paths inside a command; 'json' every string of a
// JSON value; { keys } these keys of a JSON value, each holding a path. A table or column another version of the app
// does not have is left out.
const COLUMNS = [
  ['projection_projects', 'workspace_root', 'path'],
  ['projection_projects', 'favicon_path', 'path'],
  ['projection_projects', 'tracked_folders_json', 'json'],
  ['projection_projects', 'scripts_json', 'json'],
  ['orchestration_v2_projection_threads', 'payload_json', { keys: ['$.worktreePath'] }],
  ['orchestration_v2_projection_provider_sessions', 'payload_json', { keys: ['$.cwd'] }],
  ['orchestration_v2_projection_checkpoint_scopes', 'payload_json', { keys: ['$.cwd'] }],
  ['orchestration_v2_projection_runs', 'payload_json', { keys: ['$.workspacePreparation.worktreePath'] }],
  ['task_folders', 'root', 'path'],
  ['task_folders', 'real_root', 'path'],
  ['task_folders', 'project_root', 'path'],
  ['task_folders', 'anchor', 'path'],
  ['task_folders', 'project_path', 'path'],
  ['task_folders', 'repositories_json', 'json'],
  ['orchestration_v2_thread_launch_workflows', 'worktree_path', 'path'],
  ['projection_threads', 'worktree_path', 'path'],
  ['scheduled_tasks', 'workspace_strategy_json', 'json'],
  ['scheduled_tasks', 'gate_script', 'text'],
  ['workflow_runs', 'input_json', 'json'],
  ['orchestration_v2_effect_outbox', 'payload_json', 'json', "status IN ('pending', 'running')"],
  // Only shown: a picture an agent looked at, the file a change belongs to.
  ['orchestration_v2_projection_turn_items', 'payload_json', { keys: ['$.viewedImagePath', '$.fileName'], when: ['"viewedImagePath"', '"fileName"'] }],
]

// Where a workflow's agents keep their transcripts: below Claude's folder for the working directory (move-steps.cjs).
const TRANSCRIPTS = [
  ['orchestration_v2_projection_subagents', 'payload_json', { keys: ['$.workflow.runHandles.transcriptDir', '$.workflow.runHandles.scriptPath'], when: ['"runHandles"'] }],
  ['orchestration_v2_projection_turn_items', 'payload_json', { keys: ['$.output.transcriptDir', '$.output.scriptPath'], when: ['"transcriptDir"'] }],
]

// The folders agents worked in, to find what Claude keeps per working directory.
const CWDS = new Set(['projection_projects.workspace_root', 'orchestration_v2_projection_threads.payload_json', 'orchestration_v2_projection_provider_sessions.payload_json', 'orchestration_v2_projection_checkpoint_scopes.payload_json'])

const mapJson = (text, mapper) => {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return text
  }
  const next = mapper.deep(value)
  return next === value ? text : JSON.stringify(next)
}

/** Rows to change, as [rowid, new value(s)]. */
function changesIn(db, [table, column, kind, where], mapper, cwds) {
  const changes = []
  if (typeof kind === 'string') {
    const map = { path: mapper.path, text: mapper.text, json: v => mapJson(v, mapper) }[kind]
    const rows = db.prepare(`SELECT rowid AS id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL${where ? ` AND ${where}` : ''}`)
    for (const { id, value } of rows.iterate()) {
      if (typeof value !== 'string') continue
      const next = map(value)
      if (next === value) continue
      changes.push([id, next])
      if (CWDS.has(`${table}.${column}`)) cwds?.set(value, next)
    }
    return { sql: `UPDATE OR IGNORE ${table} SET ${column} = ? WHERE rowid = ?`, changes: changes.map(([id, next]) => [next, id]) }
  }
  const values = kind.keys.map((key, i) => `json_extract(${column}, '${key}') AS v${i}`).join(', ')
  // The text test first: looking for a word is much cheaper than reading a gigabyte of JSON.
  const filter = kind.when ? `(${kind.when.map(w => `instr(${column}, '${w}')`).join(' OR ')}) AND ` : ''
  const rows = db.prepare(`SELECT rowid AS id, ${values} FROM ${table} WHERE CASE WHEN ${filter}json_valid(${column}) THEN 1 ELSE 0 END`)
  for (const row of rows.iterate()) {
    const set = []
    kind.keys.forEach((key, i) => {
      const value = row[`v${i}`]
      if (typeof value !== 'string') return
      const next = mapper.path(value)
      if (next === value) return
      set.push([key, next])
      if (CWDS.has(`${table}.${column}`)) cwds?.set(value, next)
    })
    if (set.length) changes.push([row.id, set])
  }
  return { set: (id, set) => [`UPDATE ${table} SET ${column} = json_set(${column}, ${set.map(([key]) => `'${key}', ?`).join(', ')}) WHERE rowid = ?`, [...set.map(([, v]) => v), id]], changes }
}

/**
 * Rewrites one database file. beforeCommit(result) runs inside the open transaction. Returns
 * { counts: { 'table.column': rows }, cwds: [{ from, to }], check: 'ok' | what SQLite found }.
 */
function rewriteDatabase(file, mapper, { columns = COLUMNS, beforeCommit, check = true } = {}) {
  if (!fs.existsSync(file)) return { counts: {}, cwds: [], check: 'ok' }
  // No foreign keys: only paths change, and an old row without its parent must not stop the move.
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false })
  const counts = {}
  const cwds = new Map()
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL')
    const has = new Set()
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
      for (const column of columns.some(c => c[0] === name) ? db.prepare(`PRAGMA table_info(${name})`).all() : []) has.add(`${name}.${column.name}`)
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const entry of columns) {
        const name = `${entry[0]}.${entry[1]}`
        if (!has.has(name)) continue
        const { sql, set, changes } = changesIn(db, entry, mapper, cwds)
        const prepared = new Map()
        const statement = text => prepared.get(text) ?? prepared.set(text, db.prepare(text)).get(text)
        for (const change of changes) {
          const [text, values] = sql ? [sql, change] : set(...change)
          statement(text).run(...values)
        }
        if (changes.length) counts[name] = (counts[name] ?? 0) + changes.length
      }
      const result = { counts, cwds: [...cwds].map(([from, to]) => ({ from, to })) }
      beforeCommit?.(result)
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw error
    }
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    return { counts, cwds: [...cwds].map(([from, to]) => ({ from, to })), check: check ? quickCheck(db) : 'ok' }
  } finally {
    db.close()
  }
}

const quickCheck = db => Object.values(db.prepare('PRAGMA quick_check(1)').get() ?? {})[0] ?? 'no answer'

/** What SQLite says about a file nothing else has open. */
function checkDatabase(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return quickCheck(db)
  } finally {
    db.close()
  }
}

/** Whether another program holds this lock file; the same test the app itself makes (T3's DesktopHomeOwner.ts). */
function isLocked(file) {
  if (!fs.existsSync(file)) return false
  try {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout = 0')
      db.prepare('SELECT count(*) FROM sqlite_master').get()
      return false
    } finally {
      db.close()
    }
  } catch (error) {
    return error?.errcode === 5
  }
}

/** Whether a server owns the data folder. */
const ownerLocked = home => isLocked(path.join(home, 'userdata', 'server-owner.sqlite'))

module.exports = { rewriteDatabase, checkDatabase, isLocked, ownerLocked, COLUMNS, TRANSCRIPTS }
