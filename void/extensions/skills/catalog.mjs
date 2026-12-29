// Skills & Plugins: the list of skills one can install. Built by tools/skills-catalog.mjs out of the makers' own
// repositories; this holds only what they are called and what each file has to be, never the files themselves.
//
//   catalog/skills.json    { version, at, skills: [{ repo, path, commit, date, name, description, license, notes, files }] }
//                          files: [[path, size, sha256], …]; notes: the codes of check.mjs that are worth a word before
//                          anybody looks closer; comes with the app, a newer one from the net once a day (daily.mjs)
//   catalog/texts.json     { "<repo>/<path>": { c, de: [title, sentence, words], en: [title, sentence] } }, only with the app
//
// A list from the net is read as if a stranger had written it: which makers there are stands here and in no list, and an
// entry with anything odd about it is left out.
import fs from 'node:fs'
import path from 'node:path'
import { FREE, LIMITS, checkNames, isPlainPath, isSkillName, UNSEEN } from './check.mjs'
import { isCommit } from './fetch.mjs'
import { createSearch } from './search.mjs'
import { hashOfFiles } from './state.mjs'

/** Whose skills are in the list: { by, roots, category }. `roots`: where in the repository they lie. */
export const MAKERS = {
  'anthropics/skills': { by: 'Anthropic', roots: ['skills'], category: 'code' },
  'openai/skills': { by: 'OpenAI', roots: ['skills/.curated'], category: 'code' },
  'obsidianmd/obsidian-skills': { by: 'Obsidian', roots: ['plugins'], category: 'notes' },
  'makenotion/skills': { by: 'Notion', roots: ['skills'], category: 'notes' },
  'Airtable/skills': { by: 'Airtable', roots: ['plugins'], category: 'documents' },
  'google-gemini/gemini-skills': { by: 'Google Gemini', roots: ['skills'], category: 'code' },
  'huggingface/skills': { by: 'Hugging Face', roots: ['skills'], category: 'code' },
  'expo/skills': { by: 'Expo', roots: ['plugins'], category: 'code' },
  'getsentry/skills': { by: 'Sentry', roots: ['skills'], category: 'code' },
  'stripe/ai': { by: 'Stripe', roots: ['skills'], category: 'code' },
  'supabase/agent-skills': { by: 'Supabase', roots: ['skills'], category: 'code' },
  'cloudflare/skills': { by: 'Cloudflare', roots: ['skills'], category: 'cloud' },
  'google/skills': { by: 'Google', roots: ['skills'], category: 'cloud' },
  'microsoft/skills': { by: 'Microsoft', roots: ['.github/skills', '.github/plugins'], category: 'cloud' },
}
const makerOf = repo => (Object.hasOwn(MAKERS, repo) ? MAKERS[repo] : { by: repo, category: 'code' })
export const CATEGORIES = ['documents', 'design', 'notes', 'media', 'code', 'cloud']
/** "Good to start with", in this order. */
const STARTERS = ['anthropics/skills/skills/pdf', 'anthropics/skills/skills/docx', 'anthropics/skills/skills/xlsx', 'anthropics/skills/skills/pptx', 'anthropics/skills/skills/frontend-design', 'obsidianmd/obsidian-skills/plugins/obsidian/skills/obsidian-markdown', 'openai/skills/skills/.curated/transcribe']
const SHOWN = 60
const DAY = 24 * 60 * 60_000

const isText = (value, most) => typeof value === 'string' && value.length <= most
/**
 * Whether the list is one from before a skill was taken from it, for example after an older Void Code was installed
 * again. Not to be told from the skills' own dates: those are the makers' to write, and a version taken back is older.
 */
export const isOlderList = (at, origin) => Number.isSafeInteger(origin.listed) && at < origin.listed
export const idOf = ({ repo, path: folder }) => `${repo}/${folder}`

/** An entry as it may be, or null. */
function readEntry(value) {
  if (typeof value !== 'object' || value === null) return null
  const { repo, path: folder, commit, date, name, description, license, notes, files } = value
  const maker = typeof repo === 'string' && Object.hasOwn(MAKERS, repo) ? MAKERS[repo] : null
  if (!maker || !isText(folder, LIMITS.path) || !maker.roots.some(root => folder.startsWith(`${root}/`))) return null
  if (!isCommit(commit) || !Number.isSafeInteger(date) || !isSkillName(name) || folder.split('/').at(-1) !== name) return null
  if (!isText(description, 2000) || description.search(UNSEEN) >= 0 || !FREE.has(license)) return null
  if (!Array.isArray(notes) || notes.length > 30 || !notes.every(note => isText(note, 40) && /^[a-z-]+$/.test(note))) return null
  if (!Array.isArray(files) || files.length === 0 || !files.every(file => Array.isArray(file) && isText(file[0], LIMITS.path) && Number.isSafeInteger(file[1]) && file[1] >= 0 && typeof file[2] === 'string' && /^[0-9a-f]{64}$/.test(file[2]))) return null
  if (!isPlainPath(folder) || checkNames(files.map(([file, size]) => ({ path: file, size }))).stops.length > 0 || !files.some(([file]) => file === 'SKILL.md')) return null
  return { id: `${repo}/${folder}`, repo, path: folder, commit, date, name, description, license, notes, files }
}

