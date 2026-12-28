// What tools/cloud-sync-two-pcs.mjs puts onto its two PCs, and how it judges what it finds there afterwards. The
// judgements only look at what they are given, so void/tests/cloud-sync-two-pcs.test.mjs holds each against the fault it is there for.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

const SEED_THREAD = 'launch-check-thread'
const AT = '2026-10-27T10:00:00.000Z'

// ---- what is there before the apps start ----

/** Text that does not shrink when it is packed, so a thread has a size one can rely on. */
export const noise = length => crypto.randomBytes(Math.ceil(length * 3 / 4)).toString('base64').slice(0, length)

/** A picture of its own: PNG, 32 by 24, one colour. */
export function picture([r, g, b] = [212, 175, 55]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const head = Buffer.alloc(4), tail = Buffer.alloc(4)
    head.writeUInt32BE(data.length)
    tail.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([head, body, tail])
  }
  const size = Buffer.alloc(13)
  size.writeUInt32BE(32, 0)
  size.writeUInt32BE(24, 4)
  size.set([8, 2, 0, 0, 0], 8)
  const line = Buffer.concat([Buffer.from([0]), Buffer.alloc(32 * 3, Buffer.from([r, g, b]))])
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', size), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(24).fill(line)))), chunk('IEND', Buffer.alloc(0))])
}

/** A project's folder, with git when it has an address there. */
export function makeFolder(folder, { git = null } = {}) {
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'README.md'), '# Test\n')
  if (!git) return folder
  const run = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  run('init', '-q')
  run('remote', 'add', 'origin', git)
  run('add', '-A')
  run('commit', '-q', '-m', 'Start')
  return folder
}

/**
 * Puts projects and threads into a copy of the seed's database, in place of its own. A thread is written the way the
 * seed has one: its messages, their steps, their places, and the event of its beginning.
 * @param {string} file
 * @param {object} what
 * @param {{ id: string, title: string, folder: string }[]} what.projects
 * @param {{ id: string, project: string, title: string, minute?: number, folder?: string, messages: { text: string, attachments?: object[] }[] }[]} what.threads
 *   messages: user and agent in turn, the user first. folder: of a thread without a project. minute: when, the latest is on top
 * @param {object} what.model
 */
