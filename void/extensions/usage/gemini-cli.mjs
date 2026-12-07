// Gemini CLI's own session files: ~/.gemini/tmp/<project>/chats/session-<time>-<first 8 of the session id>.json
// (older: one JSON object with messages[]) or .jsonl (newer: one record per line, later lines update earlier
// ones by id, "$set" lines update the session). Replies of type "gemini" carry tokens {input (cached included),
// output, cached, thoughts, tool, total} and the model. Only these figures are read, never the conversation.
//
// Gemini CLI's quota is not read: that needs a call to Google's Code Assist API with the CLI's own sign-in
// (~/.gemini/oauth_creds.json), and an expired token would have to be renewed by writing into that file.
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { cached, head, ms, parse, readdir } from './files.mjs'

export function geminiHome(env = process.env) {
  return env.GEMINI_CLI_HOME && path.isAbsolute(env.GEMINI_CLI_HOME) ? path.join(env.GEMINI_CLI_HOME, '.gemini') : path.join(os.homedir(), '.gemini')
}

/** Context window by model; Gemini's current Pro and Flash models read 1,048,576 tokens. */
export function geminiWindow(model) {
  return /gemini/i.test(model ?? '') ? 1_048_576 : null
}

const indexes = new Map()
/** Session files by the first 8 characters of their session id, refreshed every 30 s. */
async function sessions(home) {
  const hit = indexes.get(home)
  if (hit && Date.now() - hit.at < 30_000) return hit.map
  const map = new Map()
  const tmp = path.join(home, 'tmp')
  for (const project of await readdir(tmp)) {
    if (!project.isDirectory()) continue
    for (const f of await readdir(path.join(tmp, project.name, 'chats'))) {
      const m = /^session-.*-([0-9a-f]{8})\.jsonl?$/i.exec(f.name)
      if (!m) continue
      const key = m[1].toLowerCase()
      map.set(key, [...(map.get(key) ?? []), path.join(tmp, project.name, 'chats', f.name)])
    }
  }
  indexes.set(home, { at: Date.now(), map })
  return map
}

/** The session file of one Gemini CLI session, by any of the ids T3 Code keeps for the thread. */
export async function geminiSessionFile(home, ids) {
  const map = await sessions(home)
  for (const id of ids.map(i => String(i).toLowerCase())) {
    for (const file of map.get(id.slice(0, 8)) ?? []) {
      const m = /"sessionId"\s*:\s*"([^"]+)"/.exec(await head(file, 2048))
      if (m && m[1].toLowerCase() === id) return file
    }
  }
  return null
}

/** The replies of a session file, in order. */
function messagesOf(text, file) {
  if (file.endsWith('.jsonl')) {
    const byId = new Map()
    const order = []
    for (const line of text.split('\n')) {
      const r = line ? parse(line) : null
      if (!r || r.$set || !r.id) continue
      if (!byId.has(r.id)) order.push(r.id)
      byId.set(r.id, { ...(byId.get(r.id) ?? {}), ...r })
    }
    return order.map(id => byId.get(id))
  }
  return parse(text)?.messages ?? []
}

/** The token figures of the last reply in a session file, or null. */
export const geminiLastUsage = file =>
  cached('gemini-last', file, async f => {
    const messages = messagesOf(await fs.readFile(f, 'utf8'), f)
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      const t = m?.type === 'gemini' ? m.tokens : null
      if (!t || typeof t.input !== 'number') continue
      const output = t.output ?? 0
      return {
        model: m.model ?? null,
        usage: {
          inputTokens: t.input,
          cachedInputTokens: t.cached ?? 0,
          outputTokens: output,
          reasoningOutputTokens: t.thoughts ?? 0,
          usedTokens: t.total ?? t.input + output,
          maxTokens: geminiWindow(m.model),
          at: ms(m.timestamp),
        },
      }
    }
    return null
  })
