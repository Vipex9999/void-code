// Skills & Plugins: what is there. Reads every place the agents take their skills from and Claude's plugins, and puts
// it into the one form the settings page shows. Only reads, nothing here ever writes.
//
//   library      ~/.agents/skills             Void Code's shared library; Codex, Gemini CLI and OpenCode read it too
//   claude-own   ~/.claude/skills             what the user put there; a link into the library is no second skill
//   claude-cloud ~/.claude/skills/synced/...  copies of the claude.ai account's skills, renewed by Claude itself
//   codex        ~/.codex/skills              without Codex's own ".system"
//   antigravity  ~/.gemini/config/skills
//   gemini-cli   ~/.gemini/skills
//   opencode     ~/.config/opencode/skills
//   and what Void Code switched off: <data>/void/skills/disabled/<folder>, listed under the place it came from
//   and what was put away: <data>/void/skills/archive/<folder>, as ledger.jsonl beside it says, in a list of its own
//
// Void Code's own record (<data>/void/skills/state.json, written by state.mjs):
//   { version: 1, setup: { state, backupAt, … }, skills: { "<id>": { off, folder, link, shared, adoptedFrom, … } } }
//   off      switched off: the skill lies in disabled/<folder>, or `link` names the folder a removed link led to
//   shared   whether Claude and Antigravity get a library skill while it is off, or where there is no ~/.claude (while
//            it is on, Claude's link says so)
//   adoptedFrom  the id it had before it moved into the library; its uses from then still count
//
// The answer (GET /v1/skills; examples of every answer: void/web/.../settings/void/skills/fixtures/skills.json):
//   Skill   { id, name, description, source, on, shared, loaded, link, uses, lastUsedAt, tokens, sizeBytes, editable, duplicateOf, origin }
//     id = "<source>:<name>"; shared: Claude can load it (always so for claude-own and claude-cloud); loaded: a Claude
//     thread really loads it (on, shared and not kept out by Claude's own settings; what the window hides comes on top);
//     uses is null when Claude never could, nothing is counted yet or the name is none that is counted; tokens: what name and description cost in every new Claude thread
//     origin: where one from the net came from, { source, repo, path, date, license }, or null (install.mjs)
//   Plugin  { id, name, description, on, managed, skills, mcpServers, hooks, uses, tokens }
//     id as the Claude CLI names it ("legal@synced"); managed: Void Code's own, switched under Extensions
//   archived [{ name, source, at, changeId }]: put away and not brought back since, newest first; POST undo with that
//     changeId brings one back
//   totals  { skills, on, tokens, plugins, pluginsOn, pluginTokens }; tokens only counts what a Claude thread loads
//   problems [{ source, name, code }]: broken-link, linked-outside, unreadable, switched-off-twice, overrides-ignored,
//     plugin-missing, state-unreadable, change-unfinished; index.mjs adds usage-failed and not-connected
//   Times are epoch milliseconds.
//
// Looking at every file's size takes a moment, so the caller keeps the answer instead of asking for it at each poll.
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { MARKETPLACE, paths } from '../runtime.mjs'
import { codexHome } from '../usage/codex.mjs'
import { geminiHome } from '../usage/gemini-cli.mjs'
import { ledgerLines } from './state.mjs'

export const SOURCES = ['library', 'claude-own', 'claude-cloud', 'codex', 'antigravity', 'gemini-cli', 'opencode']
/** The name Claude puts before every skill from claude.ai. */
export const CLOUD_PREFIX = 'anthropic-skills'
/** What an entry in Claude's skillOverrides can say; one other value and Claude ignores them all. */
export const OVERRIDES = new Set(['on', 'name-only', 'user-invocable-only', 'off'])
const HEAD_BYTES = 256 * 1024
const MAX_FILES = 5000
const SYNCED = '@synced'
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function defaultPlaces(env = process.env) {
  const absolute = name => (env[name] && path.isAbsolute(env[name]) ? env[name] : null)
  return {
    library: path.join(paths.home, '.agents', 'skills'),
    claude: paths.claude,
    // Claude keeps the account beside its folder, or inside a folder CLAUDE_CONFIG_DIR names.
    claudeAccount: absolute('CLAUDE_CONFIG_DIR') ? path.join(paths.claude, '.claude.json') : path.join(paths.home, '.claude.json'),
    codex: path.join(codexHome(env), 'skills'),
    antigravity: path.join(paths.home, '.gemini', 'config', 'skills'),
    'gemini-cli': path.join(geminiHome(env), 'skills'),
    opencode: path.join(absolute('XDG_CONFIG_HOME') ?? path.join(paths.home, '.config'), 'opencode', 'skills'),
    data: path.join(paths.void, 'skills'),
  }
}

