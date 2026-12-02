// Token Optimizer bar for T3 Code: what /status and /dashboard answer.
// Re-imported by bridge.mjs whenever this file changes.
//
// /status describes every recent T3 thread, whatever its provider, so the bar can show the
// thread open in the window:
//   - T3 Code's own state database (read-only): provider, model, token use, context window,
//     cache expiry, activity (Clawd's pose), approvals, tool calls.
//   - Claude threads additionally: their Claude Code transcript (pose, context, cache) and
//     Token Optimizer's quality score, which exists for Claude sessions only.
//   - Limits: T3 Code's own provider caches (its limit tracker): Claude 5h/week, Antigravity
//     Gemini or Claude&GPT 5h/week. OpenCode via Venice: the Venice account balance.
// It reads files and the database; it calls Venice's free balance endpoint with the key
// OpenCode stores (never returned); it runs only the dashboard command when asked.
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'

const HOME = os.homedir()
const CLAUDE = process.env.CLAUDE_CONFIG_DIR && path.isAbsolute(process.env.CLAUDE_CONFIG_DIR) ? process.env.CLAUDE_CONFIG_DIR : path.join(HOME, '.claude')
const PROJECTS = path.join(CLAUDE, 'projects')
const T3 = process.env.T3CODE_HOME && path.isAbsolute(process.env.T3CODE_HOME) ? process.env.T3CODE_HOME : path.join(HOME, '.t3')
const T3_DB = path.join(T3, 'userdata', 'statev2.sqlite')
const OPENCODE_AUTH = path.join(HOME, '.local', 'share', 'opencode', 'auth.json')
const CACHE_LIFETIME_S = 3600 // Claude plans: the prompt cache lives one hour.
const NAP_AFTER_MS = 10 * 60_000 // as Token Optimizer's desktop bar
const QUALITY_FLOOR = 70
const LIMIT_WARN = 90
const MAX_THREADS = 12
const THREAD_MAX_AGE_MS = 7 * 24 * 3600_000
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch', 'NotebookRead', 'LS', 'read', 'grep', 'glob', 'list', 'webfetch', 'websearch'])
const LIFT_TOOLS = new Set(['Task', 'Agent', 'task'])
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

const attempt = async (fn, fallback) => {
  try {
    return await fn()
  } catch {
    return fallback
  }
}
const parse = text => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
const ms = iso => (iso ? Date.parse(iso) || null : null)

// ---- T3 Code's state database (read-only) ----

let db = null
async function database() {
  if (db) return db
  const { DatabaseSync } = await import('node:sqlite')
  db = new DatabaseSync(T3_DB, { readOnly: true })
  return db
}
function all(sql, ...args) {
  return db.prepare(sql).all(...args)
}
function one(sql, ...args) {
  return db.prepare(sql).get(...args)
}

// ---- Claude transcripts ----

let transcriptIndex = { at: 0, map: new Map() }
/** Claude session id -> transcript file, refreshed every 15 s. */
async function transcripts() {
  if (Date.now() - transcriptIndex.at < 15_000) return transcriptIndex.map
  const map = new Map()
  for (const dir of await attempt(() => fs.readdir(PROJECTS, { withFileTypes: true }), [])) {
    if (!dir.isDirectory()) continue
    for (const name of await attempt(() => fs.readdir(path.join(PROJECTS, dir.name)), [])) {
      if (name.endsWith('.jsonl')) map.set(name.slice(0, -6), path.join(PROJECTS, dir.name, name))
    }
  }
  transcriptIndex = { at: Date.now(), map }
  return map
}

