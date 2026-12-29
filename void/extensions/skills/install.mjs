// Skills & Plugins: a skill from the net on its way into the library.
//
//   look      load it with its checksums (fetch.mjs), look it through (check.mjs), put it into looked-at/<token>/ and say
//             what it is. Nothing of the user's changes, and with one stop there is no token to install it with.
//   install   the very files that were looked at, by that token: a checked copy into staging/, and from there into the
//             library in one transaction of state.mjs. Nothing is loaded a second time, and nothing in it is ever run.
//
//   update    the same for a newer version of one that is here: look({ update }) says what is different, and update() puts
//             the whole folder in the place of the old one, which goes to backup/updated/ and can come back. What the
//             user changed is never replaced without a word about it.
//
// A skill of the same name is never overwritten: without the user's word it is in the way, and with it that one goes to
// the archive in the same transaction. What lies in Claude's copies from claude.ai stays there, switched off.
//
// state.json remembers where a skill came from, beside what else it says about it:
//   origin  { source: "list" | "link", repo, path, ref, commit, date, listed?, license, hash, scripts, at, skipped? }
//     hash: the folder as it came, so that a later look can tell what the user changed; scripts: whether it had any;
//     skipped: the hash of a newer version the user doesn't want; listed: from when the list was it came from
import crypto from 'node:crypto'
import path from 'node:path'
import { isOlderList } from './catalog.mjs'
import { LIMITS, checkSkill, isPlainPath, noteOf, textOf } from './check.mjs'
import { readLink } from './fetch.mjs'
import { CLOUD_PREFIX } from './library.mjs'
import { SkillsError, hashOfFiles } from './state.mjs'

const KEPT = 6
const KEPT_MS = 60 * 60_000
/** The most of a file the window shows at once. */
const SHOWN = 400_000
const nameKey = name => name.normalize('NFC').toLowerCase()
const sha256 = content => crypto.createHash('sha256').update(content).digest('hex')

/**
 * `isRevoked({ repo, path, hash })` asks the list of harmful skills as it is right now; `find(id)` finds a skill of our
 * own list, and `listAt()` says from when that list is; `now` differs in tests.
 */