// ---- small helpers ----

const attempt = async (promise, fallback) => {
  try {
    return await promise
  } catch {
    return fallback
  }
}
const pathKey = file => (process.platform === 'win32' ? file.toLowerCase() : file)
const nameKey = name => name.normalize('NFC').toLowerCase()
const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const own = (object, name) => (isObject(object) && Object.hasOwn(object, name) ? object[name] : undefined)
const list = value => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter(item => typeof item === 'string') : [])

/** A name that is exactly one folder: nothing from a file may lead out of the folder it belongs to. */
export const safeName = name => typeof name === 'string' && name !== '' && !name.startsWith('.') && !/[\\/:*?"<>|\u0000-\u001f]/.test(name) && !/[. ]$/.test(name)

const inside = (folder, file) => {
  const relative = path.relative(folder, file)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/** JSON as Claude takes it: with comments and trailing commas. Null when it is missing or broken. */
export async function readJson(file) {
  const text = (await attempt(fs.readFile(file, 'utf8'), null))?.replace(/^\uFEFF/, '')
  if (text === undefined) return null
  try {
    return JSON.parse(text)
  } catch {}
  try {
    return JSON.parse(
      text
        .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? '')
        .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, string) => string ?? ''),
    )
  } catch {
    return null
  }
}

// ---- SKILL.md ----

/**
 * Name, description and the switches of a SKILL.md. Forgiving where a YAML parser gives up, as the agents are: a colon
 * or square brackets in an unquoted description, Windows line ends, a missing end of the block.
 */
export function parseSkill(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  let body = 0
  let fields = {}
  if (lines[0].trimEnd() === '---') {
    let end = lines.findIndex((line, at) => at > 0 && line.trimEnd() === '---')
    body = end + 1
    if (end < 0) {
      end = lines.findIndex((line, at) => at > 0 && line.trim() === '')
      if (end < 0) end = lines.length
      body = end
    }
    fields = frontmatterFields(lines.slice(1, end))
  }
  const yes = value => /^(true|yes|on|y|1)$/i.test(value ?? '')
  return {
    name: oneLine(fields.name),
    // Without a description Claude shows the first paragraph.
    description: oneLine(fields.description) || firstParagraph(lines.slice(body)),
    // Only the user can start it, so Claude never lists it.
    userOnly: yes(fields['disable-model-invocation']),
  }
}

const oneLine = value => (value ?? '').replace(/\s+/g, ' ').trim()