const totals = new Map()
/** Running totals over a whole transcript, read on from where the last read stopped. */
async function countsOf(file) {
  let t = totals.get(file) ?? { offset: 0, startedAt: null, toolCalls: 0, compactions: 0 }
  const fh = await attempt(() => fs.open(file, 'r'), null)
  if (!fh) return t
  try {
    const { size } = await fh.stat()
    if (size < t.offset) t = { offset: 0, startedAt: null, toolCalls: 0, compactions: 0 }
    while (t.offset < size) {
      const len = Math.min(size - t.offset, 8 * 1024 * 1024)
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, t.offset)
      const end = buf.lastIndexOf(10)
      if (end < 0) break
      for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
        if (!line) continue
        const row = parse(line)
        if (!row || row.isSidechain) continue
        if (!t.startedAt && row.timestamp) t.startedAt = ms(row.timestamp)
        if (row.type === 'system' && row.subtype === 'compact_boundary') t.compactions++
        if (row.type === 'assistant' && Array.isArray(row.message?.content)) t.toolCalls += row.message.content.filter(b => b?.type === 'tool_use').length
      }
      t.offset += end + 1
    }
  } finally {
    await fh.close()
  }
  totals.set(file, t)
  return t
}

const tails = new Map()
/** The tail's rows (main thread only), re-read only when the file changed. */
async function tailRows(file) {
  const st = await attempt(() => fs.stat(file), null)
  if (!st) return []
  const cached = tails.get(file)
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.rows
  const fh = await attempt(() => fs.open(file, 'r'), null)
  if (!fh) return []
  try {
    const len = Math.min(st.size, 512 * 1024)
    const buf = Buffer.alloc(len)
    await fh.read(buf, 0, len, st.size - len)
    const lines = buf.toString('utf8').split('\n')
    if (len < st.size) lines.shift()
    const rows = lines.map(parse).filter(r => r && !r.isSidechain)
    tails.set(file, { mtimeMs: st.mtimeMs, size: st.size, rows })
    return rows
  } finally {
    await fh.close()
  }
}

function lastTurn(rows) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    const usage = r.type === 'assistant' ? r.message?.usage : null
    if (!usage) continue
    const tokens = (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
    return { tokens, model: r.message.model ?? null, at: ms(r.timestamp) }
  }
  return null
}

const isPrompt = r => r.type === 'user' && !r.isMeta && (typeof r.message?.content === 'string' || (Array.isArray(r.message?.content) && r.message.content.some(b => b?.type === 'text')))
const isToolResult = r => r.type === 'user' && Array.isArray(r.message?.content) && r.message.content.some(b => b?.type === 'tool_result')
const textOf = r => (typeof r.message?.content === 'string' ? r.message.content : (r.message?.content ?? []).filter(b => b?.type === 'text').map(b => b.text).join(' '))

function quietPose(now, lastAt, cacheExpiresAt) {
  if (cacheExpiresAt && now > cacheExpiresAt) return 'cold'
  if (lastAt && now - lastAt > NAP_AFTER_MS) return 'sleep'
  return 'idle'
}
const toolPose = name => (READ_TOOLS.has(name) ? 'read' : LIFT_TOOLS.has(name) ? 'lift' : 'type')