export function createInstaller({ store, places, changes, editor, claude, fetcher, scan, isRevoked, find, listAt = () => null, now = Date.now }) {
  const folder = path.join(store.dir, 'looked-at')
  const updated = path.join(store.dir, 'backup', 'updated')
  /** token -> { at, place, hash, name, origin, files, update } */
  const looked = new Map()

  async function forget(token) {
    looked.delete(token)
    await store.fs.rm(path.join(folder, token), { recursive: true, force: true }).catch(() => {})
  }

  /** Writes what was loaded into a folder of its own; every file must be new there, whatever its name is taken for. */
  async function put(name, files) {
    const token = crypto.randomBytes(16).toString('hex')
    const place = path.join(folder, token, name)
    await store.fs.mkdir(place, { recursive: true })
    const made = new Set([place])
    try {
      for (const { path: file, content } of files) {
        const target = path.join(place, ...file.split('/'))
        const inside = path.relative(place, target)
        if (!isPlainPath(file) || path.isAbsolute(inside) || inside.split(path.sep)[0] === '..') throw new SkillsError('failed', `a path that leads out: ${file}`)
        if (!made.has(path.dirname(target))) await store.fs.mkdir(path.dirname(target), { recursive: true })
        made.add(path.dirname(target))
        // "wx": never into a file that is there. Not to be started either, on systems that know the difference.
        await store.fs.writeFile(target, content, { flag: 'wx', mode: 0o644 })
      }
    } catch (error) {
      await forget(token)
      throw error
    }
    return { token, place }
  }

  /** What stands in the way of a skill of this name, and what else goes by it. */
  function neighbours(found, name) {
    const same = [...found.values()].filter(entry => entry.prefix === undefined && nameKey(entry.name) === nameKey(name))
    return {
      inTheWay: same.filter(({ source }) => source === 'library' || source === 'claude-own'),
      cloud: same.find(({ source }) => source === 'claude-cloud') ?? null,
      others: same.filter(({ source }) => !['library', 'claude-own', 'claude-cloud'].includes(source)),
    }
  }

  /** Which agents will have it, as far as they are on this computer. */
  async function agents() {
    // Antigravity lies in a folder of Gemini CLI's, so that one's folder alone says nothing.
    const gemini = path.dirname(places['gemini-cli'])
    const known = [['Claude', places.claude], ['Codex', path.dirname(places.codex)], ['Antigravity', path.dirname(places.antigravity)], ['Gemini CLI', path.join(gemini, 'settings.json')], ['OpenCode', path.dirname(places.opencode)]]
    const there = []
    for (const [name, place] of known) if (await store.there(place)) there.push(name)
    return there
  }

  /** What was loaded, with where it came from: { repo, commit, date, ref, path, folder, license, files, names }. */
  async function load({ id, link, path: chosen }) {
    if (typeof id === 'string') {
      const entry = await find(id)
      if (!entry) throw new SkillsError('not-in-list')
      if (isRevoked(entry)) throw new SkillsError('revoked')
      return { ...entry, source: 'list', listed: listAt(), ref: null, folder: entry.path.split('/').at(-1), ...(await fetcher.listed(entry)) }
    }
    const read = readLink(link)
    if (!read) throw new SkillsError('no-link')
    if (isRevoked({ repo: read.repo })) throw new SkillsError('revoked')
    const found = await fetcher.linked(read)
    if (!found.choices) return { ...found, source: 'link' }
    if (chosen === undefined) return found
    // One of those just offered, at the very same commit.
    if (!found.choices.includes(chosen)) throw new SkillsError('no-skill-there')
    return { ...(await fetcher.linked({ repo: read.repo, at: { commit: found.commit, date: found.date, ref: found.ref, path: chosen } })), source: 'link' }
  }

  /** Every file in a folder, links left out: [{ path, content }]. */
  async function filesIn(at, name = '') {
    const files = []
    for (const entry of await store.fs.readdir(at, { withFileTypes: true })) {
      const inner = name ? `${name}/${entry.name}` : entry.name
      if (entry.isDirectory()) files.push(...(await filesIn(path.join(at, entry.name), inner)))
      else if (entry.isFile()) files.push({ path: inner, content: await store.fs.readFile(path.join(at, entry.name)) })
    }
    return files
  }

  /** A skill from the net as it lies here now: { id, name, real, origin, hash, files, yours }. */
  async function installed(id) {
    const { found } = await scan()
    const entry = changes.known(found, id)
    const origin = (await store.load()).skills[id]?.origin
    if (!entry.from || !origin?.hash) throw new SkillsError('unknown-id')
    if (!entry.editable) throw new SkillsError('not-editable')
    const hash = await store.treeHash(entry.real)
    return { id, name: entry.name, real: entry.real, origin, hash, files: await filesIn(entry.real), yours: hash !== origin.hash }
  }

  /** The version that is out there now, null when it is the one that came the last time or the list is older than it. */
  async function newest({ origin }) {
    const { source, repo, path: from, ref } = origin
    if (isRevoked({ repo, path: from })) throw new SkillsError('revoked')
    if (source === 'list') {
      const entry = await find(`${repo}/${from}`)
      if (!entry) throw new SkillsError('not-in-list')
      const same = hashOfFiles(entry.files.map(([file, , sum]) => ({ path: file, sum }))) === origin.hash
      return same || isOlderList(listAt(), origin) ? null : load({ id: `${repo}/${from}` })
    }
    const found = await fetcher.linked({ repo, rest: [...(ref ?? 'HEAD').split('/'), ...from.split('/').filter(Boolean)] })
    if (found.choices || found.path !== from) throw new SkillsError('no-skill-there')
    return { ...found, source, ref }
  }

  /** What a newer version changes; scripts that are new or different, and rights, on their own: they have to be seen first. */
  async function difference(old, files, checked) {
    const sums = list => new Map(list.map(file => [file.path, sha256(file.content)]))
    const [was, is] = [sums(old.files), sums(files)]
    const gone = new Set([...was.keys()].filter(file => !is.has(file)))
    const changed = []
    for (const [file, sum] of is) {
      if (was.get(file) === sum) continue
      if (was.has(file)) changed.push({ path: file, was: file, kind: 'changed' })
      else {
        // The same under another name, or another spelling of the name, which is one and the same file on Windows.
        const before = [...gone].find(other => was.get(other) === sum) ?? [...gone].find(other => nameKey(other) === nameKey(file))
        if (before !== undefined) gone.delete(before)
        changed.push(before === undefined ? { path: file, was: null, kind: 'added' } : { path: file, was: before, kind: 'renamed' })
      }
    }
    for (const file of gone) changed.push({ path: file, was: file, kind: 'removed' })
    const small = old.files.length <= LIMITS.files && old.files.reduce((sum, file) => sum + file.content.length, 0) <= LIMITS.total
    const before = small ? await checkSkill({ files: old.files, folder: null, source: 'list' }) : { scripts: [], notes: [], skill: { tools: [] } }
    const renamed = new Set(changed.filter(({ kind }) => kind === 'renamed').map(file => file.path))
    const known = new Set(before.scripts.map(script => script.path))
    const other = new Set(changed.filter(({ path: file, was: name }) => name !== null && was.get(name) !== is.get(file)).map(file => file.path))
    return {
      id: old.id,
      date: old.origin.date,
      yours: old.yours,
      files: changed.sort((a, b) => (a.path < b.path ? -1 : 1)),
      scripts: checked.scripts.map(script => script.path).filter(file => !known.has(file) && !renamed.has(file)),
      changedScripts: checked.scripts.map(script => script.path).filter(file => other.has(file) && (known.has(file) || renamed.has(file))),
      tools: checked.skill.tools.filter(tool => !before.skill.tools.includes(tool)),
      // Also what was there before, when there is more of it.
      notes: checked.notes.filter(({ code, count }) => code !== 'scripts' && count > (before.notes.find(note => note.code === code)?.count ?? 0)).map(({ code }) => code),
    }
  }

  /**
   * Looks at a skill of the list (`id`), behind a link (`link`, and `path` where it names several), or at the newer version
   * of one that is here (`update`, its id); { upToDate: true } when there is none.
   */
  async function look(request) {
    const old = typeof request.update === 'string' ? await store.queue(() => installed(request.update)) : null
    const got = old ? await newest(old) : await load(request)
    if (got === null) return { upToDate: true }
    if (got.choices) return { choices: got.choices }
    const { repo, commit, date, ref, path: from, source, listed, files } = got
    const checked = files ? await checkSkill({ files, folder: got.folder, source }) : { ...got.names, skill: { name: got.folder ?? repo.split('/')[1], description: '', license: null, tools: [] }, scripts: [] }
    const hash = files ? hashOfFiles(files.map(file => ({ path: file.path, sum: sha256(file.content) }))) : null
    if (isRevoked({ repo, path: from, hash })) throw new SkillsError('revoked')
    if (source === 'link' && files && !got.license) checked.notes.push(noteOf('no-license'))
    const { name } = checked.skill
    if (old && hash === old.origin.hash) return { upToDate: true }
    // Another name would be another skill beside this one.
    if (old && files && name !== old.name) throw new SkillsError('renamed')
    const { inTheWay, cloud, others } = old ? { inTheWay: [], cloud: null, others: [] } : await store.queue(async () => {
      const near = neighbours((await scan()).found, name)
      return { ...near, inTheWay: await Promise.all(near.inTheWay.map(async entry => ({ id: entry.id, link: entry.link, same: hash !== null && (await store.treeHash(entry.real)) === hash }))) }
    })
    const report = {
      token: null,
      name,
      description: checked.skill.description,
      from: { source, repo, path: from, commit, date },
      license: got.license,
      files: (files ?? []).map(file => ({ path: file.path, size: file.content.length })),
      tokens: Math.round((name.length + checked.skill.description.length) / 4),
      tools: checked.skill.tools,
      scripts: checked.scripts,
      stops: checked.stops,
      notes: checked.notes,
      agents: await agents(),
      inTheWay,
      cloud: cloud ? cloud.on : null,
      others: others.map(({ id }) => id),
      update: old && (await difference(old, files ?? [], checked)),
    }
    if (report.stops.length > 0) return report
    const { token, place } = await put(name, files)
    looked.set(token, { at: now(), place, hash, name, origin: { source, repo, path: from, ref, commit, date, listed, license: got.license, hash, scripts: checked.scripts.length > 0 }, files: new Set(files.map(file => file.path)), update: old && { id: old.id, hash: old.hash, yours: old.yours, before: old.origin, real: old.real, files: new Set(old.files.map(file => file.path)) } })
    for (const [old, entry] of looked) if (looked.size > KEPT || now() - entry.at > KEPT_MS) await forget(old)
    return { ...report, token }
  }

  const known = token => {
    const entry = typeof token === 'string' ? looked.get(token) : undefined
    if (!entry) throw new SkillsError('looked-too-long')
    return entry
  }

  /** The text of one file that was looked at, as it is going to be installed; null for a picture or the like. `old`: as it is here now. */
  async function read(token, file, { old = false } = {}) {
    const entry = known(token)
    const from = old ? { files: entry.update?.files, place: entry.update?.real } : entry
    if (!from.files?.has(file)) throw new SkillsError('unknown-id')
    const content = await store.fs.readFile(path.join(from.place, ...file.split('/')))
    const text = textOf(content)
    return { text: text?.slice(0, SHOWN) ?? null, cut: (text?.length ?? 0) > SHOWN }
  }

  /** The checked copy that is going to be moved into its place: still exactly what was looked at. */
  async function staged(entry) {
    if (isRevoked(entry.origin)) throw new SkillsError('revoked')
    const copy = await store.stage(entry.place)
    if (copy.hash !== entry.hash) throw new SkillsError('changed', 'the files are not those that were looked at')
    return copy
  }

  /** `replace`: the ids of the skills of the same name the user gives up for it. */
  async function install(token, replace = []) {
    const entry = known(token)
    if (entry.update) throw new SkillsError('name-taken', entry.name)
    const { name } = entry
    let { found } = await changes.ready()
    const { inTheWay, cloud } = neighbours(found, name)
    if (inTheWay.some(({ id }) => !replace.includes(id))) throw new SkillsError('name-taken', name)
    // What a link leads to is another program's.
    if (inTheWay.some(({ editable }) => !editable)) throw new SkillsError('not-editable')
    // One in the library and another in Claude's own folder: each is put away with a line of its own, the last one below.
    for (const { id } of inTheWay.slice(1)) await editor.putAway(id)
    if (inTheWay.length > 1) ({ found } = await changes.ready())

    const plan = changes.createPlan()
    const id = `library:${name}`
    const state = await store.load()
    const old = inTheWay[0] ? changes.known(found, inTheWay[0].id) : null
    const put = old ? await editor.planPutAway(plan, old, state) : null
    const copy = await staged(entry)
    const place = path.join(places.library, name)
    await plan.move(copy.folder, place, copy.hash)
    await changes.planClaudeLink(plan, name, place)
    let override = null
    if (cloud?.on) {
      const steps = await claude.cloudSteps(cloud.name, false)
      override = steps[0]?.before[`${CLOUD_PREFIX}:${cloud.name}`] ?? null
      plan.push(...steps)
    }
    // Claude's own settings may still say "off" for a skill that once had this name.
    else plan.push(...(await claude.ownSteps(name)))
    const noClaude = !(await store.there(places.claude))
    const changeId = await store.transaction({
      steps: plan.steps,
      commit(next) {
        if (old) changes.setRecord(next, old.id, null)
        if (cloud?.on) changes.setRecord(next, cloud.id, { ...next.skills[cloud.id], override })
        changes.setRecord(next, id, { origin: { ...entry.origin, at: now() }, shared: noClaude, adoptedFrom: cloud?.id })
        next.connected = true
        for (const run of next.setup.runs ?? []) run.connected = true
        next.syncDue = true
      },
      change: { kind: 'installed', skill: id, from: `${entry.origin.repo}/${entry.origin.path}`, commit: entry.origin.commit, put },
    })
    await changes.connect()
    await forget(token)
    return { id, changeId }
  }

  /** `mine`: the user knows that what they changed themselves goes to the backup with the old version. */
  async function update(token, mine = false) {
    const entry = known(token)
    if (!entry.update) throw new SkillsError('unknown-id')
    const { id, hash, yours, before } = entry.update
    const { found } = await changes.ready()
    const there = changes.known(found, id)
    if (!there.editable) throw new SkillsError('not-editable')
    const now = await store.treeHash(there.real)
    if (now !== hash || (await store.load()).skills[id]?.origin?.hash !== before.hash) throw new SkillsError('changed', id)
    if (yours && !mine) throw new SkillsError('changed-by-you')
    await store.keepCopy(there.real, there.name)
    const plan = changes.createPlan()
    const copy = await staged(entry)
    // The folder as a whole: on Windows a file can't take the place of one that only spells its name differently.
    const kept = await plan.free(updated, `${there.name}-${new Date(store.now()).toISOString().slice(0, 10)}`)
    await plan.move(there.folder, kept)
    await plan.move(copy.folder, there.folder, copy.hash)
    const changeId = await store.transaction({
      steps: plan.steps,
      commit: next => changes.setRecord(next, id, { ...next.skills[id], origin: { ...entry.origin, at: store.now() } }),
      change: { kind: 'updated', skill: id, before: now, after: copy.hash, folder: path.basename(kept), origin: before, commit: entry.origin.commit },
    })
    await forget(token)
    return { id, changeId }
  }

  /** Stays with the version that is here; a still newer one is offered again. */
  async function skip(token) {
    const entry = known(token)
    if (!entry.update) throw new SkillsError('unknown-id')
    const { id, before } = entry.update
    await changes.ready()
    await store.transaction({
      steps: [],
      commit(next) {
        const record = next.skills[id]
        if (record?.origin?.hash !== before.hash) throw new SkillsError('changed', id)
        changes.setRecord(next, id, { ...record, origin: { ...record.origin, skipped: entry.hash } })
      },
    })
    await forget(token)
  }

  return {
    look,
    read,
    forget,
    update: (token, mine) => changes.change(() => update(token, mine)),
    skip: token => changes.change(() => skip(token)),
    install: (token, replace) => changes.change(() => install(token, replace)),
    /** At the start: nobody is looking at anything any more. */
    async start() {
      looked.clear()
      await store.fs.rm(folder, { recursive: true, force: true }).catch(() => {})
    },
  }
}
