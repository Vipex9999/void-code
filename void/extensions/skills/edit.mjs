// Skills & Plugins: changing a skill's text, its history, and putting a skill away. Only what lies in the user's own
// folders: Claude renews its copies from claude.ai itself, plugins belong to their makers, and a link leads to another
// program's files. Texts before and after every change stay in blobs/, byte for byte; an archived skill is moved to
// archive/ and can come back.
import fs from 'node:fs/promises'
import path from 'node:path'
import { contentHash, putAwayBy } from './library.mjs'
import { SkillsError } from './state.mjs'

export function createEditor({ store, changes }) {
  const archive = path.join(store.dir, 'archive')
  const updated = path.join(store.dir, 'backup', 'updated')

  function editable(entry) {
    if (!entry.editable) throw new SkillsError('not-editable')
    return entry
  }

  /** The text file itself. library.mjs only lists a skill whose SKILL.md does not lead out of its folder. */
  const fileOf = entry => fs.realpath(path.join(entry.real, 'SKILL.md'))

  /** The new text in the form of the old file: a text field in a window knows neither Windows line ends nor a mark. */
  function inTheFormOf(content, markdown) {
    const old = content.toString('utf8')
    if (!Buffer.from(old, 'utf8').equals(content)) throw new SkillsError('not-text')
    let text = markdown.replace(/^\uFEFF/, '')
    const lines = old.split('\n').length - 1
    if (lines > 0 && old.split('\r\n').length - 1 === lines && !text.includes('\r')) text = text.replaceAll('\n', '\r\n')
    return Buffer.from((old.startsWith('\uFEFF') ? '\uFEFF' : '') + text, 'utf8')
  }

  async function save(id, markdown, baseHash) {
    const { found } = await changes.ready()
    const entry = editable(changes.known(found, id))
    if (markdown.trim() === '') throw new SkillsError('empty')
    const file = await fileOf(entry)
    const content = await fs.readFile(file)
    if (contentHash(content) !== baseHash) throw new SkillsError('changed')
    const next = inTheFormOf(content, markdown)
    if (next.equals(content)) return { hash: baseHash, changeId: null }
    const [before, after] = [await store.keepBlob(content), await store.keepBlob(next)]
    const changeId = await store.transaction({ steps: [{ do: 'replace', file, before, after }], change: { kind: 'edited', skill: id, before, after } })
    return { hash: after, changeId }
  }

  /**
   * Changes of one skill, newest first: { id, at, kind, canUndo }. It keeps them when it moves into the library or back.
   * `hash`: of its text as it is now; `tree`: of its whole folder, for one that came from the net.
   */
  async function history(id, hash = null, tree = null) {
    const names = new Set([id])
    const lines = []
    let undoable = hash !== null
    for (const line of (await store.ledger()).reverse()) {
      const back = line.kind === 'given-back' && Array.isArray(line.to) && line.to.some(name => names.has(name))
      if (!names.has(line.skill) && !back) continue
      names.add(line.skill)
      if (line.kind === 'adopted' && Array.isArray(line.from)) line.from.forEach(name => names.add(name))
      // Only the change that led to the text as it is now can be taken back.
      const canUndo = undoable && ((line.kind === 'edited' && line.after === hash) || (line.kind === 'updated' && line.after === tree))
      if (canUndo) undoable = false
      lines.push({ id: line.id, at: line.at, kind: line.kind, canUndo })
    }
    return lines
  }

  /** Where a skill of the ledger is now: it may have moved into the library or back since. */
  function nameNow(lines, change) {
    let id = change.skill
    for (const line of lines.slice(lines.indexOf(change) + 1)) {
      if (line.kind === 'adopted' && line.from?.includes(id)) id = line.skill
      else if (line.kind === 'given-back' && line.skill === id && line.to?.length > 0) id = line.to[0]
    }
    return id
  }

  async function undo(changeId) {
    const { found, archived } = await changes.ready()
    const lines = await store.ledger()
    const change = lines.find(line => line.id === changeId)
    if (!change) throw new SkillsError('unknown-id')
    const put = putAwayBy(change)
    if (put) return restore({ ...put, id: change.id }, lines, found, archived.get(changeId))
    if (change.kind === 'updated') return undoUpdate(change, lines, found)
    if (change.kind !== 'edited') throw new SkillsError('nothing-to-undo')
    const id = nameNow(lines, change)
    const entry = editable(changes.known(found, id))
    const file = await fileOf(entry)
    if (contentHash(await fs.readFile(file)) !== change.after) throw new SkillsError('changed')
    const undone = await store.transaction({
      steps: [{ do: 'replace', file, before: change.after, after: change.before }],
      change: { kind: 'undone', skill: id, undoes: change.id, before: change.after, after: change.before },
    })
    return { id, changeId: undone }
  }

  /** The version from before an update comes back, folder for folder; the newer one stays in the backup. */
  async function undoUpdate(change, lines, found) {
    const id = nameNow(lines, change)
    const entry = editable(changes.known(found, id))
    if ((await store.treeHash(entry.real)) !== change.after) throw new SkillsError('changed')
    const from = path.join(updated, path.basename(String(change.folder)))
    if (!(await store.there(from))?.isDirectory() || (await store.treeHash(from)) !== change.before) throw new SkillsError('backup-missing', change.folder)
    const plan = changes.createPlan()
    const kept = await plan.free(updated, `${entry.name}-${new Date(store.now()).toISOString().slice(0, 10)}`)
    await plan.move(entry.folder, kept)
    await plan.move(from, entry.folder)
    const undone = await store.transaction({
      steps: plan.steps,
      // Not offered again: the user has just gone back from it.
      commit: state => changes.setRecord(state, id, { ...state.skills[id], origin: { ...change.origin, skipped: change.after } }),
      change: { kind: 'undone', skill: id, undoes: change.id, before: change.after, after: change.before, folder: path.basename(kept) },
    })
    return { id, changeId: undone }
  }

  async function putAway(id) {
    const { found } = await changes.ready()
    const entry = editable(changes.known(found, id))
    const plan = changes.createPlan()
    const put = await planPutAway(plan, entry, await store.load())
    const changeId = await store.transaction({
      steps: plan.steps,
      commit: state => settle(state, entry.source, id, null),
      change: { kind: 'archived', ...put },
    })
    await changes.connect()
    return { changeId }
  }

  /** The steps that put a skill away, and what the ledger has to say so that it can come back. */
  async function planPutAway(plan, entry, state) {
    editable(entry)
    await store.keepCopy(entry.real, entry.name)
    const links = await changes.claudeLinksOf(entry)
    links.forEach(plan.unlink)
    const to = await plan.free(archive, `${entry.name}-${new Date(store.now()).toISOString().slice(0, 10)}`)
    await plan.move(entry.folder, to)
    return { skill: entry.id, folder: path.basename(to), from: entry.folder, links, record: state.skills[entry.id] ?? null }
  }

  function settle(state, source, id, record) {
    changes.setRecord(state, id, record)
    if (source === 'library') state.syncDue = true
  }

  /** `from`: its folder, as the list of archived skills has it; another one put away later may lie under that name. */
  async function restore(change, lines, found, from) {
    if (lines.some(line => line.kind === 'restored' && line.undoes === change.id)) throw new SkillsError('nothing-to-undo')
    if (!from) throw new SkillsError('gone', change.folder)
    // There is a skill of that name there again, maybe switched off: one of the two would hide the other.
    if (found.has(change.skill)) throw new SkillsError('name-taken', change.skill)
    const plan = changes.createPlan()
    let { from: to, record } = change
    // One that was switched off goes back among those, where another one of its folder name may lie by now.
    if (record?.off === true) {
      to = await plan.free(path.dirname(to), path.basename(to))
      record = { ...record, folder: path.basename(to) }
    }
    await plan.move(from, to)
    for (const link of change.links) if (!(await changes.linkIsThere(link))) await plan.link(link.at, link.raw)
    const undone = await store.transaction({
      steps: plan.steps,
      commit: state => settle(state, change.skill.split(':')[0], change.skill, record),
      change: { kind: 'restored', skill: change.skill, undoes: change.id },
    })
    await changes.connect()
    return { id: change.skill, changeId: undone }
  }

  return {
    /** Without waiting for its turn: only for a change that has it. */
    putAway,
    planPutAway,
    history,
    save: (id, markdown, baseHash) => changes.change(() => save(id, markdown, baseHash)),
    undo: changeId => changes.change(() => undo(changeId)),
    archive: id => changes.change(() => putAway(id)),
  }
}
