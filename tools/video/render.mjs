// Cuts one README video into an animated WebP (60 fps, full colour; GitHub shows it like a GIF).
//   cd tools/video && npm ci
//   node render.mjs ComputerUse <artifact "computer-use-demo"> ../../assets/computer-use.webp
//   node render.mjs Tour <artifact "tour"> ../../assets/tour.webp
// The recordings in the artifact folder (*.mp4; the tour's frames.ffconcat becomes tour.mp4 first) and the app icon
// are copied to public/, Remotion renders build/<id>.mp4, webp.py makes the WebP. Needs ffmpeg and Python with Pillow
// on PATH.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const [id, recordings, target] = process.argv.slice(2)
if (!id || !recordings || !target) throw new Error('usage: node render.mjs <composition> <recordings dir> <out.webp>')
const from = path.resolve(recordings)

// The tour is a list of screenshots, each shown until the next one: as a video of steady frames.
if (fs.existsSync(path.join(from, 'frames.ffconcat'))) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'frames.ffconcat',
    '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '16', 'tour.mp4'], { cwd: from, stdio: 'inherit' })
}

const pub = path.join(HERE, 'public')
fs.mkdirSync(pub, { recursive: true })
for (const file of fs.readdirSync(from).filter(f => f.endsWith('.mp4'))) fs.copyFileSync(path.join(from, file), path.join(pub, file))
fs.copyFileSync(path.join(HERE, '..', '..', 'void', 'assets', 'icons', 'black-universal-1024.png'), path.join(pub, 'icon.png'))

// Relative: on Windows the command runs through the shell, and the checkout path may contain spaces.
const mp4 = path.join(HERE, 'build', `${id}.mp4`)
execFileSync('npx', ['remotion', 'render', 'src/index.jsx', id, `build/${id}.mp4`, '--codec=h264', '--crf=18', '--log=warn'], { cwd: HERE, stdio: 'inherit', shell: process.platform === 'win32' })

const out = path.resolve(target)
execFileSync('python', [path.join(HERE, 'webp.py'), mp4, out, '1000', '75'], { stdio: 'inherit' })
console.log(`${mp4}\n${out}: ${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
