// Usage figures for every provider (void/extensions/usage) and the Token Optimizer bar's service on top of them.
//   node --test void/tests/usage.test.mjs
//
// The fixtures in fixtures/usage are made up, in the shapes the programs write; no real data:
//   caches/       T3 Code's provider caches (~/.void/caches/<instance>.json), cut down to what is read
//   codex/        a Codex home (~/.codex) with one session file
//   gemini-home/  a home with a Gemini CLI folder (.gemini) holding an older .json and a newer .jsonl session
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  appliesTo,
  codexLastUsage,
  codexLatestLimits,
  codexSessionFile,
  codexWindows,
  collectProviders,
  geminiLastUsage,
  geminiSessionFile,
  hitPct,
  missingLimitsNote,
  quotaResponse,
  readProviderCaches,
  scopeOf,
  windowsFor,
} from '../extensions/usage/index.mjs'

const FIX = path.join(import.meta.dirname, 'fixtures', 'usage')
const CACHES = path.join(FIX, 'caches')
const CODEX = path.join(FIX, 'codex')
const GEMINI = path.join(FIX, 'gemini-home', '.gemini')
const CODEX_ID = '019d0000-0000-7000-8000-00000000c0de'
const BEFORE_RESETS = Date.parse('2026-12-01T09:00:10Z')

test('T3 Code caches: every provider instance, other files in the folder skipped', async () => {
  const providers = await readProviderCaches(CACHES)
  assert.deepEqual([...providers.keys()].sort(), ['acpRegistry_gemini_cli', 'antigravity', 'antigravity_old', 'claudeAgent', 'codex', 'opencode'])
  assert.equal(providers.get('acpRegistry_gemini_cli').driver, 'acpRegistry')
  assert.equal(providers.get('claudeAgent').models['claude-opus-5-5'], 'Claude Opus 5.5')
})

test('limit windows go to the models they limit, as T3 Code decides it', async () => {
  const p = await readProviderCaches(CACHES)
  const ids = (instance, model) => windowsFor(p.get(instance), model).map(w => w.id)
  // Claude: the plain windows for every model, "Weekly · Fable" only for Fable.
  assert.deepEqual(ids('claudeAgent', 'claude-opus-5-5'), ['five_hour', 'seven_day'])
  assert.deepEqual(ids('claudeAgent', 'claude-fable-5-2'), ['five_hour', 'seven_day', 'seven_day_fable'])
  // Antigravity meters Gemini and Claude/GPT apart; no model yet is its default, a Gemini model.
  assert.deepEqual(ids('antigravity', 'gemini-4-neon'), ['gemini-5h', 'gemini-weekly'])
  assert.deepEqual(ids('antigravity', 'claude-opus-5-5'), ['3p-5h', '3p-weekly'])
  assert.deepEqual(ids('antigravity', null), ['gemini-5h', 'gemini-weekly'])
  const w = windowsFor(p.get('claudeAgent'), 'claude-opus-5-5')[1]
  assert.deepEqual({ pct: w.pct, kind: w.kind, mins: w.mins, scope: w.scope }, { pct: 26, kind: 'weekly', mins: 10080, scope: null })
  assert.equal(appliesTo({ id: 'go_monthly' }, 'opencode', 'venice/x'), false)
  assert.equal(appliesTo({ id: 'go_monthly' }, 'opencode', 'opencode-go/beam'), true)
  assert.equal(appliesTo({ id: 'x', modelIds: ['a'] }, 'cursor', 'b'), false)
})

test('what a window is for comes from its label, not from a list of ids', () => {
  assert.equal(scopeOf('Gemini Models · 5-hour'), 'Gemini')
  assert.equal(scopeOf('Claude and GPT models · Weekly'), 'Claude and GPT')
  assert.equal(scopeOf('Weekly · Fable'), 'Fable')
  assert.equal(scopeOf('Session'), null)
  assert.equal(scopeOf('Monthly credit limit'), null)
})

test('no limits: the reason, e.g. Antigravity older than 1.5.22', async () => {
  const p = await readProviderCaches(CACHES)
  assert.match(missingLimitsNote(p.get('antigravity_old')), /Update Antigravity to 1\.5\.22 or newer.*1\.5\.16/)
  assert.match(missingLimitsNote(p.get('opencode')), /permission/)
  assert.equal(missingLimitsNote(p.get('antigravity')), null)
  assert.equal(missingLimitsNote(p.get('acpRegistry_gemini_cli')), null)
  // An older version of another provider says nothing about its limits: no "update to see limits".
  assert.equal(missingLimitsNote({ driver: 'kiro', label: 'Kiro', version: '0.1', usage: null, compatibility: { status: 'graceful', recommendedRange: '>=1' } }), null)
  assert.match(missingLimitsNote({ driver: 'cursor', label: 'Cursor', usage: { windows: [], unavailable: { reason: 'probeFailed' } } }), /could not read/)
})

