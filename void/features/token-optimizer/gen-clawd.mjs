// Build step (apply-dist.mjs runs it in the copy that goes into the app): draws every Clawd picture the bar
// can show, from clawd.ts and icons.ts of the Token Optimizer copy in ./plugin, into ./clawd.json
// (pose x mood x light/dark, plus the band's line icons).
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const POSES = ['wake', 'idle', 'think', 'read', 'type', 'lift', 'ask', 'write', 'compact', 'done', 'stop', 'error', 'cold', 'sleep']
const MOODS = ['calm', 'worried', 'panic']

export default async function drawClawd(featureDir) {
  const src = path.join(featureDir, 'plugin', 'desktop', 'token-optimizer-desktop', 'src')
  const clawd = await import(pathToFileURL(path.join(src, 'clawd.ts')).href)
  const out = {}
  for (const [name, palette] of [['light', clawd.LIGHT], ['dark', clawd.DARK]]) {
    for (const pose of POSES) {
      for (const mood of MOODS) out[`${name}-${pose}-${mood}`] = clawd.clawdSvg(pose, mood, { animate: true, palette, fadeIn: true })
    }
  }
  // The band's small line icons, drawn in the text colour so the bar can tint them.
  const icons = await import(pathToFileURL(path.join(src, 'icons.ts')).href)
  for (const name of Object.keys(icons.ICONS)) out[`icon-${name}`] = icons.iconSvg(name, 'currentColor')
  fs.writeFileSync(path.join(featureDir, 'clawd.json'), JSON.stringify(out))
  return Object.keys(out).length
}
