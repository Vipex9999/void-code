// Everything the README tour shows that is not Void Code itself: invented projects, threads, skills and the two runs
// the scripted Claude plays (tools/lib/scripted-claude.mjs). Written into the throwaway folders of one recording.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
export const MODEL = { instanceId: 'claudeAgent', model: 'claude-sonnet-5-5' }
const CODEX = { instanceId: 'codex', model: 'gpt-5.5' }
const GEMINI = { instanceId: 'antigravity', model: 'gemini-3-pro' }

// ---- the project the tour works in: a small one that really runs, tests included ----

const FILES = {
  'package.json': `${JSON.stringify({ name: 'garden-planner', version: '1.4.0', type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'README.md': '# Garden Planner\n\nBeds, plants and what they need this week.\n',
  'src/plants.js': `// What grows where, and how thirsty it is.
export const plants = [
  { name: 'Tomatoes', bed: 'South', waterEvery: 2 },
  { name: 'Basil', bed: 'Kitchen', waterEvery: 1 },
  { name: 'Lavender', bed: 'Path', waterEvery: 7 },
]
export const plant = name => plants.find(p => p.name === name)
`,
  'src/reminders.js': `import { plant } from './plants.js'

const DAY = 24 * 60 * 60 * 1000

export function reminder(name, text, at) {
  return { plant: plant(name).name, text, at }
}
`,
  'test/plants.test.js': `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { plant } from '../src/plants.js'

test('finds a plant by its name', () => assert.equal(plant('Basil').bed, 'Kitchen'))
`,
}
const WATERING = `import { plant } from './plants.js'

const DAY = 24 * 60 * 60 * 1000

/** When a plant needs water next: sooner on hot days. */
export function nextWatering(name, last, degrees = 20) {
  const days = plant(name).waterEvery
  return new Date(last.getTime() + (degrees > 28 ? Math.min(days, 1) : days) * DAY)
}
`
const WATERING_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextWatering } from '../src/reminders.js'

const monday = new Date('2027-06-07T07:00:00Z')
const day = date => date.toISOString().slice(0, 10)

test('tomatoes get water every two days', () => assert.equal(day(nextWatering('Tomatoes', monday)), '2027-06-09'))
test('and every day when it is hot', () => assert.equal(day(nextWatering('Tomatoes', monday, 31)), '2027-06-08'))
test('lavender waits a week', () => assert.equal(day(nextWatering('Lavender', monday)), '2027-06-14'))
`

/** Writes the project with one commit, so its changes show as changes. */
export function makeProject(folder) {
  for (const [file, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
    fs.writeFileSync(path.join(folder, file), content)
  }
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Garden Planner', '-c', 'user.email=garden@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: folder, stdio: 'ignore', windowsHide: true })
  git('init', '-q', '-b', 'main')
  git('config', 'core.autocrlf', 'false')
  git('add', '-A')
  git('commit', '-q', '-m', 'Beds, plants and reminders')
}

// ---- the two runs ----

export const FIRST_QUESTION = 'Where does the planner keep the plants and their reminders?'
export const QUESTION = 'Remind me when the tomatoes need water, sooner on hot days. Please test it.'
export const LONG_QUESTION = 'Write a short help page for each of the five views.'
const VIEWS = [
  ['beds', 'Beds', 'Draw a bed, name it and drag plants into it.'],
  ['plants', 'Plants', 'Every plant with its place, its water and its harvest.'],
  ['calendar', 'Calendar', 'What to sow, water and pick, week by week.'],
  ['weather', 'Weather', 'Rain and heat move the reminders by themselves.'],
  ['shopping', 'Shopping list', 'Seeds and soil that run out go here.'],
]

export const runs = folder => {
  const file = name => path.join(folder, ...name.split('/'))
  return [
    {
      match: FIRST_QUESTION.slice(0, 40),
      title: 'Water reminders',
      steps: [
        { wait: 300, tools: [{ name: 'Read', input: { file_path: file('src/plants.js') } }, { name: 'Read', input: { file_path: file('src/reminders.js') } }] },
        { wait: 300, say: 'Plants are in `src/plants.js`, each with its bed and how often it needs water. Reminders are made in `src/reminders.js`, but nothing works out **when** a plant is thirsty yet.' },
      ],
    },
    {
      match: QUESTION.slice(0, 40),
      title: 'Water reminders',
      steps: [
        { say: 'I will work out the next watering from the last one, and test it.', wait: 900, tools: [{ name: 'Edit', input: { file_path: file('src/reminders.js'), old_string: FILES['src/reminders.js'].split('export')[0], new_string: `${WATERING}\n` } }] },
        { wait: 1100, tools: [{ name: 'Write', input: { file_path: file('test/watering.test.js'), content: WATERING_TEST } }] },
        { wait: 700, tools: [{ name: 'Bash', input: { command: 'node --test', description: 'Run the tests' } }] },
        { wait: 700, say: 'The planner now knows when the tomatoes are thirsty:\n\n- **Every two days**, counted from the last time you watered them.\n- **Every day** when it is hotter than 28 °C.\n\nIt works for every plant in `src/plants.js`. All 4 tests are green.' },
      ],
    },
    {
      match: LONG_QUESTION.slice(0, 40),
      title: 'Help pages for the five views',
      steps: [
        // Slow enough to close the window and come back to it.
        ...VIEWS.map(([id, name, words], i) => ({ say: i ? undefined : 'One page per view, starting with the beds.', wait: i ? 2600 : 900, tools: [{ name: 'Write', input: { file_path: file(`help/${id}.md`), content: `# ${name}\n\n${words}\n` } }] })),
        { wait: 1500, say: 'All five help pages are written:\n\n- **Beds** and **Plants** explain the plan itself.\n- **Calendar** and **Weather** show how reminders move.\n- **Shopping list** says what runs out.\n\nThey are in the folder `help`, ready for you to read.' },
      ],
    },
    // The threads of the sidebar, should the app ask for their titles.
    ...THREADS.map(([, title, , , question, answer]) => ({ match: question, title, steps: [{ say: answer }] })),
  ]
}

