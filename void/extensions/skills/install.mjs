// Skills & Plugins: a skill from the net on its way into the library.
//
//   look      load it with its checksums (fetch.mjs), look it through (check.mjs), put it into looked-at/<token>/ and say
//             what it is. Nothing of the user's changes, and with one stop there is no token to install it with.
//   install   the very files that were looked at, by that token: a checked copy into staging/, and from there into the
//             library in one transaction of state.mjs. Nothing is loaded a second time, and nothing in it is ever run.
//
// A skill of the same name is never overwritten: without the user's word it is in the way, and with it that one goes to
// the archive in the same transaction. What lies in Claude's copies from claude.ai stays there, switched off.
//
// state.json remembers where a skill came from, beside what else it says about it:
//   origin  { source: "list" | "link", repo, path, ref, commit, date, license, hash, scripts, at }
//     hash: the folder as it came, so that a later look can tell what the user changed; scripts: whether it had any
import crypto from 'node:crypto'
import path from 'node:path'
import { checkSkill, isPlainPath, noteOf, textOf } from './check.mjs'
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
 * own list; `now` differs in tests.
 */
export function createInstaller({ store, places, changes, editor, claude, fetcher, scan, isRevoked, find, now = Date.now }) {
  const folder = path.join(store.dir, 'looked-at')
  /** token -> { at, place, hash, name, origin, files } */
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
    for (const { path: file, content } of files) {
      const target = path.join(place, ...file.split('/'))
      const inside = path.relative(place, target)
      if (!isPlainPath(file) || path.isAbsolute(inside) || inside.split(path.sep)[0] === '..') throw new SkillsError('failed', `a path that leads out: ${file}`)
      if (!made.has(path.dirname(target))) await store.fs.mkdir(path.dirname(target), { recursive: true })
      made.add(path.dirname(target))
      // "wx": never into a file that is there. Not to be started either, on systems that know the difference.
      await store.fs.writeFile(target, content, { flag: 'wx', mode: 0o644 })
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
      return { ...entry, source: 'list', ref: null, folder: entry.path.split('/').at(-1), ...(await fetcher.listed(entry)) }
    }
    const read = readLink(link)
    if (!read) throw new SkillsError('no-link')
    if (isRevoked({ repo: read.repo })) throw new SkillsError('revoked')
    const found = await fetcher.linked(read)
    if (!found.choices) return { ...found, source: 'link' }
    if (chosen === undefined) return found
    // One of those just offered, at the very same commit.
    if (!found.choices.includes(chosen)) throw new SkillsError('no-skill-there')
    return { ...(await fetcher.linked({ repo: read.repo, rest: [found.commit, ...chosen.split('/')] })), source: 'link', ref: found.ref }
  }

  /** Looks at a skill of the list (`id`) or behind a link (`link`, and `path` where it names several). */
  async function look(request) {
    const got = await load(request)
    if (got.choices) return { choices: got.choices }
    const { repo, commit, date, ref, path: from, source, files } = got
    const checked = files ? await checkSkill({ files, folder: got.folder, source }) : { ...got.names, skill: { name: got.folder ?? repo.split('/')[1], description: '', license: null, tools: [] }, scripts: [] }
    const hash = files ? hashOfFiles(files.map(file => ({ path: file.path, sum: sha256(file.content) }))) : null
    if (isRevoked({ repo, path: from, hash })) throw new SkillsError('revoked')
    if (source === 'link' && files && !got.license) checked.notes.push(noteOf('no-license'))
    const { name } = checked.skill
    const { inTheWay, cloud, others } = await store.queue(async () => {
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
    }
    if (report.stops.length > 0) return report
    const { token, place } = await put(name, files)
    looked.set(token, { at: now(), place, hash, name, origin: { source, repo, path: from, ref, commit, date, license: got.license, hash, scripts: checked.scripts.length > 0 }, files: new Set(files.map(file => file.path)) })
    for (const [old, entry] of looked) if (looked.size > KEPT || now() - entry.at > KEPT_MS) await forget(old)
    return { ...report, token }
  }

  const known = token => {
    const entry = typeof token === 'string' ? looked.get(token) : undefined
    if (!entry) throw new SkillsError('looked-too-long')
    return entry
  }

  /** The text of one file that was looked at, as it is going to be installed; null for a picture or the like. */
  async function read(token, file) {
    const entry = known(token)
    if (!entry.files.has(file)) throw new SkillsError('unknown-id')
    const content = await store.fs.readFile(path.join(entry.place, ...file.split('/')))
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

  return {
    look,
    read,
    forget,
    install: (token, replace) => changes.change(() => install(token, replace)),
    /** At the start: nobody is looking at anything any more. */
    async start() {
      looked.clear()
      await store.fs.rm(folder, { recursive: true, force: true }).catch(() => {})
    },
  }
}
