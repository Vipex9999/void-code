// Whether a change to the settings menu lost a setting: compares the rows of two smoke test runs (settings-rows.json,
// tools/lib/settings-rows.mjs), no matter which page shows them. Several rows can have the same title, so it compares
// how often each one is there. A version in a title (About) is different in every release and does not count. Section
// titles are information only.
//
//   node tools/compare-settings.mjs <before> <after>     each a settings-rows.json or the folder it is in
//
// Ends with 1 when a row is missing, and with 2 when the two files cannot be compared.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/** "Void Code 0.1.16-void.9" and "Version0.1.16-void.10" name the same row as in the release before. */
const withoutVersion = title => title.replace(/\s*v?\d+\.\d+\.\d+(?:-[\w.]+)?/gi, ' <version>')

/** Title → the pages it is on, one entry per row. */
function places(inventory, kind) {
  const found = new Map()
  for (const [page, titles] of Object.entries(inventory.pages)) {
    for (const title of (titles[kind] ?? []).map(withoutVersion)) found.set(title, [...(found.get(title) ?? []), page])
  }
  return found
}

function difference(before, after, kind) {
  const old = places(before, kind), now = places(after, kind)
  const gone = [], added = [], moved = []
  for (const title of [...new Set([...old.keys(), ...now.keys()])].sort((a, b) => a.localeCompare(b))) {
    const from = old.get(title) ?? [], to = now.get(title) ?? []
    const entry = { title, before: from, after: to }
    if (to.length < from.length) gone.push(entry)
    else if (to.length > from.length) added.push(entry)
    else if ([...from].sort().join() !== [...to].sort().join()) moved.push(entry)
  }
  return { gone, added, moved }
}

/** What two inventories have that the other lacks: rows, and section titles for information. */
export function compareInventories(before, after) {
  const count = inventory => Object.values(inventory.pages).reduce((n, page) => n + page.rows.length, 0)
  return { rows: difference(before, after, 'rows'), sections: difference(before, after, 'sections'), counts: { before: count(before), after: count(after) } }
}

const where = pages => pages.length ? pages.map(p => p.replace(/^\/settings\//, '')).join(', ') : 'nowhere'
const line = ({ title, before, after }) => `  ${title || '(no title)'}   ${before.length} -> ${after.length}   before: ${where(before)}   now: ${where(after)}`

export function reportText({ rows, sections, counts }) {
  const block = (title, entries) => entries.length ? [`${title} (${entries.length}):`, ...entries.map(line)] : []
  return [
    `Rows: ${counts.before} before, ${counts.after} now.`,
    ...(rows.gone.length ? [] : ['No row is missing.']),
    ...block('Missing rows', rows.gone),
    ...block('New rows', rows.added),
    ...block('On another page', rows.moved),
    ...block('Sections gone, for information', sections.gone),
    ...block('New sections, for information', sections.added),
  ].join('\n')
}

export function readInventory(file) {
  const p = fs.statSync(file).isDirectory() ? path.join(file, 'settings-rows.json') : file
  const inventory = JSON.parse(fs.readFileSync(p, 'utf8'))
  if (!inventory.pages || !Object.values(inventory.pages).some(page => page.rows?.length)) throw new Error(`${p} holds no rows`)
  return inventory
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw new Error('usage: node tools/compare-settings.mjs <before> <after>')
    const [before, after] = process.argv.slice(2).map(readInventory)
    if (before.lang !== after.lang) throw new Error(`one run was in ${before.lang}, the other in ${after.lang}`)
    const result = compareInventories(before, after)
    console.log(reportText(result))
    process.exitCode = result.rows.gone.length ? 1 : 0
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
