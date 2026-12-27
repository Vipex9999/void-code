// A small stand-in for T3 Code's repository: a version to stay on, and later commits to take over. For the tests of
// void/apply-backports.mjs and tools/t3-backport.mjs. Import ./isolate.mjs first: git then reads no settings of the user.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileNames } from '../../apply-backports.mjs'

export const LANGUAGES = ['de', 'en', 'es', 'fr', 'ja', 'ko', 'pl', 'pt-BR', 'ru', 'sv', 'zh']
export const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
export const lines = (name, n = 12) => `${Array.from({ length: n }, (_, i) => `const ${name}${i} = ${i};`).join('\n')}\n`
const MIGRATIONS = 'apps/server/src/persistence'

export function write(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name)
    if (content === null) { fs.rmSync(file); continue }
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof content === 'function' ? content(fs.readFileSync(file, 'utf8')) : content)
  }
}

/** Texts in a catalog the way T3 Code writes them. */
export const catalogs = (app, add, languages = LANGUAGES) => Object.fromEntries(languages.map(language => [
  `${app}/src/i18n/translations/${language}.json`,
  text => `${JSON.stringify({ ...JSON.parse(text ?? '{}'), ...Object.fromEntries(Object.entries(add).map(([key, value]) => [key, language === 'en' ? value : `${language}: ${value}`])) }, null, 2)}\n`,
]))
export const registry = ids => `${ids.map(([id, name]) => `import Migration${String(id).padStart(4, '0')} from "./Migrations/${String(id).padStart(3, '0')}_${name}.ts";`).join('\n')}

const migrationEntries = [
${ids.map(([id, name]) => `  [${id}, "${name}", Migration${String(id).padStart(4, '0')}],`).join('\n')}
] as const;
`

/** The repository at the version Void Code stays on. Returns { root, base, commit(files, subject) }. */
export function smallT3(root) {
  fs.mkdirSync(root, { recursive: true })
  run(root, 'init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'T3'], ['user.email', 't3@localhost'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false']]) run(root, 'config', key, value)
  const empty = Object.fromEntries(['apps/web', 'apps/desktop'].flatMap(app => Object.entries(catalogs(app, { hello: 'Hello' })).map(([file, make]) => [file, make()])))
  write(root, {
    '.gitattributes': '* text=auto eol=lf\n',
    '.gitignore': 'node_modules\nbuild/\n',
    '.repos/effect/README': 'reference\n',
    'package.json': '{ "engines": { "node": "26.14.0" } }\n',
    'pnpm-lock.yaml': 'lock\n',
    'apps/server/src/run.ts': lines('run'),
    'apps/server/src/run.test.ts': lines('runTest'),
    'apps/server/src/old.ts': lines('old', 3),
    'apps/web/src/page.tsx': lines('page'),
    'apps/mobile/src/phone.ts': lines('phone'),
    'docs/run.md': 'How it runs\n',
    'native/resource-monitor/src/main.rs': 'fn main() {}\n',
    [`${MIGRATIONS}/Migrations.ts`]: registry([[134, 'Before'], [135, 'Last']]),
    [`${MIGRATIONS}/Migrations/134_Before.ts`]: 'export default 1;\n',
    [`${MIGRATIONS}/Migrations/135_Last.ts`]: 'export default 1;\n',
    ...empty,
  })
  const commit = (files, subject) => {
    write(root, files)
    run(root, 'add', '-A')
    run(root, 'commit', '-q', '-m', subject)
    return run(root, 'rev-parse', 'HEAD')
  }
  return { root, base: commit({}, 'feat: the version'), commit }
}

/** An empty list on a base, as void/backports has it. */
export function emptyList(dir, base, watch) {
  write(dir, { 'backports.json': `${JSON.stringify({ base: { tag: 'v0.1.16', commit: base }, ...(watch ? { watch } : {}), patches: [] }, null, 2)}\n`, LICENSE: 'MIT\n' })
  return dir
}

/** Puts an entry with its files into a list by hand. */
export function addEntry(dir, entry, { code, tests, texts } = {}) {
  const file = path.join(dir, 'backports.json')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  const full = { pr: 1, commit: 'a'.repeat(40), kind: 'fix', title: 'fix: it', why: 'It works.', needs: [], adapted: false, testFiles: [], tests: tests ? 'own' : 'none', ...entry }
  data.patches.push(full)
  const names = fileNames(full)
  write(dir, { 'backports.json': JSON.stringify(data), ...(code ? { [names.code]: code } : {}), ...(tests ? { [names.tests]: tests } : {}), ...(texts ? { [names.texts]: JSON.stringify(texts) } : {}) })
  return full
}