test('Codex: tokens, context window and limits from its own session file', async () => {
  const file = await codexSessionFile(CODEX, ['something-else', CODEX_ID.toUpperCase()])
  assert.ok(file?.endsWith(`${CODEX_ID}.jsonl`))
  const { usage, model, limits } = await codexLastUsage(file)
  assert.equal(model, 'gpt-5.4')
  assert.deepEqual(
    { ...usage, at: undefined },
    { inputTokens: 20000, cachedInputTokens: 15000, outputTokens: 400, reasoningOutputTokens: 100, usedTokens: 20400, maxTokens: 258400, at: undefined },
  )
  assert.equal(hitPct(usage), 75)
  // The newest rate limits win, shaped like T3 Code's Codex windows.
  assert.equal(limits.rateLimits.primary.used_percent, 21)
  const latest = await codexLatestLimits(CODEX, BEFORE_RESETS)
  assert.equal(latest.plan, 'plus')
  assert.deepEqual(latest.windows.map(w => [w.id, w.kind, w.label, w.usedPercent, w.windowDurationMins]), [
    ['primary', 'session', 'Session', 21, 300],
    ['secondary', 'weekly', 'Weekly', 88, 10080],
  ])
  assert.equal(latest.windows[0].resetsAt, '2100-01-01T00:00:00.000Z')
})

test('Codex: a window whose reset has passed is left out, and other limit ids are not the account', () => {
  const rl = { limit_id: 'codex', primary: { used_percent: 50, window_minutes: 300, resets_at: 100 }, secondary: { used_percent: 30, window_minutes: 10080, resets_at: 4102704000 } }
  assert.deepEqual(codexWindows(rl, 200_000).map(w => w.id), ['secondary'])
  assert.deepEqual(codexWindows({ ...rl, limit_id: 'gpt-5.4-pro' }, 200_000), [])
  // Free and Go plans: the first window is monthly.
  assert.equal(codexWindows({ plan_type: 'free', primary: { used_percent: 5 } }, 0)[0].kind, 'monthly')
  // Older Codex versions: resets_in_seconds from the record's time; without any reset, stale after its length.
  const at = 1_000_000_000
  const old = { primary: { used_percent: 40, window_minutes: 300, resets_in_seconds: 600 }, secondary: { used_percent: 10, window_minutes: 10080 } }
  assert.deepEqual(codexWindows(old, at + 60_000, at).map(w => [w.id, w.resetsAt ?? null]), [['primary', new Date(at + 600_000).toISOString()], ['secondary', null]])
  assert.deepEqual(codexWindows(old, at + 11 * 86_400_000, at), [])
})

test('Cursor: its own models see the "Cursor Models" pool, other models only "Other Models"', () => {
  const entry = { driver: 'cursor', usage: { windows: ['totalPercentUsed', 'autoPercentUsed', 'apiPercentUsed'].map(id => ({ id, kind: 'monthly', label: id, usedPercent: 1 })) } }
  assert.deepEqual(windowsFor(entry, 'composer-2').map(w => w.id), ['totalPercentUsed', 'autoPercentUsed', 'apiPercentUsed'])
  assert.deepEqual(windowsFor(entry, 'claude-opus-5-5').map(w => w.id), ['totalPercentUsed', 'apiPercentUsed'])
})

test('Codex limits from files only while T3 Code reads none, and only those go to T3 Code as a quota source', async () => {
  const providers = await collectProviders({ cachesDir: CACHES, codex: CODEX, now: BEFORE_RESETS })
  const codex = providers.get('codex')
  assert.equal(codex.source, 'codex-files')
  assert.deepEqual(codex.usage.windows.map(w => w.id), ['primary', 'secondary'])
  assert.equal(providers.get('claudeAgent').source, 't3-cache')
  const answer = quotaResponse(providers)
  assert.equal(answer.version, 1)
  assert.equal(answer.accounts.length, 1)
  assert.deepEqual(answer.accounts[0], {
    id: 'void-codex-codex-files',
    label: 'Codex (from Codex sessions)',
    providerInstanceId: 'codex',
    windows: [
      { id: 'primary', kind: 'session', label: 'Session', usedPercent: 21, resetsAt: '2100-01-01T00:00:00.000Z' },
      { id: 'secondary', kind: 'weekly', label: 'Weekly', usedPercent: 88, resetsAt: '2100-01-04T00:00:00.000Z' },
    ],
  })
  // No Codex files at all: nothing is made up.
  const none = await collectProviders({ cachesDir: CACHES, codex: path.join(FIX, 'missing'), now: BEFORE_RESETS })
  assert.equal(none.get('codex').usage, null)
})

