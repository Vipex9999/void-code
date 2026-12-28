// Cloud Sync: what this PC remembers between two runs, in state.sqlite in the extension's own data folder. Nothing of it
// is a secret (those are in secrets.mjs), and nothing in it is needed to read a thread: when it is lost, this PC is a
// new one for the others, and the versions in the cloud tell what it has.
//
//   threads    one row for each thread that was here at the last look:
//                clock, fingerprint   the version the cloud knows it as
//                local                fingerprint of the thread as it is here. Another one than `fingerprint` where a side
//                                     chat stays or stays deleted, or a fork shows a copy: that is no version of its own
//                revision             of the server, when `local` was looked up. Unchanged means nothing to do
//                info                 what the manifest says about it (versions.mjs)
//                header               threads, turns and folders of it, for the next import
//                entry, sent          its entry in the manifest; sent 0: the entry is still that of an older version
//                highest              the highest number of its own this PC has ever given a version of the thread
//                deleted              the user deleted it ('user'), or only the empty rest of it came ('shell')
//                lost                 1: the thread was set back (a restored database), `entry` is another version now
//   copies     versions that are here as a thread of their own, for the forks that show them
//   projects   which project and folder a project of the cloud is here; folder null: threads without a project
//   devices    the highest manifest seen of each other PC
//   work       what was begun and has to be finished or cleared away after a restart
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fail } from './crypto.mjs'

export const STATE_FILE = 'state.sqlite'
const VERSION = 1
const TABLES = `
  CREATE TABLE meta (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;
  CREATE TABLE threads (
    id TEXT PRIMARY KEY, clock TEXT NOT NULL, fingerprint TEXT NOT NULL, local TEXT, revision INTEGER NOT NULL,
    info TEXT NOT NULL, header TEXT NOT NULL, entry TEXT, sent INTEGER NOT NULL DEFAULT 0, highest INTEGER NOT NULL DEFAULT 0,
    deleted TEXT, lost INTEGER NOT NULL DEFAULT 0
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE copies (fingerprint TEXT PRIMARY KEY, thread TEXT NOT NULL, version TEXT NOT NULL, number INTEGER NOT NULL) STRICT, WITHOUT ROWID;
  CREATE TABLE projects (id TEXT PRIMARY KEY, folder TEXT, project TEXT) STRICT, WITHOUT ROWID;
  CREATE TABLE devices (id TEXT PRIMARY KEY, seen INTEGER NOT NULL) STRICT, WITHOUT ROWID;
  CREATE TABLE work (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT, WITHOUT ROWID;
`
const JSON_COLUMNS = ['clock', 'info', 'header', 'entry']
const COLUMNS = ['id', 'clock', 'fingerprint', 'local', 'revision', 'info', 'header', 'entry', 'sent', 'highest', 'deleted', 'lost']
const EMPTY = { local: null, revision: -1, entry: null, sent: 0, highest: 0, deleted: null, lost: 0 }

