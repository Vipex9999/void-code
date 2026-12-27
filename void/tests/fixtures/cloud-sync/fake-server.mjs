// The server of one PC as Cloud Sync sees it: the bridge of void/web/apps/server/src/cloudsync over a few objects in
// memory instead of T3 Code's database. It keeps the rules the engine relies on: ids that are the same on two PCs for
// the next turn, refusals, kept and deleted side chats, forks that show turns of their source, copies whose ids come
// from the version. That the real bridge keeps them too is what VoidSyncRandom.test.ts proves with the same engine.
//
// What a user does: say(), fork(), sideChat(), goBack(), rename(), remove(). What one sees: shown(), titles().
// What gets in the way: thread.busy, viewed, `cutAt` (the power goes right before or right after the
// database is written, the `count`th time).
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { projectFolder } from '../../../features/cloud-sync/lib/native-claude.mjs'

const THREADS = 'orchestration_v2_projection_threads', RUNS = 'orchestration_v2_projection_runs', MESSAGES = 'orchestration_v2_projection_messages'
const HEADS = ['title', 'titleRenamed', 'archivedAt', 'pinnedAt', 'settledOverride', 'settledAt', 'unsettledAt', 'snoozedUntil', 'snoozedAt', 'tags', 'group']
const sha = (...parts) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const uuid = seed => `${seed.slice(0, 8)}-${seed.slice(8, 12)}-4${seed.slice(13, 16)}-8${seed.slice(17, 20)}-${seed.slice(20, 32)}`
const copyOfMessage = (seed, id) => `message:${sha(seed, id).slice(0, 20)}`
const copyId = (seed, id) => `thread:copy-${sha(seed, id).slice(0, 24)}`

/** Of all PCs together: no two changes are at the same moment. */
let changes = 0

