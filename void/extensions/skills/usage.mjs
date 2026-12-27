// How often Claude used which skill and plugin: starts the counting (usage-worker.mjs, a process of its own behind
// everything else) and answers from the numbers it left. Nothing is counted before someone asks: refresh() comes from the
// open settings page.
//
// Only Claude's own sessions are counted. A name counts for exactly one thing: "anthropic-skills:docx" for the copy from
// claude.ai, "legal:brief" for the plugin, a bare name for the user's own skill. A bare name without such a skill counts
// for nothing: /code-review, for example, is a command of Claude Code itself.
import { spawn as nodeSpawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { paths } from '../runtime.mjs'
import { NAME } from './usage-worker.mjs'

const WORKER = fileURLToPath(new URL('./usage-worker.mjs', import.meta.url))
const GAP_MS = 60_000
// Far more than years of sessions take; a run that was stopped goes on where it was.
const TIMEOUT_MS = 15 * 60_000

/** The answers from one usage.json, or null while no run has got through everything. */
function answersFrom(kept) {
  if (typeof kept?.at !== 'number') return null
  const skills = new Map(Object.entries(kept.skills ?? {}))
  const servers = Object.entries(kept.servers ?? {})
  return {
    at: kept.at,
    /** Uses under any of these names, as Claude writes them down; null when none of them is one that is counted. */
    skill(names) {
      if (!names.some(name => NAME.test(name))) return null
      const found = names.map(name => skills.get(name)).filter(Boolean)
      return { uses: found.reduce((sum, [uses]) => sum + uses, 0), lastUsedAt: Math.max(0, ...found.map(([, last]) => last ?? 0)) || null }
    },
    /**
     * Uses of a plugin's skills and MCP servers. Claude joins plugin and server with "_", so with a plugin "mail" and one
     * "mail_box" the longer name that fits has it; `all`: the names of every plugin there is.
     */
    plugin(name, all = [name]) {
      const plain = value => value.replace(/[^\w-]/g, '_')
      const owner = key => all.map(plain).filter(other => key.startsWith(`${other}_`)).sort((a, b) => b.length - a.length)[0]
      let uses = 0
      for (const [key, [count]] of skills) if (key.startsWith(`${name}:`)) uses += count
      for (const [key, [count]] of servers) if (owner(key) === plain(name)) uses += count
      return uses
    },
  }
}

export function createUsage({ projects = path.join(paths.claude, 'projects'), file = path.join(paths.void, 'skills', 'usage.json'), execPath = process.execPath, worker = WORKER, spawn = nodeSpawn, gapMs = GAP_MS, timeoutMs = TIMEOUT_MS } = {}) {
  let running = null
  let child = null
  let endedAt = -Infinity
  let failed = false
  let cached = { key: null, answers: null }

  const run = () =>
    new Promise(resolve => {
      try {
        // Inside the app this program is Electron, which runs a script like Node with this variable. Over the channel
        // the worker notices when this server ends.
        child = spawn(execPath, [worker, projects, file], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
      } catch {
        return resolve(false)
      }
      // Counting never keeps the server from ending.
      child.unref()
      child.channel?.unref()
      const own = child
      const timer = setTimeout(() => {
        own.kill()
        // Not every program can be ended at once; the page must not wait for its end.
        done(false)
      }, timeoutMs)
      timer.unref()
      const done = ok => {
        clearTimeout(timer)
        // What a stopped run was about to write.
        if (!ok && own.pid) void fs.rm(`${file}.${own.pid}.tmp`, { force: true }).catch(() => {})
        resolve(ok)
      }
      own.on('error', () => done(false))
      own.on('exit', code => done(code === 0))
    })

  return {
    /** Counts what is new, unless that happened a moment ago. Resolves when done; the numbers from before stay until then. */
    refresh() {
      if (running) return running
      if (Date.now() - endedAt < gapMs) return Promise.resolve(!failed)
      running = run().then(ok => {
        failed = !ok
        endedAt = Date.now()
        running = child = null
        return ok
      })
      return running
    },
    get counting() {
      return running !== null
    },
    /** The last run did not get through; the page says so instead of waiting for numbers for ever. */
    get failed() {
      return failed
    },
    /** What readLibrary() takes as `usage`: { at, skill(names), plugin(name, all) }, null while there are no numbers. */
    async counts() {
      try {
        const { mtimeMs, size } = await fs.stat(file)
        const key = `${mtimeMs}:${size}`
        if (cached.key !== key) cached = { key, answers: answersFrom(JSON.parse(await fs.readFile(file, 'utf8'))) }
        return cached.answers
      } catch {
        return null
      }
    },
    stop() {
      child?.kill()
    },
  }
}
