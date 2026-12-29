// Skills & Plugins: switching on and off, sharing with Claude and Antigravity, and taking skills over into the library,
// with the way back. Every change is one transaction of state.mjs: it happens as a whole or not at all, and nothing of
// the user's is ever deleted, only moved.
//
// What "off" does:
//   a folder         moves to disabled/; Claude's links to it go. On puts it back where it came from
//   a link           goes, also Claude's; what it leads to is another program's and stays untouched
//   claude.ai skill  an entry in Claude's settings (claude.mjs)
//   Claude plugin    through the Claude CLI (claude.mjs), always the plugin as a whole
//
// Taking over (POST /v1/skills/setup), for every name on its own:
//   checked copy into backup/copies -> checked copy into staging -> that one into the library -> the original into
//   backup/<time>/originals (copies from claude.ai stay where Claude renews them, but are switched off) -> Claude's link.
// The same name in several places becomes one skill: `keep` says whose version goes into the library, the others lie in
// the backup. state.json remembers every take-over (setup.runs), and undo puts the originals back, except for a skill
// that was changed since: that one stays and the answer says so.
import path from 'node:path'
import { CLOUD_PREFIX, SOURCES } from './library.mjs'
import { SkillsError, codeOf } from './state.mjs'

/** Claude's app needs these, so they are only hidden in Void Code. */
const CLAUDE_APP_NEEDS = new Set(['built-in-browser', 'chrome-browser', 'computer-use'])
/** claude.ai skills that only make sense inside the Claude app. */
const CLAUDE_APP_ONLY = new Set(['android-widget-builder', 'iphone-widget-builder', 'import-memory', 'morning', 'google-workspace', 'learn'])
/** Void Code brings its own way for what these do. */
const REPLACED = new Set(['find-skills'])
const ACTIONS = new Set(['adopt', 'keep', 'off', 'hide'])
const SETUP_ORDER = [...SOURCES.filter(source => source !== 'library'), 'library']

