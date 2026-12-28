// Cloud Sync: which folder on this PC belongs to a project in the cloud. Nothing here decides anything: it makes the
// list the user confirms, the most likely first. What was confirmed once is stored by the caller and comes first.
//
// Git is only read, from its own files: starting it for every project would take long and can ask for a login.
import fs from 'node:fs'
import path from 'node:path'
import { isSafeName, samePath } from './paths.mjs'

// ---- git addresses ----

const SSH_USER = /^[\w][\w.-]*$/

/**
 * An address that may leave this PC, or null: without password, token, query or fragment. A folder on this PC, a helper
 * (`ext::…` runs a program) and everything else that is not plainly a server is none.
 */
export function cleanGitUrl(value) {
  // eslint-disable-next-line no-control-regex -- git takes an address with control characters apart in another way
  if (typeof value !== 'string' || /[\s\u0000-\u001f\u007f]/.test(value.trim())) return null
  const text = value.trim()
  if (/^(?:https?|ssh|git):\/\//i.test(text)) {
    let url
    try {
      url = new URL(text)
    } catch {
      return null
    }
    if (!url.hostname || url.hostname.startsWith('-') || url.pathname.replaceAll('/', '') === '') return null
    // Over SSH the name is the login every user of the server shares ("git"); over HTTPS it is often a token.
    const user = url.protocol === 'ssh:' && SSH_USER.test(url.username) ? `${url.username}@` : ''
    return `${url.protocol}//${user}${url.host}${url.pathname}`
  }
  // user@host:path. One letter before the colon is a drive.
  const scp = /^(?:([^@:/\\]+)@)?([a-z0-9][a-z0-9.-]+):(?!:|\/\/)([^\\:?#]+)$/i.exec(text)
  if (!scp || (scp[1] !== undefined && !SSH_USER.test(scp[1]))) return null
  return `${scp[1] === undefined ? '' : `${scp[1]}@`}${scp[2]}:${scp[3]}`
}

/** One spelling for all addresses of a repository: "host/owner/name". Null for what cleanGitUrl() refuses. */
export function gitKey(value) {
  const clean = cleanGitUrl(value)
  if (!clean) return null
  const [, host, rest] = /^[a-z]+:\/\//i.test(clean) ? [null, new URL(clean).hostname, new URL(clean).pathname] : /^(?:[^@]*@)?([^:]+):(.*)$/.exec(clean)
  const parts = rest.split('/').filter(Boolean).map(part => {
    try {
      return encodeURIComponent(decodeURIComponent(part).toLowerCase())
    } catch {
      return part.toLowerCase()
    }
  })
  return `${host.toLowerCase()}/${parts.join('/').replace(/\.git$/, '')}`
}

const readText = file => fs.promises.readFile(file, 'utf8').catch(() => null)
const kind = async file => {
  const stat = await fs.promises.stat(file).catch(() => null)
  return stat?.isDirectory() ? 'folder' : stat ? 'file' : null
}

/** The addresses in a git config, "origin" first. */
function remotesOf(config) {
  const found = []
  let remote = null
  for (const line of config.split(/\r?\n/)) {
    const section = /^\s*\[\s*([\w.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line)
    if (section) remote = section[1].toLowerCase() === 'remote' ? section[2] ?? null : null
    const url = remote === null ? null : /^\s*(?:\[[^\]]*\]\s*)?url\s*=\s*(.*?)\s*$/i.exec(line)?.[1]
    if (url) found.push({ remote, url: url.replace(/^"(.*)"$/, '$1').replace(/\s+[#;].*$/, '') })
  }
  return found.sort((a, b) => (b.remote === 'origin') - (a.remote === 'origin')).map(({ url }) => url)
}

/**
 * The repository a folder belongs to.
 * @returns {Promise<{ urls: string[], subfolder: string }|null>}
 *   urls: cleaned, "origin" first; subfolder: the folder below the top of the repository, with "/", "" for the top itself
 */
export async function readGit(folder) {
  for (let top = path.resolve(folder); ; top = path.dirname(top)) {
    const dotGit = path.join(top, '.git')
    const found = await kind(dotGit)
    if (found) {
      let dir = dotGit
      if (found === 'file') {
        // A worktree or a submodule: the file says where the repository is, and `commondir` where a worktree's config is.
        const target = /^gitdir:\s*(.+?)\s*$/m.exec(await readText(dotGit) ?? '')?.[1]
        if (!target) return null
        dir = path.resolve(top, target)
        const common = (await readText(path.join(dir, 'commondir')))?.trim()
        if (common) dir = path.resolve(dir, common)
      }
      const urls = remotesOf(await readText(path.join(dir, 'config')) ?? '').map(cleanGitUrl).filter(Boolean)
      return { urls: [...new Set(urls)], subfolder: path.relative(top, path.resolve(folder)).split(path.sep).join('/') }
    }
    if (path.dirname(top) === top) return null
  }
}

/** What a package says about its project, so that another PC can find it: no full path, no login. */
export async function describeProject({ id, title, root }) {
  const git = await readGit(root)
  return { id, title, folderName: path.basename(path.resolve(root)), ...(git?.urls.length ? { git: { url: git.urls[0], subfolder: git.subfolder } } : {}) }
}

// ---- suggestions ----

/**
 * Where the threads of a project from the cloud could go on here. The first entry is the one to preselect.
 * @param {object} from
 * @param {{ id: string, title: string, folderName?: string, git?: { url: string, subfolder: string } }|null} from.project
 *   from the manifest; null for threads without a project
 * @param {{ folder: string, projectId?: string|null }|null} [from.mapped]  what was confirmed for it before
 * @param {{ id: string, title: string, root: string }[]} from.projects     this PC's, without "No project"
 * @param {string} from.projectsRoot  where new projects get their folders
 * @returns {Promise<{ kind: 'mapped'|'same_id'|'same_git'|'same_name'|'clone'|'choose'|'none', folder?: string, projectId?: string|null, url?: string }[]>}
 *   projectId null: the folder is there, but no project of this PC yet; clone: `folder` is where it would go
 */
export async function suggestFolders({ project, mapped = null, projects, projectsRoot }) {
  if (!project) return [{ kind: 'none' }]
  const list = []
  const projectAt = folder => projects.find(own => samePath(own.root, folder))?.id ?? null
  // Only folders that are there: one on a drive that is not plugged in must not become a new, empty one.
  const add = async (kindOf, folder, projectId = projectAt(folder)) => {
    if (!list.some(entry => samePath(entry.folder, folder)) && await kind(folder) === 'folder') list.push({ kind: kindOf, folder, projectId })
  }

  if (mapped) await add('mapped', mapped.folder)
  for (const own of projects) if (own.id === project.id) await add('same_id', own.root, own.id)

  const key = gitKey(project.git?.url)
  const subfolder = project.git?.subfolder ?? ''
  if (key) {
    const found = await Promise.all(projects.map(async own => ({ own, git: await readGit(own.root) })))
    // Two projects can live in one repository, and a fork names its source as a second address.
    const at = ({ git }) => git && git.subfolder === subfolder ? git.urls.findIndex(url => gitKey(url) === key) : -1
    for (const { own } of found.filter(entry => at(entry) >= 0).sort((a, b) => at(a) - at(b))) await add('same_git', own.root, own.id)
  }

  const names = [...new Set([project.folderName, project.title])].filter(isSafeName)
  for (const name of names) {
    const folder = path.join(projectsRoot, name)
    if (await kind(folder) !== 'folder') continue
    // The same name with another address is another project ("website"). A repository further up says nothing about it.
    const git = await readGit(folder)
    if (key && git?.subfolder === '' && git.urls.length && !git.urls.some(url => gitKey(url) === key)) continue
    await add('same_name', folder)
  }

  if (key) {
    const base = names[0] ?? 'project'
    let folder = path.join(projectsRoot, base)
    for (let i = 2; await kind(folder); i++) folder = path.join(projectsRoot, `${base}-${i}`)
    list.push({ kind: 'clone', url: cleanGitUrl(project.git.url), folder })
  }
  return [...list, { kind: 'choose' }, { kind: 'none' }]
}
