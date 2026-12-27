// Telegram's local state: one node:sqlite database (<data>/state.sqlite) behind typed helpers.
//
// Why a database and not JSON files: the poller must store an update and move the offset in one atomic step
// ("save, then acknowledge"), requests are claimed with compare-and-set ("first answer wins"), and the outbox
// must survive a crash in the middle of a send. SQLite gives all three with WAL and BEGIN IMMEDIATE.
//
// Conventions every caller can rely on:
// - Times are integers, milliseconds since the epoch (clock.now()). Nothing is stored as ISO text.
// - Rows come back with the column names of the plan (6.9). Columns ending in _json (and poller_info,
//   events.detail, kv values) hold JSON on disk; callers read and write plain values, the store (de)serialises.
// - Flag columns (blocking, loud, ok, ...) come back as booleans (or null when the column allows it).
// - Unknown column names in an insert or patch throw a TypeError, so a typo in another module fails its tests
//   instead of silently dropping data.
// - Everything is synchronous (node:sqlite is). store.tx(fn) needs a synchronous fn; holding a write lock across
//   an await would block every other writer and interleave unrelated work into the transaction.
// - Nothing here talks to Telegram or T3, and nothing here knows the bot token (it lives in secret.dpapi).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const DAY = 24 * 60 * 60_000

/** Handles (#K7): no 0/O, 1/I/L, so a handle read aloud or typed on a phone is never ambiguous. */
export const HANDLE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
/** A released thread keeps its handle this long, so an old card's #K7 never points at a different thread. */
export const HANDLE_RESERVE_MS = 30 * DAY
/** Two characters give 961 handles; a third is only used if all of those are taken or reserved. */
const HANDLE_RE = new RegExp(`^[${HANDLE_ALPHABET}]{2,3}$`)

/** How long rows are kept (plan 6.9: inbound 7 d, sent_msg 90 d). */
export const RETENTION = Object.freeze({
  inbound: 7 * DAY,
  sentMsg: 90 * DAY,
  request: 90 * DAY, // closed requests; as long as cards (sent_msg) can still point at them
  pendingInput: 1 * DAY, // after it ended or expired
  outbox: 7 * DAY, // finished rows only; queued ones are never dropped here
  routeFeedback: 90 * DAY,
  pairing: 1 * DAY, // after expiry or use
  pairAttempts: 7 * DAY,
  strangers: 90 * DAY, // since last seen
  events: 30 * DAY,
  eventsMaxRows: 50_000,
})

/** Kinds of bot messages remembered in sent_msg. Plan 5.2/6.9 plus 'picker' (the "which thread?" message). */
export const SENT_KINDS = Object.freeze(['card', 'info', 'receipt', 'echo', 'force_reply', 'overview', 'picker', 'live', 'pin'])

/**
 * Request states (plan 5.11). requests.mjs owns the transitions; the store only needs to know which ones count
 * as open for the router snapshot and which ones retention may delete.
 *   created -> queued (waiting to be sent) -> sending -> open -> claiming -> done
 *   any open state -> done (resolved_by 'pc' | 'telegram') | expired | cancelled | superseded | undeliverable
 */
export const REQUEST_STATES = Object.freeze({
  open: Object.freeze(['created', 'queued', 'sending', 'open', 'claiming']),
  closed: Object.freeze(['done', 'expired', 'cancelled', 'superseded', 'undeliverable']),
})

/** Outbox states. 'unclear' = the request may have reached Telegram; it is never sent again. */
export const OUTBOX_STATES = Object.freeze(['queued', 'sending', 'sent', 'failed', 'unclear', 'cancelled'])
/** Send order like Hermes: lower sends first. Outbox and notifier share these numbers. */
export const PRIORITY = Object.freeze({ callback: 0, card: 1, receipt: 2, done: 3, info: 4 })

/** pending_input: a hold (5 s window), a parked text waiting for the picker, or an expected ForceReply answer. */
export const PENDING_KINDS = Object.freeze(['hold', 'parked', 'capture'])

export class StoreError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] */
  constructor(code, message, cause) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'StoreError'
    this.code = code
  }
}

// ---- schema ----
//
// Column types for (de)serialising and for whitelisting the keys of inserts and patches. They must match the DDL
// below; a test compares both. 'int' and 'text' pass through, 'bool' is 0/1, 'json' is JSON text.

/** @typedef {'int'|'text'|'bool'|'json'} ColType */
/** @type {Record<string, Record<string, ColType>>} */
const COLUMNS = {
  owner: { id: 'int', user_id: 'int', chat_id: 'int', name: 'text', username: 'text', paired_at: 'int', paired_via: 'text' },
  bot: { id: 'int', bot_id: 'int', username: 'text', topics_enabled: 'bool', settings_checked_at: 'int', pc_name: 'text' },
  poll_state: {
    id: 'int', offset: 'int', state: 'text', poller_info: 'json', flood_until: 'int', conflict_since: 'int',
    outage_since: 'int', last_roundtrip_at: 'int',
  },
  thread_link: {
    thread_id: 'text', handle: 'text', handle_reserved_until: 'int', project_id: 'text', project_name: 'text',
    provider: 'text', title_cache: 'text', topic_id: 'int', topic_state: 'text', topic_recreated_at: 'int',
    follow: 'bool', detail: 'text', busy_mode: 'text', tg_hint: 'bool', muted_until: 'int', last_loud_out_at: 'int',
    last_in_at: 'int', involved_run_id: 'text', mcp_sent_hour_count: 'int', created_at: 'int', updated_at: 'int',
    last_in_mid: 'int', last_voice_at: 'int',
  },
  sent_msg: {
    chat_id: 'int', message_id: 'int', thread_id: 'text', request_id: 'int', kind: 'text', topic_id: 'int',
    part_group: 'text', excerpt: 'text', loud: 'bool', created_at: 'int',
  },
  request: {
    id: 'int', thread_id: 'text', source: 'text', t3_request_id: 'text', kind: 'text', blocking: 'bool',
    text_answerable: 'bool', steps_json: 'json', step_index: 'int', answers_json: 'json',
    allowed_decisions_json: 'json', redacted: 'bool', state: 'text', created_at: 'int', expires_at: 'int',
    resolved_at: 'int', resolved_by: 'text', resolution_json: 'json', card_message_id: 'int', reminder_count: 'int',
  },
  inbound: {
    update_id: 'int', kind: 'text', received_at: 'int', from_id: 'int', chat_id: 'int', message_id: 'int',
    topic_id: 'int', reply_to_mid: 'int', batch_id: 'text', state: 'text', route_level: 'text',
    target_thread: 'text', target_request: 'int', command_id: 'text', payload_json: 'json',
  },
  pending_input: {
    id: 'int', kind: 'text', chat_id: 'int', topic_id: 'int', batch_id: 'text', request_id: 'int',
    target_thread: 'text', commit_at: 'int', receipt_mid: 'int', picker_mid: 'int', force_reply_mid: 'int',
    candidates_json: 'json', state: 'text', expires_at: 'int', created_at: 'int', updated_at: 'int',
  },
  outbox: {
    id: 'int', chat_id: 'int', topic_id: 'int', kind: 'text', payload_json: 'json', loud: 'bool', priority: 'int',
    dedupe_key: 'text', thread_id: 'text', request_id: 'int', state: 'text', attempts: 'int', next_at: 'int',
    not_before: 'int', result_mids_json: 'json', error: 'text', created_at: 'int', updated_at: 'int',
  },
  route_feedback: {
    update_id: 'int', level: 'text', final: 'text', corrected: 'bool', picker_shown: 'bool', at: 'int',
  },
  pairing: { nonce_hash: 'text', code_hash: 'text', expires_at: 'int', used_at: 'int', created_at: 'int' },
  pair_attempts: { id: 'int', from_id: 'int', username: 'text', at: 'int', ok: 'bool', via: 'text' },
  strangers: {
    from_id: 'int', username: 'text', first_seen: 'int', last_seen: 'int', last_notified: 'int', count: 'int',
  },
  events: {
    id: 'int', at: 'int', actor: 'text', channel: 'text', thread_id: 'text', action: 'text', detail: 'json',
  },
  kv: { key: 'text', value: 'json', updated_at: 'int' },
}

/**
 * Migrations: MIGRATIONS[i] takes the schema from version i to i + 1 (PRAGMA user_version). Never edit a released
 * entry; append a new one. Each runs in its own transaction together with the version bump.
 * @type {ReadonlyArray<(db: DatabaseSync) => void>}
 */