// ---- the sidebar: other projects with threads of the last days ----

const PROJECTS = [
  { id: 'demo-shop', title: 'Web Shop', model: MODEL },
  { id: 'demo-recipes', title: 'Recipe Book', model: GEMINI },
  { id: 'demo-weather', title: 'Weather Station', model: CODEX },
]
// Newest first: [project, title, model, how long ago, question, answer]
const THREADS = [
  ['demo-shop', 'Invoices as PDF', MODEL, 24 * MIN, 'Customers want their invoice as a PDF. Where would you add that?', 'The order page already has everything an invoice needs. I would add a button there and build the PDF on the server.'],
  ['demo-weather', 'Read the rain sensor', CODEX, 2 * HOUR, 'The rain sensor always reports zero. Can you find out why?', 'The sensor counts in tenths of a millimetre, and the value was rounded down before it was summed up.'],
  ['garden', 'Drag plants between beds', MODEL, 5 * HOUR, 'Let me drag a plant from one bed to another.', 'Plants can be dragged between beds now, also with the keyboard.'],
  ['demo-recipes', 'Repair the search', GEMINI, 9 * HOUR, 'Searching for "crème" finds nothing.', 'The search now ignores accents, so "creme" and "crème" find the same recipes.'],
  ['demo-shop', 'Faster product page', MODEL, 26 * HOUR, 'The product page takes three seconds to load.', 'The pictures were sent in full size. With smaller ones the page is there in under a second.'],
  ['demo-weather', 'Chart for the last week', CODEX, 2 * DAY, 'Show temperature and rain of the last seven days.', 'The start page has a chart with both now.'],
]