const nameKey = name => name.normalize('NFC').toLowerCase()
const isPlugin = entry => entry.prefix !== undefined
const isCloud = entry => entry.source === 'claude-cloud'
const samePlace = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/** `isRevoked(from)`: whether a skill that came from there is known to be harmful (revoked.mjs). */
export function createChanges({ store, places, claude, antigravity, scan, isRevoked = () => false }) {
  const { there } = store
  const disabled = path.join(store.dir, 'disabled')
  const claudeSkills = path.join(places.claude, 'skills')
  const placeOf = entry => path.join(entry.source === 'claude-own' ? claudeSkills : places[entry.source], entry.name)
  let operation = null
  /** Why Antigravity's entries could not be written, null when they are in order. */
  let connectProblem = null

  // ---- planning ----

  /** The steps of one change. Folders that are missing are made once, and links and moves know what goes before them. */
  function createPlan() {
    const steps = []
    const made = new Set()
    const gone = new Set()
    const taken = new Set()
    const pathKey = place => (process.platform === 'win32' ? place.toLowerCase() : place)
    const plan = {
      steps,
      push: (...more) => steps.push(...more),
      /** Whether something will still be there when the steps so far have run. */
      occupied: async place => taken.has(pathKey(place)) || (!gone.has(pathKey(place)) && Boolean(await there(place))),
      async folder(place) {
        const missing = []
        for (let at = place; !made.has(pathKey(at)) && !(await there(at)); at = path.dirname(at)) missing.unshift(at)
        for (const at of missing) {
          made.add(pathKey(at))
          steps.push({ do: 'mkdir', at })
        }
      },
      /** `hash`: of a copy in staging, so that taking it back can tell whether it still is one. */
      async move(from, to, hash) {
        if (await plan.occupied(to)) throw new SkillsError('name-taken', to)
        await plan.folder(path.dirname(to))
        steps.push({ do: 'move', from, to, hash })
        gone.add(pathKey(from)).delete(pathKey(to))
        taken.add(pathKey(to)).delete(pathKey(from))
      },
      async link(at, raw) {
        if (await plan.occupied(at)) throw new SkillsError('name-taken', at)
        await plan.folder(path.dirname(at))
        steps.push({ do: 'link', at, raw })
        taken.add(pathKey(at))
      },
      unlink({ at, raw }) {
        steps.push({ do: 'unlink', at, raw })
        gone.add(pathKey(at))
        taken.delete(pathKey(at))
      },
      async free(folder, name) {
        for (let n = 1; ; n++) {
          const place = path.join(folder, n === 1 ? name : `${name}-${n}`)
          if (!(await plan.occupied(place))) return place
        }
      },
    }
    return plan
  }

  const linkAt = async at => ({ at, raw: await store.fs.readlink(at) })
  const claudeLinksOf = entry => Promise.all((entry.claudeLinks ?? []).map(linkAt))

  /** Whether that very link is there already: made again by somebody while the skill was away, it leads there again. */
  async function linkIsThere({ at, raw }) {
    const old = await store.fs.readlink(at).catch(() => null)
    return old !== null && samePlace(path.resolve(path.dirname(at), old), path.resolve(path.dirname(at), raw))
  }

  /** Claude's link to a library skill, unless Claude has it already (its folder may be a link to the library). */
  async function planClaudeLink(plan, name, target, links = []) {
    if (!(await there(places.claude))) return
    const real = place => store.fs.realpath(place).catch(() => null)
    const [ofClaude, ofLibrary] = await Promise.all([real(claudeSkills), real(places.library)])
    if (ofClaude && ofLibrary && samePlace(ofClaude, ofLibrary)) return
    for (const { at, raw } of links.length > 0 ? links : [{ at: path.join(claudeSkills, name), raw: target }]) {
      if (await plan.occupied(at)) {
        if (await linkIsThere({ at, raw })) continue
        const [there1, there2] = await Promise.all([real(at), real(raw)])
        if (there1 && there2 && samePlace(there1, there2)) continue
      }
      await plan.link(at, raw)
    }
  }

  function setRecord(state, id, record) {
    const kept = Object.fromEntries(Object.entries(record ?? {}).filter(([, value]) => value !== undefined && value !== null && value !== false && !(Array.isArray(value) && value.length === 0)))
    if (Object.keys(kept).length > 0) state.skills[id] = kept
    else delete state.skills[id]
  }

  const commitFor = (entry, record) => state => {
    setRecord(state, entry.id, record)
    if (entry.source === 'library') state.syncDue = true
  }

  // ---- on and off ----

  async function switchOff(entry) {
    if (!entry.on) return null
    const plan = createPlan()
    const record = (await store.load()).skills[entry.id] ?? {}
    if (isCloud(entry)) {
      plan.push(...(await claude.cloudSteps(entry.name, false)))
      const before = plan.steps[0]?.before[`${CLOUD_PREFIX}:${entry.name}`]
      return { plan, record: { ...record, override: before ?? null } }
    }
    const links = await claudeLinksOf(entry)
    links.forEach(plan.unlink)
    const shared = entry.source === 'library' ? entry.shared : undefined
    if (entry.link) {
      const own = await linkAt(entry.folder)
      plan.unlink(own)
      return { plan, record: { ...record, off: true, link: entry.real, raw: own.raw, shared, links } }
    }
    await store.keepCopy(entry.real, entry.name)
    const to = await plan.free(disabled, entry.name)
    await plan.move(entry.folder, to)
    return { plan, record: { ...record, off: true, folder: path.basename(to), shared, links } }
  }

  async function switchOn(entry) {
    if (entry.from && isRevoked(entry.from)) throw new SkillsError('revoked')
    const plan = createPlan()
    const { off, folder, link, raw, links, override, ...record } = (await store.load()).skills[entry.id] ?? {}
    if (isCloud(entry)) {
      if (entry.on) return null
      plan.push(...(await claude.cloudSteps(entry.name, true, override)))
      return { plan, record }
    }
    if (!entry.on && (off === true || samePlace(path.dirname(entry.folder), disabled))) {
      const to = placeOf(entry)
      if (link) await plan.link(to, raw ?? entry.real)
      else await plan.move(entry.folder, to)
      if (entry.source === 'library' && entry.shared) await planClaudeLink(plan, entry.name, link ? entry.real : to, links)
      // While it is on, the link says that it is shared; without Claude only the record does.
      if (await there(places.claude)) delete record.shared
    }
    // Kept off by Claude's own settings, on top of that or only there.
    if (entry.shared) plan.push(...(await claude.ownSteps(entry.name)))
    return plan.steps.length > 0 ? { plan, record } : null
  }

  async function switchOne(entry, on) {
    if (isPlugin(entry)) {
      if (entry.managed) throw new SkillsError('managed')
      if (entry.on === on) return
      await claude.setPlugin(entry.id, on)
      await store.append({ id: `${store.now().toString(36)}-${entry.id}`, at: store.now(), kind: on ? 'switched-on' : 'switched-off', skill: entry.id })
      return
    }
    const change = await (on ? switchOn(entry) : switchOff(entry))
    if (!change) return
    await store.transaction({ steps: change.plan.steps, commit: commitFor(entry, change.record), change: { kind: on ? 'switched-on' : 'switched-off', skill: entry.id } })
  }

  /** Whether Claude and Antigravity get a skill of the library. */
  async function share(id, on) {
    const { found } = await ready()
    const entry = known(found, id)
    if (entry.source !== 'library') throw new SkillsError('not-in-library')
    const record = (await store.load()).skills[id] ?? {}
    const plan = createPlan()
    let connects = false
    if (!entry.on) {
      if (entry.shared === on) return
      record.shared = on
      if (!on) delete record.links
    } else if (on) {
      if (!entry.shared) await planClaudeLink(plan, entry.name, entry.link ? entry.real : entry.folder)
      if (!(await there(places.claude))) record.shared = true
      plan.push(...(await claude.ownSteps(entry.name)))
      if (plan.steps.length === 0 && record.shared !== true) return
      connects = true
    } else {
      if (!entry.shared) return
      const links = await claudeLinksOf(entry)
      // It lies in Claude's own folder, and the library only links to it.
      if (links.length === 0 && record.shared !== true) throw new SkillsError('lies-in-claude')
      links.forEach(plan.unlink)
      delete record.shared
    }
    const commit = commitFor(entry, record)
    await store.transaction({
      steps: plan.steps,
      commit(state) {
        commit(state)
        if (!connects) return
        state.connected = true
        // The user asked for it, so undoing a take-over does not end it.
        for (const run of state.setup.runs ?? []) run.connected = true
      },
      change: { kind: on ? 'shared' : 'unshared', skill: id },
    })
    await connect()
  }

  // ---- what every change needs ----

  function known(found, id) {
    const entry = typeof id === 'string' ? found.get(id) : undefined
    if (!entry) throw new SkillsError('unknown-id')
    return entry
  }

  /** Nothing is changed before the leftovers of an ended run are taken back. */
  async function ready() {
    if (!(await store.recover())) throw new SkillsError('unfinished')
    return scan()
  }

  /**
   * Antigravity's entries follow from what is in the library, so they come after a change and never stand in its way:
   * what could not be written is written after the next change or at the next start (state.json: syncDue). Switching
   * alone never brings the library into Antigravity: only taking over and sharing do (state.json: connected).
   */
  async function connect() {
    try {
      const { syncDue, connected } = await store.peek()
      if (syncDue !== true) return
      await antigravity.sync(connected ? [...(await scan()).found.values()].filter(entry => entry.source === 'library') : [])
      const state = await store.load()
      delete state.syncDue
      await store.save(state)
      connectProblem = null
    } catch (error) {
      connectProblem = codeOf(error)
      store.log(`Antigravity's entries: ${error.message}`)
    }
  }

  async function switchMany(ids, on) {
    const { found } = await ready()
    const entries = [...new Set(ids)].map(id => known(found, id))
    const results = []
    for (const entry of entries) results.push(await attempt(entry.id, () => switchOne(entry, on)))
    await connect()
    return results
  }

  const harmful = found => [...found.values()].filter(entry => entry.from && isRevoked(entry.from))
  /** Switches off every skill that turned out to be harmful. Its files stay, for whoever has to look into it. */
  async function revoke() {
    const { found } = await ready()
    for (const entry of harmful(found)) if (entry.on) await attempt(entry.id, () => switchOne(entry, false))
    await connect()
  }

  async function attempt(id, work) {
    try {
      await work()
      return { id, ok: true, error: null }
    } catch (error) {
      if (codeOf(error) === 'failed') store.log(`${id}: ${error.stack ?? error}`)
      return { id, ok: false, error: codeOf(error) }
    }
  }

  // ---- taking over: the proposal ----

  const adoptable = entry => !isPlugin(entry) && entry.source !== 'library' && !entry.link

  /** Every skill that is there under one name, except claude.ai's standard ones, which stay on their own. */
  function sameNames(found) {
    const groups = new Map()
    for (const entry of found.values()) {
      if (isPlugin(entry) || (isCloud(entry) && !entry.isOwn)) continue
      groups.set(nameKey(entry.name), [...(groups.get(nameKey(entry.name)) ?? []), entry])
    }
    return groups
  }

  /** Whose version goes into the library when nobody chose: the newest text, with equal contents the one in the library. */
  async function newestOf(entries) {
    const known = await Promise.all(entries.map(async entry => ({ entry, hash: await store.treeHash(entry.real), at: (await store.fs.stat(path.join(entry.real, 'SKILL.md'))).mtimeMs })))
    const same = known.every(item => item.hash === known[0].hash)
    const first = same ? (known.find(item => item.entry.source === 'library') ?? known[0]) : known.reduce((best, item) => (item.at > best.at ? item : best))
    return { same, id: first.entry.id }
  }

  function suggestionFor(entry) {
    const { uses, on, source, name } = entry
    if (isPlugin(entry)) {
      if (!on) return ['keep', 'already-off']
      // Hooks work without ever being called.
      if (entry.hooks.length > 0) return ['keep', 'has-hooks']
      if (uses === null) return ['keep', 'not-counted']
      return uses <= 1 ? ['off', 'unused'] : ['keep', 'in-use']
    }
    if (source === 'library') return ['keep', 'in-library']
    if (isCloud(entry)) {
      if (CLAUDE_APP_NEEDS.has(name)) return ['hide', 'claude-app-needs-it']
      if (!on) return ['keep', 'already-off']
      if (entry.isOwn) return ['adopt', 'made-by-you']
      if (CLAUDE_APP_ONLY.has(name) && uses === 0) return ['off', 'claude-app-only']
      return ['keep', 'kept-up-to-date']
    }
    if (entry.link) return ['keep', 'linked']
    return REPLACED.has(name) ? ['keep', 'replaced'] : ['adopt', 'own']
  }

  async function setupView() {
    const { view, found } = await scan()
    const conflicts = new Map()
    for (const entries of sameNames(found).values()) {
      if (entries.length < 2 || !entries.some(adoptable)) continue
      const { same, id } = await newestOf(entries)
      for (const entry of entries) conflicts.set(entry.id, { conflict: same ? 'same' : 'different', keep: id })
    }
    const groups = new Map([...SETUP_ORDER, 'plugin'].map(source => [source, []]))
    for (const entry of found.values()) {
      if (entry.managed) continue
      const [suggestion, reason] = suggestionFor(entry)
      const source = isPlugin(entry) ? 'plugin' : entry.source
      groups.get(source).push({ id: entry.id, name: entry.name, source, on: entry.on, uses: entry.uses, suggestion, reason, ...(conflicts.get(entry.id) ?? { conflict: null, keep: null }) })
    }
    return { ok: true, state: view.setup.state, groups: [...groups].filter(([, items]) => items.length > 0).map(([source, items]) => ({ source, items })) }
  }

  // ---- taking over: doing it ----

  const lastRun = state => state.setup.runs?.at(-1)

  /** One name into the library: `items` are taken over, `library` is what the library has under that name already. */
  async function adopt(items, library, winner, backup) {
    const plan = createPlan()
    const state = await store.load()
    const originals = path.join(backup, 'originals')
    const name = winner.name
    const id = `library:${name}`
    const on = [...items, ...(library ? [library] : [])].some(entry => entry.on)
    const links = library ? await claudeLinksOf(library) : []
    // Claude's links go to the library's folder of that name; one that leads elsewhere, or another spelling, is made anew.
    const relink = Boolean(library && winner !== library && (library.link || library.name !== name))
    const group = { id, kept: winner === library, relink, items: [], links, records: {} }
    for (const known of new Set([id, ...items.map(item => item.id), ...(library ? [library.id] : [])])) group.records[known] = state.skills[known] ?? null

    for (const entry of [...items, ...(library && !library.link && winner !== library ? [library] : [])]) await store.keepCopy(entry.real, entry.name)
    // A link in the winner that only works where it lies now.
    if (winner !== library && (await store.hasLinksOut(winner.real))) throw new SkillsError('linked-parts')
    let place = library?.folder
    if (winner !== library) {
      const staged = await store.stage(winner.real)
      group.hash = staged.hash
      if (library) {
        group.library = { id: library.id, from: library.folder, on: library.on }
        if (!library.link) {
          group.library.to = await plan.free(path.join(originals, 'library'), library.name)
          await plan.move(library.folder, group.library.to)
        } else if (library.on) {
          const own = await linkAt(library.folder)
          group.library.raw = own.raw
          plan.unlink(own)
        }
        if (relink) links.forEach(plan.unlink)
      }
      place = on ? path.join(places.library, name) : await plan.free(disabled, name)
      await plan.move(staged.folder, place, staged.hash)
    } else if (on && !library.on) {
      // Off in the library but on elsewhere: it must not vanish from the program that had it.
      group.library = { from: library.folder, on: false, link: library.link }
      place = placeOf(library)
      if (library.link) await plan.link(place, state.skills[library.id]?.raw ?? library.real)
      else await plan.move(library.folder, place)
    }
    for (const item of items.filter(entry => !isCloud(entry))) {
      const to = await plan.free(path.join(originals, item.source), path.basename(item.folder))
      group.items.push({ id: item.id, from: item.folder, to })
      await plan.move(item.folder, to)
    }
    if (on) {
      if (relink || links.length === 0) await planClaudeLink(plan, name, winner === library && library.link ? library.real : place)
    }
    for (const item of items.filter(isCloud)) {
      const steps = await claude.cloudSteps(item.name, false)
      plan.push(...steps)
      group.overrides = steps[0] ?? group.overrides
    }

    group.shared = library?.shared === true
    const before = winner === library ? (state.skills[library.id] ?? {}) : {}
    const cloud = items.find(isCloud)
    const { off, folder, link, raw, links: _, ...rest } = before
    const record = {
      ...rest,
      adoptedFrom: cloud?.id ?? before.adoptedFrom ?? (winner === library ? undefined : winner.id),
      // While it is on, Claude's link says so.
      shared: !on || !(await there(places.claude)) ? true : undefined,
      ...(on ? {} : winner === library ? { off, folder, link, raw } : { off: true, folder: path.basename(place) }),
    }
    // Folders of the user's that were made for this, so that undo can take them away again.
    group.folders = plan.steps.filter(step => step.do === 'mkdir' && !samePlace(step.at, store.dir) && !step.at.startsWith(store.dir + path.sep)).map(step => step.at)
    await store.transaction({
      steps: plan.steps,
      commit(next) {
        for (const known of Object.keys(group.records)) delete next.skills[known]
        setRecord(next, id, record)
        lastRun(next).groups.push(group)
        next.connected = true
        next.syncDue = true
      },
      change: { kind: 'adopted', skill: id, from: items.map(item => item.id) },
    })
  }

  /** Puts one name back as it was before it was taken over. */
  async function giveBack(group, backup) {
    const { found } = await scan()
    const plan = createPlan()
    const current = found.get(group.id)
    // Switched off since: it stays off, and only what Claude gets of it goes back.
    const staysOff = group.kept && current && !current.on
    if (staysOff) {
      // Nothing to move.
    } else if (group.kept) {
      // The library had it already; only where it lies may have to change, and only while nobody switched it since.
      const before = group.library
      if (before && current) {
        for (const link of await claudeLinksOf(current)) plan.unlink(link)
        if (current.link) plan.unlink(await linkAt(current.folder))
        else await plan.move(current.folder, before.from)
      } else if (current) {
        for (const link of await claudeLinksOf(current)) if (!group.links.some(({ at }) => samePlace(at, link.at))) plan.unlink(link)
      }
    } else {
      if (current && (await store.treeHash(current.real)) !== group.hash) throw new SkillsError('changed')
      if (current) {
        // Links that were there before stay, they lead to the library's old version again.
        for (const link of await claudeLinksOf(current)) if (group.relink || !group.links.some(({ at }) => samePlace(at, link.at))) plan.unlink(link)
        await plan.move(current.folder, await plan.free(path.join(backup, 'returned'), current.name))
      }
      const before = group.library
      if (before?.to) await planBack(plan, before)
      else if (before?.raw) await plan.link(before.from, before.raw)
      if (before?.on) for (const { at, raw } of group.links) if (!(await plan.occupied(at))) await plan.link(at, raw)
    }
    for (const item of group.items) await planBack(plan, item)
    if (group.overrides) plan.push(...(await claude.restoreSteps(group.overrides)))
    await store.transaction({
      steps: plan.steps,
      commit(next) {
        for (const [id, record] of Object.entries(group.records)) if (id !== group.id || !staysOff) setRecord(next, id, record)
        if (staysOff && !group.shared) setRecord(next, group.id, { ...next.skills[group.id], shared: false, links: null })
        const run = lastRun(next)
        run.groups = run.groups.filter(({ id }) => id !== group.id)
        next.syncDue = true
      },
      change: { kind: 'given-back', skill: group.id, to: group.items.map(item => item.id) },
    })
    for (const folder of [...group.folders].reverse()) await store.fs.rmdir(folder).catch(() => {})
  }

  async function planBack(plan, { from, to }) {
    if (!(await there(to))) throw new SkillsError('backup-missing', to)
    await plan.move(to, from)
  }

  /** `choices`: Map id -> { action, keep }. Checked as a whole before anything starts. */
  async function checkChoices(choices) {
    const { found } = await ready()
    const chosen = new Map()
    for (const choice of choices) {
      const entry = known(found, choice?.id)
      if (!ACTIONS.has(choice.action) || (choice.keep != null && known(found, choice.keep) && nameKey(found.get(choice.keep).name) !== nameKey(entry.name))) throw new SkillsError('bad-request')
      if (choice.action === 'adopt' && !adoptable(entry)) throw new SkillsError('bad-request', `${entry.id} cannot be taken over`)
      if (choice.action === 'off' && entry.managed) throw new SkillsError('bad-request', `${entry.id} is managed`)
      if (choice.action === 'hide' && isPlugin(entry)) throw new SkillsError('bad-request')
      chosen.set(entry.id, { ...choice, entry })
    }
    const jobs = []
    const groups = Map.groupBy([...chosen.values()].filter(({ action }) => action === 'adopt'), ({ entry }) => nameKey(entry.name))
    for (const [key, group] of groups) {
      const items = group.map(({ entry }) => entry)
      const library = [...found.values()].find(entry => entry.source === 'library' && nameKey(entry.name) === key)
      const keep = group.find(choice => choice.keep != null)?.keep
      const candidates = [...items, ...(library ? [library] : [])]
      if (keep != null && !candidates.some(entry => entry.id === keep)) throw new SkillsError('bad-request', `${keep} is not among those taken over`)
      jobs.push({ ids: items.map(item => item.id), run: async backup => adopt(items, library, found.get(keep ?? (await newestOf(candidates)).id), backup) })
    }
    for (const { entry, action } of chosen.values()) {
      if (action === 'off') jobs.push({ ids: [entry.id], run: () => switchForSetup(entry) })
      // The window does that itself, in T3 Code's settings, once this is done.
      if (action === 'hide') jobs.push({ ids: [entry.id], run: async () => {} })
    }
    return jobs
  }

  async function switchForSetup(entry) {
    if (!entry.on) return
    // Remembered first: ended in between, undo finds it on and has nothing to do.
    const state = await store.load()
    lastRun(state).off.push(entry.id)
    await store.save(state)
    try {
      await switchOne(entry, false)
    } catch (error) {
      await forget(entry.id)
      throw error
    }
  }

  async function forget(id) {
    const state = await store.load()
    const run = lastRun(state)
    run.off = run.off.filter(other => other !== id)
    await store.save(state)
  }

  function startOperation(kind, total, work) {
    operation = { kind, phase: 'running', done: 0, total, current: null, results: [], startedAt: store.now(), finishedAt: null }
    const mine = operation
    const step = (ids, run) => {
      mine.current = ids[0]
      return store.queue(async () => {
        const result = await attempt(ids[0], run)
        for (const id of ids) mine.results.push({ ...result, id })
        mine.done += ids.length
        return result.ok
      })
    }
    mine.finished = (async () => {
      try {
        await work(step)
        mine.phase = 'done'
      } catch (error) {
        store.log(error.stack ?? String(error))
        mine.phase = 'failed'
      }
      mine.current = null
      mine.finishedAt = store.now()
    })()
    Object.defineProperty(mine, 'finished', { enumerable: false })
    return mine
  }

  const isEmpty = run => run.groups.length === 0 && run.off.length === 0
  /** What stands in `setup` when nothing is running: the newest take-over that can be undone. */
  function settle(state, otherwise) {
    const runs = (state.setup.runs ?? []).filter(run => !isEmpty(run))
    // All of it is undone: Antigravity has the library only if it had it before.
    const undone = (state.setup.runs ?? []).find(isEmpty)
    if (undone && !undone.connected && state.connected) {
      delete state.connected
      state.syncDue = true
    }
    state.setup = { state: runs.length > 0 ? 'done' : otherwise, backupAt: runs.at(-1)?.at ?? null, ...(runs.length > 0 ? { runs } : {}) }
  }

  async function setup(choices) {
    refuseWhileRunning()
    // Held from here on, so that a second click cannot start another one.
    const jobs = await store.queue(async () => {
      const jobs = await checkChoices(choices)
      if (jobs.length > 0) return jobs
      const state = await store.load()
      settle(state, 'declined')
      await store.save(state)
      return []
    })
    if (jobs.length === 0) return null
    refuseWhileRunning()
    return startOperation('setup', jobs.reduce((sum, job) => sum + job.ids.length, 0), async step => {
      let at
      let before
      await store.queue(async () => {
        const state = await store.load()
        at = Math.max(store.now(), (lastRun(state)?.at ?? 0) + 1)
        before = ['later', 'declined', 'done'].includes(state.setup.state) ? state.setup.state : 'open'
        state.setup = { ...state.setup, state: 'running', before, runs: [...(state.setup.runs ?? []), { at, groups: [], off: [], connected: state.connected === true }] }
        await store.save(state)
      })
      const backup = path.join(store.dir, 'backup', String(at))
      let good = 0
      for (const job of jobs) if (await step(job.ids, () => job.run(backup))) good++
      await store.queue(async () => {
        const state = await store.load()
        // Nothing worked: it is asked again. Only hidden, or everything was like that already: it is not.
        settle(state, good > 0 ? 'done' : before)
        await store.save(state)
        await connect()
      })
    })
  }

  async function undoSetup() {
    refuseWhileRunning()
    const run = await store.queue(async () => {
      await ready()
      return lastRun(await store.load()) ?? null
    })
    if (!run) throw new SkillsError('nothing-to-undo')
    refuseWhileRunning()
    const backup = path.join(store.dir, 'backup', String(run.at))
    const jobs = [
      ...[...run.off].reverse().map(id => ({ ids: [id], run: () => switchBack(id) })),
      ...[...run.groups].reverse().map(group => ({ ids: group.items.length > 0 ? group.items.map(item => item.id) : [group.id], run: () => giveBack(group, backup) })),
    ]
    return startOperation('undo', jobs.reduce((sum, job) => sum + job.ids.length, 0), async step => {
      for (const job of jobs) await step(job.ids, job.run)
      await store.queue(async () => {
        const state = await store.load()
        // Not asked again by itself; the page still offers it.
        settle(state, 'declined')
        await store.save(state)
        await connect()
      })
    })
  }

  async function switchBack(id) {
    const { found } = await scan()
    const entry = found.get(id)
    if (entry && !entry.on) await switchOne(entry, true)
    await forget(id)
  }

  async function later() {
    const state = await store.load()
    if (!['done', 'declined', 'running'].includes(state.setup.state)) {
      state.setup = { ...state.setup, state: 'later' }
      await store.save(state)
    }
  }

  async function tidy() {
    if (!(await there(store.dir)) || !(await store.recover())) return
    const state = await store.load()
    if (!running() && (state.setup.state === 'running' || state.setup.runs?.some(isEmpty))) {
      settle(state, state.setup.state === 'running' ? (state.setup.before ?? 'open') : 'declined')
      await store.save(state)
    }
    await connect()
  }

  const running = () => operation?.phase === 'running'
  function refuseWhileRunning() {
    if (running()) throw new SkillsError('busy')
  }
  /** One change after the other, and none while skills are being taken over. */
  function change(work) {
    refuseWhileRunning()
    return store.queue(() => {
      refuseWhileRunning()
      return work()
    })
  }

  return {
    get operation() {
      return operation
    },
    get connectProblem() {
      return connectProblem
    },
    running,
    change,
    ready,
    known,
    createPlan,
    claudeLinksOf,
    linkIsThere,
    planClaudeLink,
    setRecord,
    connect,
    placeOf,
    harmful,
    revoke,
    switch: (ids, on) => change(() => switchMany(ids, on)),
    share: (id, on) => change(() => share(id, on)),
    setupView: () => store.queue(setupView),
    setup,
    undoSetup,
    later: () => change(later),

    /** At the start, and when a change could not be taken back at once: what an ended run left is taken back, and a take-over that was cut off is no longer "running". */
    tidy,
    start: () => store.queue(tidy),
  }
}