export function createServer({ root, name, account = 'claudeAgent' }) {
  const folder = (...parts) => {
    const made = path.join(root, name, ...parts)
    fs.mkdirSync(made, { recursive: true })
    return made
  }
  const host = {
    attachments: folder('attachments'), scratchRoot: folder('No project'), projectsRoot: folder('projects'),
    accounts: [{ id: account, driver: 'claudeAgent', configDir: folder('.claude') }],
  }
  const threads = new Map(), projects = new Map()
  let sequence = 0, words = 0
  const viewed = new Set()
  const pc = { name, root, host, threads, projects, viewed, account, schema: 90, cutAt: null, calls: [], backups: 0, size: 1024 }
  const refuse = (threadId, reason, detail = null) => { throw Object.assign(new Error(reason), { name: 'VoidSyncBridgeRefused', _tag: 'VoidSyncBridgeRefused', threadId, reason, detail }) }
  const touch = thread => Object.assign(thread, { revision: ++sequence, changedAt: `change ${++changes}` })

  const membersOf = id => {
    const found = [threads.get(id)]
    for (const member of found) for (const other of threads.values()) if (other.parent === member.id) found.push(other)
    return found
  }
  const revisionOf = id => Math.max(...membersOf(id).map(({ revision }) => revision))
  const cwdOf = thread => thread.worktree ?? projects.get(thread.projectId).folder

  // ---- the user ----

  pc.addProject = (id, title = id, at = folder('projects', title)) => {
    projects.set(id, { projectId: id, title, folder: at })
    return at
  }
  pc.addScratch = () => { projects.set(`scratch-${name}`, { projectId: `scratch-${name}`, title: 'No project', folder: host.scratchRoot }) }
  const session = thread => path.join(projectFolder(host.accounts[0].configDir, cwdOf(thread)), `${thread.native}.jsonl`)
  pc.sessionFile = id => session(threads.get(id))
  const addThread = (id, more) => {
    const thread = { id, parent: null, deleted: false, worktree: null, native: uuid(sha('session', id)), account, runs: [], fork: null, attachments: [], busy: null, title: id, titleRenamed: false, archivedAt: null, pinnedAt: null, ...more }
    threads.set(id, thread)
    touch(thread)
    return thread
  }
  pc.say = (id, text = `${name} ${++words}`, { project, attachment } = {}) => {
    const thread = threads.get(id) ?? addThread(id, project === null ? { projectId: `scratch-${name}`, worktree: folder('No project', id.replaceAll(':', '-')) } : { projectId: project ?? 'project-1' })
    const run = { id: `run:${id}:${thread.runs.length + 1}`, message: `message:${name}:${++words}`, text, status: 'completed' }
    if (attachment) {
      const file = `${sha(id, text).slice(0, 20)}`
      fs.writeFileSync(path.join(host.attachments, `${file}.txt`), attachment)
      run.attachment = file
    }
    thread.runs.push(run)
    fs.mkdirSync(path.dirname(session(thread)), { recursive: true })
    fs.appendFileSync(session(thread), `${JSON.stringify({ text })}\n`)
    touch(thread)
    return text
  }
  pc.fork = (source, count, id, text) => {
    const from = threads.get(source)
    addThread(id, { projectId: from.projectId, worktree: from.worktree, fork: { thread: source, runs: from.runs.slice(0, count).map(run => run.id) } })
    return pc.say(id, text)
  }
  pc.sideChat = (parent, id, text) => {
    const from = threads.get(parent)
    addThread(id, { projectId: from.projectId, worktree: from.worktree, parent })
    return pc.say(id, text)
  }
  pc.goBack = (id, count) => {
    const thread = threads.get(id)
    thread.runs.slice(count).forEach(run => { run.status = 'rolled_back' })
    touch(thread)
  }
  pc.rename = (id, title) => {
    Object.assign(threads.get(id), { title, titleRenamed: true })
    touch(threads.get(id))
  }
  pc.pin = (id, pinnedAt) => {
    threads.get(id).pinnedAt = pinnedAt
    touch(threads.get(id))
  }
  pc.remove = id => {
    for (const thread of membersOf(id)) {
      thread.deleted = true
      touch(thread)
    }
    // As T3 Code does: what no thread here shows any more is thrown away.
    const shown = new Set(pc.live().map(thread => thread.id))
    for (const id of shown) if (threads.get(id)?.fork) shown.add(threads.get(id).fork.thread)
    for (const thread of threads.values()) if (!shown.has(thread.id)) thread.runs = []
  }
  const visible = thread => thread.runs.filter(run => run.status !== 'rolled_back').map(run => run.text)
  /** What the thread shows, those a fork shows of its source first. */
  pc.shown = id => {
    const thread = threads.get(id)
    const source = thread.fork ? threads.get(thread.fork.thread) : null
    return [...(source ? thread.fork.runs.map(run => source.runs.find(other => other.id === run)?.text ?? 'MISSING') : []), ...visible(thread)]
  }
  pc.live = () => [...threads.values()].filter(thread => !thread.deleted)
  /** Title → what is said in it, of everything one sees. */
  pc.titles = () => Object.fromEntries(pc.live().filter(({ parent }) => parent === null).map(thread => [thread.title, pc.shown(thread.id)]).sort())
  /** A copy of everything, as a backup of the whole PC would be. */
  pc.snapshot = () => structuredClone([...threads])
  pc.restore = old => {
    threads.clear()
    for (const [id, thread] of structuredClone(old)) threads.set(id, thread)
    sequence = Math.max(0, ...[...threads.values()].map(({ revision }) => revision))
  }

  // ---- the bridge ----

  const infoOf = thread => ({ ...Object.fromEntries(HEADS.map(field => [field, thread[field] ?? null])), projectId: thread.projectId, updatedAt: new Date(1_700_000_000_000 + thread.revision).toISOString(), providerInstanceId: thread.account })
  const contentOf = (id, members) => sha(id, members.filter(({ deleted }) => !deleted).map(thread => [thread.id, thread.parent, thread.fork, thread.runs.map(run => [run.id, run.message, run.text, run.status])]).sort((a, b) => a[0] < b[0] ? -1 : 1))
  const mustRest = (id, members) => {
    const open = members.find(({ busy, deleted }) => busy && !deleted)
    if (open) refuse(id, open.busy === 'not_loaded' ? 'not_loaded' : 'busy', open.busy === 'not_loaded' ? null : open.busy)
  }

  async function exportThread({ threadId, place, onSection, includeDeleted = false, signal }) {
    signal?.throwIfAborted()
    pc.calls.push(['export', threadId])
    const main = threads.get(threadId)
    if (!main) refuse(threadId, 'unknown')
    if (main.parent) refuse(threadId, 'nested', main.parent)
    if (main.deleted && !includeDeleted) refuse(threadId, 'deleted')
    const members = membersOf(threadId)
    mustRest(threadId, members)
    const header = { threadId, schema: pc.schema, fingerprint: contentOf(threadId, members), revision: revisionOf(threadId), info: infoOf(main), deleted: main.deleted }
    const at = { projectId: main.projectId, projectFolder: projects.get(main.projectId)?.folder ?? null, threadFolder: main.worktree, folders: [...new Set([main.worktree, projects.get(main.projectId)?.folder].filter(Boolean))] }
    const copy = structuredClone(members)
    const { toPackage, keepsFolder } = await place(at)
    const rows = []
    for (const thread of copy) {
      const { revision: _, changedAt: ____, projectId: __, busy: ___, runs, worktree, account: used, ...payload } = thread
      rows.push([THREADS, toPackage(THREADS, { thread_id: thread.id, deleted_at: thread.deleted ? 'then' : null, provider_instance_id: used, provider: 'claudeAgent',
        payload_json: JSON.stringify({ ...payload, providerInstanceId: used, worktreePath: keepsFolder ? worktree : null }) })])
      for (const run of runs) {
        rows.push([RUNS, toPackage(RUNS, { run_id: run.id, thread_id: thread.id, status: run.status, payload_json: JSON.stringify({ userMessageId: run.message }) })])
        rows.push([MESSAGES, toPackage(MESSAGES, { message_id: run.message, thread_id: thread.id, run_id: run.id, payload_json: JSON.stringify({ text: run.text, attachment: run.attachment ?? null }) })])
      }
    }
    await onSection?.({ name: 'rest', rows: rows.length, text: rows.map(row => `${JSON.stringify(row)}\n`).join('') })
    const shown = Object.fromEntries(copy.flatMap(({ fork }) => fork ? fork.runs.map(id => [id, threads.get(fork.thread)?.runs.find(run => run.id === id)?.message ?? null]) : []))
    return {
      ...header, threadIds: copy.map(({ id }) => id), needs: [...new Set(copy.flatMap(({ fork }) => fork ? [fork.thread] : []))], awaits: [], sources: [], shown, rows: {}, sections: [], project: null,
      attachments: copy.flatMap(({ runs }) => runs.flatMap(({ attachment }) => attachment ? [attachment] : [])), sessions: copy.map(({ native }) => ({ driver: 'claudeAgent', nativeId: native })),
      worktrees: keepsFolder ? [] : copy.filter(({ worktree }) => worktree).map(({ id }) => id),
    }
  }

  async function applyPackage({ header, sections, projectId, fromPackage, place, base, restoreDeleted = false, copy, sources = [], placeFiles, placeSessions, onStep = () => {}, signal }) {
    signal?.throwIfAborted()
    pc.calls.push(['apply', header.threadId])
    const cut = where => {
      if (pc.cutAt?.where !== where || pc.cutAt.count-- > 0) return
      pc.cutAt = null
      throw new Error('the power is gone')
    }
    if (header.schema > pc.schema) refuse(header.threadId, 'too_new', String(header.schema))
    const rows = [...sections].join('').split('\n').filter(Boolean).map(line => JSON.parse(line))
    const seed = header.fingerprint
    const names = new Map(copy ? header.threadIds.map(id => [id, copyId(seed, id)]) : [])
    const sourceNames = new Map(sources.flatMap(source => source.threadIds.filter(id => !header.threadIds.includes(id)).map(id => [id, copyId(source.fingerprint, id)])))
    const nameOf = id => names.get(id) ?? id
    // A turn is named after its thread, so it gets a new name with it.
    const runOf = (id, map) => { for (const [from, to] of map) if (id.startsWith(`run:${from}:`)) return id.replace(from, to); return id }
    // By the turn's name here: the message it has to have, also when it is a copy's.
    const shown = new Map(Object.entries(header.shown).map(([run, message]) => {
      const source = sources.find(({ threadIds }) => threadIds.some(id => !header.threadIds.includes(id) && run.startsWith(`run:${id}:`)))
      return source ? [runOf(run, sourceNames), message && copyOfMessage(source.fingerprint, message)] : [run, message]
    }))
    const id = nameOf(header.threadId)
    const incoming = new Map()
    for (const [table, row] of rows) {
      const known = table === THREADS ? threads.get(nameOf(row.thread_id)) : undefined
      const knownRow = known && { thread_id: known.id, payload_json: JSON.stringify({ worktreePath: known.worktree }) }
      const next = fromPackage(table, table === THREADS ? { ...row, thread_id: nameOf(row.thread_id) } : row, knownRow)
      const payload = JSON.parse(next.payload_json)
      if (table === THREADS) {
        const { worktreePath, providerInstanceId, ...rest } = payload
        const fork = payload.fork && { thread: sourceNames.get(payload.fork.thread) ?? nameOf(payload.fork.thread), runs: payload.fork.runs.map(run => runOf(runOf(run, sourceNames), names)) }
        incoming.set(row.thread_id, { ...rest, id: next.thread_id, parent: payload.parent && nameOf(payload.parent), fork, worktree: worktreePath, account: providerInstanceId, deleted: row.deleted_at !== null, runs: [], busy: null, native: copy ? uuid(sha(seed, payload.native)) : payload.native })
      } else if (table === RUNS) incoming.get(row.thread_id).runs.push({ id: runOf(row.run_id, names), message: copy ? copyOfMessage(seed, payload.userMessageId) : payload.userMessageId, status: row.status })
      else {
        const run = incoming.get(row.thread_id).runs.at(-1)
        Object.assign(run, { text: payload.text }, payload.attachment ? { attachment: copy ? sha(seed, payload.attachment).slice(0, 20) : payload.attachment } : {})
      }
    }
    if (copy) Object.assign(incoming.get(header.threadId), { title: copy.title, titleRenamed: true, pinnedAt: null, archivedAt: null })
    const list = [...incoming.values()]
    const placed = { threadId: id, threads: new Map(header.threadIds.map(from => [from, nameOf(from)])), attachments: new Map(copy ? header.attachments.map(from => [from, sha(seed, from).slice(0, 20)]) : []) }
    const untouched = (kept, deletedHere = []) => ({ threadId: id, rows: 0, revision: revisionOf(id), kept, deletedHere, onlyHere: [], awaits: [], same: false })
    const here = threads.get(id)
    if (here && copy) return untouched([], here.deleted ? [id] : [])
    if (here && header.deleted && !(here.deleted && restoreDeleted)) return untouched([id])
    if (!here && !projects.has(projectId)) refuse(id, 'project_missing')
    const checkSource = () => {
      for (const { fork, deleted } of list) {
        if (!fork || deleted) continue
        const source = threads.get(fork.thread)
        if (!source) refuse(id, 'source_missing', fork.thread)
        for (const run of fork.runs) {
          const found = source.runs.find(other => other.id === run)
          if (!found || (shown.get(run) ?? found.message) !== found.message) refuse(id, 'source_missing', run)
        }
      }
    }
    checkSource()
    await onStep('checked')
    await placeFiles?.(placed)
    await onStep('files')
    const locked = [...new Set([...list.map(thread => thread.id), ...(here ? membersOf(id).map(thread => thread.id) : [])])]
    const check = async () => {
      signal?.throwIfAborted()
      if (locked.some(thread => viewed.has(thread))) refuse(id, 'viewed')
      if (!here) return
      mustRest(id, membersOf(id))
      if (here.deleted) return restoreDeleted || refuse(id, 'deleted')
      if (base && revisionOf(id) === base.revision) return
      const now = await exportThread({ threadId: id, place })
      if (now.fingerprint !== base?.fingerprint && now.fingerprint !== header.fingerprint) refuse(id, 'changed')
    }
    await check()
    await onStep('quiet')
    await check()
    checkSource()
    const isGone = thread => threads.get(thread)?.deleted
    const kept = list.filter(thread => thread.deleted && isGone(thread.id) === false).map(thread => thread.id)
    const deletedHere = list.filter(thread => !thread.deleted && isGone(thread.id) === true && !restoreDeleted).map(thread => thread.id)
    const onlyHere = here ? membersOf(id).filter(thread => !thread.deleted && !list.some(other => other.id === thread.id)).map(thread => thread.id) : []
    const written = list.filter(thread => ![...kept, ...deletedHere].includes(thread.id))
    const replaced = written.flatMap(thread => (threads.get(thread.id)?.runs ?? []).filter(run => thread.runs.find(other => other.id === run.id)?.message !== run.message).map(run => run.id))
    if (pc.live().some(thread => !written.some(other => other.id === thread.id) && thread.fork?.runs.some(run => replaced.includes(run)))) refuse(id, 'changed', 'fork')
    cut('before')
    let count = 0
    for (const thread of written) {
      const known = threads.get(thread.id)
      const next = { ...thread, projectId: known && projects.has(known.projectId) ? known.projectId : projectId, worktree: known ? known.worktree : thread.worktree }
      const { revision: _, changedAt: __, ...before } = known ?? {}
      if (known && sha(Object.entries(before).sort()) === sha(Object.entries(next).sort())) continue
      threads.set(thread.id, next)
      touch(next)
      count++
    }
    const result = { threadId: id, rows: count, revision: revisionOf(id), kept, deletedHere, onlyHere, awaits: [], same: sourceNames.size === 0 && !copy && [...kept, ...deletedHere, ...onlyHere].length === 0 }
    cut('after')
    await onStep('written', result)
    if (!copy) await placeSessions?.(placed)
    await onStep('sessions', result)
    return result
  }

  pc.bridge = {
    schema: async () => pc.schema,
    listThreads: async () => [...threads.values()].filter(({ parent }) => parent === null).map(({ id, title, projectId, archivedAt, deleted }) => ({ threadId: id, title, projectId, updatedAt: threads.get(id).changedAt, archived: archivedAt !== null, deleted, revision: revisionOf(id) })),
    revision: async id => threads.has(id) ? revisionOf(id) : refuse(id, 'unknown'),
    quietState: async id => {
      const open = membersOf(id).find(({ busy, deleted }) => busy && !deleted)
      return open ? { reason: 'busy', detail: open.busy } : null
    },
    exportThread, applyPackage,
    detach: async id => { pc.calls.push(['detach', id]) },
    isViewed: async id => membersOf(id).some(thread => viewed.has(thread.id)),
    ensureProject: async ({ folder: at, title }) => {
      const known = [...projects.values()].find(project => project.folder === at)
      if (known) return { projectId: known.projectId, created: false }
      const projectId = `made-${name}-${projects.size}`
      projects.set(projectId, { projectId, title, folder: at })
      return { projectId, created: true }
    },
    listProjects: async () => [...projects.values()],
    deleteThread: async id => pc.remove(id),
    databaseSize: async () => pc.size,
    backup: async ({ file }) => {
      pc.backups++
      fs.writeFileSync(file, 'a copy')
    },
    isMuted: () => false,
  }
  return pc
}
