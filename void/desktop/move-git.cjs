// Git worktrees know their repository by its path and the other way round: `<worktree>/.git` and
// `<repository>/.git/worktrees/<name>/gitdir`. After a move both sides are put right here, before the server starts:
// it cleans up worktrees it cannot find (`git worktree prune`), and after that nothing can repair them.
//
// The two files are written directly, not by `git worktree repair` alone: that needs a Git on the PATH, refuses folders
// of another owner and does nothing when repository and worktree moved without being told every path. Git then only
// checks the result and repairs what it does not accept.
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const read = file => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}
const kind = p => {
  try {
    const stat = fs.lstatSync(p)
    return stat.isSymbolicLink() ? 'link' : stat.isDirectory() ? 'folder' : 'file'
  } catch {
    return null
  }
}
const folders = dir => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(dir, e.name))
  } catch {
    return []
  }
}

/** Folders with a `.git` in or up to `depth` levels below `dir`; a folder that has one is not searched further. */
function gitFolders(dir, depth) {
  if (kind(dir) !== 'folder') return []
  if (kind(path.join(dir, '.git'))) return [dir]
  if (depth <= 0) return []
  return folders(dir)
    .filter(d => !['node_modules', '.git'].includes(path.basename(d)))
    .flatMap(d => gitFolders(d, depth - 1))
}

/** Submodules of a worktree keep their own repository beside it, with the way back in its `config`. */
const moduleConfigs = (dir, depth = 4) =>
  folders(dir).flatMap(d => (kind(path.join(d, 'HEAD')) === 'file' ? [path.join(d, 'config'), ...moduleConfigs(path.join(d, 'modules'), depth - 1)] : depth > 0 ? moduleConfigs(d, depth - 1) : []))

function git(cwd, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)))
  const candidates = process.platform === 'win32'
    ? ['git', ...[process.env.ProgramFiles, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean).map(d => path.join(d, 'Git', 'cmd', 'git.exe'))]
    : ['git']
  for (const command of candidates) {
    const result = spawnSync(command, args, { cwd, env, timeout: 30_000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    if (result.error?.code !== 'ENOENT') return result
  }
  return null
}

/**
 * search: [{ dir, depth }] in their new places; map/unmap: old path -> new path and back; write(file, text): keeps a
 * copy and writes. Returns { worktrees, checked, warnings }.
 */
function repairWorktrees({ search, map, unmap, write, log = () => {} }) {
  const seen = new Set()
  const pairs = new Map()
  const warnings = []
  const absolute = (value, base) => (path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) ? value : path.resolve(unmap(base), value))
  /** `value` as written in a file below `base`, for where everything is now. */
  const renew = (value, base) => (path.isAbsolute(value) ? map(value) : path.relative(base, map(absolute(value, base))).replaceAll('\\', '/'))
  const addAdmin = admin => {
    const back = read(path.join(admin, 'gitdir'))?.trim()
    if (back) pairs.set(admin, path.dirname(map(absolute(back, admin))))
  }
  const visit = dir => {
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir
    if (seen.has(key)) return
    seen.add(key)
    const dotGit = path.join(dir, '.git')
    if (kind(dotGit) === 'folder') {
      for (const admin of folders(path.join(dotGit, 'worktrees'))) addAdmin(admin)
      return
    }
    const target = /^gitdir:\s*(.+?)\s*$/m.exec(read(dotGit) ?? '')?.[1]
    if (!target) return
    const admin = path.normalize(map(absolute(target, dir)))
    if (kind(admin) !== 'folder') return
    if (path.basename(path.dirname(admin)) === 'worktrees') pairs.set(admin, dir)
    else {
      // A submodule: only its own file can name the old place.
      const next = renew(target, dir)
      if (next !== target) write(dotGit, `gitdir: ${next}\n`)
    }
  }
  for (const { dir, depth } of search) for (const found of gitFolders(dir, depth)) visit(found)

  // A file that cannot be written ends the step: with a wrong link the server would throw the worktree away.
  const changed = []
  for (const [admin, worktree] of pairs) {
    let touched = false
    const adminFile = path.join(admin, 'gitdir')
    const back = read(adminFile)
    const nextBack = back && back.replace(/[^\r\n]+/, value => renew(value, admin))
    if (nextBack && nextBack !== back) {
      write(adminFile, nextBack)
      touched = true
    }
    const dotGit = path.join(worktree, '.git')
    const forward = kind(dotGit) === 'file' ? read(dotGit) : null
    const nextForward = forward?.replace(/^(gitdir:\s*)(.+?)(\s*)$/m, (_, a, value, z) => a + renew(value, worktree) + z)
    if (nextForward && nextForward !== forward) {
      write(dotGit, nextForward)
      touched = true
    }
    for (const config of moduleConfigs(path.join(admin, 'modules'))) {
      const text = read(config)
      const next = text?.replace(/^(\s*worktree\s*=\s*)(.+?)(\s*)$/m, (_, a, value, z) => a + renew(value, path.dirname(config)) + z)
      if (next && next !== text) write(config, next)
    }
    if (touched && forward) changed.push({ admin, worktree })
  }

  let checked = 0
  for (const { admin, worktree } of changed) {
    const status = git(worktree, ['rev-parse', '--is-inside-work-tree'])
    if (!status) break
    if (status.status === 0) {
      checked++
      continue
    }
    const common = path.dirname(path.dirname(admin))
    const repository = path.basename(common) === '.git' ? path.dirname(common) : common
    git(repository, ['worktree', 'repair', worktree])
    if (git(worktree, ['rev-parse', '--is-inside-work-tree'])?.status === 0) checked++
    else warnings.push(`${worktree}: ${status.stderr?.trim() || 'git does not accept it'}`)
  }
  for (const warning of warnings) log(`git: ${warning}`)
  return { worktrees: changed.length, checked, warnings }
}

/**
 * Installed packages whose links still name the old place: pnpm links them by full path on Windows. Only the first
 * level of each node_modules of a project and of the packages inside it; that tells whether there is something to do.
 */
function brokenPackages(search, map) {
  const found = []
  const count = (dir, below = true) => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(file)
      return sum + (path.isAbsolute(target) && map(target) !== target ? 1 : 0)
    }
    return sum + (below && entry.isDirectory() && entry.name.startsWith('@') ? count(file, false) : 0)
  }, 0)
  const look = (dir, depth) => {
    const modules = path.join(dir, 'node_modules')
    if (kind(modules) === 'folder') {
      const links = count(modules)
      if (links) found.push({ dir: modules, links })
    }
    if (depth > 0) for (const next of folders(dir)) if (!['node_modules', '.git'].includes(path.basename(next))) look(next, depth - 1)
  }
  for (const { dir, depth } of search) for (const repository of gitFolders(dir, depth)) look(repository, 2)
  return found
}

module.exports = { brokenPackages, repairWorktrees, gitFolders }
