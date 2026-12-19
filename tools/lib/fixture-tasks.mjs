// The smoke test's thread gets an agent's task list, as a Claude thread leaves it: the list itself (a todo_list plan
// and its turn item) and the tool calls that filled it (TaskCreate, TaskUpdate). The window should show the list above
// the composer only: no grey list row and no TaskCreate rows in the chat (V1, V2). Written into the test copy's own
// database, which is a copy of the seed; the seed stays as it is.
import { DatabaseSync } from 'node:sqlite'

export const TASK_THREAD = 'launch-check-thread'

const AT = '2026-10-27T10:00:30.000Z'
const STEPS = [
  { id: 'task-1', text: 'Read the release notes', status: 'completed' },
  { id: 'task-2', text: 'Open the release', status: 'running' },
  { id: 'task-3', text: 'Report what opens', status: 'pending' },
]

function base(id, ordinal) {
  return {
    id, threadId: TASK_THREAD, runId: null, nodeId: null, providerThreadId: null, providerTurnId: null,
    nativeItemRef: null, parentItemId: null, ordinal, status: 'completed', title: null,
    startedAt: AT, completedAt: AT, updatedAt: AT,
  }
}

/** Adds the list after the thread's last item. Returns how many items the thread has now. */
export function addTaskList(file) {
  const db = new DatabaseSync(file)
  try {
    const last = db.prepare('SELECT COALESCE(MAX(ordinal), 0) AS n FROM orchestration_v2_turn_item_positions WHERE thread_id = ?').get(TASK_THREAD).n
    const planId = 'smoke-task-plan'
    const items = [
      { ...base('smoke-task-create', last + 1), type: 'dynamic_tool', toolName: 'TaskCreate', input: { subject: STEPS[0].text }, output: 'Task #1 created' },
      { ...base('smoke-task-update', last + 2), type: 'dynamic_tool', toolName: 'TaskUpdate', input: { taskId: '1', status: 'completed' }, output: 'Updated task #1' },
      { ...base('smoke-task-list', last + 3), type: 'todo_list', planId, steps: STEPS },
    ]
    const addItem = db.prepare(`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status, updated_at, payload_json)
      VALUES (?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, 'completed', ?, ?)`)
    const addPosition = db.prepare('INSERT INTO orchestration_v2_turn_item_positions (thread_id, turn_item_id, ordinal) VALUES (?, ?, ?)')
    for (const item of items) {
      addItem.run(item.id, TASK_THREAD, item.ordinal, item.type, AT, JSON.stringify(item))
      addPosition.run(TASK_THREAD, item.id, item.ordinal)
    }
    const plan = { id: planId, threadId: TASK_THREAD, runId: null, nodeId: 'smoke-task-node', status: 'active', kind: 'todo_list', steps: STEPS }
    db.prepare(`INSERT INTO orchestration_v2_projection_plans (plan_id, thread_id, run_id, node_id, kind, status, payload_json)
      VALUES (?, ?, NULL, ?, 'todo_list', 'active', ?)`).run(planId, TASK_THREAD, plan.nodeId, JSON.stringify(plan))
    return last + items.length
  } finally {
    db.close()
  }
}