test('Gemini CLI: tokens and cache of the last reply, from .json and .jsonl sessions', async () => {
  const older = await geminiSessionFile(GEMINI, ['aaaaaaaa-0000-4000-8000-000000000001'])
  assert.ok(older?.endsWith('-aaaaaaaa.json'))
  const a = await geminiLastUsage(older)
  assert.equal(a.model, 'gemini-3.1-pro-preview')
  assert.deepEqual({ ...a.usage, at: undefined }, { inputTokens: 100000, cachedInputTokens: 40000, outputTokens: 500, reasoningOutputTokens: 300, usedTokens: 100800, maxTokens: 1048576, at: undefined })
  assert.equal(hitPct(a.usage), 40)
  // Newer files: later lines update a reply by its id.
  const newer = await geminiSessionFile(GEMINI, ['bbbbbbbb-0000-4000-8000-000000000002'])
  const b = await geminiLastUsage(newer)
  assert.equal(b.model, 'gemini-3-flash-preview')
  assert.equal(b.usage.usedTokens, 50200)
  assert.equal(hitPct(b.usage), 90)
  // Only the full session id matches, not its first eight characters.
  assert.equal(await geminiSessionFile(GEMINI, ['bbbbbbbb-ffff-4000-8000-000000000002']), null)
})

test('hit rate: cached share of the input, null without figures', () => {
  assert.equal(hitPct({ inputTokens: 158153, cachedInputTokens: 156738 }), 99)
  assert.equal(hitPct({ inputTokens: 0, cachedInputTokens: 0 }), null)
  assert.equal(hitPct({ usedTokens: 5 }), null)
})

