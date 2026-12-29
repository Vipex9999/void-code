// Skills & Plugins, as the settings page talks to it. Runs inside the extension host (host.mjs), always, without a
// switch of its own: it only manages what is there. Examples of every answer:
// void/web/apps/web/src/components/settings/void/skills/fixtures/skills.json
//
// GET  /v1/skills               everything (library.mjs); asked for the first time, the counting of uses starts
// GET  /v1/skills/item?id=…     one skill with its text, files and history
// POST /v1/skills/switch        { ids, on }: skills and plugins; one result each
// POST /v1/skills/share         { id, on }: whether Claude and Antigravity get a skill of the library
// POST /v1/skills/save          { id, markdown, baseHash }; 409 "changed" when the file is no longer the one that was read,
//                               413 "too-long" for a request over 1 MB (host.mjs)
// POST /v1/skills/undo          { changeId }
// POST /v1/skills/archive       { id }
// POST /v1/skills/open-folder   { id }, or { changeId } for one that was put away
// GET  /v1/skills/setup         what could be taken over, with a suggestion for each
// POST /v1/skills/setup         { choices: [{ id, action, keep? }] }: adopt, keep, off or hide; followed through "operation"
// POST /v1/skills/setup/later | undo
//
// GET  /v1/skills/discover          ?q=…&category=…&lang=de: the skills one can install (catalog.mjs): what fits the words,
//                                   what is in a category, or a few to start with
// POST /v1/skills/discover/preview  { id }, or { link, path? }: loads and looks through a skill from the net (install.mjs);
//                                   { choices } when a link names several. { update: id }: the newer version of one that
//                                   is here, with what is different, or { upToDate }
// GET  /v1/skills/discover/file     ?token=…&path=…&old=1: the text of one of its files; `old`: as it is here now
// POST /v1/skills/discover/update   { token, mine? }: `mine`: also when the user changed the skill themselves
// POST /v1/skills/discover/skip     { token }: stays with the version that is here
// POST /v1/skills/discover/install  { token, replace? }: exactly what was looked at
// POST /v1/skills/discover/forget   { token }
//
// Ids are only looked up among what was found, so no path ever comes in. An unknown one is a 404, anything that cannot
// be done now a 409 with a code; the window has the words.
import { spawn as nodeSpawn } from 'node:child_process'
import path from 'node:path'
import { createAntigravity } from './antigravity.mjs'
import { CATEGORIES, createCatalog } from './catalog.mjs'
import { createChanges } from './change.mjs'
import { createClaude } from './claude.mjs'
import { createDaily } from './daily.mjs'
import { createEditor } from './edit.mjs'
import { createFetcher } from './fetch.mjs'
import { createInstaller } from './install.mjs'
import { defaultPlaces, readItem, readLibrary } from './library.mjs'
import { revokedBy, shippedRevoked } from './revoked.mjs'
import { SkillsError, codeOf, createStore } from './state.mjs'
import { createUsage } from './usage.mjs'

// The page asks every few seconds, and far more often while skills are being taken over.
const FRESH_MS = 10_000
/** The first look for newer lists after a start, when the app has other things to do, and how often it is thought of. */
const DAILY = { first: 2 * 60_000, again: 60 * 60_000 }
const STATUS = { 'unknown-id': 404, 'bad-request': 400, failed: 500 }

