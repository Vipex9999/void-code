// Telegram: what a run did, as the pictures show it (features/telegram/lib/runfacts.mjs), and which usage limits go
// with a thread (lib/limits.mjs). Pure functions: no T3, no Telegram, no files.
import './lib/isolate.mjs'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { contextOf, filesOfRun, filesReady, stepsOfRun, tableOf } from '../features/telegram/lib/runfacts.mjs'
import { limitsOf, limitsStale } from '../features/telegram/lib/limits.mjs'
import { limitName } from '../features/telegram/lib/render.mjs'
import { safeLabel } from '../features/telegram/lib/redact.mjs'

// ---- files ----

const file = (path, additions, deletions) => ({ path, kind: 'modified', additions, deletions })
let nextId = 0
const checkpoint = (runId, files, more = {}) => ({ id: `cp-${++nextId}`, scopeId: 'scope-1', runId, ordinalWithinScope: 1, status: 'ready', files, ...more })

describe('files of a run', () => {
  test('ready once T3 has counted: the run names its checkpoint', () => {
    const runs = [{ id: 'r1', checkpointId: 'cp' }, { id: 'r2', checkpointId: null }]
    assert.equal(filesReady({ runs }, 'r1'), true)
    assert.equal(filesReady({ runs }, 'r2'), false)
    assert.equal(filesReady({ runs }, 'r3'), false)
    assert.equal(filesReady(null, 'r1'), false)
  })

  test('sums of this run alone, the largest change first, name and folder apart', () => {
    const checkpoints = [
      checkpoint('r1', [file('other.ts', 500, 0)]),
      checkpoint(null, [], { ordinalWithinScope: 0 }),
      checkpoint('r2', [file('README.md', 2, 0), file('src/lib/session.ts', 80, 12), file('src\\win.ts', 5, 5)]),
    ]
    assert.deepEqual(filesOfRun({ checkpoints }, 'r2'), {
      count: 3, additions: 87, deletions: 17, partial: false,
      files: [
        { name: 'session.ts', dir: 'src/lib', additions: 80, deletions: 12 },
        { name: 'win.ts', dir: 'src', additions: 5, deletions: 5 },
        { name: 'README.md', dir: '', additions: 2, deletions: 0 },
      ],
    })
  })

  test('several repositories add up; a plain folder around them does not hide them', () => {
    const checkpoints = [
      checkpoint('r1', [], { scopeId: 'root', status: 'missing' }),
      checkpoint('r1', [file('a.ts', 1, 2)], { scopeId: 'web' }),
      checkpoint('r1', [file('b.ts', 10, 20)], { scopeId: 'api' }),
    ]
    const facts = filesOfRun({ checkpoints }, 'r1')
    assert.deepEqual([facts.count, facts.additions, facts.deletions], [2, 11, 22])
  })

  test('null instead of a sum that is too small or a guess', () => {
    const a = [file('a.ts', 1, 1)]
    const cases = {
      'one of the folders could not be counted': [checkpoint('r1', a), checkpoint('r1', [], { scopeId: 'b', status: 'error' })],
      'a run that was rewound': [checkpoint('r1', a, { status: 'stale' })],
      'no Git': [checkpoint('r1', [], { status: 'missing' })],
      'an empty list is never "0 files"': [checkpoint('r1', [])],
      'a total of nothing neither': [checkpoint('r1', [], { filesTotal: { count: 0, additions: 0, deletions: 0 } })],
      'only another run': [checkpoint('r9', a)],
      'nothing to compare with in one repository': [checkpoint('r1', a), checkpoint(null, [], { scopeId: 'b', status: 'missing', ordinalWithinScope: 0 }), checkpoint('r1', [], { scopeId: 'b' })],
      'not counted yet': [],
    }
    for (const [why, checkpoints] of Object.entries(cases)) assert.equal(filesOfRun({ checkpoints }, 'r1'), null, why)
    assert.equal(filesOfRun(null, 'r1'), null)
    assert.equal(filesOfRun({ checkpoints: [checkpoint(null, a)] }, null), null, 'no run, no files')
  })

  test('more than 200 files: T3 sends the first ones and the totals', () => {
    const files = Array.from({ length: 200 }, (_, i) => file(`f${i}.ts`, 1, 0))
    const facts = filesOfRun({ checkpoints: [checkpoint('r1', files, { filesTotal: { count: 312, additions: 4000, deletions: 90 } })] }, 'r1')
    assert.deepEqual([facts.count, facts.additions, facts.deletions, facts.partial], [312, 4000, 90, true])
    assert.equal(facts.files.length, 200)
    const none = filesOfRun({ checkpoints: [checkpoint('r1', [], { filesTotal: { count: 3, additions: 4, deletions: 0 } })] }, 'r1')
    assert.deepEqual([none.count, none.partial, none.files], [3, true, []], 'totals without the list')
  })

  test('only deletions, and files without line counts (pictures)', () => {
    const facts = filesOfRun({ checkpoints: [checkpoint('r1', [file('old.ts', 0, 40), { path: 'logo.png', kind: 'added' }])] }, 'r1')
    assert.deepEqual([facts.count, facts.additions, facts.deletions], [2, 0, 40])
    assert.deepEqual(facts.files[1], { name: 'logo.png', dir: '', additions: 0, deletions: 0 })
  })

  test('lock files, full paths and names with a secret count but get no row', () => {
    const checkpoints = [checkpoint('r1', [
      file('src/a.ts', 1, 0), file('pnpm-lock.yaml', 900, 100), file('app/Cargo.lock', 10, 0),
      file('C:/Users/someone/x.ts', 1, 0), file('/home/someone/y.ts', 1, 0), file('../outside.ts', 1, 0),
      file('keys/sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789.txt', 1, 0),
      file('src/reset-password.tsx', 3, 0),
    ])]
    const facts = filesOfRun({ checkpoints }, 'r1')
    assert.deepEqual([facts.count, facts.additions, facts.deletions], [8, 918, 100])
    assert.deepEqual(facts.files.map(f => f.name), ['reset-password.tsx', 'a.ts'])
  })

  test('safeLabel: a name as it is, or nothing at all', () => {
    assert.equal(safeLabel('  Meine\tDatei.ts '), 'Meine Datei.ts')
    for (const empty of ['', '   ', null, undefined, 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789']) assert.equal(safeLabel(empty), null)
  })
})

// ---- tasks ----

const todo = (runId, steps, more = {}) => ({ kind: 'todo_list', runId, status: 'active', steps: steps.map(([id, text, status]) => ({ id, text, status })), ...more })
const runs = [{ id: 'r3', ordinal: 3 }, { id: 'r1', ordinal: 1 }, { id: 'r2', ordinal: 2 }]

describe('tasks of a run', () => {
  test('Claude\'s list grows over the whole thread: what was done before does not count again', () => {
    const one = ['task-1', 'Plan', 'completed']
    const two = ['task-2', 'Umbau', 'completed']
    const plans = [
      todo('r1', [one, ['task-2', 'Umbau', 'running']]),
      todo('r2', [one, two, ['task-3', 'Tests', 'pending']]),
      todo('r3', [one, two, ['task-3', 'Tests', 'completed'], ['task-4', 'Doku', 'pending']]),
    ]
    assert.deepEqual(stepsOfRun({ runs, plans }, 'r1').map(s => s.text), ['Plan', 'Umbau'])
    assert.deepEqual(stepsOfRun({ runs, plans }, 'r2'), [{ text: 'Umbau', status: 'completed' }, { text: 'Tests', status: 'pending' }])
    assert.deepEqual(stepsOfRun({ runs, plans }, 'r3'), [{ text: 'Tests', status: 'completed' }, { text: 'Doku', status: 'pending' }])
    // A run in between that kept no list: the one before it counts.
    assert.deepEqual(stepsOfRun({ runs, plans: [plans[0], plans[2]] }, 'r3').map(s => s.text), ['Umbau', 'Tests', 'Doku'])
  })

  test('numbered ids say nothing: the same id with another text is a new task', () => {
    const plans = [todo('r1', [['1', 'Fehler suchen', 'completed']]), todo('r2', [['1', 'Tests schreiben', 'completed'], ['2', 'Aufräumen', 'pending']])]
    assert.equal(stepsOfRun({ runs, plans }, 'r2').length, 2)
  })

  test('a task that is open again stays, however it stood before', () => {
    const plans = [todo('r1', [['1', 'Tests', 'completed']]), todo('r2', [['1', 'Tests', 'running']])]
    assert.deepEqual(stepsOfRun({ runs, plans }, 'r2'), [{ text: 'Tests', status: 'running' }])
  })

  test('never the list of an earlier run, a superseded one, a plan or an empty one', () => {
    const open = todo('r1', [['1', 'Offen', 'pending']])
    assert.equal(stepsOfRun({ runs, plans: [open] }, 'r2'), null)
    assert.equal(stepsOfRun({ runs, plans: [todo('r2', [['1', 'x', 'pending']], { status: 'superseded' })] }, 'r2'), null)
    assert.equal(stepsOfRun({ runs, plans: [{ kind: 'proposed_plan', runId: 'r2', markdown: 'x' }, todo('r2', [])] }, 'r2'), null)
    assert.equal(stepsOfRun({ runs, plans: [todo('r1', [['1', 'x', 'completed']]), todo('r2', [['1', 'x', 'completed']])] }, 'r2'), null, 'nothing of its own')
    assert.equal(stepsOfRun(null, 'r2'), null)
    assert.equal(stepsOfRun({ plans: [open] }, null), null)
  })

  test('the last list of a run counts, and works without the runs', () => {
    const plans = [todo('r1', [['1', 'alt', 'pending']]), todo('r1', [['1', 'neu', 'odd']])]
    assert.deepEqual(stepsOfRun({ plans }, 'r1'), [{ text: 'neu', status: 'pending' }])
  })
})

// ---- tables ----

const TABLE = '| Datei | Zeilen |\n|---|---:|\n| a.ts | 12 |\n| b.ts | 3 |'

describe('the table of an answer', () => {
  test('one table, wherever it stands, without its marks', () => {
    assert.deepEqual(tableOf(`Fertig.\n\n${TABLE}\n\nNoch was?`), { header: ['Datei', 'Zeilen'], rows: [['a.ts', '12'], ['b.ts', '3']] })
    assert.deepEqual(tableOf('**Test** | `Zeit`\r\n:-- | --:\r\n[Login](https://example.org) | **2 s**'), { header: ['Test', 'Zeit'], rows: [['Login', '2 s']] })
  })

  test('a bar inside a cell, missing and surplus cells', () => {
    assert.deepEqual(tableOf('| Typ | Bedeutung |\n|---|---|\n| a \\| b | beides |\n| c |\n| d | e | f |\n| | g |').rows, [['a | b', 'beides'], ['c', ''], ['d', 'e'], ['', 'g']])
  })

  test('two tables, or one in a code block, a quote or plain bars: none', () => {
    assert.equal(tableOf(`${TABLE}\n\n${TABLE}`), null)
    assert.equal(tableOf(`\`\`\`md\n${TABLE}\n\`\`\``), null)
    assert.equal(tableOf(`~~~\n\`\`\`\n${TABLE}\n~~~`), null)
    assert.equal(tableOf(TABLE.replace(/^/gm, '> ')), null)
    assert.equal(tableOf(TABLE.replace(/^/gm, '    ')), null)
    assert.equal(tableOf('a | b\nc | d'), null)
    assert.equal(tableOf('| a | b |\n|---|\n| 1 | 2 |'), null, 'the line below does not fit the header')
    for (const nothing of [null, undefined, '', 'Fertig.', '|']) assert.equal(tableOf(nothing), null)
    assert.notEqual(tableOf(`\`\`\`md\n${TABLE}\n\`\`\`\n\n${TABLE}`), null, 'the one outside is the only one')
  })

  test('only what fits a picture', () => {
    const table = (columns, rows) => [Array(columns).fill('x'), Array(columns).fill('---'), ...Array(rows).fill(Array(columns).fill('1'))].map(r => `| ${r.join(' | ')} |`).join('\n')
    for (const [columns, rows, fits] of [[2, 1, true], [4, 8, true], [1, 2, false], [5, 2, false], [3, 0, false], [3, 9, false]]) {
      assert.equal(tableOf(table(columns, rows)) !== null, fits, `${columns} columns, ${rows} rows`)
    }
    assert.notEqual(tableOf(table(6, 20), { maxColumns: 6, maxRows: 20 }), null)
  })

  test('a secret in a cell, or a column of passwords: no table', () => {
    assert.equal(tableOf('| Dienst | Passwort |\n|---|---|\n| Mail | blaueWiese |'), null)
    assert.equal(tableOf('| Dienst | Wert |\n|---|---|\n| GitHub | ghp_abcdefghijklmnopqrstuvwxyz0123456789 |'), null)
    assert.equal(tableOf('| Feld | Wert |\n|---|---|\n| **Pass**wort | blaueWiese |'), null, 'also when marks part the name')
  })

  test('large and odd answers cost nothing', () => {
    const start = Date.now()
    tableOf('|'.repeat(150_000))
    tableOf('| a | b |\n'.repeat(15_000))
    tableOf('`'.repeat(150_000) + '|')
    assert.ok(Date.now() - start < 2000)
  })
})

// ---- the context window ----

const AT = Date.parse('2026-12-27T10:00:00.000Z')
const iso = offsetS => new Date(AT + offsetS * 1000).toISOString()
const turn = (usedTokens, maxTokens, more = {}) => ({ providerThreadId: 'pt', runAttemptId: 'a1', tokenUsage: { usedTokens, maxTokens, updatedAt: iso(0) }, ...more })
const projection = more => ({ thread: { id: 't', activeProviderThreadId: 'pt' }, providerThreads: [{ id: 'pt', contextUsage: null, updatedAt: iso(0) }], providerTurns: [], ...more })

describe('context window', () => {
  test('the same percent as T3 and as the bar above the composer', () => {
    // T3: ThreadDetailsUsage.tsx over contextWindow.ts. Bar: figuresOf() in token-optimizer/service.mjs, then pct().
    const t3 = (used, max) => Math.round(Math.max(0, Math.min(100, Math.min(100, (used / max) * 100))))
    const bar = (used, max) => Math.round(Math.min(100, Math.round((used / max) * 1000) / 10))
    let apart = 0
    for (const max of [200_000, 258_400, 272_000, 1_000_000, 1_048_576]) {
      for (let used = 1; used < max * 1.05; used += 997) {
        const { percent } = contextOf(projection({ providerTurns: [turn(used, max)] }))
        assert.equal(percent, t3(used, max), `${used} of ${max}`)
        if (percent !== bar(used, max)) {
          // The bar rounds twice, so just below a half it is one higher than T3 (84.46 -> 84.5 -> 85).
          const rest = ((used / max) * 100) % 1
          assert.ok(rest >= 0.449 && rest < 0.5, `${used} of ${max}`)
          apart++
        }
      }
    }
    assert.ok(apart > 0)
  })

  test('the newest report of the active provider thread, without rewound runs', () => {
    const p = projection({
      runs: [{ id: 'r1', status: 'completed' }, { id: 'r2', status: 'rolled_back' }],
      attempts: [{ id: 'a1', runId: 'r1' }, { id: 'a2', runId: 'r2' }],
      providerTurns: [
        turn(50_000, 100_000, { tokenUsage: { usedTokens: 50_000, maxTokens: 100_000, updatedAt: iso(10) } }),
        turn(20_000, 100_000),
        turn(90_000, 100_000, { providerThreadId: 'before-the-switch', tokenUsage: { usedTokens: 90_000, maxTokens: 100_000, updatedAt: iso(30) } }),
        turn(80_000, 100_000, { runAttemptId: 'a2', tokenUsage: { usedTokens: 80_000, maxTokens: 100_000, updatedAt: iso(20) } }),
        { providerThreadId: 'pt', runAttemptId: 'a1' },
      ],
    })
    assert.deepEqual(contextOf(p), { percent: 50, usedTokens: 50_000, maxTokens: 100_000 })
  })

  test('agents that report it on the provider thread only', () => {
    const p = projection({ providerThreads: [{ id: 'pt', contextUsage: { usedTokens: 30, maxTokens: 120 }, updatedAt: iso(0) }] })
    assert.equal(contextOf(p).percent, 25)
  })

  test('after a compaction what is left, unless a newer report is there', () => {
    const compaction = (completedAt, more = {}) => ({ type: 'compaction', status: 'completed', afterTokenCount: 10_000, completedAt, ...more })
    const providerTurns = [turn(90_000, 100_000)]
    assert.equal(contextOf(projection({ providerTurns, turnItems: [compaction(iso(5))] })).percent, 10)
    assert.equal(contextOf(projection({ providerTurns, turnItems: [compaction(iso(-5))] })).percent, 90)
    assert.equal(contextOf(projection({ providerTurns, turnItems: [compaction(iso(5), { providerThreadId: 'old' })] })).percent, 90)
    assert.equal(contextOf(projection({ providerTurns, turnItems: [compaction(iso(5), { afterTokenCount: null })] })), null, 'the old value describes a context that is gone')
  })

  test('unknown is null', () => {
    for (const p of [null, {}, projection({}), projection({ providerTurns: [turn(5000, null)] }), projection({ providerTurns: [turn(0, 1000)] }), projection({ providerTurns: [turn(5000, 0)] })]) assert.equal(contextOf(p), null)
  })
})

// ---- limits ----

const HOUR = 3_600_000
const win = (id, kind, label, usedPercent, resetsIn = 2 * HOUR, windowDurationMins = kind === 'session' ? 300 : 10_080) => ({
  id, kind, label, usedPercent, ...(resetsIn === null ? {} : { resetsAt: new Date(AT + resetsIn).toISOString() }), ...(windowDurationMins ? { windowDurationMins } : {}),
})
const provider = (instanceId, driver, windows, more = {}) => ({
  instanceId, driver, displayName: driver, enabled: true, installed: true, models: [],
  auth: { status: 'authenticated', email: 'someone@example.org' }, runtimePaths: { homePath: 'C:/Users/someone/.codex' },
  usageLimits: { checkedAt: iso(-60), windows, credentialFingerprint: 'abc' }, ...more,
})
const read = (providers, o = {}) => limitsOf({ providers }, { now: AT, ...o })
const CLAUDE = [win('five_hour', 'session', 'Session', 41.4), win('seven_day', 'weekly', 'Weekly', 84), win('seven_day_fable', 'weekly', 'Weekly · Fable', 99), win('monthly_spend', 'monthly', 'Monthly spend', 5, null, null)]
const AGY = [win('gemini-5h', 'session', 'Gemini Models · 5-hour', 10), win('gemini-weekly', 'weekly', 'Gemini Models · Weekly', 20), win('3p-5h', 'session', 'Claude and GPT Models · 5-hour', 70), win('3p-weekly', 'weekly', 'Claude and GPT Models · Weekly', 80)]

describe('usage limits', () => {
  test('Claude: five hours and week, not the ones of a single model or of extra credits', () => {
    const [claude] = read([provider('claudeAgent', 'claudeAgent', CLAUDE)], { instanceId: 'claudeAgent', model: 'claude-fable-5' })
    assert.deepEqual(claude, {
      instanceId: 'claudeAgent', driver: 'claudeAgent', provider: 'Claude', account: null, checkedAt: AT - 60_000,
      windows: [
        { kind: 'hours', hours: 5, label: null, group: null, percent: 41, resetsAt: AT + 2 * HOUR, minutes: 300, elapsed: 0.6 },
        { kind: 'week', hours: null, label: null, group: null, percent: 84, resetsAt: AT + 2 * HOUR, minutes: 10_080, elapsed: 166 / 168 },
      ],
    })
  })

  test('the limits of the thread\'s own provider and account', () => {
    const providers = [
      provider('claudeAgent', 'claudeAgent', CLAUDE, { displayName: 'Claude' }),
      provider('claude_work', 'claudeAgent', [win('five_hour', 'session', 'Session', 7)], { displayName: 'Arbeit' }),
      provider('claude_mail', 'claudeAgent', [win('five_hour', 'session', 'Session', 8)], { displayName: 'someone@example.org' }),
      provider('codex', 'codex', [win('primary', 'session', 'Session', 55)]),
    ]
    const of = instanceId => read(providers, { instanceId, model: 'x' })
    assert.deepEqual(of('claude_work').map(a => [a.provider, a.account, a.windows[0].percent]), [['Claude', 'Arbeit', 7]])
    assert.deepEqual(of('claude_mail').map(a => [a.provider, a.account, a.windows[0].percent]), [['Claude', null, 8]], 'no mail address')
    assert.deepEqual(of('codex').map(a => [a.provider, a.account, a.windows[0].percent]), [['Codex', null, 55]])
    assert.deepEqual(of('cursor'), [])
    assert.equal(read(providers).length, 4, 'the overview has them all')
  })

  test('Antigravity: the group of the model, also behind the name of the default', () => {
    const models = [{ slug: 'gemini-3.5-pro', aliases: ['default'] }, { slug: 'claude-opus-5-5' }]
    const providers = [provider('antigravity', 'antigravity', AGY, { models })]
    const of = model => read(providers, { instanceId: 'antigravity', model }).flatMap(a => a.windows.map(w => [w.group, w.kind, w.percent]))
    const gemini = [['Gemini', 'hours', 10], ['Gemini', 'week', 20]]
    const shared = [['Claude and GPT', 'hours', 70], ['Claude and GPT', 'week', 80]]
    assert.deepEqual(of('gemini-3-flash'), gemini)
    assert.deepEqual(of('default'), gemini)
    assert.deepEqual(of('claude-opus-5-5'), shared)
    assert.deepEqual(of('gpt-oss-120b'), shared)
    assert.deepEqual(of('something-new'), [], 'which group it draws on would be a guess')
    assert.equal(of(null).length, 4, 'the overview shows both groups')
  })

  test('names: five hours, week, and the month of Codex\' free plan', () => {
    const month = read([provider('codex', 'codex', [win('primary', 'monthly', 'Monthly', 30, 48 * HOUR, 43_200)])])[0].windows[0]
    assert.equal(limitName('de', month), 'Monatslimit')
    assert.equal(limitName('en', month), 'Monthly limit')
    const [five, week] = read([provider('claudeAgent', 'claudeAgent', CLAUDE)])[0].windows
    assert.deepEqual([limitName('de', five), limitName('de', week)], ['5-Stunden-Limit', 'Wochenlimit'])
    assert.deepEqual([limitName('en', five), limitName('en', week)], ['5-hour limit', 'Weekly limit'])
    const other = read([provider('acp', 'acpRegistry', [win('burst', 'other', 'Burst', 3, null, null), win('d', 'other', 'Tag', 4, null, 1440)])])[0].windows
    assert.deepEqual(other.map(w => limitName('de', w)), ['Tageslimit', 'Limit Burst'])
  })

  test('Codex: the credit cap only for a plan without windows', () => {
    const cap = win('individual', 'monthly', 'Monthly credit limit', 60, 48 * HOUR, null)
    assert.deepEqual(read([provider('codex', 'codex', [win('primary', 'session', 'Session', 5), cap])])[0].windows.map(w => w.percent), [5])
    assert.deepEqual(read([provider('codex', 'codex', [cap])])[0].windows.map(w => [w.kind, w.percent]), [['month', 60]])
  })

  test('the percent of the bar above the composer, and T3\'s but for an exact half', () => {
    for (let tenth = 0; tenth <= 1000; tenth++) {
      const used = tenth / 10
      const { percent } = read([provider('codex', 'codex', [win('primary', 'session', 'Session', used)])])[0].windows[0]
      assert.equal(percent, Math.round(used))
      const t3 = 100 - Math.round(100 - used)
      assert.equal(percent - t3, tenth % 10 === 5 ? 1 : 0, `${used}`)
    }
  })

  test('no number, a time that is over, or a provider that is off: no line', () => {
    assert.deepEqual(read([provider('codex', 'codex', [{ ...win('primary', 'session', 'Session', 0), usedPercent: null }, win('secondary', 'weekly', 'Weekly', 90, -1000)])]), [])
    assert.deepEqual(read([provider('codex', 'codex', [win('primary', 'session', 'Session', 1)], { enabled: false }), provider('c2', 'codex', [], {}), { instanceId: 'c3', driver: 'codex' }]), [])
    assert.equal(read([provider('antigravity', 'antigravity', [win('gemini-5h', 'session', 'Gemini Models · 5-hour', 0, null)])])[0].windows[0].elapsed, null, 'not started yet: a value without a time')
    for (const config of [null, {}, { providers: 'x' }, { providers: [null] }]) assert.deepEqual(limitsOf(config), [])
  })

  test('nothing private comes out', () => {
    const out = JSON.stringify(read([provider('claudeAgent', 'claudeAgent', CLAUDE), provider('codex', 'codex', [win('x', 'other', 'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789', 5)], { displayName: 'x@example.org' }), provider('antigravity', 'antigravity', AGY)]))
    assert.doesNotMatch(out, /@|Users|fingerprint|abc|ghp_/)
  })

  test('when to ask again: older than five minutes, or a window that started anew', () => {
    const at = (checkedAt, windows = [win('primary', 'session', 'Session', 1)], more = {}) => ({ providers: [provider('codex', 'codex', windows, { usageLimits: { checkedAt, windows, ...more } })] })
    const stale = (config, o) => limitsStale(config, { now: AT, ...o })
    assert.equal(stale(at(iso(-299))), false)
    assert.equal(stale(at(iso(-301))), true)
    assert.equal(stale(at('odd')), true)
    assert.equal(stale(at(iso(-10), [win('primary', 'session', 'Session', 1, -1000)])), true)
    assert.equal(stale(at(iso(-9999), [], { needsUsageAccess: true })), false)
    assert.equal(stale(at(iso(-9999), [], { unavailable: { reason: 'unsupported' } })), false)
    assert.equal(stale(at(iso(-9999)), { instanceId: 'claudeAgent' }), false, 'another provider\'s age does not matter')
    assert.equal(stale({}), false)
  })
})