/** Clawd's pose from a Claude transcript's last entries. */
function transcriptPose(rows, now, cacheExpiresAt) {
  let last = null
  for (let i = rows.length - 1; i >= 0 && !last; i--) {
    const r = rows[i]
    if (!r.timestamp) continue
    if (r.type === 'assistant' || r.type === 'api-request' || isToolResult(r) || isPrompt(r)) last = r
    else if (r.type === 'system' && (r.subtype === 'stop_hook_summary' || r.subtype === 'compact_boundary')) last = r
  }
  if (!last) return { pose: 'idle', working: false }
  const at = ms(last.timestamp) ?? 0
  const age = now - at
  const quiet = () => ({ pose: quietPose(now, at, cacheExpiresAt), working: false })
  const busy = pose => (age > NAP_AFTER_MS ? quiet() : { pose, working: true })
  if (last.type === 'system') {
    if (last.subtype === 'compact_boundary') return age < 20_000 ? { pose: 'compact', working: true } : quiet()
    return age < 8_000 ? { pose: 'done', working: false } : quiet()
  }
  if (last.type === 'api-request') return busy('think')
  if (last.type === 'user') {
    if (/^\[Request interrupted/.test(textOf(last).trim())) return age < 8_000 ? { pose: 'stop', working: false } : quiet()
    return busy('think')
  }
  if (last.isApiErrorMessage) return age < 20_000 ? { pose: 'error', working: false } : quiet()
  const blocks = Array.isArray(last.message?.content) ? last.message.content : []
  const tool = [...blocks].reverse().find(b => b?.type === 'tool_use')
  if (tool) return busy(toolPose(tool.name))
  if (blocks.some(b => b?.type === 'thinking')) return busy('think')
  return age < 30_000 ? { pose: 'write', working: true } : quiet()
}

// ---- Token Optimizer's quality score (Claude sessions only) ----

async function qualityOf(sid) {
  const dirs = [path.join(CLAUDE, 'token-optimizer')]
  const data = path.join(CLAUDE, 'plugins', 'data')
  for (const e of await attempt(() => fs.readdir(data, { withFileTypes: true }), [])) {
    if (!e.isDirectory() || !e.name.includes('token-optimizer')) continue
    for (const sub of ['', 'token-optimizer', 'config', 'data']) dirs.push(path.join(data, e.name, sub))
  }
  let best = null
  for (const dir of dirs) {
    const file = path.join(dir, `quality-cache-${sid}.json`)
    const st = await attempt(() => fs.stat(file), null)
    if (st && (!best || st.mtimeMs > best.mtimeMs)) best = { file, mtimeMs: st.mtimeMs }
  }
  if (!best) return null
  const q = await attempt(async () => JSON.parse(await fs.readFile(best.file, 'utf8')), null)
  const score = q?.resource_health ?? q?.score
  if (typeof score !== 'number') return null
  return {
    score: Math.round(score),
    grade: q.resource_health_grade ?? q.grade ?? null,
    window: typeof q.model_context_window === 'number' ? q.model_context_window : null,
    checkpointAt: typeof q.last_checkpoint_epoch === 'number' ? q.last_checkpoint_epoch * 1000 : null,
    ageS: Math.round((Date.now() - best.mtimeMs) / 1000),
  }
}

// ---- providers: limits, model names, Venice balance ----

async function providerCache(name) {
  return attempt(async () => JSON.parse(await fs.readFile(path.join(T3, 'caches', `${name}.json`), 'utf8')), null)
}
function window(cache, id) {
  const w = (cache?.usageLimits?.windows ?? []).find(x => x.id === id)
  return w ? { pct: Math.round(w.usedPercent ?? 0), resetsAt: ms(w.resetsAt), label: w.label ?? null } : null
}

let venice = { at: 0, value: null }
/** The Venice account balance (USD, DIEM), via the free /api_keys/rate_limits call; every 60 s. */
async function veniceBalance() {
  if (Date.now() - venice.at < 60_000) return venice.value
  venice.at = Date.now()
  const auth = await attempt(async () => JSON.parse(await fs.readFile(OPENCODE_AUTH, 'utf8')), null)
  const key = auth?.venice?.key
  if (!key) return (venice.value = null)
  const body = await attempt(async () => {
    const r = await fetch('https://api.venice.ai/api/v1/api_keys/rate_limits', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) })
    return r.ok ? r.json() : null
  }, null)
  const b = body?.data?.balances
  venice.value = b ? { usd: typeof b.USD === 'number' ? b.USD : null, diem: typeof b.DIEM === 'number' ? b.DIEM : null, at: Date.now() } : venice.value
  return venice.value
}

async function providers() {
  const [claude, antigravity, opencode] = await Promise.all([providerCache('claudeAgent'), providerCache('antigravity'), providerCache('opencode')])
  const names = cache => Object.fromEntries((cache?.models ?? []).map(m => [m.slug, m.name ?? m.slug]))
  return {
    claudeAgent: {
      label: 'Claude',
      models: names(claude),
      limits: { fiveHour: window(claude, 'five_hour'), week: window(claude, 'seven_day') },
      checkedAt: ms(claude?.usageLimits?.checkedAt),
    },
    antigravity: {
      label: 'Antigravity',
      models: names(antigravity),
      limits: {
        gemini: { fiveHour: window(antigravity, 'gemini-5h'), week: window(antigravity, 'gemini-weekly') },
        shared: { fiveHour: window(antigravity, '3p-5h'), week: window(antigravity, '3p-weekly') },
      },
      checkedAt: ms(antigravity?.usageLimits?.checkedAt),
    },
    opencode: { label: 'OpenCode', models: names(opencode), balance: await veniceBalance() },
  }
}