/** Opens a folder in the file manager. */
export function openFolder(folder, { platform = process.platform, spawn = nodeSpawn } = {}) {
  return new Promise((resolve, reject) => {
    // Explorer takes a comma for the next argument, so the path is quoted by hand; a path cannot hold a quote.
    const child =
      platform === 'win32'
        ? spawn('explorer.exe', [`"${folder}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
        : spawn(platform === 'darwin' ? 'open' : 'xdg-open', [folder], { detached: true, stdio: 'ignore' })
    child.once('error', () => reject(new SkillsError('no-file-manager')))
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

export function createSkills({ places = defaultPlaces(), env = process.env, usage, store, claude, antigravity, open = openFolder, freshMs = FRESH_MS, fetcher = createFetcher(), revoked = shippedRevoked(), catalog = createCatalog(), branch, daily = DAILY } = {}) {
  usage ??= createUsage({ projects: path.join(places.claude, 'projects'), file: path.join(places.data, 'usage.json') })
  store ??= createStore({ dir: places.data })
  claude ??= createClaude({ store, places })
  antigravity ??= createAntigravity({ store, places })

  const scan = async () => readLibrary({ places, env, usage: await usage.counts() })
  let onLists = revokedBy(revoked)
  const isRevoked = skill => onLists(skill)
  const lists = createDaily({
    store,
    fetcher,
    ...(branch ? { branch } : {}),
    onList: list => catalog.take(list),
    onRevoked(list) {
      onLists = revokedBy(revoked, list)
    },
  })
  /** Newer lists; what turns out to be harmful is switched off at once, whether anybody looks or not. */
  let started = false
  async function refresh() {
    if (!started || !(await lists.refresh())) return
    forget()
    await library()
  }
  const changes = createChanges({ store, places, claude, antigravity, scan, isRevoked })
  const editor = createEditor({ store, changes })
  const installer = createInstaller({ store, places, changes, editor, claude, fetcher, scan, isRevoked, find: catalog.find, listAt: () => catalog.at })

  // Looking at everything takes a moment, so the answer is kept for a few seconds: until something changes here, and
  // no longer when the uses were counted anew. Changes made elsewhere show after those seconds.
  let kept = null
  let reading = null
  let generation = 0
  const forget = () => {
    generation++
    kept = null
    reading = null
  }
  async function library() {
    // In the middle of taking over, the list from before does; what happens is in `operation`.
    if (kept && changes.running()) return kept.result
    const countedAt = (await usage.counts())?.at ?? null
    if (kept && Date.now() - kept.at < freshMs && kept.countedAt === countedAt) return kept.result
    if (!reading) {
      const mine = generation
      const run = store.queue(async () => {
        let result = await scan()
        // An ended run left something, or a file was held open when a change was taken back.
        if (!changes.running() && (result.view.setup.state === 'running' || result.view.problems.some(problem => problem.code === 'change-unfinished'))) {
          await changes.tidy()
          result = await scan()
        }
        if (!changes.running() && changes.harmful(result.found).some(entry => entry.on)) {
          await changes.revoke()
          result = await scan()
        }
        if (mine === generation) kept = { at: Date.now(), countedAt: result.view.usageAt, result }
        return result
      })
      reading = run
      const done = () => {
        if (reading === run) reading = null
      }
      run.then(done, done)
    }
    return reading
  }

  async function view() {
    // Nobody waits for the counting; the numbers come with a later answer.
    void usage.refresh()
    const { view, found } = await library()
    const problems = [...view.problems]
    for (const { source, name, on, uses, from } of changes.harmful(found)) {
      // Only what had scripts, or was read by an agent, can have done something.
      if (on) problems.push({ source, name, code: 'revoked-still-on' })
      else if (from.scripts !== false || uses > 0) problems.push({ source, name, code: 'revoked-used' })
      else problems.push({ source, name, code: 'revoked' })
    }
    // Without this the page would say "being counted" for ever.
    if (usage.failed) problems.push({ source: 'usage', name: 'usage.json', code: 'usage-failed' })
    if (changes.connectProblem) problems.push({ source: 'antigravity', name: 'skills.json', code: 'not-connected' })
    return { ...view, skills: view.skills.map(skill => withMaker(skill, found)), operation: changes.operation, problems }
  }

  /** Who made it, for one that came from the net (null for one that came by a link, whatever its address says), and whether there is a newer version. */
  const withMaker = (skill, found) => (skill.origin ? { ...skill, origin: { ...skill.origin, by: skill.origin.source === 'list' ? catalog.by(skill.origin.repo) : null, update: catalog.update(found.get(skill.id).from, isRevoked) } } : skill)

  async function item(id) {
    const { found } = await library()
    if (!found.has(id) || found.get(id).prefix !== undefined) throw new SkillsError('unknown-id')
    // Read now, also when the list is a few seconds old: the text is what is going to be edited.
    return store.queue(async () => {
      const { view, found } = await scan()
      const skill = view.skills.find(entry => entry.id === id)
      if (!skill) throw new SkillsError('unknown-id')
      const read = await readItem(found.get(id))
      const tree = skill.editable && skill.origin ? await store.treeHash(found.get(id).real) : null
      return { ok: true, skill: withMaker(skill, found), ...read, history: await editor.history(id, skill.editable ? read.hash : null, tree) }
    })
  }

  /** Runs a change; whatever came of it, the next answer is read anew. */
  async function changing(work) {
    try {
      return await work()
    } finally {
      forget()
    }
  }
  const following = operation => {
    // Once it is through, the list from before is no longer true.
    operation?.finished.then(forget)
    return { ok: true, operation }
  }

  const need = (...conditions) => {
    if (!conditions.every(Boolean)) throw new SkillsError('bad-request')
  }
  const isText = value => typeof value === 'string'

  const routes = {
    'GET ': () => view(),
    'GET item': (_, query) => item(query.get('id')),
    'GET setup': () => changes.setupView(),
    'POST switch': ({ ids, on }) => {
      need(Array.isArray(ids), ids?.length > 0, ids?.length <= 1000, ids?.every?.(isText), typeof on === 'boolean')
      return changing(async () => ({ ok: true, results: await changes.switch(ids, on) }))
    },
    'POST share': ({ id, on }) => {
      need(isText(id), typeof on === 'boolean')
      return changing(async () => (await changes.share(id, on), { ok: true }))
    },
    'POST save': ({ id, markdown, baseHash }) => {
      need(isText(id), isText(markdown), isText(baseHash))
      return changing(async () => ({ ok: true, ...(await editor.save(id, markdown, baseHash)) }))
    },
    'POST undo': ({ changeId }) => {
      need(isText(changeId))
      return changing(async () => ({ ok: true, ...(await editor.undo(changeId)) }))
    },
    'POST archive': ({ id }) => {
      need(isText(id))
      return changing(async () => ({ ok: true, ...(await editor.archive(id)) }))
    },
    'POST open-folder': async ({ id, changeId }) => {
      const { found, archived } = await library()
      const entry = isText(id) ? found.get(id) : null
      const folder = entry ? (entry.real ?? entry.folder) : archived.get(changeId)
      if (!folder) throw new SkillsError('unknown-id')
      await open(folder)
      return { ok: true }
    },
    'POST setup': ({ choices }) => {
      need(Array.isArray(choices), choices?.length <= 5000)
      return changing(async () => following(await changes.setup(choices)))
    },
    'GET discover': async (_, query) => {
      // Nobody waits for it: the list that is there does until then.
      void refresh().catch(error => store.log(`lists: ${error.message}`))
      const category = query.get('category') || null
      need(category === null || CATEGORIES.includes(category))
      return { ok: true, ...catalog.discover({ query: query.get('q') ?? '', category, language: query.get('lang') === 'de' ? 'de' : 'en', isRevoked }) }
    },
    'POST discover/preview': async ({ id, link, path: chosen, update }) => {
      need([id, link, update].filter(isText).length === 1, chosen === undefined || isText(chosen))
      return { ok: true, ...(await installer.look({ id, link, path: chosen, update })) }
    },
    'GET discover/file': async (_, query) => ({ ok: true, ...(await installer.read(query.get('token'), query.get('path'), { old: query.get('old') === '1' })) }),
    'POST discover/update': ({ token, mine = false }) => {
      need(isText(token), typeof mine === 'boolean')
      return changing(async () => ({ ok: true, ...(await installer.update(token, mine)) }))
    },
    'POST discover/skip': ({ token }) => {
      need(isText(token))
      return changing(async () => (await installer.skip(token), { ok: true }))
    },
    'POST discover/install': ({ token, replace = [] }) => {
      need(isText(token), Array.isArray(replace), replace?.every?.(isText))
      return changing(async () => ({ ok: true, ...(await installer.install(token, replace)) }))
    },
    'POST discover/forget': async ({ token }) => {
      need(isText(token))
      await installer.forget(/^[0-9a-f]{32}$/.test(token) ? token : 'none')
      return { ok: true }
    },
    'POST setup/later': () => changing(async () => (await changes.later(), { ok: true })),
    'POST setup/undo': () => changing(async () => following(await changes.undoSetup())),
  }

  /** Without a skill from the net there is nothing to be warned about, and nobody is asked. */
  async function thinkOfLists() {
    try {
      const { found } = await library()
      if ([...found.values()].some(entry => entry.from)) await refresh()
    } catch (error) {
      store.log(`lists: ${error.message}`)
    }
  }
  const timers = []

  return {
    /** [status, payload] for a request the extension host passes on, or null when it is not ours. */
    async handle(method, parts, body, query = new URLSearchParams()) {
      if (parts[0] !== 'v1' || parts[1] !== 'skills') return null
      const name = parts.slice(2).join('/')
      const route = Object.hasOwn(routes, `${method} ${name}`) ? routes[`${method} ${name}`] : null
      if (!route) return Object.keys(routes).some(key => key.slice(key.indexOf(' ') + 1) === name) ? [405, { ok: false, error: 'method' }] : [404, { ok: false, error: 'not-found' }]
      try {
        return [200, await route(typeof body === 'object' && body !== null ? body : {}, query)]
      } catch (error) {
        const code = codeOf(error)
        if (code === 'failed') console.error(`[void] skills ${method} ${name}:`, error)
        return [STATUS[code] ?? 409, { ok: false, error: code }]
      }
    },
    /** Once this server is the one that answers: takes back what an ended run left. Nothing else is touched. */
    async start() {
      try {
        await changes.start()
        await installer.start()
        await lists.start()
        started = true
        timers.push(setTimeout(thinkOfLists, daily.first).unref(), setInterval(thinkOfLists, daily.again).unref())
      } catch (error) {
        console.error('[void] skills:', error)
      }
      forget()
    },
    stop() {
      started = false
      for (const timer of timers.splice(0)) clearTimeout(timer)
      usage.stop()
    },
  }
}