test("the bar's service describes threads of every provider from T3 Code's database and the providers' files", async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'void-usage-'))
  const t3 = path.join(root, 't3')
  fs.mkdirSync(path.join(t3, 'userdata'), { recursive: true })
  fs.cpSync(CACHES, path.join(t3, 'caches'), { recursive: true })
  const db = new DatabaseSync(path.join(t3, 'userdata', 'statev2.sqlite'))
  db.exec(`
    create table orchestration_v2_projection_threads (thread_id text, title text, default_provider text, provider_instance_id text, created_at text, updated_at text, payload_json text, deleted_at text, archived_at text);
    create table orchestration_v2_projection_provider_turns (thread_id text, status text, started_at text, completed_at text, payload_json text);
    create table orchestration_v2_projection_nodes (thread_id text, kind text, status text, started_at text, completed_at text, payload_json text);
    create table orchestration_v2_projection_provider_threads (thread_id text, payload_json text, updated_at text);
  `)
  const at = new Date(Date.now() - 60_000).toISOString()
  const thread = (id, instance, model, usage, nativeId) => {
    db.prepare(`insert into orchestration_v2_projection_threads values (?, ?, ?, ?, ?, ?, ?, null, null)`).run(id, id, instance, instance, at, at, JSON.stringify({ modelSelection: { instanceId: instance, model } }))
    db.prepare(`insert into orchestration_v2_projection_provider_turns values (?, 'completed', ?, ?, ?)`).run(id, at, at, JSON.stringify(usage ? { tokenUsage: usage } : {}))
    if (nativeId) db.prepare(`insert into orchestration_v2_projection_provider_threads values (?, ?, ?)`).run(id, JSON.stringify({ nativeThreadRef: { nativeId } }), at)
  }
  const expires = new Date(Date.now() + 30 * 60_000).toISOString()
  thread('t-claude', 'claudeAgent', 'claude-opus-5-5', { usedTokens: 150000, maxTokens: 1000000, inputTokens: 150000, cachedInputTokens: 120000, outputTokens: 900, reasoningOutputTokens: 0, promptCacheTtlMs: 3600000, promptCacheExpiresAt: expires })
  thread('t-codex', 'codex', 'gpt-5.4', null, CODEX_ID)
  thread('t-gemini', 'acpRegistry_gemini_cli', 'default', null, 'bbbbbbbb-0000-4000-8000-000000000002')
  thread('t-agy', 'antigravity', 'claude-opus-5-5', { usedTokens: 173602, maxTokens: 1000000, inputTokens: 171738, cachedInputTokens: 32411, outputTokens: 1864, reasoningOutputTokens: 0 })
  thread('t-agy-old', 'antigravity_old', 'gemini-4-neon', null)
  db.close()

  // The service reads its folders when it loads: point every one of them at the fixtures (and the home folder
  // at an empty one, so no real Claude transcripts or OpenCode keys are read).
  Object.assign(process.env, { HOME: root, USERPROFILE: root, VOIDCODE_HOME: t3, CODEX_HOME: CODEX, GEMINI_CLI_HOME: path.join(FIX, 'gemini-home'), CLAUDE_CONFIG_DIR: path.join(root, 'claude') })
  const service = await import(`${pathToFileURL(path.join(import.meta.dirname, '..', 'features', 'token-optimizer', 'service.mjs')).href}?test`)
  const s = await service.status()
  assert.equal(s.version, 3)

  // Claude works as before: T3 Code's figures, the 5-hour and weekly limits, now with the hit rate.
  const claude = s.threads['t-claude']
  assert.equal(claude.context.pct, 15)
  assert.equal(claude.cache.lifetimeS, 3600)
  assert.deepEqual(claude.cacheHit, { pct: 80, cached: 120000, input: 150000 })
  assert.deepEqual([claude.limits.kind, claude.limits.family, claude.limits.fiveHour.pct, claude.limits.week.pct], ['limits', 'Claude', 25, 26])
  assert.deepEqual(claude.limits.windows.map(w => w.id), ['five_hour', 'seven_day'])
  assert.equal(claude.scored, true)

  // Codex without figures in T3 Code: its session file; limits from the files as T3 Code reads none.
  const codex = s.threads['t-codex']
  assert.equal(codex.sources.tokens, 'codex-files')
  assert.deepEqual(codex.context, { pct: 7.9, tokens: 20400, window: 258400 })
  assert.equal(codex.cacheHit.pct, 75)
  assert.equal(codex.tokens.reasoning, 100)
  assert.equal(codex.limits.source, 'codex-files')
  assert.deepEqual(codex.limits.windows.map(w => [w.id, w.pct]), [['primary', 21], ['secondary', 88]])

  // Gemini CLI: its session file; no quota is read.
  const gemini = s.threads['t-gemini']
  assert.equal(gemini.sources.tokens, 'gemini-files')
  assert.equal(gemini.provider, 'Gemini CLI')
  assert.equal(gemini.cacheHit.pct, 90)
  assert.equal(gemini.context.window, 1048576)
  assert.equal(gemini.limits.kind, 'none')
  assert.equal(gemini.limits.pending, false, 'no "not reported yet" for a provider without limits')
  assert.match(gemini.limits.note, /sign-in/)

  // Antigravity: the Claude & GPT pool for a Claude model; hit rate from T3 Code's figures.
  const agy = s.threads['t-agy']
  assert.deepEqual(agy.limits.windows.map(w => w.id), ['3p-5h', '3p-weekly'])
  assert.equal(agy.limits.family, 'Claude and GPT')
  assert.equal(agy.cacheHit.pct, 19)
  // An Antigravity too old for limits says so instead of staying empty.
  assert.match(s.threads['t-agy-old'].limits.note, /1\.5\.22/)

  // A new thread: every enabled provider's models, each with its set of limits.
  assert.equal(s.models['Claude Opus 5.5'].instance, 'claudeAgent', 'Claude wins a name both providers use')
  assert.deepEqual(s.limitSets[s.models['Gemini 4 Neon'].limits].windows.map(w => w.id), ['gemini-5h', 'gemini-weekly'])
  assert.equal(s.limitSets[s.models['Gemini 3 Flash Preview'].limits].kind, 'balance')
  // Fields a bar from before keeps reading.
  assert.equal(s.providerLimits.claudeAgent.fiveHour.pct, 25)
  assert.equal(s.providerLimits.antigravityGemini.week.pct, 8)

  const q = await service.quota()
  assert.deepEqual(q.accounts.map(a => a.id), ['void-codex-codex-files'])

  // Before T3 Code has checked Claude at all (no cache file): "not reported yet", as before, not "no limits".
  fs.rmSync(path.join(t3, 'caches', 'claudeAgent.json'))
  const bare = (await service.status()).threads['t-claude'].limits
  assert.deepEqual([bare.kind, bare.pending, bare.family], ['none', true, 'Claude'])
})