export const MIGRATIONS = Object.freeze([
  db =>
    db.exec(`
    CREATE TABLE owner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      user_id INTEGER NOT NULL,
      chat_id INTEGER NOT NULL,
      name TEXT,
      username TEXT,
      paired_at INTEGER NOT NULL,
      paired_via TEXT NOT NULL
    );
    CREATE TABLE bot (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      bot_id INTEGER,
      username TEXT,
      topics_enabled INTEGER,
      settings_checked_at INTEGER,
      pc_name TEXT
    );
    CREATE TABLE poll_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      "offset" INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'off',
      poller_info TEXT,
      flood_until INTEGER,
      conflict_since INTEGER,
      outage_since INTEGER,
      last_roundtrip_at INTEGER
    );
    INSERT INTO poll_state (id) VALUES (1);

    CREATE TABLE thread_link (
      thread_id TEXT PRIMARY KEY,
      handle TEXT NOT NULL UNIQUE,
      handle_reserved_until INTEGER,
      project_id TEXT,
      project_name TEXT,
      provider TEXT,
      title_cache TEXT,
      topic_id INTEGER,
      topic_state TEXT,
      topic_recreated_at INTEGER,
      follow INTEGER,
      detail TEXT,
      busy_mode TEXT,
      tg_hint INTEGER NOT NULL DEFAULT 1,
      muted_until INTEGER,
      last_loud_out_at INTEGER,
      last_in_at INTEGER,
      involved_run_id TEXT,
      mcp_sent_hour_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE sent_msg (
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      thread_id TEXT,
      request_id INTEGER,
      kind TEXT NOT NULL,
      topic_id INTEGER,
      part_group TEXT,
      excerpt TEXT,
      loud INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (chat_id, message_id)
    ) WITHOUT ROWID;
    CREATE INDEX sent_msg_created ON sent_msg (created_at);
    CREATE INDEX sent_msg_request ON sent_msg (request_id) WHERE request_id IS NOT NULL;
    CREATE INDEX sent_msg_group ON sent_msg (part_group) WHERE part_group IS NOT NULL;

    CREATE TABLE request (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL,
      source TEXT NOT NULL,
      t3_request_id TEXT,
      kind TEXT NOT NULL,
      blocking INTEGER NOT NULL DEFAULT 1,
      text_answerable INTEGER NOT NULL DEFAULT 0,
      steps_json TEXT,
      step_index INTEGER NOT NULL DEFAULT 0,
      answers_json TEXT,
      allowed_decisions_json TEXT,
      redacted INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      resolved_at INTEGER,
      resolved_by TEXT,
      resolution_json TEXT,
      card_message_id INTEGER,
      reminder_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX request_t3 ON request (source, thread_id, t3_request_id) WHERE t3_request_id IS NOT NULL;
    CREATE INDEX request_state ON request (state, thread_id);

    CREATE TABLE inbound (
      update_id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      from_id INTEGER,
      chat_id INTEGER,
      message_id INTEGER,
      topic_id INTEGER,
      reply_to_mid INTEGER,
      batch_id TEXT,
      state TEXT NOT NULL DEFAULT 'new',
      route_level TEXT,
      target_thread TEXT,
      target_request INTEGER,
      command_id TEXT,
      payload_json TEXT NOT NULL
    );
    CREATE INDEX inbound_state ON inbound (state, update_id);
    CREATE INDEX inbound_received ON inbound (received_at);
    CREATE INDEX inbound_batch ON inbound (batch_id) WHERE batch_id IS NOT NULL;
    CREATE INDEX inbound_message ON inbound (chat_id, message_id) WHERE message_id IS NOT NULL;

    CREATE TABLE pending_input (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('hold', 'parked', 'capture')),
      chat_id INTEGER NOT NULL,
      topic_id INTEGER,
      batch_id TEXT,
      request_id INTEGER,
      target_thread TEXT,
      commit_at INTEGER,
      receipt_mid INTEGER,
      picker_mid INTEGER,
      force_reply_mid INTEGER,
      candidates_json TEXT,
      state TEXT NOT NULL DEFAULT 'active',
      expires_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX pending_input_state ON pending_input (state, chat_id);
    CREATE INDEX pending_input_batch ON pending_input (batch_id) WHERE batch_id IS NOT NULL;

    CREATE TABLE outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      topic_id INTEGER,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      loud INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 4,
      dedupe_key TEXT,
      thread_id TEXT,
      request_id INTEGER,
      state TEXT NOT NULL DEFAULT 'queued',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL,
      not_before INTEGER,
      result_mids_json TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX outbox_dedupe ON outbox (dedupe_key) WHERE state = 'queued' AND dedupe_key IS NOT NULL;
    CREATE INDEX outbox_due ON outbox (state, priority, next_at);
    CREATE INDEX outbox_request ON outbox (request_id) WHERE request_id IS NOT NULL;

    CREATE TABLE route_feedback (
      update_id INTEGER PRIMARY KEY,
      level TEXT,
      "final" TEXT,
      corrected INTEGER NOT NULL DEFAULT 0,
      picker_shown INTEGER NOT NULL DEFAULT 0,
      at INTEGER NOT NULL
    );
    CREATE INDEX route_feedback_at ON route_feedback (at);

    CREATE TABLE pairing (
      nonce_hash TEXT PRIMARY KEY,
      code_hash TEXT,
      expires_at INTEGER NOT NULL,
      used_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX pairing_code ON pairing (code_hash) WHERE code_hash IS NOT NULL;

    CREATE TABLE pair_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_id INTEGER NOT NULL,
      username TEXT,
      at INTEGER NOT NULL,
      ok INTEGER NOT NULL,
      via TEXT
    );
    CREATE INDEX pair_attempts_from ON pair_attempts (from_id, at);
    CREATE INDEX pair_attempts_at ON pair_attempts (at);

    CREATE TABLE strangers (
      from_id INTEGER PRIMARY KEY,
      username TEXT,
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      last_notified INTEGER,
      count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      actor TEXT,
      channel TEXT,
      thread_id TEXT,
      "action" TEXT NOT NULL,
      detail TEXT
    );
    CREATE INDEX events_at ON events (at);
    CREATE INDEX events_thread ON events (thread_id, at) WHERE thread_id IS NOT NULL;

    CREATE TABLE kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `),
  // v2: the Telegram message that went to the thread last, so the agent's answer can quote it.
  db => db.exec('ALTER TABLE thread_link ADD COLUMN last_in_mid INTEGER'),
  // v3: when the user last spoke to the thread (a voice message), so its answer can come as one too.
  db => db.exec('ALTER TABLE thread_link ADD COLUMN last_voice_at INTEGER'),
])

// ---- value conversion ----

const q = name => `"${name}"`

/** @param {ColType} type @param {unknown} value */
function encode(type, value, table, column) {
  if (value === null || value === undefined) return null
  switch (type) {
    case 'bool':
      return value ? 1 : 0
    case 'json': {
      const text = JSON.stringify(value)
      if (text === undefined) throw new TypeError(`store: ${table}.${column} cannot hold ${typeof value}`)
      return text
    }
    case 'int':
      if (typeof value === 'bigint') return value
      // Ids decoded from callback_data arrive as strings; accept plain integers, nothing else.
      if (typeof value === 'string' && /^-?\d{1,15}$/.test(value)) return Number(value)
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new TypeError(`store: ${table}.${column} needs a number, got ${typeof value}`)
      }
      return Math.trunc(value)
    case 'text':
      return typeof value === 'string' ? value : String(value)
  }
}

/** @param {ColType} type @param {unknown} value */
function decodeValue(type, value) {
  if (value === null || value === undefined) return null
  switch (type) {
    case 'bool':
      return value !== 0 && value !== 0n
    case 'json':
      try {
        return JSON.parse(/** @type {string} */ (value))
      } catch {
        // A half-written or hand-edited value must not take the whole service down; the caller sees "nothing".
        return null
      }
    default:
      return value
  }
}

/** @param {string} table @param {Record<string, unknown>|undefined} row */
function decode(table, row) {
  if (!row) return null
  const types = COLUMNS[table]
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const key of Object.keys(row)) out[key] = key in types ? decodeValue(types[key], row[key]) : row[key]
  return out
}

/** Keys of obj that are set (undefined = "not given"), checked against the table's columns. */
function columnsOf(table, obj) {
  const types = COLUMNS[table]
  const keys = []
  for (const key of Object.keys(obj)) {
    if (obj[key] === undefined) continue
    if (!(key in types)) throw new TypeError(`store: ${table} has no column "${key}"`)
    keys.push(key)
  }
  return keys
}

const asArray = v => (Array.isArray(v) ? v : [v])
const marks = n => Array.from({ length: n }, () => '?').join(', ')

// ---- open ----

/**
 * @typedef {{ now(): number }} Clock
 * @typedef {{ info?: Function, warn?: Function, error?: Function }} Log
 * @typedef {object} StoreOptions
 * @property {Clock} [clock]
 * @property {Log} [log]
 * @property {(max: number) => number} [randomInt]  random integer in [0, max); injectable for tests
 * @property {number} [busyTimeoutMs]  how long a writer waits for the lock (default 5000)
 * @property {boolean} [recoverCorrupt]  move an unreadable file aside and start fresh (default true)
 * @property {ReadonlyArray<(db: DatabaseSync) => void>} [migrations]  tests only
 */

/**
 * Opens (and creates or migrates) the store. Synchronous, so service.mjs can open it before it starts polling.
 * ':memory:' works for tests of other modules.
 * @param {string} file
 * @param {StoreOptions} [options]
 */
