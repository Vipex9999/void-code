// Copies the parts of Token Optimizer that Claude Code needs into void/features/token-optimizer/plugin.
// Void Code ships this copy and never updates it from the original; our fixes go straight into the copy.
//   node tools/vendor-token-optimizer.mjs <plugin folder> <upstream commit>
// <plugin folder> is an installed copy (~/.claude/plugins/cache/<marketplace>/token-optimizer/<version>)
// or a checkout of github.com/alexgreensh/token-optimizer.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = path.resolve(process.argv[2] ?? '')
const COMMIT = process.argv[3] ?? ''
const DEST = path.join(ROOT, 'void/features/token-optimizer/plugin')
if (!fs.existsSync(path.join(SOURCE, '.claude-plugin/plugin.json'))) throw new Error(`No Token Optimizer plugin in ${SOURCE}`)
if (!/^[0-9a-f]{40}$/.test(COMMIT)) throw new Error('Name the upstream commit (40 hex characters).')

// Only what Claude Code loads: manifest, hooks, skills, commands and the band module the hooks register.
const KEEP = [
  '.claude-plugin/plugin.json',
  'hooks',
  'skills',
  'commands',
  'desktop/token-optimizer-desktop/src',
  'desktop/token-optimizer-desktop/hooks',
  'desktop/token-optimizer-desktop/types',
  'desktop/token-optimizer-desktop/package.json',
  'LICENSE',
  'LICENSE-SMALL-BUSINESS.md',
  'README.md',
  'PRIVACY.md',
  'SECURITY.md',
]
const SKIP_DIRS = new Set(['__pycache__', 'node_modules', 'tests', 'test', '.in_use'])
// Pictures and videos for the original's README; nothing in the plugin loads them.
const skipFile = rel => /\.pyc$/.test(rel) || /^skills\/token-optimizer\/assets\/[^/]+\.(gif|mp4|png|svg)$/.test(rel) || rel === 'skills/token-optimizer/assets/fleet-demo.html'

fs.rmSync(DEST, { recursive: true, force: true })
let files = 0
let bytes = 0
function copy(rel) {
  const from = path.join(SOURCE, rel)
  const st = fs.statSync(from)
  if (st.isDirectory()) {
    for (const name of fs.readdirSync(from)) if (!SKIP_DIRS.has(name)) copy(`${rel}/${name}`)
    return
  }
  if (skipFile(rel)) return
  const to = path.join(DEST, rel)
  fs.mkdirSync(path.dirname(to), { recursive: true })
  fs.copyFileSync(from, to)
  files++
  bytes += st.size
}
for (const rel of KEEP) copy(rel)

const manifest = JSON.parse(fs.readFileSync(path.join(DEST, '.claude-plugin/plugin.json'), 'utf8'))
fs.writeFileSync(path.join(DEST, 'VENDOR.json'), JSON.stringify({
  upstream: 'https://github.com/alexgreensh/token-optimizer',
  commit: COMMIT,
  version: manifest.version,
  copied: new Date().toISOString().slice(0, 10),
}, null, 2) + '\n')
console.log(`Token Optimizer ${manifest.version}: ${files} files, ${(bytes / 1e6).toFixed(1)} MB in ${path.relative(ROOT, DEST)}`)