export function fillDatabase(file, { projects, threads, model }) {
  const db = new DatabaseSync(file)
  try {
    const row = (table, where) => db.prepare(`SELECT * FROM ${table} WHERE ${where} LIMIT 1`).get() ?? fail(`the seed has no ${table} where ${where}`)
    const fail = text => { throw new Error(text) }
    const insert = (table, like, values) => {
      const next = { ...like, ...values }
      const names = Object.keys(next)
      db.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map(name => next[name]))
    }
    const v2 = 'orchestration_v2_projection_'
    const like = {
      project: row('projection_projects', '1'),
      event: row('orchestration_events', `event_type = 'thread.created' AND stream_id = '${SEED_THREAD}'`),
      thread: row(`${v2}threads`, `thread_id = '${SEED_THREAD}'`),
      message: Object.fromEntries(['user', 'assistant'].map(role => [role, row(`${v2}messages`, `thread_id = '${SEED_THREAD}' AND role = '${role}'`)])),
      item: Object.fromEntries([['user', 'user_message'], ['assistant', 'assistant_message']].map(([role, type]) => [role, row(`${v2}turn_items`, `thread_id = '${SEED_THREAD}' AND type = '${type}'`)])),
    }
    db.exec('BEGIN')
    for (const table of [`${v2}threads`, `${v2}messages`, `${v2}turn_items`, 'orchestration_v2_turn_item_positions', 'orchestration_v2_legacy_imports', 'projection_threads', 'projection_thread_messages', 'projection_projects', 'orchestration_events']) db.exec(`DELETE FROM ${table}`)
    for (const { id, title, folder } of projects) insert('projection_projects', like.project, { project_id: id, title, workspace_root: folder, default_model_selection_json: JSON.stringify(model), default_thread_env_mode: 'local' })
    for (const { id, project, title, minute = 0, folder = null, messages } of threads) {
      const time = step => new Date(Date.parse(AT) + minute * 60_000 + step * 50).toISOString()
      const created = time(0), updated = time(messages.length)
      const payload = { ...JSON.parse(like.thread.payload_json), id, projectId: project, title, providerInstanceId: model.instanceId, modelSelection: model, worktreePath: folder, lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, createdAt: created, updatedAt: updated }
      insert(`${v2}threads`, like.thread, { thread_id: id, project_id: project, title, default_provider: model.instanceId, provider_instance_id: model.instanceId, created_at: created, updated_at: updated, payload_json: JSON.stringify(payload) })
      const { sequence: _, ...event } = like.event
      insert('orchestration_events', event, { event_id: `two-pcs:${id}:created`, stream_id: id, stream_version: 0, occurred_at: created, payload_json: JSON.stringify(payload), metadata_json: JSON.stringify({ providerInstanceId: model.instanceId }) })
      messages.forEach(({ text, attachments = [] }, index) => {
        const role = index % 2 === 0 ? 'user' : 'assistant', at = time(index), message = `${id}-m${index}`, item = `${id}-i${index}`
        const { id: _id, ...said } = JSON.parse(like.message[role].payload_json)
        insert(`${v2}messages`, like.message[role], { message_id: message, thread_id: id, created_at: at, updated_at: at, payload_json: JSON.stringify({ ...said, id: message, threadId: id, text, attachments, createdAt: at, updatedAt: at }) })
        const step = JSON.parse(like.item[role].payload_json)
        insert(`${v2}turn_items`, like.item[role], { turn_item_id: item, thread_id: id, ordinal: index + 1, updated_at: at, payload_json: JSON.stringify({ ...step, id: item, threadId: id, ordinal: index + 1, messageId: message, text, ...(role === 'user' ? { attachments } : {}), startedAt: at, completedAt: at, updatedAt: at }) })
        insert('orchestration_v2_turn_item_positions', {}, { thread_id: id, turn_item_id: item, ordinal: index + 1 })
      })
    }
    db.exec(`UPDATE ${v2}metadata SET last_sequence = (SELECT COALESCE(MAX(sequence), 0) FROM orchestration_events)`)
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

// ---- what is there afterwards ----

/**
 * The threads one sees on a PC, by id: title, project, folder, and what was said in them in the order of the page.
 * @returns {Record<string, { title: string, project: string|null, worktree: string|null, said: { id: string, who: 'user'|'agent', text: string, attachments: string[] }[] }>}
 */
export function threadsIn(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const threads = {}
    for (const { id, title, project, payload } of db.prepare(`SELECT t.thread_id AS id, t.title, p.title AS project, t.payload_json AS payload FROM orchestration_v2_projection_threads t LEFT JOIN projection_projects p ON p.project_id = t.project_id WHERE t.deleted_at IS NULL`).all()) {
      threads[id] = { title, project, worktree: JSON.parse(payload).worktreePath ?? null, said: [] }
    }
    for (const { thread, type, payload } of db.prepare(`SELECT i.thread_id AS thread, i.type, i.payload_json AS payload FROM orchestration_v2_projection_turn_items i
      LEFT JOIN orchestration_v2_turn_item_positions p ON p.thread_id = i.thread_id AND p.turn_item_id = i.turn_item_id
      WHERE i.type IN ('user_message', 'assistant_message') ORDER BY i.thread_id, COALESCE(p.ordinal, i.ordinal)`).all()) {
      const item = JSON.parse(payload)
      threads[thread]?.said.push({ id: item.messageId, who: type === 'user_message' ? 'user' : 'agent', text: item.text ?? '', attachments: (item.attachments ?? []).map(({ id }) => id) })
    }
    return threads
  } finally {
    db.close()
  }
}

const shortly = text => JSON.stringify(text.length > 60 ? `${text.slice(0, 57)}...` : text)

