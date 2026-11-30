// Draws every Clawd picture the bar can show, from the clawd.ts of the Token Optimizer plugin installed
// on this machine, into <T3 home>/void/clawd.json (pose x mood x light/dark). The pictures are never shipped.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'

const t3 = process.env.T3CODE_HOME && path.isAbsolute(process.env.T3CODE_HOME) ? process.env.T3CODE_HOME : path.join(os.homedir(), '.t3')
const claude = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
export const clawdFile = path.join(t3, 'void', 'clawd.json')

export async function drawClawd() {
const registry = JSON.parse(fs.readFileSync(path.join(claude, 'plugins', 'installed_plugins.json'), 'utf8'))
const install = registry.plugins['token-optimizer@alexgreensh-token-optimizer']?.[0]?.installPath
if (!install) throw new Error('Token Optimizer is not installed as a plugin.')
const clawd = await import(pathToFileURL(path.join(install, 'desktop', 'token-optimizer-desktop', 'src', 'clawd.ts')).href)
const POSES = ['wake', 'idle', 'think', 'read', 'type', 'lift', 'ask', 'write', 'compact', 'done', 'stop', 'error', 'cold', 'sleep']
const MOODS = ['calm', 'worried', 'panic']
const out = {}
for (const [name, palette] of [['light', clawd.LIGHT], ['dark', clawd.DARK]]) {
  for (const pose of POSES) {
    for (const mood of MOODS) out[`${name}-${pose}-${mood}`] = clawd.clawdSvg(pose, mood, { animate: true, palette, fadeIn: true })
  }
}
// The band's small line icons, drawn in the text colour so the bar can tint them.
const icons = await import(pathToFileURL(path.join(install, 'desktop', 'token-optimizer-desktop', 'src', 'icons.ts')).href)
for (const name of Object.keys(icons.ICONS)) out[`icon-${name}`] = icons.iconSvg(name, 'currentColor')
fs.mkdirSync(path.dirname(clawdFile), { recursive: true })
fs.writeFileSync(clawdFile, JSON.stringify(out))
}