/** The limits that apply to one thread's model. */
function limitsFor(prov, instance, model) {
  if (instance === 'claudeAgent') return { kind: 'limits', ...prov.claudeAgent.limits, checkedAt: prov.claudeAgent.checkedAt, family: 'Claude' }
  if (instance === 'antigravity') {
    const gemini = !/^(claude|gpt)/i.test(model ?? '')
    const l = gemini ? prov.antigravity.limits.gemini : prov.antigravity.limits.shared
    return { kind: 'limits', ...l, checkedAt: prov.antigravity.checkedAt, family: gemini ? 'Gemini' : 'Claude & GPT' }
  }
  if (instance === 'opencode' && /^venice\//.test(model ?? '')) return { kind: 'balance', balance: prov.opencode.balance, family: 'Venice' }
  return { kind: 'none' }
}

// ---- threads ----

/** Clawd's pose from T3's own activity rows: works for every provider. */
function dbPose(threadId, now, cacheExpiresAt, lastAt) {
  const nodes = all(
    `select kind, status, started_at, completed_at, payload_json from orchestration_v2_projection_nodes
     where thread_id = ? order by coalesce(completed_at, started_at) desc limit 12`,
    threadId,
  )
  const running = nodes.filter(n => n.status === 'running' || n.status === 'pending' || n.status === 'waiting')
  if (running.some(n => n.kind === 'approval_request')) return { pose: 'ask', working: true }
  const leaf = running.find(n => n.kind !== 'root_turn')
  if (leaf) {
    if (leaf.kind === 'tool_call') {
      const name = /"(?:toolName|name|tool)"\s*:\s*"([A-Za-z_]+)"/.exec(leaf.payload_json ?? '')?.[1] ?? ''
      return { pose: toolPose(name), working: true }
    }
    if (leaf.kind === 'reasoning') return { pose: 'think', working: true }
    if (leaf.kind === 'assistant_message') return { pose: 'write', working: true }
    return { pose: 'think', working: true }
  }
  const root = nodes.find(n => n.kind === 'root_turn')
  if (root?.status === 'running') {
    const since = ms(root.started_at) ?? 0
    // A turn that has shown nothing for this long is waiting on a long-lived session, not working.
    return now - Math.max(since, lastAt ?? 0) < NAP_AFTER_MS ? { pose: 'think', working: true } : { pose: quietPose(now, lastAt, cacheExpiresAt), working: false }
  }
  if (root) {
    const ended = ms(root.completed_at) ?? 0
    if (/fail|error/.test(root.status) && now - ended < 20_000) return { pose: 'error', working: false }
    if (/interrupt|cancel|abort/.test(root.status) && now - ended < 8_000) return { pose: 'stop', working: false }
    if (now - ended < 8_000) return { pose: 'done', working: false }
  }
  return { pose: quietPose(now, lastAt, cacheExpiresAt), working: false }
}

function moodOf(limits, quality, working, cacheExpiresAt, now) {
  const pcts = limits.kind === 'limits' ? [limits.fiveHour, limits.week].filter(Boolean).map(l => l.pct) : []
  if (pcts.some(p => p >= LIMIT_WARN)) return 'panic'
  if (quality && quality.score < QUALITY_FLOOR) return 'worried'
  if (!working && cacheExpiresAt && cacheExpiresAt - now < 10 * 60_000) return 'worried'
  return 'calm'
}

async function describeThread(t, prov, now, index) {
  const payload = parse(t.payload_json ?? '') ?? {}
  const instance = payload.modelSelection?.instanceId ?? t.provider_instance_id ?? t.default_provider
  const model = payload.modelSelection?.model ?? null
  const turn = one(
    `select status, started_at, completed_at, payload_json from orchestration_v2_projection_provider_turns
     where thread_id = ? order by started_at desc limit 1`,
    t.thread_id,
  )
  const usage = parse(turn?.payload_json ?? '')?.tokenUsage ?? null
  const lastAt = Math.max(ms(t.updated_at) ?? 0, ms(turn?.completed_at) ?? 0, ms(turn?.started_at) ?? 0) || null
  const toolCalls = one(`select count(*) as n from orchestration_v2_projection_nodes where thread_id = ? and kind = 'tool_call'`, t.thread_id)?.n ?? 0
  const limits = limitsFor(prov, instance, model)
  const modelName = prov[instance]?.models?.[model] ?? model ?? null

  // T3's own figures, for every provider.
  let context = usage?.usedTokens && usage?.maxTokens ? { pct: Math.min(100, Math.round((usage.usedTokens / usage.maxTokens) * 1000) / 10), tokens: usage.usedTokens, window: usage.maxTokens } : null
  let cache = usage?.promptCacheExpiresAt ? { expiresAt: ms(usage.promptCacheExpiresAt), lifetimeS: Math.round((usage.promptCacheTtlMs ?? 3600_000) / 1000) } : null
  let details = { startedAt: ms(t.created_at), toolCalls, compactions: null, checkpointAt: null }
  let quality = null
  let poseInfo = dbPose(t.thread_id, now, cache?.expiresAt ?? null, lastAt)
  let session = null

  // Claude threads: their Claude Code transcript and Token Optimizer's score are richer.
  if (instance === 'claudeAgent') {
    const threadsPayload = all(`select payload_json from orchestration_v2_projection_provider_threads where thread_id = ?`, t.thread_id).map(r => r.payload_json ?? '').join(' ')
    const candidates = [...new Set([...(threadsPayload.match(UUID) ?? []), ...(t.thread_id.match(UUID) ?? [])])]
    const sid = candidates.find(id => index.has(id) && id !== t.thread_id) ?? candidates.find(id => index.has(id)) ?? null
    if (sid) {
      session = sid
      const file = index.get(sid)
      const rows = await tailRows(file)
      const last = lastTurn(rows)
      const counts = await countsOf(file)
      quality = await qualityOf(sid)
      const win = quality?.window ?? usage?.maxTokens ?? 1_000_000
      if (last) {
        context = { pct: Math.min(100, Math.round((last.tokens / win) * 1000) / 10), tokens: last.tokens, window: win }
        cache = last.at ? { expiresAt: last.at + CACHE_LIFETIME_S * 1000, lifetimeS: CACHE_LIFETIME_S } : cache
      }
      details = { startedAt: counts.startedAt ?? details.startedAt, toolCalls: counts.toolCalls, compactions: counts.compactions, checkpointAt: quality?.checkpointAt ?? null }
      const tp = transcriptPose(rows, now, cache?.expiresAt ?? null)
      // An approval waiting in T3 outranks what the transcript shows.
      poseInfo = poseInfo.pose === 'ask' ? poseInfo : tp
    }
  }
  return {
    threadId: t.thread_id,
    title: t.title ?? null,
    instance,
    provider: prov[instance]?.label ?? instance,
    model,
    modelName,
    session,
    scored: instance === 'claudeAgent',
    pose: poseInfo.pose,
    working: poseInfo.working,
    mood: moodOf(limits, quality, poseInfo.working, cache?.expiresAt ?? null, now),
    quality: quality ? { score: quality.score, grade: quality.grade, ageS: quality.ageS } : null,
    context,
    cache,
    limits,
    details,
    updatedAt: ms(t.updated_at),
  }
}

// ---- answers ----

export async function status() {
  const now = Date.now()
  await database()
  const [prov, index] = await Promise.all([providers(), transcripts()])
  const rows = all(
    `select thread_id, title, default_provider, provider_instance_id, created_at, updated_at, payload_json
     from orchestration_v2_projection_threads where deleted_at is null and archived_at is null
     order by updated_at desc limit ?`,
    MAX_THREADS,
  ).filter((t, i) => i === 0 || now - (ms(t.updated_at) ?? 0) < THREAD_MAX_AGE_MS)
  const threads = {}
  for (const t of rows) threads[t.thread_id] = await attempt(() => describeThread(t, prov, now, index), null)
  const latestThreadId = rows[0]?.thread_id ?? null
  const latest = latestThreadId ? threads[latestThreadId] : null
  // Model name -> provider, for a new thread where only the model picker says what is chosen.
  const models = {}
  for (const instance of ['opencode', 'antigravity', 'claudeAgent']) {
    for (const [slug, name] of Object.entries(prov[instance].models)) models[name] = { instance, slug }
  }
  return {
    ok: true,
    version: 2,
    at: now,
    latestThreadId,
    threads,
    models,
    providerLimits: {
      claudeAgent: limitsFor(prov, 'claudeAgent', null),
      antigravityGemini: limitsFor(prov, 'antigravity', 'gemini'),
      antigravityShared: limitsFor(prov, 'antigravity', 'claude'),
      venice: limitsFor(prov, 'opencode', 'venice/x'),
    },
    // The newest thread at the top level too, for a bar still running the earlier script.
    ...(latest
      ? {
          sessionId: latest.session,
          fromT3: true,
          model: latest.model,
          pose: latest.pose,
          mood: latest.mood,
          working: latest.working,
          quality: latest.quality,
          context: latest.context,
          cache: latest.cache,
          limits: latest.limits.kind === 'limits' ? { fiveHour: latest.limits.fiveHour, week: latest.limits.week, checkedAt: latest.limits.checkedAt } : { fiveHour: null, week: null, checkedAt: null },
          details: latest.details,
        }
      : {}),
  }
}

// ---- the dashboard ----

let dashboardRunning = null
/** `measure.py dashboard --user`, as the desktop bar's "Full dashboard" link runs it. */
export async function openDashboard() {
  if (dashboardRunning) return dashboardRunning
  dashboardRunning = (async () => {
    const registry = await attempt(async () => JSON.parse(await fs.readFile(path.join(CLAUDE, 'plugins', 'installed_plugins.json'), 'utf8')), null)
    // The edition that ships with Void Code first, the original from GitHub as a fallback.
    const install = ['token-optimizer@void-code', 'token-optimizer@alexgreensh-token-optimizer'].map(id => registry?.plugins?.[id]?.[0]?.installPath).find(Boolean)
    const measure = install ? path.join(install, 'skills', 'token-optimizer', 'scripts', 'measure.py') : null
    // Only a script inside the Claude folder runs, as the desktop bar requires.
    if (!measure || !path.resolve(measure).toLowerCase().startsWith(path.resolve(CLAUDE).toLowerCase() + path.sep)) return { ok: false, error: 'Token Optimizer not found' }
    // cache/<marketplace>/token-optimizer/<version> keeps its data in data/token-optimizer-<marketplace>.
    const marketplace = path.basename(path.dirname(path.dirname(install)))
    const env = { ...process.env, TOKEN_OPTIMIZER_RUNTIME: 'claude', PYTHONUTF8: '1', CLAUDE_PLUGIN_ROOT: install, CLAUDE_PLUGIN_DATA: path.join(CLAUDE, 'plugins', 'data', `token-optimizer-${marketplace}`) }
    for (const launcher of [['python'], ['py', '-3'], ['python3']]) {
      const result = await new Promise(resolve =>
        execFile(launcher[0], [...launcher.slice(1), measure, 'dashboard', '--user'], { env, timeout: 300_000, windowsHide: true }, (error, stdout, stderr) =>
          resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, missing: error?.code === 'ENOENT', stderr: String(stderr ?? '') }),
        ),
      )
      if (result.missing) continue
      return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr.trim().slice(0, 300) || `exit ${result.code}` }
    }
    return { ok: false, error: 'Python not found' }
  })().finally(() => setTimeout(() => (dashboardRunning = null), 0))
  return dashboardRunning
}
