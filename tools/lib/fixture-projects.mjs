// The smoke test's start screen (V11) needs a new thread with each kind of model, but a test copy has no provider set
// up, and T3 Code then offers no other model in the picker. So the copy gets three more projects whose default model
// is Claude, Gemini and another one; a new thread in each starts with that model. Written into the test copy's own
// database, which is a copy of the seed; the seed stays as it is. Older than the seed's project, so the index still
// opens that one.
import { DatabaseSync } from 'node:sqlite'

export const START_PROJECTS = [
  { id: 'start-claude', title: 'Start Claude', model: { instanceId: 'claudeAgent', model: 'claude-opus-5-5' }, kind: 'clawd' },
  { id: 'start-gemini', title: 'Start Gemini', model: { instanceId: 'codex', model: 'gemini-3-pro' }, kind: 'funkel' },
  { id: 'start-other', title: 'Start Kimi', model: { instanceId: 'codex', model: 'kimi-k3' }, kind: 'voidf' },
]

/** Adds the projects next to the seed's own, with the same settings apart from name, folder and default model. */
export function addStartProjects(file) {
  const db = new DatabaseSync(file)
  try {
    const seed = db.prepare('SELECT * FROM projection_projects ORDER BY updated_at DESC LIMIT 1').get()
    if (!seed) throw new Error('the seed has no project')
    const columns = Object.keys(seed)
    const insert = db.prepare(`INSERT INTO projection_projects (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
    START_PROJECTS.forEach((p, i) => {
      const at = `2026-10-01T10:0${i}:00.000Z`
      const row = { ...seed, project_id: p.id, title: p.title, workspace_root: `${seed.workspace_root}-${p.id}`, created_at: at, updated_at: at, default_model_selection_json: JSON.stringify(p.model) }
      insert.run(...columns.map(c => row[c]))
    })
  } finally {
    db.close()
  }
}
