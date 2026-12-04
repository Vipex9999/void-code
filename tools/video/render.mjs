// Cuts one README video into an animated WebP (60 fps, full colour; GitHub shows it like a GIF, at about half the size).
//   cd tools/video && npm ci && node render.mjs ComputerUse ../../build/cu ../../assets/computer-use.webp
// The recordings in <dir> (*.mp4) and the app icon are copied to public/, Remotion renders build/<id>.mp4, ffmpeg makes
// the WebP. Needs ffmpeg (with libwebp) on PATH.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const [id, recordings, target] = process.argv.slice(2)
if (!id || !recordings || !target) throw new Error('usage: node render.mjs <composition> <recordings dir> <out.webp>')

const pub = path.join(HERE, 'public')
fs.mkdirSync(pub, { recursive: true })
for (const file of fs.readdirSync(path.resolve(recordings)).filter(f => f.endsWith('.mp4'))) {
  fs.copyFileSync(path.join(path.resolve(recordings), file), path.join(pub, file))
}
fs.copyFileSync(path.join(HERE, '..', '..', 'void', 'assets', 'icons', 'black-universal-1024.png'), path.join(pub, 'icon.png'))

// Relative: on Windows the command runs through the shell, and the checkout path may contain spaces.
const mp4 = path.join(HERE, 'build', `${id}.mp4`)
execFileSync('npx', ['remotion', 'render', 'src/index.jsx', id, `build/${id}.mp4`, '--codec=h264', '--crf=18', '--log=warn'], { cwd: HERE, stdio: 'inherit', shell: process.platform === 'win32' })

const out = path.resolve(target)
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-vf', 'scale=1000:-1:flags=lanczos',
  '-c:v', 'libwebp_anim', '-q:v', '75', '-compression_level', '6', '-loop', '0', out], { stdio: 'inherit' })
console.log(`${mp4}\n${out}: ${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