/** What the second list of messages has otherwise than the first: nothing may be missing, added, doubled or moved. */
export function saidProblems(wanted, got) {
  const problems = []
  const twice = got.filter((one, i) => got.findIndex(other => other.id === one.id) !== i)
  if (twice.length) problems.push(`${twice.length} messages are there twice: ${shortly(twice[0].text)}`)
  const missing = wanted.filter(one => !got.some(other => other.id === one.id))
  if (missing.length) problems.push(`${missing.length} messages are missing: ${shortly(missing[0].text)}`)
  const added = got.filter(one => !wanted.some(other => other.id === one.id))
  if (added.length) problems.push(`${added.length} messages are new: ${shortly(added[0].text)}`)
  if (problems.length) return problems
  const at = wanted.findIndex((one, i) => one.id !== got[i].id)
  if (at >= 0) return [`another order from message ${at + 1} on`]
  const changed = wanted.findIndex((one, i) => one.text !== got[i].text || one.who !== got[i].who || one.attachments.join() !== got[i].attachments.join())
  return changed < 0 ? [] : [`message ${changed + 1} says something else: ${shortly(got[changed].text)}`]
}

/** Threads of one PC against the other: `ids` (all by default) have to be on both with the same title and messages. */
export function threadProblems(one, other, ids = [...new Set([...Object.keys(one), ...Object.keys(other)])]) {
  return ids.flatMap(id => {
    const [a, b] = [one[id], other[id]]
    if (!a || !b) return [`${shortly((a ?? b)?.title ?? id)} is only on the ${a ? 'first' : b ? 'second' : 'none'} PC`]
    return [...(a.title === b.title ? [] : [`${shortly(a.title)} is called ${shortly(b.title)}`]), ...saidProblems(a.said, b.said).map(problem => `${shortly(a.title)}: ${problem}`)]
  })
}

/** Threads that say the same under two ids: what a run that was cut off must never leave behind. */
export function doubles(threads) {
  const seen = new Map()
  const found = []
  for (const { title, said } of Object.values(threads)) {
    if (!said.length) continue
    const key = JSON.stringify(said.map(({ who, text }) => [who, text]))
    if (seen.has(key)) found.push(`${shortly(seen.get(key))} and ${shortly(title)}`)
    else seen.set(key, title)
  }
  return found
}

/** Every file below a folder. */
export function filesIn(folder) {
  if (!fs.existsSync(folder)) return []
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(folder, entry.name)
    return entry.isDirectory() ? filesIn(file) : entry.isFile() ? [file] : []
  })
}

/** Which of these words stand readable in a file or its name, also when it is only packed: [{ word, file }]. */
export function readableIn(files, words, { read = file => fs.readFileSync(file) } = {}) {
  const wanted = words.flatMap(word => [word, JSON.stringify(word).slice(1, -1), encodeURIComponent(word)].map(form => ({ word, form })))
  const found = []
  for (const file of files) {
    let bytes
    try {
      bytes = read(file)
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw new Error(`cannot look into ${path.basename(file)}: ${error.code}`)
    }
    const forms = [bytes, ...unpacked(bytes)]
    for (const word of words) {
      const hit = wanted.some(entry => entry.word === word && (path.basename(file).includes(entry.form) || forms.some(one => one.includes(entry.form) || one.includes(Buffer.from(entry.form, 'utf16le')))))
      if (hit) found.push({ word, file })
    }
  }
  return found
}
/** Whatever in it was only packed with gzip, wherever it begins and whatever follows. */
function unpacked(bytes) {
  const list = []
  const HEAD = Buffer.from([0x1f, 0x8b, 8, 0])
  for (let at = bytes.indexOf(HEAD); at >= 0 && list.length < 8; at = bytes.indexOf(HEAD, at + 1)) {
    try {
      list.push(zlib.inflateRawSync(bytes.subarray(at + 10), { finishFlush: zlib.constants.Z_SYNC_FLUSH }))
    } catch {}
  }
  return list
}
