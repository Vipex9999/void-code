// Cloud Sync: the lists of the server (void/web/apps/server/src/cloudsync/VoidSyncTables.ts) together with the folders
// of a package (void/features/cloud-sync/lib/paths.mjs). Each side has its own tests; here they have to agree.
//   node --test void/tests/cloud-sync-export.test.mjs
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createFolderMap, PATH_TABLES } from '../features/cloud-sync/lib/paths.mjs'
import { VOID_SYNC_NEVER, VOID_SYNC_PROJECT_COLUMNS, VOID_SYNC_PROJECTS, VOID_SYNC_TABLES, voidSyncCleanRow, voidSyncContent } from '../web/apps/server/src/cloudsync/VoidSyncTables.ts'

const { COLUMNS, TRANSCRIPTS } = createRequire(import.meta.url)('../desktop/move-db.cjs')
const V2 = 'orchestration_v2_projection_'
const listed = new Map(VOID_SYNC_TABLES.map(entry => [entry.table, entry]))

/** The rows of one thread on a PC, with its folders at every place that is known to hold one. */
const rows = ({ folder, worktree, claude, slash }) => [
  [`${V2}threads`, { thread_id: 't1', payload_json: JSON.stringify({ id: 't1', title: 'Shop', worktreePath: worktree ?? null }) }],
  [`${V2}runs`, { thread_id: 't1', run_id: 'r1', payload_json: JSON.stringify({ id: 'r1', threadId: 't1', status: 'completed',
    ...(worktree && { workspacePreparation: { worktreePath: worktree } }) }) }],
  [`${V2}checkpoint_scopes`, { thread_id: 't1', scope_id: 's1', payload_json: JSON.stringify({ id: 's1', threadId: 't1', cwd: worktree ?? folder }) }],
  [`${V2}subagents`, { thread_id: 't1', subagent_id: 'a1', payload_json: JSON.stringify({ id: 'a1', threadId: 't1', status: 'completed', result: 'done',
    workflow: { runHandles: { transcriptDir: [claude, 's1', 'subagents'].join(slash), scriptPath: [claude, 's1', 'flow.mjs'].join(slash) } } }) }],
  [`${V2}turn_items`, { thread_id: 't1', turn_item_id: 'i1', payload_json: JSON.stringify({ id: 'i1', threadId: 't1', type: 'dynamic_tool', status: 'completed',
    output: { taskId: 'w1', transcriptDir: [claude, 's1', 'subagents'].join(slash), scriptPath: [claude, 's1', 'flow.mjs'].join(slash) } }) }],
]
const PCS = [
  { folder: 'C:\\Users\\Jörg Müller\\Projekte\\Shop', worktree: 'C:\\Users\\Jörg Müller\\.void\\worktrees\\shop\\t3-1', claude: 'C:\\Users\\Jörg Müller\\.claude\\projects\\shop-a', slash: '\\' },
  { folder: '/home/jo/shop', claude: '/home/jo/.claude/projects/shop-b', slash: '/' },
]
const pack = pc => {
  const map = createFolderMap({ folder: pc.folder, former: pc.worktree ? [pc.worktree] : [], claude: [pc.claude] })
  return rows(pc).map(([table, row]) => {
    const clean = voidSyncCleanRow(table, row, { keepsFolder: false, limits: new Map() })
    return { table, row: map.toPackage(table, clean.row), content: voidSyncContent(table, clean.payload) }
  })
}

test('a thread makes the same package on two PCs that keep it in different folders', () => {
  const [windows, linux] = PCS.map(pack)
  assert.deepEqual(windows, linux)
  const text = JSON.stringify(windows)
  for (const { folder, worktree, claude } of PCS) for (const path of [folder, worktree, claude].filter(Boolean)) assert.ok(!text.includes(JSON.stringify(path).slice(1, -1)), path)
  assert.match(text, /<void-cloud-sync>\/folder/)
  assert.match(text, /<void-cloud-sync>\/claude\/s1\/subagents/)
})

test('no folder of a PC counts for the fingerprint', () => {
  for (const [table, column, kind] of [...COLUMNS, ...TRANSCRIPTS]) {
    const entry = listed.get(table)
    if (!entry?.fields || column !== 'payload_json') continue
    for (const key of kind.keys) {
      const steps = key.slice(2).split('.')
      const payload = value => steps.reduceRight((inner, step) => ({ [step]: inner }), value)
      assert.equal(voidSyncContent(table, payload('C:\\a')), voidSyncContent(table, payload('/b')), `${table} ${key}`)
    }
  }
})

test('every table of a package that can hold a folder gets its placeholders', () => {
  const known = new Set(PATH_TABLES)
  for (const [table, column] of [...COLUMNS, ...TRANSCRIPTS]) {
    if (table === VOID_SYNC_PROJECTS) assert.ok(Object.values(VOID_SYNC_PROJECT_COLUMNS).flat().includes(column), column)
    else if (listed.has(table)) assert.ok(known.has(table) && listed.get(table).columns.includes(column), `${table}.${column}`)
    else assert.ok(VOID_SYNC_NEVER.includes(table), `${table} holds folders, and nobody decided whether it travels`)
  }
})