function firstParagraph(lines) {
  const start = lines.findIndex(line => line.trim() !== '' && !/^\s*#/.test(line))
  if (start < 0) return ''
  const end = lines.findIndex((line, at) => at > start && line.trim() === '')
  return oneLine(lines.slice(start, end < 0 ? undefined : end).join(' '))
}

/** The fields at the top of a SKILL.md, from the lines between its two marks. */
export function frontmatterFields(lines) {
  const fields = Object.create(null)
  for (let at = 0; at < lines.length; ) {
    const field = /^([\w-]+)[ \t]*:(?:[ \t]+(.*)|)$/.exec(lines[at++])
    if (!field) continue
    // What belongs to it: every line after it that does not start a field of its own.
    const rest = []
    while (at < lines.length && !/^([\w-]+)[ \t]*:([ \t]|$)/.test(lines[at])) rest.push(lines[at++])
    fields[field[1].toLowerCase()] ??= fieldValue((field[2] ?? '').trim(), rest)
  }
  return fields
}

function fieldValue(head, rest) {
  if (/^[|>][-+\d]*(\s+#.*)?$/.test(head)) return rest.map(line => line.trim()).join('\n')
  const text = [head, ...rest.map(line => line.trim())].join(' ').trim()
  if (text.startsWith('"')) {
    const quoted = /^"(?:\\.|[^"\\])*"/.exec(text)?.[0]
    try {
      return JSON.parse(quoted)
    } catch {
      return (quoted ?? text).replace(/^"|"$/g, '')
    }
  }
  if (text.startsWith("'")) return (/^'((?:''|[^'])*)'/.exec(text)?.[1] ?? text.slice(1)).replaceAll("''", "'")
  return [head, ...rest.map(line => line.trim())].map(line => line.replace(/(^|[ \t])#.*$/, '')).join(' ')
}

/** Characters divided by four: near enough for "about", and the same on every computer. */
const tokensOf = (name, skill, mode) => (skill.userOnly || mode === 'user-invocable-only' ? 0 : Math.round((name.length + (mode === 'name-only' ? 0 : skill.description.length)) / 4))

async function readHead(file, bytes) {
  const handle = await fs.open(file, 'r')
  try {
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

/**
 * One skill folder: { real, parsed }, null when it is no skill (no SKILL.md), or { problem }. The folder itself may be
 * a link. A SKILL.md that is a link out of the folder is not read: it would put any file of the user on the page.
 */
async function readSkill(folder) {
  let real
  try {
    real = await fs.realpath(folder)
  } catch {
    return { problem: 'broken-link' }
  }
  const file = path.join(real, 'SKILL.md')
  try {
    const target = await fs.realpath(file)
    if (!inside(real, target)) return { problem: 'linked-outside' }
    return { real, parsed: parseSkill(await readHead(target, HEAD_BYTES)) }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return { problem: 'unreadable' }
    // A SKILL.md that is there but leads nowhere, or no SKILL.md at all.
    return (await attempt(fs.lstat(file), null)) ? { problem: 'broken-link' } : null
  }
}

/** Every file of a skill, { path, size } with "/" in the path, without following links. */
export async function skillFiles(folder) {
  const files = []
  const walk = async (dir, before) => {
    for (const entry of await attempt(fs.readdir(dir, { withFileTypes: true }), [])) {
      if (files.length >= MAX_FILES) return
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), `${before}${entry.name}/`)
      else if (entry.isFile()) files.push({ path: before + entry.name, size: (await attempt(fs.lstat(path.join(dir, entry.name)), null))?.size ?? 0 })
    }
  }
  await walk(folder, '')
  return files.sort((a, b) => (a.path < b.path ? -1 : 1))
}

export const contentHash = content => crypto.createHash('sha256').update(content).digest('hex')

/** One skill in full, for its own window. `entry` is one of `found`, so no path ever comes from outside. */
export async function readItem(entry) {
  const [content, files] = await Promise.all([fs.readFile(path.join(entry.real, 'SKILL.md')), skillFiles(entry.real)])
  return { markdown: content.toString('utf8'), hash: contentHash(content), files }
}

/** The skill folders directly in a folder. Names with a dot in front belong to the program itself. */
async function foldersIn(folder, except = []) {
  const entries = await attempt(fs.readdir(folder, { withFileTypes: true }), [])
  return entries
    .filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && safeName(entry.name) && !except.includes(entry.name))
    .map(entry => ({ name: entry.name, folder: path.join(folder, entry.name), link: entry.isSymbolicLink() }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
}

// ---- Claude: settings, account, plugins ----

async function claudeSettings(claude, problems) {
  const settings = await readJson(path.join(claude, 'settings.json'))
  let overrides = isObject(settings?.skillOverrides) ? settings.skillOverrides : {}
  // One unknown value makes Claude ignore the whole list (T3 Code's ClaudeSkills.ts does the same).
  if (Object.values(overrides).some(value => !OVERRIDES.has(value))) {
    problems.push({ source: 'claude-own', name: 'settings.json', code: 'overrides-ignored' })
    overrides = {}
  }
  return {
    override: name => own(overrides, name),
    plugins: isObject(settings?.enabledPlugins) ? settings.enabledPlugins : {},
    cloudSkills: settings?.syncClaudeAiSkills !== false,
    cloudPlugins: settings?.syncClaudeAiPlugins !== false,
  }
}

/** "<organisation>_<account>" of the signed-in account, the folder Claude syncs claude.ai into, or null. */
async function accountFolder(file, env) {
  const account = (await readJson(file))?.oauthAccount
  const organization = env.CLAUDE_CODE_ORGANIZATION_UUID ?? account?.organizationUuid
  // A stored sign-in names its own account; a token from the environment uses the environment's.
  const user = account && !env.CLAUDE_CODE_OAUTH_TOKEN ? account.accountUuid : UUID.test(env.CLAUDE_CODE_ACCOUNT_UUID ?? '') ? env.CLAUDE_CODE_ACCOUNT_UUID : 'unbound'
  if (!UUID.test(organization ?? '') || (user !== 'unbound' && !UUID.test(user ?? ''))) return null
  return `${organization}_${user}`.toLowerCase()
}

/** That account's folder below `synced`, only with the mark Claude sets for it; older accounts' folders stay behind. */
async function syncedFolder(synced, account) {
  if (!account || !(await attempt(fs.stat(path.join(synced, `.bucket-${account}`)), null))) return null
  return path.join(synced, account)
}

/** A path a plugin names itself, only when it stays in the plugin, also through links. */
async function containedPath(plugin, relative) {
  const target = path.resolve(plugin, relative)
  if (!inside(plugin, target)) return null
  const [realPlugin, real] = await Promise.all([plugin, target].map(file => attempt(fs.realpath(file), null)))
  return realPlugin && real && inside(realPlugin, real) ? target : null
}

/** A plugin's skill folders, name -> { folder, single }. `listed`: a marketplace entry's own list. */
async function pluginSkillFolders(plugin, manifest, listed) {
  const contained = async names => (await Promise.all(names.map(name => containedPath(plugin, name)))).filter(Boolean)
  const usual = path.join(plugin, 'skills')
  const hasUsual = Boolean(await attempt(fs.stat(usual), null))
  let roots = (await contained(listed)).map(folder => (folder === plugin ? usual : folder))
  if (roots.length === 0) {
    roots = [...(hasUsual ? [usual] : manifest?.skills === undefined ? [plugin] : []), ...(await contained(list(manifest?.skills)))]
  }
  const folders = new Map()
  for (const root of roots) {
    // A folder that is one skill itself, or a folder of skills.
    const single = await attempt(fs.stat(path.join(root, 'SKILL.md')), null)
    if (!single && root === plugin) continue
    for (const { name, folder } of single ? [{ name: path.basename(root), folder: root }] : await foldersIn(root)) if (!folders.has(name)) folders.set(name, { folder, single: Boolean(single) })
  }
  return folders
}

/** What a plugin brings along: names of its skills (commands count as skills), its MCP servers and its hooks' events. */
async function pluginContent(plugin, prefix, manifest, listed = []) {
  const skills = new Map()
  for (const [folderName, { folder, single }] of await pluginSkillFolders(plugin, manifest, listed)) {
    const read = await readSkill(folder)
    if (!read?.parsed) continue
    // Only a plugin that is one skill goes by the name inside: its folder is named after a version or an identifier.
    const name = (single && read.parsed.name.replace(`${prefix}:`, '')) || folderName
    skills.set(name, tokensOf(`${prefix}:${name}`, read.parsed))
  }
  for (const entry of await attempt(fs.readdir(path.join(plugin, 'commands'), { withFileTypes: true }), [])) {
    const name = entry.isFile() ? /^(.+)\.md$/i.exec(entry.name)?.[1] : null
    if (!name || skills.has(name)) continue
    const text = await attempt(readHead(path.join(plugin, 'commands', entry.name), HEAD_BYTES), null)
    if (text !== null) skills.set(name, tokensOf(`${prefix}:${name}`, parseSkill(text)))
  }
  // Both may be a file, written out in plugin.json, or a list of either.
  const maps = async (file, declared, field) => {
    const found = [await readJson(path.join(plugin, file))]
    for (const item of Array.isArray(declared) ? declared : [declared]) {
      const place = typeof item === 'string' ? await containedPath(plugin, item) : null
      found.push(place ? await readJson(place) : item)
    }
    return [...new Set(found.filter(isObject).flatMap(map => Object.keys(isObject(map[field]) ? map[field] : map)))]
  }
  const hooks = await maps(path.join('hooks', 'hooks.json'), manifest?.hooks, 'hooks')
  return {
    skills: [...skills.keys()].sort(),
    mcpServers: (await maps('.mcp.json', manifest?.mcpServers, 'mcpServers')).sort(),
    // Beside the events a hooks file may carry a description.
    hooks: hooks.filter(name => /^[A-Z]/.test(name)).sort(),
    tokens: [...skills.values()].reduce((sum, tokens) => sum + tokens, 0),
  }
}

/** Whether Claude's settings have this plugin on: an installed one only when they say so, a synced one unless they say no. */
export function pluginIsOn(enabledPlugins, id) {
  const entries = isObject(enabledPlugins) ? enabledPlugins : {}
  if (!id.endsWith(SYNCED)) return own(entries, id) === true
  return !Object.entries(entries).some(([key, on]) => on === false && key.endsWith(SYNCED) && nameKey(key) === nameKey(id))
}

const readManifest = plugin => readJson(path.join(plugin, '.claude-plugin', 'plugin.json'))
// The id goes to the Claude CLI later, so only plain names.
const pluginName = name => (typeof name === 'string' && /^[\w-][\w.-]*$/.test(name) ? name : null)

/** Claude's folder for a synced row: reserved characters become "_", dots and spaces at the end go. */
const syncedFolderName = name => name.replace(/[<>:"|?*\\/]/g, '_').replace(/[. ]+$/, '')

async function readPlugins(places, settings, account, problems) {
  const root = path.join(places.claude, 'plugins')
  const plugins = []
  const add = async (id, prefix, folder, manifest, on, listed) => {
    plugins.push({
      id,
      name: typeof manifest?.displayName === 'string' && manifest.displayName.trim() ? oneLine(manifest.displayName) : prefix,
      description: typeof manifest?.description === 'string' ? oneLine(manifest.description) : '',
      on,
      managed: id.endsWith(`@${MARKETPLACE}`),
      prefix,
      folder,
      ...(await pluginContent(folder, prefix, manifest, listed)),
    })
  }

  // Installed from a marketplace, for every project (one installed for a single project is that project's).
  const installed = (await readJson(path.join(root, 'installed_plugins.json')))?.plugins
  const marketplaces = await readJson(path.join(root, 'known_marketplaces.json'))
  const taken = new Set()
  for (const [id, records] of Object.entries(isObject(installed) ? installed : {}).sort()) {
    const at = id.lastIndexOf('@')
    const [name, marketplace] = [pluginName(id.slice(0, at)), pluginName(id.slice(at + 1))]
    if (at < 1 || !name || !marketplace || marketplace === 'builtin') continue
    const folders = (Array.isArray(records) ? records : []).filter(r => ['user', 'managed'].includes(r?.scope) && typeof r.installPath === 'string' && path.isAbsolute(r.installPath)).map(r => r.installPath)
    if (folders.length === 0) continue
    let folder = null
    for (const candidate of folders) folder ??= (await attempt(fs.stat(candidate), null)) ? candidate : null
    if (!folder) {
      problems.push({ source: 'plugin', name: id, code: 'plugin-missing' })
      continue
    }
    const manifest = await readManifest(folder)
    const prefix = pluginName(manifest?.name) ?? name
    const on = pluginIsOn(settings.plugins, id)
    if (on) taken.add(nameKey(prefix))
    await add(id, prefix, folder, manifest, on, await listedSkills(own(marketplaces, marketplace)?.installLocation, name))
  }

  // Synced from claude.ai, as T3 Code's ClaudeSkills.ts finds them: manifest.json often only has an identifier for a
  // name, so name and id come from plugin.json; "generation" says which of several copies counts.
  const synced = settings.cloudPlugins ? await syncedFolder(path.join(root, 'synced'), account) : null
  const rows = synced ? (await readJson(path.join(synced, 'manifest.json')))?.plugins : null
  for (const row of Array.isArray(rows) ? rows : []) {
    if (typeof row?.name !== 'string' || typeof row.pluginId !== 'string') continue
    const base = syncedFolderName(row.name)
    if (!safeName(base)) continue
    const folder = path.join(synced, Number.isInteger(row.generation) && row.generation >= 2 ? `${base}~g${row.generation}` : base)
    if (!(await attempt(fs.stat(folder), null))) continue
    const manifest = await readManifest(folder)
    const prefix = pluginName(manifest?.name) ?? pluginName(base)
    // An installed plugin of the same name, then the first row, has the name.
    if (!prefix || taken.has(nameKey(prefix))) continue
    taken.add(nameKey(prefix))
    await add(prefix + SYNCED, prefix, folder, manifest, pluginIsOn(settings.plugins, prefix + SYNCED))
  }
  return plugins
}

/** The skills a marketplace lists for a plugin that is the marketplace's own folder; those replace the plugin's. */
async function listedSkills(marketplace, name) {
  if (typeof marketplace !== 'string' || !path.isAbsolute(marketplace)) return []
  const entries = (await readJson(path.join(marketplace, '.claude-plugin', 'marketplace.json')))?.plugins
  const entry = Array.isArray(entries) ? entries.find(e => e?.name === name) : null
  return typeof entry?.source === 'string' && entry.source.split(/[\\/]/).every(part => part === '' || part === '.') ? list(entry.skills) : []
}

// ---- put away ----

/** What a line of the ledger says about a skill that was put away: by itself, or for one of the same name from the net. */
export const putAwayBy = line => (line.kind === 'archived' ? line : line.kind === 'installed' && isObject(line.put) ? line.put : null)

/** Skills put away (edit.mjs) and not brought back since, newest first, as far as their files are still there. */
async function readArchive(data, pending) {
  const lines = ledgerLines(await attempt(fs.readFile(path.join(data, 'ledger.jsonl'), 'utf8'), ''), pending)
  const back = new Set(lines.filter(line => line.kind === 'restored').map(line => line.undoes))
  const seen = new Set()
  const found = []
  for (const line of lines.toReversed()) {
    // A folder's name is free again once its skill is back, so it belongs to the one that was put there last.
    const put = putAwayBy(line)
    if (!put || !safeName(put.folder) || seen.has(pathKey(put.folder))) continue
    seen.add(pathKey(put.folder))
    const id = String(put.skill)
    const [source, name] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)]
    if (back.has(line.id) || !SOURCES.includes(source) || !safeName(name)) continue
    const folder = path.join(data, 'archive', put.folder)
    const links = [put.links, put.record?.links].flatMap(some => (Array.isArray(some) ? some : []))
    if (await attempt(fs.stat(folder), null)) found.push({ name, source, at: line.at, changeId: line.id, folder, links })
  }
  return found
}

// ---- everything together ----

export function totalsOf(skills, plugins) {
  const sum = items => items.reduce((total, item) => total + item.tokens, 0)
  return {
    skills: skills.length,
    on: skills.filter(skill => skill.on).length,
    tokens: sum(skills.filter(skill => skill.loaded)),
    plugins: plugins.length,
    pluginsOn: plugins.filter(plugin => plugin.on).length,
    pluginTokens: sum(plugins.filter(plugin => plugin.on)),
  }
}

const SKILL_FIELDS = ['id', 'name', 'description', 'source', 'on', 'shared', 'loaded', 'link', 'uses', 'lastUsedAt', 'tokens', 'sizeBytes', 'editable', 'duplicateOf', 'origin']
const PLUGIN_FIELDS = ['id', 'name', 'description', 'on', 'managed', 'skills', 'mcpServers', 'hooks', 'uses', 'tokens']
const pick = (item, fields) => Object.fromEntries(fields.map(field => [field, item[field]]))

/**
 * Reads everything. `usage` counts how often Claude used something (usage.mjs, counts()), null while nothing is
 * counted. Returns { view, found, archived }: `view` for the window, without any path; `archived` maps the changeId of
 * every skill that was put away to its folder; `found` maps every id to what the other modules need on top: folder
 * (where it lies), real (where that leads), linkTarget, claudeLinks (the links in Claude's folder that lead to it),
 * isOwn (a claude.ai skill the user made), from (where a skill of the library was loaded from: repo, path, hash,
 * scripts) and, for plugins, prefix.
 */
export async function readLibrary({ places = defaultPlaces(), usage = null, operation = null, env = process.env } = {}) {
  const problems = []
  const settings = await claudeSettings(places.claude, problems)
  const account = await accountFolder(places.claudeAccount, env)
  const stateFile = path.join(places.data, 'state.json')
  const state = await readJson(stateFile)
  if (!isObject(state) && (await attempt(fs.stat(stateFile), null))) problems.push({ source: 'library', name: 'state.json', code: 'state-unreadable' })
  // Something held a file open while a change was taken back; it is tried again (state.mjs).
  if (isObject(state?.pending)) problems.push({ source: 'library', name: 'state.json', code: 'change-unfinished' })
  const record = id => (isObject(own(state?.skills, id)) ? state.skills[id] : {})

  // Switched off by Void Code.
  const disabled = path.join(places.data, 'disabled')
  const claimed = new Set()
  const off = []
  for (const id of Object.keys(isObject(state?.skills) ? state.skills : {})) {
    const { off: isOff, folder, link, shared } = record(id)
    const [source, name] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)]
    if (isOff !== true || !SOURCES.includes(source) || source === 'claude-cloud' || !safeName(name)) continue
    if (typeof link === 'string' && path.isAbsolute(link)) off.push({ source, name, folder: link, link: true, shared })
    else if (safeName(folder)) {
      claimed.add(pathKey(folder))
      off.push({ source, name, folder: path.join(disabled, folder), link: false, shared })
    }
  }
  const putAway = await readArchive(places.data, state?.pending?.change)
  // Where those and the ones put away lay, and Claude's links to them. Another program's link that leads there is not
  // broken: it works again as soon as the skill is back.
  const taken = new Set()
  const placeKey = async at => pathKey(path.join(await attempt(fs.realpath(path.dirname(at)), path.dirname(at)), path.basename(at)))
  const takenFrom = async (source, name, links) => {
    const spots = [path.join(source === 'claude-own' ? path.join(places.claude, 'skills') : places[source], name)]
    for (const link of Array.isArray(links) ? links : []) if (typeof link?.at === 'string') spots.push(link.at)
    for (const at of spots) taken.add(await placeKey(at))
  }
  for (const { source, name } of off) await takenFrom(source, name, record(`${source}:${name}`).links)
  for (const { source, name, links } of putAway) await takenFrom(source, name, links)
  /** Also over further links on the way, such as one to Claude's link to the skill. */
  async function leadsToTaken(link) {
    for (let at = link, hop = 0; hop < 8; hop++) {
      const raw = await attempt(fs.readlink(at), null)
      if (raw === null) return false
      at = path.resolve(path.dirname(at), raw)
      if (taken.has(await placeKey(at))) return true
    }
    return false
  }

  const skills = []
  const byId = new Map()
  const byReal = new Map()
  const take = (source, name, at, read, more) => {
    const skill = { id: `${source}:${name}`, name, source, on: true, shared: source === 'claude-own' || source === 'claude-cloud', link: at.link === true, folder: at.folder, claudeLinks: [], ...read, ...more }
    skill.linkTarget = skill.link ? skill.real : null
    skills.push(skill)
    byId.set(skill.id, skill)
    if (!byReal.has(pathKey(skill.real))) byReal.set(pathKey(skill.real), skill)
  }
  const readAll = entries => Promise.all(entries.map(async entry => ({ entry, read: await readSkill(entry.folder) })))
  const collect = async (source, entries, more = () => ({})) => {
    // Folders before links: a link to a skill beside it must not stand in for that skill.
    for (const { entry, read } of await readAll([...entries].sort((a, b) => a.link - b.link))) {
      if (!read) continue
      const known = read.real ? byReal.get(pathKey(read.real)) : null
      if (read.problem === 'broken-link' && entry.link && (await leadsToTaken(entry.folder))) continue
      if (read.problem) problems.push({ source, name: entry.name, code: read.problem })
      else if (!known) take(source, entry.name, entry, read, more(entry))
      else if (source === 'claude-own' && known.source === 'library') {
        // Claude's link into the library: the same skill, and Claude may use it. (The other way round, a library link
        // that leads into Claude's folder, there is no link of Claude's to name.)
        known.shared = true
        if (entry.link) known.claudeLinks.push(entry.folder)
      }
    }
  }

  // Where Claude is not there at all no link can say that a skill is shared, so the record does.
  const noClaude = !(await attempt(fs.stat(places.claude), null))
  await collect('library', await foldersIn(places.library), ({ name }) => ({ shared: noClaude && record(`library:${name}`).shared === true }))
  await collect('claude-own', await foldersIn(path.join(places.claude, 'skills'), ['synced']), ({ name }) => ({ on: settings.override(name) !== 'off' }))
  const cloud = settings.cloudSkills ? await syncedFolder(path.join(places.claude, 'skills', 'synced'), account) : null
  if (cloud) {
    const rows = (await readJson(path.join(cloud, 'manifest.json')))?.skills
    const ownNames = new Set((Array.isArray(rows) ? rows : []).filter(row => row?.isOwn === true).map(row => row.name))
    await collect('claude-cloud', await foldersIn(cloud), ({ name }) => ({ on: cloudOverride(name) !== 'off', isOwn: ownNames.has(name) }))
  }
  // The bare name means the user's own skill where there is one, and the copy from claude.ai where there is none.
  function cloudOverride(name) {
    const local = byId.has(`claude-own:${name}`) || byId.get(`library:${name}`)?.shared
    return settings.override(`${CLOUD_PREFIX}:${name}`) ?? (local ? undefined : settings.override(name))
  }
  for (const source of ['codex', 'antigravity', 'gemini-cli', 'opencode']) await collect(source, await foldersIn(places[source]))

  // Without a record (state.json is lost) a skill still shows, under the library.
  for (const entry of await foldersIn(disabled)) if (!claimed.has(pathKey(entry.name))) off.push({ ...entry, source: 'library', shared: false })
  for (const { entry, read } of await readAll(off)) {
    if (!read) continue
    if (read.problem) problems.push({ source: entry.source, name: entry.name, code: read.problem })
    else if (byId.has(`${entry.source}:${entry.name}`)) problems.push({ source: entry.source, name: entry.name, code: 'switched-off-twice' })
    else take(entry.source, entry.name, entry, read, { on: false, shared: entry.source === 'claude-own' || (entry.source === 'library' && entry.shared === true) })
  }

  // Where a skill came from: Void Code's own record, or that of the "skills" program, which keeps one beside the library.
  const lock = (await readJson(path.join(path.dirname(places.library), '.skill-lock.json')))?.skills
  for (const skill of skills) {
    const origin = record(skill.id).origin
    skill.origin = isObject(origin) && typeof origin.repo === 'string' && typeof origin.path === 'string' ? pick(origin, ['source', 'repo', 'path', 'date', 'license']) : null
    const other = skill.source === 'library' ? own(lock, skill.name) : null
    skill.from = skill.origin ? pick(origin, ['repo', 'path', 'hash', 'scripts', 'source', 'date', 'listed', 'skipped']) : typeof other?.source === 'string' ? { repo: other.source, path: String(other.skillPath ?? '').replace(/\/?SKILL\.md$/, ''), hash: null, scripts: null } : null
  }

  const plugins = await readPlugins(places, settings, account, problems)
  const first = new Map()
  skills.sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || (a.name < b.name ? -1 : 1))
  await Promise.all(
    skills.map(async skill => {
      const cloudName = `${CLOUD_PREFIX}:${skill.name}`
      const isCloud = skill.source === 'claude-cloud'
      // Claude's settings say nothing about a skill of the same name that Claude never sees.
      const mode = isCloud ? cloudOverride(skill.name) : skill.shared ? settings.override(skill.name) : undefined
      const count = usage && skill.shared ? usage.skill([isCloud ? cloudName : skill.name, ...(String(record(skill.id).adoptedFrom).startsWith('claude-cloud:') ? [cloudName] : [])]) : null
      const files = skillFiles(skill.real)
      Object.assign(skill, {
        description: skill.parsed.description,
        // A library skill can be on while Claude's own settings keep it out of Claude.
        loaded: skill.on && skill.shared && mode !== 'off',
        tokens: tokensOf(isCloud ? cloudName : skill.name, skill.parsed, mode),
        uses: count ? count.uses : null,
        lastUsedAt: count ? count.lastUsedAt : null,
        // Claude overwrites its copies, and what a link leads to belongs to another program.
        editable: !isCloud && !skill.link,
        sizeBytes: (await files).reduce((sum, file) => sum + file.size, 0),
      })
    }),
  )
  for (const skill of skills) {
    skill.duplicateOf = first.get(nameKey(skill.name)) ?? null
    if (!skill.duplicateOf) first.set(nameKey(skill.name), skill.id)
  }
  const prefixes = plugins.map(plugin => plugin.prefix)
  for (const plugin of plugins) plugin.uses = usage ? usage.plugin(plugin.prefix, prefixes) : null

  const setup = isObject(state?.setup) ? state.setup : {}
  return {
    view: {
      ok: true,
      setup: {
        state: ['open', 'later', 'running', 'done', 'declined'].includes(setup.state) ? setup.state : 'open',
        backupAt: typeof setup.backupAt === 'number' ? setup.backupAt : null,
      },
      totals: totalsOf(skills, plugins),
      skills: skills.map(skill => pick(skill, SKILL_FIELDS)),
      plugins: plugins.map(plugin => pick(plugin, PLUGIN_FIELDS)),
      archived: putAway.map(entry => pick(entry, ['name', 'source', 'at', 'changeId'])),
      scannedAt: Date.now(),
      usageAt: usage?.at ?? null,
      operation,
      problems,
    },
    found: new Map([...skills, ...plugins].map(item => [item.id, item])),
    archived: new Map(putAway.map(entry => [entry.changeId, entry.folder])),
  }
}