/** Fills the test copy's own database: the seed's project becomes Garden Planner, its two threads and four more. */
export function fillDatabase(file, { folder, projectsFolder, now = Date.now() }) {
  const db = new DatabaseSync(file)
  const put = (table, row) => db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
  const one = (table, where) => db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get()
  try {
    db.exec('BEGIN')
    const project = one('projection_projects', '1 = 1')
    const thread = one('orchestration_v2_projection_threads', "thread_id = 'launch-check-thread'")
    const legacy = one('projection_threads', "thread_id = 'launch-check-thread'")
    const message = one('orchestration_v2_projection_messages', "message_id = 'launch-check-user'")
    const answer = one('orchestration_v2_projection_messages', "message_id = 'launch-check-assistant'")
    const items = ['user', 'assistant'].map(who => one('orchestration_v2_projection_turn_items', `turn_item_id = 'migration:v1:turn-item:launch-check-${who}'`))
    const imported = one('orchestration_v2_legacy_imports', "thread_id = 'launch-check-thread'")
    if (![project, thread, legacy, message, answer, ...items, imported].every(Boolean)) throw new Error('the seed looks different: tools/lib/tour-demo.mjs')
    for (const table of ['projection_threads', 'projection_thread_messages', 'orchestration_v2_projection_threads', 'orchestration_v2_projection_messages', 'orchestration_v2_projection_turn_items', 'orchestration_v2_turn_item_positions', 'orchestration_v2_legacy_imports', 'orchestration_events', 'projection_projects']) db.exec(`DELETE FROM ${table}`)

    const iso = ago => new Date(now - ago).toISOString()
    put('projection_projects', { ...project, title: 'Garden Planner', workspace_root: folder, default_model_selection_json: JSON.stringify(MODEL), created_at: iso(30 * DAY), updated_at: iso(MIN) })
    PROJECTS.forEach((p, i) => {
      const root = path.join(projectsFolder, p.title)
      fs.mkdirSync(root, { recursive: true })
      put('projection_projects', { ...project, project_id: p.id, title: p.title, workspace_root: root, default_model_selection_json: JSON.stringify(p.model), created_at: iso(40 * DAY), updated_at: iso((i + 2) * HOUR) })
    })
    THREADS.forEach(([where, title, model, ago, question, said], i) => {
      const id = `demo-thread-${i + 1}`, projectId = where === 'garden' ? project.project_id : where
      const asked = iso(ago + 4 * MIN), done = iso(ago)
      const ids = { user: `${id}-user`, assistant: `${id}-assistant` }
      const payload = { ...JSON.parse(thread.payload_json), id, projectId, title, providerInstanceId: model.instanceId, modelSelection: model, lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, createdAt: asked, updatedAt: done, autoSettleDisabledAt: asked, lastVisitedAt: iso(0) }
      put('orchestration_v2_projection_threads', { ...thread, thread_id: id, project_id: projectId, title, default_provider: model.instanceId, provider_instance_id: model.instanceId, created_at: asked, updated_at: done, payload_json: JSON.stringify(payload) })
      put('projection_threads', { ...legacy, thread_id: id, project_id: projectId, title, latest_turn_id: `${id}-turn`, created_at: asked, updated_at: done, latest_user_message_at: asked, model_selection_json: JSON.stringify(model), auto_settle_disabled_at: asked })
      put('orchestration_v2_legacy_imports', { ...imported, thread_id: id, source_updated_at: done, shell_imported_at: done, transcript_imported_at: done })
      for (const [n, [who, row, words, at]] of [['user', message, question, asked], ['assistant', answer, said, done]].entries()) {
        put('orchestration_v2_projection_messages', { ...row, message_id: ids[who], thread_id: id, created_at: at, updated_at: at, payload_json: JSON.stringify({ ...JSON.parse(row.payload_json), id: ids[who], threadId: id, text: words, createdAt: at, updatedAt: at }) })
        const item = items[n], itemId = `demo-item-${id}-${who}`
        put('orchestration_v2_projection_turn_items', { ...item, turn_item_id: itemId, thread_id: id, updated_at: at, payload_json: JSON.stringify({ ...JSON.parse(item.payload_json), id: itemId, threadId: id, messageId: ids[who], text: words, startedAt: at, completedAt: at, updatedAt: at }) })
        put('orchestration_v2_turn_item_positions', { thread_id: id, turn_item_id: itemId, ordinal: n + 1 })
      }
    })
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}
export const FIRST_THREAD = THREADS[0][1]
/** A thread in Garden Planner: from there a new one starts in the same project. */
export const GARDEN_THREAD = THREADS.find(([where]) => where === 'garden')[1]

// ---- skills, and how often Claude used them ----

// [name, what it does, uses, days since the last one, where]
const SKILLS = [
  ['release-notes', 'Turn the commits since the last version into notes people understand. Use it before a release.', 41, 0.2, 'library'],
  ['database-migration', 'Plan, write and test a migration, with the way back. Use it when a table changes.', 27, 1, 'library'],
  ['api-tests', 'Write tests for an endpoint: the good case, wrong input and missing rights.', 63, 0.1, 'library'],
  ['accessibility-check', 'Check a page for contrast, keyboard and screen readers, and fix what is missing.', 18, 3, 'library'],
  ['invoice-layout', 'Lay out invoices and other printed pages, with page breaks and totals.', 9, 6, 'claude'],
  ['bug-report', 'Turn a vague report into steps, the cause and a test that fails.', 34, 0.5, 'library'],
  ['old-build-script', 'Steps for the build before the move to Vite.', 0, 0, 'library'],
]

/** Writes the skills, and session files in which Claude used them: Void Code counts the uses itself. */
export function makeSkills({ home, claude, now = Date.now() }) {
  const lines = []
  for (const [name, description, uses, last, where] of SKILLS) {
    const folder = path.join(where === 'library' ? path.join(home, '.agents', 'skills') : path.join(claude, 'skills'), name)
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\n${description}\n`)
    if (where === 'library') {
      // As Void Code links a skill of its library to Claude.
      fs.mkdirSync(path.join(claude, 'skills'), { recursive: true })
      fs.symlinkSync(folder, path.join(claude, 'skills', name), 'junction')
    }
    for (let i = 0; i < uses; i++) {
      lines.push(JSON.stringify({ type: 'assistant', timestamp: new Date(now - last * DAY - i * 7 * HOUR).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: `demo-${name}-${i}`, name: 'Skill', input: { skill: name } }] } }))
    }
  }
  const sessions = path.join(claude, 'projects', 'demo')
  fs.mkdirSync(sessions, { recursive: true })
  fs.writeFileSync(path.join(sessions, '00000000-0000-4000-8000-000000000001.jsonl'), `${lines.join('\n')}\n`)
}

/** The usage limits the bar shows: a plan's figures cannot come from a script, so they are part of the demo data. */
export const demoLimits = now => ({
  kind: 'limits', family: 'claude', source: 'claude', checkedAt: now,
  windows: [
    { id: 'fiveHour', kind: 'session', mins: 300, pct: 38, resetsAt: now + 2.4 * HOUR },
    { id: 'week', kind: 'weekly', mins: 10080, pct: 54, resetsAt: now + 3 * DAY },
  ],
})
