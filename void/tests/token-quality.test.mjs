// The quality score in the token bar: red only when something goes wrong and it pays to act.
//   - Token Optimizer's own code scores made-up threads (fixtures/token-quality.py, in throwaway folders): long ones that
//     do well stay green however often they were compacted; rough compactions and very full contexts still turn red.
//   - The bar's service names the reason, and keeps scores of the older rules from raising an alarm.
//   node --test void/tests/token-quality.test.mjs
import { home, root } from './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { qualityOf, qualityReason } from '../features/token-optimizer/service.mjs'

const PLUGIN = path.join(import.meta.dirname, '..', 'features', 'token-optimizer', 'plugin')
const PYTHON = ['python3', 'python'].find(cmd => spawnSync(cmd, ['--version'], { encoding: 'utf8' }).status === 0) ?? null
const tone = score => (score >= 80 ? 'good' : score >= 70 ? 'caution' : 'bad')

let threads = null
function scored() {
  if (threads) return threads
  const out = path.join(home, 'transcripts')
  fs.mkdirSync(out, { recursive: true })
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
  // The environment of a Claude Code hook: with CODEX_HOME set the plugin would read the threads as Codex's.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CODEX_|HERMES_|TOKEN_OPTIMIZER_|PYTHON)/i.test(name)))
  env.TOKEN_OPTIMIZER_RUNTIME = 'claude'
  const r = spawnSync(PYTHON, ['-I', path.join(import.meta.dirname, 'fixtures', 'token-quality.py'), path.join(PLUGIN, 'skills', 'token-optimizer', 'scripts'), out], { encoding: 'utf8', env, timeout: 120_000 })
  assert.equal(r.status, 0, r.stderr)
  return (threads = JSON.parse(r.stdout))
}
const check = (name, expected) => {
  for (const [thread, wanted] of Object.entries(expected)) {
    const { resource_health: score } = scored()[thread]
    assert.equal(tone(score), wanted, `${name}, ${thread}: ${score}`)
  }
}
const skip = PYTHON ? false : 'Python is not installed'

test('a long thread that does well stays green, however often it was compacted', { skip }, () => {
  check('healthy', { fresh: 'good', '310k': 'good', '365k': 'good', '1-compaction': 'good', '15-compactions': 'good', '45-compactions': 'good', '15-compactions-350k': 'good', 'just-compacted': 'good' })
  const all = scored()
  assert.equal(all['15-compactions'].compactions, 15)
  assert.equal(all['15-compactions'].resource_health, all['1-compaction'].resource_health)
})

test('what goes wrong still turns yellow or red', { skip }, () => {
  check('bad', { 'stuck-after': 'bad', 'stuck-twice': 'bad', 'failing-after': 'caution', '680k': 'caution', '800k': 'bad', '950k': 'bad', 'rereading-350k': 'bad', 'rereading-560k': 'bad' })
  assert.equal(scored()['stuck-after'].top_drag.key, 'compactions')
})

test('a rough compaction stops counting once the work goes well again', { skip }, () => {
  const [stuck, later, muchLater] = ['stuck-after', 'stuck-then-40-good', 'stuck-then-120-good'].map(name => scored()[name].resource_health)
  assert.ok(stuck < later && later < muchLater, `${stuck} ${later} ${muchLater}`)
  check('recovered', { 'stuck-then-120-good': 'good', 'stuck-then-compacted-well': 'good' })
})

test('smaller windows and other providers are scored as before', { skip }, () => {
  // From 5.13.7801, before the change.
  const before = {
    '200k-window-60k': 80.5, '200k-window-120k': 54.6, '200k-window-170k': 35.1,
    'gpt-5.5@0.1': 90.3, 'gpt-5.5@0.3': 70.8, 'gpt-5.5@0.6': 61.1, 'gpt-5.5@0.9': 54.6, 'gpt-5.5@0.3x4': 57.4,
    'gpt-5.4@0.6': 54.6, 'gpt-5.4@0.9': 44.8, 'gemini-3-pro@0.1': 67.5, 'gemini-3-pro@0.3': 28.6, 'something-else@0.3x4': 65.3,
  }
  for (const [name, score] of Object.entries(before)) assert.equal(scored()[name].resource_health, score, name)
})

test('the reason names what costs the most', () => {
  const q = (score, more = {}) => ({ resource_health: score, base_score: score, continuity: 1, compactions: 0, signals: { context_fill_degradation: 95, absolute_waste_tokens: 90 }, ...more })
  const went = status => [{ status: 'needs_attention' }, { status }]
  assert.deepEqual(qualityReason(q(94)), { kind: 'fine' })
  assert.deepEqual(qualityReason(q(94, { compactions: 15, recovery_evidence: went('no_concerning_signal_observed') })), { kind: 'compacted', count: 15 })
  assert.deepEqual(qualityReason(q(94, { compactions: 2, recovery_evidence: went('observing'), continuity: 0.95 })), { kind: 'judging', count: 2 })
  assert.deepEqual(qualityReason(q(92, { compactions: 2, recovery_evidence: went('needs_attention'), continuity: 0.94 })), { kind: 'fine' })
  assert.deepEqual(qualityReason(q(82, { compactions: 2, base_score: 97, continuity: 0.85 })), { kind: 'rough' })
  assert.deepEqual(qualityReason(q(60, { compactions: 1, base_score: 95, continuity: 0.63 })), { kind: 'rough' })
  assert.deepEqual(qualityReason(q(63, { signals: { context_fill_degradation: 48, absolute_waste_tokens: 100 } })), { kind: 'full' })
  assert.deepEqual(qualityReason(q(66, { signals: { context_fill_degradation: 92, absolute_waste_tokens: 0 } })), { kind: 'unused' })
})