export function openStore(file, options = {}) {
  const clock = options.clock ?? { now: () => Date.now() }
  const log = options.log ?? {}
  const randomInt = options.randomInt ?? (max => crypto.randomInt(max))
  const migrations = options.migrations ?? MIGRATIONS
  const busyTimeoutMs = options.busyTimeoutMs ?? 5000
  const memory = file === ':memory:'

  if (!memory) fs.mkdirSync(path.dirname(file), { recursive: true })

  let db
  try {
    db = connect(file, busyTimeoutMs, migrations)
  } catch (error) {
    if (memory || options.recoverCorrupt === false || !isCorrupt(error)) throw wrapOpenError(error)
    // A broken state file would otherwise keep Telegram off until someone deletes it by hand. Starting fresh
    // loses the pairing (the user pairs again in the panel) and the offset (Telegram then redelivers at most the
    // last 24 h, which inbound's update_id key dedupes once stored). The old file stays for diagnosis.
    const aside = `${file}.corrupt-${clock.now()}`
    log.warn?.(`telegram store: ${path.basename(file)} is unreadable, moved to ${path.basename(aside)}`)
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.renameSync(file + suffix, aside + suffix)
      } catch (renameError) {
        if (/** @type {any} */ (renameError).code !== 'ENOENT') throw wrapOpenError(error)
      }
    }
    db = connect(file, busyTimeoutMs, migrations)
  }
  return createStore(db, { clock, randomInt })
}

function isCorrupt(error) {
  const text = `${error?.message ?? ''} ${error?.errstr ?? ''}`
  return /not a database|malformed|file is encrypted/i.test(text) || error?.errcode === 26 || error?.errcode === 11
}

function wrapOpenError(error) {
  return error instanceof StoreError ? error : new StoreError('open_failed', `telegram store: cannot open (${error?.message ?? error})`, error)
}