function openFile(file) {
  const db = new DatabaseSync(file)
  try {
    // FULL: a version that was given away must not be given a second time after a power cut.
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL')
    const { user_version: version } = db.prepare('PRAGMA user_version').get()
    if (version > VERSION) fail('too_new', 'the notes of Cloud Sync on this PC were written by a newer Void Code')
    if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') throw Object.assign(new Error('damaged'), { code: 'ERR_SQLITE_ERROR', errcode: 11 })
    if (version === 0) db.exec(`BEGIN IMMEDIATE; ${TABLES} PRAGMA user_version = ${VERSION}; COMMIT`)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** @param {string} dir  the extension's data folder */
export function openState(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, STATE_FILE)
  let db, replaced = false
  try {
    db = openFile(file)
  } catch (error) {
    // 11 damaged, 26 not a database. Everything else (locked, no space) passes, and nothing may be thrown away for it.
    if (![11, 26].includes(error?.errcode)) throw error
    for (const end of ['-wal', '-shm']) {
      try { fs.unlinkSync(file + end) } catch (gone) { if (gone.code !== 'ENOENT') throw gone }
    }
    fs.renameSync(file, `${file}.damaged`)
    db = openFile(file)
    replaced = true
  }
  const statements = new Map()
  const sql = text => statements.get(text) ?? statements.set(text, db.prepare(text)).get(text)
  const read = row => {
    if (!row) return null
    const next = { ...row }
    for (const column of JSON_COLUMNS) next[column] = row[column] === null ? null : JSON.parse(row[column])
    return next
  }
  let depth = 0

  const state = {
    file,
    /** The old notes were damaged and lie beside the new ones. */
    replaced,
    /** All of it or nothing, also when the power goes. */
    atomically(work) {
      if (depth > 0) return work()
      sql('BEGIN IMMEDIATE').run()
      depth++
      try {
        const result = work()
        sql('COMMIT').run()
        return result
      } catch (error) {
        sql('ROLLBACK').run()
        throw error
      } finally {
        depth--
      }
    },
    get: (name, otherwise = null) => {
      const row = sql('SELECT value FROM meta WHERE name = ?').get(name)
      return row ? JSON.parse(row.value) : otherwise
    },
    set: (name, value) => { sql('INSERT INTO meta VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(name, JSON.stringify(value)) },

    thread: id => read(sql('SELECT * FROM threads WHERE id = ?').get(id)),
    threads: () => sql('SELECT * FROM threads ORDER BY id').all().map(read),
    /** Changes the named fields; a thread that is new needs its version, `info` and `header`. */
    putThread(id, change) {
      const row = { ...EMPTY, ...state.thread(id), ...change, id }
      const values = COLUMNS.map(column => JSON_COLUMNS.includes(column) && row[column] !== null ? JSON.stringify(row[column]) : row[column])
      sql(`INSERT INTO threads (${COLUMNS}) VALUES (${COLUMNS.map(() => '?')}) ON CONFLICT DO UPDATE SET ${COLUMNS.slice(1).map(c => `${c} = excluded.${c}`)}`).run(...values)
      return row
    },
    dropThread: id => { sql('DELETE FROM threads WHERE id = ?').run(id) },

    /** The newest first. @returns {{ fingerprint: string, thread: string, version: object }[]} */
    copies: () => sql('SELECT * FROM copies ORDER BY number DESC').all().map(row => ({ ...row, version: JSON.parse(row.version) })),
    copy: fingerprint => state.copies().find(copy => copy.fingerprint === fingerprint) ?? null,
    putCopy: (fingerprint, thread, version) => {
      sql('INSERT INTO copies SELECT ?, ?, ?, COALESCE(MAX(number), 0) + 1 FROM copies WHERE true ON CONFLICT DO NOTHING').run(fingerprint, thread, JSON.stringify(version))
    },

    project: id => sql('SELECT * FROM projects WHERE id = ?').get(id) ?? null,
    projects: () => sql('SELECT * FROM projects ORDER BY id').all(),
    putProject: (id, { folder, project = null }) => {
      sql('INSERT INTO projects VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET folder = excluded.folder, project = excluded.project').run(id, folder, project)
    },

    seen: id => sql('SELECT seen FROM devices WHERE id = ?').get(id)?.seen ?? 0,
    putSeen: (id, seen) => { sql('INSERT INTO devices VALUES (?, ?) ON CONFLICT DO UPDATE SET seen = excluded.seen').run(id, seen) },

    begun: name => {
      const row = sql('SELECT value FROM work WHERE name = ?').get(name)
      return row ? JSON.parse(row.value) : null
    },
    begin: (name, value = true) => { sql('INSERT INTO work VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value').run(name, JSON.stringify(value)) },
    finish: name => { sql('DELETE FROM work WHERE name = ?').run(name) },
    finishAll: start => { sql('DELETE FROM work WHERE substr(name, 1, length(?1)) = ?1').run(start) },
    allBegun: () => sql('SELECT * FROM work ORDER BY name').all().map(({ name, value }) => ({ name, value: JSON.parse(value) })),

    /** Another cloud: what was agreed with the old one means nothing there. */
    forget: () => state.atomically(() => { for (const table of ['meta', 'threads', 'copies', 'devices', 'work']) sql(`DELETE FROM ${table}`).run() }),
    close: () => { db.close() },
  }
  return state
}
