// Stands in for void/extensions/registrations.cjs in the move's own tests: the same interface, on four files.
const fs = require('node:fs')
const path = require('node:path')

exports.rewriteRegistrations = ({ home, from, to, oldExe, newExe, save }) => {
  const changed = []
  const files = [['.claude', 'settings.json'], ['.claude', 'plugins', 'known_marketplaces.json'], ['.codex', 'config.toml'], ['.gemini', 'config', 'mcp_config.json']]
  const escaped = p => JSON.stringify(p).slice(1, -1)
  for (const parts of files) {
    const file = path.join(home, ...parts)
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8')
    const next = text.replaceAll(escaped(path.join(from, 'void')), escaped(path.join(to, 'void'))).replaceAll(escaped(oldExe), escaped(newExe))
    if (next === text) continue
    if (process.env.VOID_MOVE_TEST_REGISTRATIONS_BROKEN && changed.length) throw new Error('cannot read this file')
    save(file)
    fs.writeFileSync(file, next)
    changed.push(file)
  }
  return { changed }
}