/** @param {string} file @param {number} busyTimeoutMs @param {ReadonlyArray<(db: DatabaseSync) => void>} migrations */
function connect(file, busyTimeoutMs, migrations) {
  const db = new DatabaseSync(file, { timeout: busyTimeoutMs })
  try {
    // WAL: readers (the panel's status calls) never block the poller's writes. NORMAL is durable enough in WAL
    // mode: a power cut can lose the last commit but never corrupts the file, and Telegram redelivers what we did
    // not acknowledge. A DB that WAL cannot be enabled on (network share) still works in its default mode.
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`)
    // Reading the schema touches the file header: a non-database file fails here, not on the first real query.
    db.prepare('SELECT count(*) AS n FROM sqlite_master').get()
    migrate(db, migrations)
    return db
  } catch (error) {
    try {
      db.close()
    } catch {}
    throw error
  }
}

/** @param {DatabaseSync} db @param {ReadonlyArray<(db: DatabaseSync) => void>} migrations */
function migrate(db, migrations) {
  const current = Number(db.prepare('PRAGMA user_version').get().user_version)
  if (current > migrations.length) {
    // A newer build wrote this file. Writing to it with an older schema could lose its data; refuse instead.
    throw new StoreError('schema_too_new', `telegram store: schema ${current} is newer than this build knows (${migrations.length})`)
  }
  for (let version = current; version < migrations.length; version++) {
    db.exec('BEGIN IMMEDIATE')
    try {
      // Re-check inside the lock: a second process may have migrated while we waited.
      const now = Number(db.prepare('PRAGMA user_version').get().user_version)
      if (now === version) {
        migrations[version](db)
        db.exec(`PRAGMA user_version = ${version + 1}`)
      }
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw new StoreError('migration_failed', `telegram store: migration ${version} -> ${version + 1} failed (${error?.message ?? error})`, error)
    }
  }
}

// ---- the store ----

/**
 * @param {DatabaseSync} db
 * @param {{ clock: Clock, randomInt: (max: number) => number }} deps
 */
function createStore(db, { clock, randomInt }) {
  /** @type {Map<string, import('node:sqlite').StatementSync>} */
  const statements = new Map()
  const stmt = sql => {
    let s = statements.get(sql)
    if (!s) {
      s = db.prepare(sql)
      statements.set(sql, s)
    }
    return s
  }
  const run = (sql, ...args) => stmt(sql).run(...args)
  const get = (table, sql, ...args) => decode(table, stmt(sql).get(...args))
  const all = (table, sql, ...args) => stmt(sql).all(...args).map(row => decode(table, row))
  const now = () => clock.now()
  let closed = false

  // -- transactions --

  let depth = 0
  let savepoints = 0
  /**
   * Runs fn inside BEGIN IMMEDIATE ... COMMIT (ROLLBACK on throw). Nested calls become savepoints, so helpers that
   * use tx themselves compose inside a caller's transaction. IMMEDIATE takes the write lock up front, so two
   * writers never both read-then-write and deadlock on upgrade.
   * @template T @param {() => T} fn @returns {T}
   */
  function tx(fn) {
    if (closed) throw new StoreError('closed', 'telegram store is closed')
    const nested = depth > 0
    const name = `sp${++savepoints}`
    db.exec(nested ? `SAVEPOINT ${name}` : 'BEGIN IMMEDIATE')
    depth++
    let result
    try {
      result = fn()
      if (result && typeof (/** @type {any} */ (result).then) === 'function') {
        // The awaited part would run after COMMIT, outside the transaction it seems to belong to.
        /** @type {any} */ (result).then(undefined, () => {})
        throw new TypeError('store.tx: fn must be synchronous (node:sqlite cannot hold a transaction across await)')
      }
    } catch (error) {
      depth--
      try {
        db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK')
      } catch {}
      throw error
    }
    depth--
    try {
      db.exec(nested ? `RELEASE ${name}` : 'COMMIT')
    } catch (error) {
      if (!nested) {
        try {
          db.exec('ROLLBACK')
        } catch {}
      }
      throw error
    }
    return result
  }

  // -- generic row helpers (keys are whitelisted against COLUMNS before they reach SQL) --

  /** @returns {{ changes: number|bigint, lastInsertRowid: number|bigint }} */
  function insert(table, obj, { orIgnore = false } = {}) {
    const keys = columnsOf(table, obj)
    const sql = keys.length
      ? `INSERT ${orIgnore ? 'OR IGNORE ' : ''}INTO ${table} (${keys.map(q).join(', ')}) VALUES (${marks(keys.length)})`
      : `INSERT INTO ${table} DEFAULT VALUES`
    return run(sql, ...keys.map(k => encode(COLUMNS[table][k], obj[k], table, k)))
  }

  /**
   * UPDATE table SET <patch> WHERE <where>. where values that are arrays become IN (...).
   * @returns {number} changed rows
   */
  function update(table, where, patch) {
    const keys = columnsOf(table, patch)
    if (!keys.length) return 0
    const [whereSql, whereArgs] = whereClause(table, where)
    const sql = `UPDATE ${table} SET ${keys.map(k => `${q(k)} = ?`).join(', ')} WHERE ${whereSql}`
    return Number(run(sql, ...keys.map(k => encode(COLUMNS[table][k], patch[k], table, k)), ...whereArgs).changes)
  }

  function whereClause(table, where) {
    const keys = columnsOf(table, where)
    if (!keys.length) throw new TypeError(`store: refusing an unconditional update of ${table}`)
    const parts = []
    const args = []
    for (const k of keys) {
      const value = where[k]
      if (Array.isArray(value)) {
        if (!value.length) {
          parts.push('0')
          continue
        }
        parts.push(`${q(k)} IN (${marks(value.length)})`)
        for (const v of value) args.push(encode(COLUMNS[table][k], v, table, k))
      } else if (value === null) {
        parts.push(`${q(k)} IS NULL`)
      } else {
        parts.push(`${q(k)} = ?`)
        args.push(encode(COLUMNS[table][k], value, table, k))
      }
    }
    return [parts.join(' AND '), args]
  }

  // ---- owner (exactly one, or none) ----

  /** @returns {null | { user_id: number, chat_id: number, name: string|null, username: string|null, paired_at: number, paired_via: string }} */
  function getOwner() {
    const row = get('owner', 'SELECT * FROM owner WHERE id = 1')
    if (!row) return null
    delete row.id
    return /** @type {any} */ (row)
  }

  /**
   * Binds the owner. Replaces a previous owner: pairing is always confirmed in Void Code, so a new pairing is the
   * user's decision. paired_via: 'qr' | 'code' | 'import'.
   * @param {{ user_id: number, chat_id: number, name?: string|null, username?: string|null, paired_via: string, paired_at?: number }} owner
   */
  function setOwner(owner) {
    if (!Number.isSafeInteger(owner?.user_id) || !Number.isSafeInteger(owner?.chat_id)) {
      throw new TypeError('store.setOwner: user_id and chat_id must be integers')
    }
    if (!owner.paired_via) throw new TypeError('store.setOwner: paired_via is required')
    tx(() => {
      run('DELETE FROM owner')
      insert('owner', {
        id: 1,
        user_id: owner.user_id,
        chat_id: owner.chat_id,
        name: owner.name ?? null,
        username: owner.username ?? null,
        paired_at: owner.paired_at ?? now(),
        paired_via: owner.paired_via,
      })
    })
    return getOwner()
  }

  function clearOwner() {
    return Number(run('DELETE FROM owner').changes) > 0
  }

  /** True only for the owner's private chat: the check that runs before every download and on every tap. */
  function isOwner(fromId, chatId) {
    const owner = getOwner()
    return !!owner && owner.user_id === fromId && owner.chat_id === chatId
  }

  // ---- bot ----

  function getBot() {
    const row = get('bot', 'SELECT * FROM bot WHERE id = 1')
    if (!row) return null
    delete row.id
    return row
  }

  /** Merges fields into the single bot row (creates it on first use). */
  function setBot(patch) {
    if ('id' in patch) throw new TypeError('store.setBot: id is fixed')
    tx(() => {
      insert('bot', { id: 1 }, { orIgnore: true })
      update('bot', { id: 1 }, patch)
    })
    return getBot()
  }

  /**
   * Records which bot the token belongs to. If it is a different bot than before, everything that only makes sense
   * for the old bot goes: update ids (the offset) and message ids are per bot, and a private chat has the same
   * chat id with every bot, so an old sent_msg row would otherwise make a reply to the new bot look like a reply
   * to an old card. The owner is kept; whether to ask for a new pairing is the caller's decision.
   * @returns {{ changed: boolean, bot: object }}
   */
  function switchBot({ bot_id, username, pc_name }) {
    if (!Number.isSafeInteger(bot_id)) throw new TypeError('store.switchBot: bot_id must be an integer')
    return tx(() => {
      const before = getBot()
      const changed = !!before?.bot_id && before.bot_id !== bot_id
      if (changed) {
        run(`UPDATE poll_state SET "offset" = 0, state = 'off', flood_until = NULL, conflict_since = NULL, outage_since = NULL WHERE id = 1`)
        run('DELETE FROM sent_msg')
        run('DELETE FROM inbound')
        run(`UPDATE outbox SET state = 'cancelled', updated_at = ? WHERE state IN ('queued', 'sending')`, now())
        run(`UPDATE pending_input SET state = 'cancelled', updated_at = ? WHERE state = 'active'`, now())
        run('DELETE FROM pairing')
        run('UPDATE thread_link SET topic_id = NULL, topic_state = NULL, updated_at = ?', now())
        run('UPDATE request SET card_message_id = NULL WHERE card_message_id IS NOT NULL')
        run('UPDATE bot SET topics_enabled = NULL, settings_checked_at = NULL WHERE id = 1')
      }
      const bot = setBot({ bot_id, username, ...(pc_name === undefined ? {} : { pc_name }) })
      return { changed, bot }
    })
  }

  // ---- poll_state ----

  function getPollState() {
    const row = get('poll_state', 'SELECT * FROM poll_state WHERE id = 1')
    delete row.id
    return row
  }

  /** Merges fields (state, poller_info, flood_until, ...). The offset is moved only by saveUpdates/setOffset. */
  function setPollState(patch) {
    if ('id' in patch || 'offset' in patch) throw new TypeError('store.setPollState: use saveUpdates or setOffset for the offset')
    update('poll_state', { id: 1 }, patch)
    return getPollState()
  }

  /**
   * Sets the offset explicitly (offset=-1 handling at import, K16). Never moves it backwards unless force is set:
   * a lower offset would make Telegram redeliver updates we already stored and acknowledged.
   */
  function setOffset(offset, { force = false } = {}) {
    if (!Number.isSafeInteger(offset)) throw new TypeError('store.setOffset: offset must be an integer')
    const sql = force ? 'UPDATE poll_state SET "offset" = ? WHERE id = 1' : 'UPDATE poll_state SET "offset" = max("offset", ?) WHERE id = 1'
    run(sql, offset)
    return getPollState().offset
  }

  // ---- inbound (save, then acknowledge) ----

  /**
   * Stores a batch from getUpdates and moves the offset past it, in one transaction. Only after this returns may
   * the poller ask Telegram for more (which is what acknowledges the batch). A crash before the commit loses
   * nothing (Telegram redelivers); a crash after it duplicates nothing (update_id is the key).
   * @param {Array<{ update_id: number } & Record<string, any>>} updates
   * @returns {{ offset: number, fresh: object[], duplicates: number[] }} fresh = rows stored now, in update_id order
   */
  function saveUpdates(updates) {
    const list = [...(updates ?? [])].filter(u => Number.isSafeInteger(u?.update_id)).sort((a, b) => a.update_id - b.update_id)
    return tx(() => {
      const at = now()
      const fresh = []
      const duplicates = []
      for (const update of list) {
        const meta = describeUpdate(update)
        const result = insert(
          'inbound',
          { update_id: update.update_id, received_at: at, state: 'new', payload_json: update, ...meta },
          { orIgnore: true },
        )
        if (Number(result.changes) > 0) fresh.push(update.update_id)
        else duplicates.push(update.update_id)
      }
      const last = list.length ? list[list.length - 1].update_id : null
      if (last !== null) run('UPDATE poll_state SET "offset" = max("offset", ?) WHERE id = 1', last + 1)
      const rows = fresh.length ? all('inbound', `SELECT * FROM inbound WHERE update_id IN (${marks(fresh.length)}) ORDER BY update_id`, ...fresh) : []
      return { offset: getPollState().offset, fresh: rows, duplicates }
    })
  }

  function getInbound(updateId) {
    return get('inbound', 'SELECT * FROM inbound WHERE update_id = ?', updateId)
  }

  /** Rows in the given state(s), oldest first: after a restart, 'new' rows are the ones still to process. */
  function listInbound({ state = 'new', limit = 500 } = {}) {
    const states = asArray(state)
    return all('inbound', `SELECT * FROM inbound WHERE state IN (${marks(states.length)}) ORDER BY update_id LIMIT ?`, ...states, limit)
  }

  function inboundByBatch(batchId) {
    return all('inbound', 'SELECT * FROM inbound WHERE batch_id = ? ORDER BY update_id', batchId)
  }

  /** The stored message with this id (latest update wins, so an edit shadows the original). */
  function inboundByMessage(chatId, messageId) {
    return get('inbound', 'SELECT * FROM inbound WHERE chat_id = ? AND message_id = ? ORDER BY update_id DESC LIMIT 1', chatId, messageId)
  }

  function updateInbound(updateId, patch) {
    if ('update_id' in patch) throw new TypeError('store.updateInbound: update_id is the key')
    return update('inbound', { update_id: updateId }, patch) > 0
  }

  /** Compare-and-set on state, so one update is never processed twice. @returns {boolean} */
  function transitionInbound(updateId, from, to, patch = {}) {
    return update('inbound', { update_id: updateId, state: asArray(from) }, { ...patch, state: to }) > 0
  }

  // ---- thread_link and handles ----

  function getThreadLink(threadId) {
    return get('thread_link', 'SELECT * FROM thread_link WHERE thread_id = ?', threadId)
  }

  /**
   * The link for a thread, created with a fresh handle if there is none. A released thread that shows up again
   * (restored from the trash) gets its old handle back. fields are merged on every call (title_cache, provider,
   * project_* stay current).
   * @param {string} threadId
   * @param {Record<string, unknown>} [fields]
   */
  function ensureThreadLink(threadId, fields = {}) {
    if (typeof threadId !== 'string' || !threadId) throw new TypeError('store.ensureThreadLink: threadId required')
    for (const key of ['thread_id', 'handle', 'handle_reserved_until', 'created_at']) {
      if (key in fields) throw new TypeError(`store.ensureThreadLink: ${key} is managed by the store`)
    }
    return tx(() => {
      const at = now()
      const existing = getThreadLink(threadId)
      if (existing) {
        update('thread_link', { thread_id: threadId }, { ...fields, handle_reserved_until: null, updated_at: at })
        return getThreadLink(threadId)
      }
      purgeExpiredHandles(at)
      const handle = allocateHandle()
      insert('thread_link', { ...fields, thread_id: threadId, handle, created_at: at, updated_at: at })
      return getThreadLink(threadId)
    })
  }

  // Random, not sequential: K7 right after K6 would make two threads' handles easy to mix up on a small screen.
  function allocateHandle() {
    const taken = new Set(stmt('SELECT handle FROM thread_link').all().map(r => r.handle))
    for (const length of [2, 3]) {
      const size = HANDLE_ALPHABET.length ** length
      if (countTaken(taken, length) >= size) continue
      // Pick the n-th free handle; with few taken this is a short walk, and it never loops forever.
      let n = randomInt(size - countTaken(taken, length))
      for (let i = 0; i < size; i++) {
        const handle = handleAt(i, length)
        if (taken.has(handle)) continue
        if (n-- === 0) return handle
      }
    }
    throw new StoreError('handles_exhausted', 'telegram store: no free thread handle left')
  }

  const countTaken = (taken, length) => [...taken].filter(h => h.length === length).length
  function handleAt(index, length) {
    let out = ''
    for (let i = 0; i < length; i++) {
      out = HANDLE_ALPHABET[index % HANDLE_ALPHABET.length] + out
      index = Math.floor(index / HANDLE_ALPHABET.length)
    }
    return out
  }

  function purgeExpiredHandles(at) {
    return Number(run('DELETE FROM thread_link WHERE handle_reserved_until IS NOT NULL AND handle_reserved_until <= ?', at).changes)
  }

  /**
   * '#k7', 'K7', ' #K7 ' -> the link, or null. Released links are returned too (handle_reserved_until set), so the
   * router can say "#K7 was deleted" instead of guessing another thread.
   */
  function threadByHandle(handle) {
    const normal = normalizeHandle(handle)
    return normal ? get('thread_link', 'SELECT * FROM thread_link WHERE handle = ?', normal) : null
  }

  function updateThreadLink(threadId, patch) {
    for (const key of ['thread_id', 'handle', 'handle_reserved_until', 'created_at']) {
      if (key in patch) throw new TypeError(`store.updateThreadLink: ${key} is managed by the store`)
    }
    update('thread_link', { thread_id: threadId }, { ...patch, updated_at: now() })
    return getThreadLink(threadId)
  }

  /**
   * The thread is gone in T3 (deleted). Its handle stays reserved for 30 days, then the row is removed and the
   * handle can be given out again. @returns {boolean} whether a live link was released
   */
  function releaseThread(threadId) {
    const at = now()
    return update('thread_link', { thread_id: threadId, handle_reserved_until: null }, { handle_reserved_until: at + HANDLE_RESERVE_MS, updated_at: at }) > 0
  }

  /** Live links (not released) by default; most recently active first. */
  function listThreadLinks({ includeReleased = false } = {}) {
    return all(
      'thread_link',
      `SELECT * FROM thread_link ${includeReleased ? '' : 'WHERE handle_reserved_until IS NULL'}
       ORDER BY max(coalesce(last_in_at, 0), coalesce(last_loud_out_at, 0), updated_at) DESC`,
    )
  }

  // ---- sent_msg ----

  /**
   * Remembers a message the bot sent (or edited into a new id). Upsert: an edit that changes the kind or target
   * of a known message id overwrites it.
   */
  function recordSent(row) {
    if (!SENT_KINDS.includes(row?.kind)) throw new TypeError(`store.recordSent: unknown kind ${JSON.stringify(row?.kind)}`)
    if (!Number.isSafeInteger(row.chat_id) || !Number.isSafeInteger(row.message_id)) {
      throw new TypeError('store.recordSent: chat_id and message_id must be integers')
    }
    const full = { loud: false, created_at: now(), ...row }
    const keys = columnsOf('sent_msg', full)
    const updates = keys.filter(k => k !== 'chat_id' && k !== 'message_id' && k !== 'created_at')
    run(
      `INSERT INTO sent_msg (${keys.map(q).join(', ')}) VALUES (${marks(keys.length)})
       ON CONFLICT (chat_id, message_id) DO UPDATE SET ${updates.map(k => `${q(k)} = excluded.${q(k)}`).join(', ')}`,
      ...keys.map(k => encode(COLUMNS.sent_msg[k], full[k], 'sent_msg', k)),
    )
    return getSent(row.chat_id, row.message_id)
  }

  function getSent(chatId, messageId) {
    return get('sent_msg', 'SELECT * FROM sent_msg WHERE chat_id = ? AND message_id = ?', chatId, messageId)
  }

  function listSentForRequest(requestId) {
    return all('sent_msg', 'SELECT * FROM sent_msg WHERE request_id = ? ORDER BY message_id', requestId)
  }

  function listSentGroup(partGroup) {
    return all('sent_msg', 'SELECT * FROM sent_msg WHERE part_group = ? ORDER BY message_id', partGroup)
  }

  /**
   * The newest bot message in a chat, optionally only loud ones and/or only some kinds. Stage 7 needs "the newest
   * loud bot message" where receipts and echoes do not count (plan 5.3): pass excludeKinds.
   * @param {number} chatId
   * @param {{ loud?: boolean, kinds?: string[], excludeKinds?: string[] }} [filter]
   */
  function latestSent(chatId, { loud, kinds, excludeKinds } = {}) {
    const parts = ['chat_id = ?']
    const args = [chatId]
    if (loud !== undefined) {
      parts.push('loud = ?')
      args.push(loud ? 1 : 0)
    }
    if (kinds?.length) {
      parts.push(`kind IN (${marks(kinds.length)})`)
      args.push(...kinds)
    }
    if (excludeKinds?.length) {
      parts.push(`kind NOT IN (${marks(excludeKinds.length)})`)
      args.push(...excludeKinds)
    }
    return get('sent_msg', `SELECT * FROM sent_msg WHERE ${parts.join(' AND ')} ORDER BY message_id DESC LIMIT 1`, ...args)
  }

  /**
   * The newest bot messages of some kinds since a time, newest first (the conversation partner looks at cards).
   * @param {number} chatId
   * @param {{ kinds?: string[], since?: number, limit?: number }} [opts]
   */
  function recentSent(chatId, { kinds, since = 0, limit = 10 } = {}) {
    const parts = ['chat_id = ?', 'created_at >= ?']
    const args = [chatId, since]
    if (kinds?.length) {
      parts.push(`kind IN (${marks(kinds.length)})`)
      args.push(...kinds)
    }
    return all('sent_msg', `SELECT * FROM sent_msg WHERE ${parts.join(' AND ')} ORDER BY created_at DESC, message_id DESC LIMIT ?`, ...args, Math.max(1, Math.min(100, limit)))
  }

  /**
   * The newest card in the chat whose request is still open (stage 2 exception: a ForceReply answer to an older
   * card while a newer card is open gets the 5 s hold).
   */
  function latestOpenCard(chatId) {
    const open = REQUEST_STATES.open
    return get(
      'sent_msg',
      `SELECT s.* FROM sent_msg s JOIN request r ON r.id = s.request_id
       WHERE s.chat_id = ? AND s.kind = 'card' AND r.state IN (${marks(open.length)})
       ORDER BY s.message_id DESC LIMIT 1`,
      chatId,
      ...open,
    )
  }

  function deleteSent(chatId, messageId) {
    return Number(run('DELETE FROM sent_msg WHERE chat_id = ? AND message_id = ?', chatId, messageId).changes) > 0
  }

  // ---- request ----

  function getRequest(id) {
    return get('request', 'SELECT * FROM request WHERE id = ?', id)
  }

  function requestByT3(source, threadId, t3RequestId) {
    return get('request', 'SELECT * FROM request WHERE source = ? AND thread_id = ? AND t3_request_id = ?', source, threadId, t3RequestId)
  }

  /**
   * Creates a request, or returns the existing one for the same (source, thread_id, t3_request_id): the watcher
   * sees the same pending request again after every reconnect and must not create a second card.
   * Ids come from AUTOINCREMENT and are never reused, so a tap on a months-old card cannot hit a newer request.
   * @returns {{ request: object, created: boolean }}
   */
  function openRequest(row) {
    for (const key of ['thread_id', 'source', 'kind']) {
      if (!row?.[key]) throw new TypeError(`store.openRequest: ${key} is required`)
    }
    if ('id' in row) throw new TypeError('store.openRequest: id is assigned by the store')
    return tx(() => {
      if (row.t3_request_id) {
        const existing = requestByT3(row.source, row.thread_id, row.t3_request_id)
        if (existing) return { request: existing, created: false }
      }
      const result = insert('request', { state: 'created', created_at: now(), ...row })
      return { request: getRequest(Number(result.lastInsertRowid)), created: true }
    })
  }

  /** Requests in open states, oldest first (two open questions in one thread: free text answers the oldest). */
  function listOpenRequests({ threadId, states = REQUEST_STATES.open } = {}) {
    const list = asArray(states)
    const thread = threadId ? ' AND thread_id = ?' : ''
    return all('request', `SELECT * FROM request WHERE state IN (${marks(list.length)})${thread} ORDER BY created_at, id`, ...list, ...(threadId ? [threadId] : []))
  }

  /**
   * @param {{ state?: string|string[], threadId?: string, expiresBefore?: number, limit?: number }} [filter]
   */
  function listRequests({ state, threadId, expiresBefore, limit = 500 } = {}) {
    const parts = ['1']
    const args = []
    if (state !== undefined) {
      const list = asArray(state)
      parts.push(`state IN (${marks(list.length)})`)
      args.push(...list)
    }
    if (threadId) {
      parts.push('thread_id = ?')
      args.push(threadId)
    }
    if (expiresBefore !== undefined) {
      parts.push('expires_at IS NOT NULL AND expires_at <= ?')
      args.push(expiresBefore)
    }
    return all('request', `SELECT * FROM request WHERE ${parts.join(' AND ')} ORDER BY created_at, id LIMIT ?`, ...args, limit)
  }

  function updateRequest(id, patch) {
    if ('id' in patch) throw new TypeError('store.updateRequest: id is the key')
    update('request', { id }, patch)
    return getRequest(id)
  }

  /**
   * Compare-and-set: moves the request to `to` only if it is in one of `from`. This is how "first answer wins"
   * stays true when the PC and Telegram answer at the same moment.
   * @returns {object|null} the updated row, or null if it was not in `from` (someone else won)
   */
  function transitionRequest(id, from, to, patch = {}) {
    if ('state' in patch || 'id' in patch) throw new TypeError('store.transitionRequest: state and id are set by the call')
    return tx(() => (update('request', { id, state: asArray(from) }, { ...patch, state: to }) > 0 ? getRequest(id) : null))
  }

  /** open -> claiming (plan 5.11: UPDATE ... SET state='claiming' WHERE id=? AND state='open'). */
  function claimRequest(id) {
    return transitionRequest(id, 'open', 'claiming')
  }

  // ---- pending_input ----

  function getPendingInput(id) {
    return get('pending_input', 'SELECT * FROM pending_input WHERE id = ?', id)
  }

  /** @returns {object} the new row (its id is what callback_data and receipts refer to) */
  function addPendingInput(row) {
    if (!PENDING_KINDS.includes(row?.kind)) throw new TypeError(`store.addPendingInput: unknown kind ${JSON.stringify(row?.kind)}`)
    if (!Number.isSafeInteger(row.chat_id)) throw new TypeError('store.addPendingInput: chat_id must be an integer')
    if ('id' in row) throw new TypeError('store.addPendingInput: id is assigned by the store')
    const at = now()
    const result = insert('pending_input', { state: 'active', created_at: at, updated_at: at, ...row })
    return getPendingInput(Number(result.lastInsertRowid))
  }

  function updatePendingInput(id, patch) {
    if ('id' in patch) throw new TypeError('store.updatePendingInput: id is the key')
    update('pending_input', { id }, { ...patch, updated_at: now() })
    return getPendingInput(id)
  }

  /** Compare-and-set on state (a hold commits once: either the timer or a tap wins). @returns {object|null} */
  function transitionPendingInput(id, from, to, patch = {}) {
    if ('state' in patch || 'id' in patch) throw new TypeError('store.transitionPendingInput: state and id are set by the call')
    return tx(() => (update('pending_input', { id, state: asArray(from) }, { ...patch, state: to, updated_at: now() }) > 0 ? getPendingInput(id) : null))
  }

  /**
   * Active entries (state 'active' unless given), oldest first. Entries past expires_at are left out: the router
   * must not act on an expired capture just because cleanup has not run yet.
   * @param {{ chatId?: number, kind?: string|string[], state?: string|string[], includeExpired?: boolean }} [filter]
   */
  function listPendingInputs({ chatId, kind, state = 'active', includeExpired = false } = {}) {
    const parts = []
    const args = []
    const states = asArray(state)
    parts.push(`state IN (${marks(states.length)})`)
    args.push(...states)
    if (chatId !== undefined) {
      parts.push('chat_id = ?')
      args.push(chatId)
    }
    if (kind !== undefined) {
      const kinds = asArray(kind)
      parts.push(`kind IN (${marks(kinds.length)})`)
      args.push(...kinds)
    }
    if (!includeExpired) {
      parts.push('(expires_at IS NULL OR expires_at > ?)')
      args.push(now())
    }
    return all('pending_input', `SELECT * FROM pending_input WHERE ${parts.join(' AND ')} ORDER BY created_at, id`, ...args)
  }

  /** The active entry whose receipt, picker or ForceReply message has this id (a tap or a reply on it). */
  function pendingInputByMessage(chatId, messageId) {
    return get(
      'pending_input',
      `SELECT * FROM pending_input WHERE chat_id = ? AND state = 'active' AND (expires_at IS NULL OR expires_at > ?)
       AND (receipt_mid = ? OR picker_mid = ? OR force_reply_mid = ?) ORDER BY id DESC LIMIT 1`,
      chatId,
      now(),
      messageId,
      messageId,
      messageId,
    )
  }

  /** Holds whose 5 s are over, oldest first; the caller commits each with transitionPendingInput. */
  function dueHolds(at = now()) {
    return all('pending_input', `SELECT * FROM pending_input WHERE kind = 'hold' AND state = 'active' AND commit_at IS NOT NULL AND commit_at <= ? ORDER BY commit_at, id`, at)
  }

  /** Active entries past expires_at, for the module that tells the user (parked 24 h, capture 10 min). */
  function expiredPendingInputs(at = now()) {
    return all('pending_input', `SELECT * FROM pending_input WHERE state = 'active' AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at, id`, at)
  }

  // ---- outbox ----

  /**
   * Queues a send. With a dedupe_key, a still-queued row with the same key is replaced in place (the newest
   * overview/receipt text wins, its position in the queue stays); a row already sending is left alone and a new
   * one is queued after it.
   * @returns {{ id: number, deduped: boolean }}
   */
  function enqueue(row) {
    for (const key of ['id', 'state', 'attempts', 'result_mids_json', 'error', 'created_at', 'updated_at']) {
      if (key in row) throw new TypeError(`store.enqueue: ${key} is managed by the store`)
    }
    if (!Number.isSafeInteger(row.chat_id)) throw new TypeError('store.enqueue: chat_id must be an integer')
    if (!row.kind) throw new TypeError('store.enqueue: kind is required')
    if (row.payload_json === undefined) throw new TypeError('store.enqueue: payload_json is required')
    return tx(() => {
      const at = now()
      if (row.dedupe_key) {
        const existing = stmt(`SELECT id FROM outbox WHERE dedupe_key = ? AND state = 'queued'`).get(row.dedupe_key)
        if (existing) {
          const { next_at, ...rest } = row
          update('outbox', { id: existing.id }, { ...rest, ...(next_at === undefined ? {} : { next_at }), updated_at: at })
          return { id: Number(existing.id), deduped: true }
        }
      }
      const result = insert('outbox', {
        priority: PRIORITY.info,
        loud: false,
        next_at: at,
        ...row,
        state: 'queued',
        attempts: 0,
        created_at: at,
        updated_at: at,
      })
      return { id: Number(result.lastInsertRowid), deduped: false }
    })
  }

  function getOutbox(id) {
    return get('outbox', 'SELECT * FROM outbox WHERE id = ?', id)
  }

  /** Every row of a thread still kept, oldest first. */
  function threadOutbox(threadId) {
    return all('outbox', 'SELECT * FROM outbox WHERE thread_id = ? ORDER BY id', threadId)
  }

  /**
   * The next row to send now: queued, due (next_at and not_before passed), most important first, then oldest.
   * Per-chat pacing and 429 windows are the outbox module's job; pass chatId to look at one chat only.
   */
  function nextOutbox({ at = now(), chatId } = {}) {
    const chat = chatId === undefined ? '' : ' AND chat_id = ?'
    return get(
      'outbox',
      `SELECT * FROM outbox WHERE state = 'queued' AND next_at <= ? AND (not_before IS NULL OR not_before <= ?)${chat}
       ORDER BY priority, id LIMIT 1`,
      at,
      at,
      ...(chatId === undefined ? [] : [chatId]),
    )
  }

  /** When the next queued row becomes due (for one timer instead of polling), or null if nothing is queued. */
  function nextOutboxAt() {
    const row = stmt(`SELECT min(max(next_at, coalesce(not_before, 0))) AS at FROM outbox WHERE state = 'queued'`).get()
    return row?.at ?? null
  }

  /** queued -> sending, attempts + 1. Must be committed before the HTTP call starts. @returns {object|null} */
  function claimOutbox(id) {
    return tx(() => {
      const changed = Number(run(`UPDATE outbox SET state = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND state = 'queued'`, now(), id).changes)
      return changed ? getOutbox(id) : null
    })
  }

  /** sending -> sent, with the message ids Telegram returned. */
  function completeOutbox(id, resultMids = null) {
    return update('outbox', { id, state: 'sending' }, { state: 'sent', result_mids_json: resultMids, error: null, updated_at: now() }) > 0
  }

  /**
   * sending -> queued again for a send that certainly did not reach Telegram (network error before send, 429).
   * enqueue() only merges into queued rows, so while this row was in flight a newer row with the same dedupe_key
   * may have been queued. Putting this one back would break the one-queued-row-per-key index (outbox_dedupe) and
   * the newer row carries the newer text anyway: this row is cancelled as 'superseded' instead.
   * @returns {true|false|'superseded'} false when the row was not sending
   */
  function retryOutbox(id, { nextAt, error = null }) {
    if (!Number.isFinite(nextAt)) throw new TypeError('store.retryOutbox: nextAt is required')
    return tx(() => {
      const row = stmt(`SELECT dedupe_key FROM outbox WHERE id = ? AND state = 'sending'`).get(id)
      if (!row) return false
      if (row.dedupe_key != null) {
        const newer = stmt(`SELECT id FROM outbox WHERE dedupe_key = ? AND state = 'queued' AND id != ?`).get(row.dedupe_key, id)
        if (newer) {
          update('outbox', { id, state: 'sending' }, { state: 'cancelled', error: 'superseded', updated_at: now() })
          return 'superseded'
        }
      }
      return update('outbox', { id, state: 'sending' }, { state: 'queued', next_at: nextAt, error, updated_at: now() }) > 0
    })
  }

  /** sending -> failed (final) or unclear (may have arrived; never sent again). */
  function failOutbox(id, { error = null, unclear = false } = {}) {
    return update('outbox', { id, state: 'sending' }, { state: unclear ? 'unclear' : 'failed', error, updated_at: now() }) > 0
  }

  /**
   * Cancels queued rows (not ones already sending) by id, request, thread or dedupe key. Used when a request is
   * answered at the PC before its card left. @returns {number} rows cancelled
   */
  function cancelOutbox({ id, request_id, thread_id, dedupe_key }) {
    const where = { id, request_id, thread_id, dedupe_key }
    if (Object.values(where).every(v => v === undefined)) throw new TypeError('store.cancelOutbox: give a filter')
    return update('outbox', { ...where, state: 'queued' }, { state: 'cancelled', updated_at: now() })
  }

  /**
   * After a crash, rows left in 'sending' may or may not have reached Telegram. They become 'unclear' and are never
   * resent (a duplicate approval card is worse than a missing one; the request can still be re-carded). Only the
   * instance that won the port calls this: a standby instance must not touch the outbox of the one that polls.
   * @returns {object[]} the rows that were in flight
   */
  function recoverOutbox() {
    return tx(() => {
      const rows = all('outbox', `SELECT * FROM outbox WHERE state = 'sending' ORDER BY id`)
      if (rows.length) run(`UPDATE outbox SET state = 'unclear', error = coalesce(error, 'interrupted'), updated_at = ? WHERE state = 'sending'`, now())
      return rows.map(r => ({ ...r, state: 'unclear', error: r.error ?? 'interrupted' }))
    })
  }

  /** The newest edit that brought a changed request to its card (notifier), whatever became of it; null without one. */
  function latestCardEdit(requestId) {
    return get('outbox', 'SELECT * FROM outbox WHERE dedupe_key = ? ORDER BY id DESC LIMIT 1', `edit:${Number(requestId)}`)
  }

  function countOutbox(state = 'queued') {
    const states = asArray(state)
    return Number(stmt(`SELECT count(*) AS n FROM outbox WHERE state IN (${marks(states.length)})`).get(...states).n)
  }

  // ---- route_feedback ----

  /** One row per routed update (upsert; a later correction overwrites). */
  function recordRoute({ update_id, level = null, final = null, corrected = false, picker_shown = false, at = now() }) {
    if (!Number.isSafeInteger(update_id)) throw new TypeError('store.recordRoute: update_id must be an integer')
    run(
      `INSERT INTO route_feedback (update_id, level, "final", corrected, picker_shown, at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (update_id) DO UPDATE SET level = excluded.level, "final" = excluded."final",
         corrected = excluded.corrected, picker_shown = excluded.picker_shown, at = excluded.at`,
      update_id,
      level === null ? null : String(level),
      final,
      corrected ? 1 : 0,
      picker_shown ? 1 : 0,
      at,
    )
  }

  /** "Other thread" was tapped after an inferred route. */
  function markRouteCorrected(updateId, finalThread = undefined) {
    return update('route_feedback', { update_id: updateId }, { corrected: true, ...(finalThread === undefined ? {} : { final: finalThread }) }) > 0
  }

  /** Numbers for plan 5.3: how often the picker appears and how often an inferred route is corrected. */
  function routeStats({ since = 0 } = {}) {
    const row = stmt(
      `SELECT count(*) AS total, coalesce(sum(picker_shown), 0) AS picker, coalesce(sum(corrected), 0) AS corrected
       FROM route_feedback WHERE at >= ?`,
    ).get(since)
    const byLevel = Object.fromEntries(
      stmt('SELECT level, count(*) AS n FROM route_feedback WHERE at >= ? GROUP BY level').all(since).map(r => [String(r.level), Number(r.n)]),
    )
    return { total: Number(row.total), picker: Number(row.picker), corrected: Number(row.corrected), byLevel }
  }

  // ---- pairing ----

  /** Stores a nonce (and optional code) by hash only; hashing is pairing.mjs's job, the raw values never land here. */
  function addPairing({ nonce_hash, code_hash = null, expires_at }) {
    if (!nonce_hash || !Number.isFinite(expires_at)) throw new TypeError('store.addPairing: nonce_hash and expires_at are required')
    insert('pairing', { nonce_hash, code_hash, expires_at, created_at: now() })
  }

  /**
   * Uses a nonce exactly once, if it has not expired. Atomic, so two /start taps with the same link cannot both
   * pair. @returns {object|null} the pairing row, or null if unknown, used or expired
   */
  function consumePairingNonce(nonceHash) {
    return consumePairing('nonce_hash', nonceHash)
  }

  /** Same for the 8-character fallback code. */
  function consumePairingCode(codeHash) {
    return consumePairing('code_hash', codeHash)
  }

  function consumePairing(column, hash) {
    if (!hash) return null
    const row = stmt(
      `UPDATE pairing SET used_at = ? WHERE ${q(column)} = ? AND used_at IS NULL AND expires_at > ? RETURNING *`,
    ).get(now(), hash, now())
    return decode('pairing', row)
  }

  /** A new pairing makes older offers worthless: the wizard shows one QR at a time. */
  function clearPairings() {
    return Number(run('DELETE FROM pairing').changes)
  }

  function recordPairAttempt({ from_id, ok, username = null, via = null, at = now() }) {
    if (!Number.isSafeInteger(from_id)) throw new TypeError('store.recordPairAttempt: from_id must be an integer')
    insert('pair_attempts', { from_id, ok: !!ok, username, via, at })
  }

  /**
   * Counts attempts since a time, for one sender or all. pairing.mjs turns these into the limits of plan 8.1
   * (5 failures per from_id in 10 min -> 1 h lock; 30 attempts overall in 10 min -> 1 min pause).
   * @param {{ since: number, fromId?: number, ok?: boolean }} filter
   */
  function countPairAttempts({ since, fromId, ok }) {
    const parts = ['at >= ?']
    const args = [since]
    if (fromId !== undefined) {
      parts.push('from_id = ?')
      args.push(fromId)
    }
    if (ok !== undefined) {
      parts.push('ok = ?')
      args.push(ok ? 1 : 0)
    }
    return Number(stmt(`SELECT count(*) AS n FROM pair_attempts WHERE ${parts.join(' AND ')}`).get(...args).n)
  }

  /** Time of the newest failed attempt of one sender at or after `since` (to compute when a 1 h lock ends). */
  function lastPairFailure({ fromId, since = 0 }) {
    const row = stmt('SELECT max(at) AS at FROM pair_attempts WHERE from_id = ? AND ok = 0 AND at >= ?').get(fromId, since)
    return row?.at ?? null
  }

  /** Failed attempts by senders other than `exceptFromId`, grouped, for the wizard ("2 attempts from @x – ignored"). */
  function strangerPairFailures({ since = 0, exceptFromId } = {}) {
    return stmt(
      `SELECT from_id, max(username) AS username, count(*) AS count, max(at) AS last_at FROM pair_attempts
       WHERE ok = 0 AND at >= ? ${exceptFromId === undefined ? '' : 'AND from_id != ?'} GROUP BY from_id ORDER BY last_at DESC`,
    )
      .all(since, ...(exceptFromId === undefined ? [] : [exceptFromId]))
      .map(r => ({ from_id: r.from_id, username: r.username ?? null, count: Number(r.count), last_at: r.last_at }))
  }

  // ---- strangers ----

  /**
   * Notes a message from someone who is not the owner. notify is true at most once per sender per window
   * (plan 5.1: one silent hint per stranger in 24 h); the check and the stamp happen in one transaction.
   * @returns {{ from_id: number, count: number, first_seen: number, notify: boolean }}
   */
  function noteStranger({ from_id, username = null, notifyEveryMs = DAY }) {
    if (!Number.isSafeInteger(from_id)) throw new TypeError('store.noteStranger: from_id must be an integer')
    return tx(() => {
      const at = now()
      run(
        `INSERT INTO strangers (from_id, username, first_seen, last_seen, count) VALUES (?, ?, ?, ?, 1)
         ON CONFLICT (from_id) DO UPDATE SET count = count + 1, last_seen = excluded.last_seen,
           username = coalesce(excluded.username, strangers.username)`,
        from_id,
        username,
        at,
        at,
      )
      const row = stmt('SELECT * FROM strangers WHERE from_id = ?').get(from_id)
      const notify = row.last_notified === null || at - Number(row.last_notified) >= notifyEveryMs
      if (notify) run('UPDATE strangers SET last_notified = ? WHERE from_id = ?', at, from_id)
      return { from_id, count: Number(row.count), first_seen: Number(row.first_seen), notify }
    })
  }

  function listStrangers() {
    return all('strangers', 'SELECT * FROM strangers ORDER BY last_seen DESC')
  }

  // ---- events (diagnostics) ----

  /**
   * Appends a diagnostic event. detail is stored as JSON; callers pass only redacted data (never message text of
   * secrets, never the token). Failures here must never break the caller, so this swallows its own errors.
   */
  function logEvent({ action, actor = null, channel = null, thread_id = null, detail = null, at = now() }) {
    if (!action) throw new TypeError('store.logEvent: action is required')
    try {
      insert('events', { at, actor, channel, thread_id, action, detail })
      return true
    } catch {
      return false
    }
  }

  function listEvents({ limit = 100, threadId, since } = {}) {
    const parts = ['1']
    const args = []
    if (threadId) {
      parts.push('thread_id = ?')
      args.push(threadId)
    }
    if (since !== undefined) {
      parts.push('at >= ?')
      args.push(since)
    }
    return all('events', `SELECT * FROM events WHERE ${parts.join(' AND ')} ORDER BY id DESC LIMIT ?`, ...args, limit)
  }

  // ---- kv ----

  /** Small settings-like state (lock, global mute, overview message id, quiet-hours summary, focus). */
  function kvGet(key, fallback = null) {
    const row = stmt('SELECT value FROM kv WHERE key = ?').get(key)
    if (!row) return fallback
    const value = decodeValue('json', row.value)
    return value === null ? fallback : value
  }

  function kvSet(key, value) {
    if (typeof key !== 'string' || !key) throw new TypeError('store.kvSet: key must be a non-empty string')
    if (value === undefined || value === null) return kvDelete(key)
    run(
      'INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      key,
      encode('json', value, 'kv', 'value'),
      now(),
    )
    return true
  }

  function kvDelete(key) {
    return Number(run('DELETE FROM kv WHERE key = ?', key).changes) > 0
  }

  // Focus: the thread the user wrote to last. Together with the newest card it makes the conversation partner (who
  // a message goes to when the user just writes), for 30 min. Kept in kv because it is one value per chat.
  const FOCUS_TTL_MS = 30 * 60_000
  function setFocus(chatId, threadId) {
    return kvSet(`focus:${chatId}`, { thread_id: threadId, set_at: now() })
  }
  /** @returns {{ thread_id: string, set_at: number }|null} the focus with its time, or null after 30 min */
  function focusHint(chatId) {
    const value = kvGet(`focus:${chatId}`)
    if (!value?.thread_id || now() - Number(value.set_at) >= FOCUS_TTL_MS) return null
    return { thread_id: String(value.thread_id), set_at: Number(value.set_at) }
  }
  /** @returns {string|null} the focused thread, or null after 30 min */
  function getFocus(chatId) {
    return focusHint(chatId)?.thread_id ?? null
  }

  // ---- retention ----

  /**
   * Deletes what has outlived its use. Never touches open requests, queued outbox rows or live thread links.
   * Run it at start and then a few times a day. @returns {Record<string, number>} deleted rows per table
   */
  function cleanup(at = now()) {
    return tx(() => {
      const n = (sql, ...args) => Number(run(sql, ...args).changes)
      const closed = REQUEST_STATES.closed
      const out = {
        inbound: n('DELETE FROM inbound WHERE received_at < ?', at - RETENTION.inbound),
        sent_msg: n('DELETE FROM sent_msg WHERE created_at < ?', at - RETENTION.sentMsg),
        request: n(
          `DELETE FROM request WHERE state IN (${marks(closed.length)}) AND coalesce(resolved_at, created_at) < ?`,
          ...closed,
          at - RETENTION.request,
        ),
        pending_input: n(
          `DELETE FROM pending_input WHERE (state != 'active' AND updated_at < ?) OR (expires_at IS NOT NULL AND expires_at < ?)`,
          at - RETENTION.pendingInput,
          at - RETENTION.pendingInput,
        ),
        outbox: n(`DELETE FROM outbox WHERE state IN ('sent', 'failed', 'unclear', 'cancelled') AND updated_at < ?`, at - RETENTION.outbox),
        route_feedback: n('DELETE FROM route_feedback WHERE at < ?', at - RETENTION.routeFeedback),
        pairing: n('DELETE FROM pairing WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)', at - RETENTION.pairing, at - RETENTION.pairing),
        pair_attempts: n('DELETE FROM pair_attempts WHERE at < ?', at - RETENTION.pairAttempts),
        strangers: n('DELETE FROM strangers WHERE last_seen < ?', at - RETENTION.strangers),
        events: n('DELETE FROM events WHERE at < ?', at - RETENTION.events),
        thread_link: purgeExpiredHandles(at),
      }
      // Which cards showed something else (lib/asked.mjs) matters only as long as the request is there.
      n(`DELETE FROM kv WHERE key GLOB 'telegram:asked:*' AND CAST(substr(key, 16) AS INTEGER) NOT IN (SELECT id FROM request)`)
      // A chatty loop must not grow the file without bound between cleanups: keep the newest rows.
      out.events += n('DELETE FROM events WHERE id <= (SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET ?)', RETENTION.eventsMaxRows)
      return out
    })
  }

  /** Housekeeping after cleanup: lets SQLite refresh its statistics and folds the WAL back into the file. */
  function optimize() {
    db.exec('PRAGMA optimize')
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {}
  }

  function schemaVersion() {
    return Number(stmt('PRAGMA user_version').get().user_version)
  }

  function close() {
    if (closed) return
    closed = true
    statements.clear()
    db.close()
  }

  return {
    tx,
    close,
    optimize,
    schemaVersion,
    cleanup,
    // owner / bot
    getOwner,
    setOwner,
    clearOwner,
    isOwner,
    getBot,
    setBot,
    switchBot,
    // poll_state + inbound
    getPollState,
    setPollState,
    setOffset,
    saveUpdates,
    getInbound,
    listInbound,
    inboundByBatch,
    inboundByMessage,
    updateInbound,
    transitionInbound,
    // thread_link
    getThreadLink,
    ensureThreadLink,
    threadByHandle,
    updateThreadLink,
    releaseThread,
    listThreadLinks,
    // sent_msg
    recordSent,
    getSent,
    listSentForRequest,
    listSentGroup,
    latestSent,
    latestOpenCard,
    deleteSent,
    // request
    getRequest,
    requestByT3,
    openRequest,
    listOpenRequests,
    listRequests,
    updateRequest,
    transitionRequest,
    claimRequest,
    // pending_input
    getPendingInput,
    addPendingInput,
    updatePendingInput,
    transitionPendingInput,
    listPendingInputs,
    pendingInputByMessage,
    dueHolds,
    expiredPendingInputs,
    // outbox
    enqueue,
    getOutbox,
    threadOutbox,
    nextOutbox,
    nextOutboxAt,
    claimOutbox,
    completeOutbox,
    retryOutbox,
    failOutbox,
    cancelOutbox,
    recoverOutbox,
    latestCardEdit,
    countOutbox,
    // route_feedback
    recordRoute,
    markRouteCorrected,
    routeStats,
    // pairing
    addPairing,
    consumePairingNonce,
    consumePairingCode,
    clearPairings,
    recordPairAttempt,
    countPairAttempts,
    lastPairFailure,
    strangerPairFailures,
    // strangers
    noteStranger,
    listStrangers,
    // events
    logEvent,
    listEvents,
    // kv
    kvGet,
    kvSet,
    kvDelete,
    setFocus,
    getFocus,
    focusHint,
    recentSent,
  }
}

// ---- pure helpers other modules use ----

/** '#k7' / 'K7' / ' #K7 ' -> 'K7'; anything that cannot be a handle -> null. */
export function normalizeHandle(value) {
  if (typeof value !== 'string') return null
  const text = value.trim().replace(/^#/, '').toUpperCase()
  return HANDLE_RE.test(text) ? text : null
}

/**
 * Columns stored for an update without parsing the payload again later: who sent it, in which chat, which message
 * it is and what it replies to. kind is the update's single payload field (message, edited_message, callback_query,
 * my_chat_member, ...); Telegram sends exactly one per update.
 * @param {Record<string, any>} update
 */
export function describeUpdate(update) {
  const kind = Object.keys(update).find(k => k !== 'update_id') ?? 'unknown'
  const body = update[kind] ?? {}
  const message = kind === 'callback_query' ? body.message : body
  const int = v => (Number.isSafeInteger(v) ? v : null)
  return {
    kind,
    from_id: int(body.from?.id),
    chat_id: int(message?.chat?.id ?? body.chat?.id),
    message_id: int(message?.message_id),
    topic_id: message?.is_topic_message ? int(message.message_thread_id) : null,
    reply_to_mid: kind === 'callback_query' ? null : int(message?.reply_to_message?.message_id),
  }
}

/** For the schema test: the column map the store (de)serialises with. */
export const _columns = COLUMNS