test('a score of the older rules is shown without a reason and marked as old', async () => {
  const dir = path.join(home, '.claude', 'token-optimizer')
  fs.mkdirSync(dir, { recursive: true })
  const cache = { resource_health: 59.4, resource_health_grade: 'C', base_score: 88.1, continuity: 0.6746, compactions: 15, measured: true, signals: {} }
  fs.writeFileSync(path.join(dir, 'quality-cache-before.json'), JSON.stringify({ ...cache, score_version: 3 }))
  fs.writeFileSync(path.join(dir, 'quality-cache-now.json'), JSON.stringify({ ...cache, score_version: 4 }))
  fs.writeFileSync(path.join(dir, 'quality-cache-guess.json'), JSON.stringify({ ...cache, score_version: 4, measured: false }))
  const pick = q => [q.score, q.grade, q.old, q.reason]
  assert.deepEqual(pick(await qualityOf('before')), [59, 'C', true, null])
  assert.deepEqual(pick(await qualityOf('now')), [59, 'C', false, { kind: 'rough' }])
  assert.deepEqual(pick(await qualityOf('guess')), [59, 'C', false, null])
  assert.ok(dir.startsWith(root))
})

test('a new thread is scored with its first tool call, not only with the second message', { skip }, async () => {
  const sid = 'first-score-0001'
  const dir = path.join(home, '.claude', 'token-optimizer')
  const transcript = path.join(home, '.claude', 'projects', 'p', `${sid}.jsonl`)
  const file = path.join(dir, `quality-cache-${sid}.json`)
  const marker = path.join(dir, `once-first-score-${sid}.json`)
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CODEX_|HERMES_|TOKEN_OPTIMIZER_|PYTHON)/i.test(name)))
  Object.assign(env, { TOKEN_OPTIMIZER_RUNTIME: 'claude', CLAUDE_PLUGIN_ROOT: PLUGIN, PYTHONDONTWRITEBYTECODE: '1' })
  const hook = (event, script) => {
    const input = JSON.stringify({ session_id: sid, transcript_path: transcript, cwd: home, hook_event_name: event, tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { stdout: 'x' }, prompt: 'Hello' })
    const r = spawnSync(PYTHON, [path.join(PLUGIN, 'hooks', 'run.py'), script], { encoding: 'utf8', env, input, timeout: 60_000 })
    assert.equal(r.status, 0, r.stderr)
  }
  const tool = () => hook('PostToolUse', 'hooks/posttooluse_runner.py')
  // Claude Code writes the transcript only after the hooks of the first message.
  hook('UserPromptSubmit', 'hooks/userpromptsubmit_runner.py')
  tool()
  assert.ok(!fs.existsSync(file) && !fs.existsSync(marker), 'nothing to measure yet')

  const at = n => new Date(Date.UTC(2026, 11, 1, 8, 0, n)).toISOString()
  const usage = { input_tokens: 10, cache_read_input_tokens: 53_000, cache_creation_input_tokens: 0, output_tokens: 50 }
  fs.mkdirSync(path.dirname(transcript), { recursive: true })
  fs.writeFileSync(transcript, [
    { type: 'user', uuid: 'a', timestamp: at(0), message: { role: 'user', content: 'Hello' } },
    { type: 'assistant', uuid: 'b', timestamp: at(1), message: { role: 'assistant', id: 'm', model: 'claude-opus-5-6', usage, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'user', uuid: 'c', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  tool()
  const { score, old } = await qualityOf(sid)
  assert.ok(score >= 90 && !old, `${score}`)

  // A measurement that failed is not repeated with every tool call, only after a minute.
  fs.rmSync(file)
  tool()
  assert.ok(!fs.existsSync(file), 'tried again at once')
  const earlier = new Date(Date.now() - 120_000)
  fs.utimesSync(marker, earlier, earlier)
  for (const name of fs.readdirSync(dir)) if (name.endsWith('.qlease')) fs.rmSync(path.join(dir, name))
  tool()
  assert.ok(fs.existsSync(file), 'not tried again after a minute')
})

test("the plugin's rules and the bar's service speak of the same version", () => {
  const measure = fs.readFileSync(path.join(PLUGIN, 'skills', 'token-optimizer', 'scripts', 'measure.py'), 'utf8')
  const service = fs.readFileSync(path.join(PLUGIN, '..', 'service.mjs'), 'utf8')
  assert.equal(/^_QUALITY_SCORE_VERSION = (\d+)/m.exec(measure)[1], /^const SCORE_VERSION = (\d+)/m.exec(service)[1])
})