/** A whole list, { at, skills: Map }, or null when it is none. A list from tomorrow would never be replaced again. */
export function readCatalog(value, now = Date.now()) {
  if (typeof value !== 'object' || value === null || value.version !== 1 || !Number.isSafeInteger(value.at) || value.at > now + DAY || !Array.isArray(value.skills) || value.skills.length > 5000) return null
  const skills = new Map()
  for (const entry of value.skills.map(readEntry)) if (entry) skills.set(entry.id, entry)
  return skills.size > 0 ? { at: value.at, skills } : null
}

const own = name => JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'catalog', `${name}.json`), 'utf8'))
export const shippedCatalog = () => readCatalog(own('skills'), Infinity)
export const shippedTexts = () => own('texts')

/** "app-store-review" as a title, for what nobody wrote one for. */
const SPELLED = { ai: 'AI', api: 'API', cli: 'CLI', css: 'CSS', html: 'HTML', http: 'HTTP', mcp: 'MCP', ml: 'ML', pdf: 'PDF', pr: 'PR', sdk: 'SDK', sql: 'SQL', ui: 'UI', ux: 'UX', aws: 'AWS', gcp: 'GCP', gke: 'GKE', iam: 'IAM', github: 'GitHub', ios: 'iOS', seo: 'SEO' }
const titleOf = name => name.split('-').map((word, at) => SPELLED[word] ?? (at === 0 ? word[0].toUpperCase() + word.slice(1) : word)).join(' ')

/** The list as the page asks for it. `texts` differs in tests. */
export function createCatalog({ shipped = shippedCatalog(), texts = shippedTexts() } = {}) {
  let list = shipped
  let search = null

  const textsOf = id => (Object.hasOwn(texts, id) ? texts[id] : {})
  /** What the page shows of an entry; `english`: there is no text in the wanted language. */
  function shown(entry, language) {
    const { c, de, en } = textsOf(entry.id)
    const [title, text] = (language === 'de' ? de : en) ?? [language === 'de' ? null : titleOf(entry.name), entry.description]
    return {
      id: entry.id,
      name: entry.name,
      title: title ?? titleOf(entry.name),
      text,
      by: makerOf(entry.repo).by,
      repo: entry.repo,
      path: entry.path,
      category: c ?? makerOf(entry.repo).category,
      notes: entry.notes,
      date: entry.date,
      english: language === 'de' && !de,
    }
  }

  function searching() {
    search ??= createSearch([...list.skills.values()].map(entry => {
      const { c, de, en } = textsOf(entry.id)
      return { id: entry.id, name: entry.name, titles: [de?.[0], en?.[0]], texts: [de?.[1], en?.[1]], words: de?.[2], by: makerOf(entry.repo).by, description: entry.description, category: c ?? makerOf(entry.repo).category, first: STARTERS.includes(entry.id) }
    }))
    return search
  }

  const hashes = new WeakMap()
  /** What the folder of an entry would be called by the store. */
  function hashOf(entry) {
    if (!hashes.has(entry)) hashes.set(entry, hashOfFiles(entry.files.map(([file, , sum]) => ({ path: file, sum }))))
    return hashes.get(entry)
  }

  return {
    get at() {
      return list.at
    },
    find: async id => list.skills.get(id) ?? null,
    by: repo => (Object.hasOwn(MAKERS, repo) ? MAKERS[repo].by : null),
    /** The newer version of a skill that came from the list, { date, skipped }, or null. `from`: its origin. */
    update(from, isRevoked = () => false) {
      const entry = from.source === 'list' ? list.skills.get(`${from.repo}/${from.path}`) : undefined
      if (!entry || typeof from.hash !== 'string' || hashOf(entry) === from.hash || isOlderList(list.at, from) || isRevoked(entry)) return null
      return { date: entry.date, skipped: from.skipped === hashOf(entry) }
    },
    /** Takes a newer list; whether it did. */
    take(newer) {
      if (!newer || newer.at <= list.at) return false
      list = newer
      search = null
      return true
    },
    /** `isRevoked`: what was found to be harmful is not even shown. */
    discover({ query = '', category = null, language = 'en', isRevoked = () => false }) {
      const there = [...list.skills.values()].filter(entry => !isRevoked(entry))
      const asked = query.trim() !== ''
      const entries = asked
        ? searching()(query).map(id => list.skills.get(id)).filter(entry => !isRevoked(entry))
        : category
          ? there
          : STARTERS.map(id => list.skills.get(id)).filter(entry => entry && !isRevoked(entry))
      const all = entries.map(entry => shown(entry, language)).filter(item => category === null || item.category === category)
      // Without a question there is no better or worse: what has a text of its own comes first, then by title.
      if (!asked && category) all.sort((a, b) => a.english - b.english || a.title.localeCompare(b.title, language))
      return { at: list.at, count: there.length, makers: new Set(there.map(entry => entry.repo)).size, found: all.length, skills: all.slice(0, SHOWN) }
    },
  }
}
