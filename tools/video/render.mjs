// Cuts one README film into an animated WebP (GitHub shows it like a GIF, in full colour).
//   cd tools/video && npm ci
//   node render.mjs ComputerUse <artifact "computer-use-demo"> ../../assets/computer-use.webp
//   node telegram-cards.mjs <artifact "tour"> && node render.mjs Tour <artifact "tour"> ../../assets/tour.webp 1120 72
//   node telegram-cards.mjs build/telegram && node render.mjs Telegram build/telegram ../../assets/telegram.webp
// What the folder holds (*.mp4, *.png, *.json; the tour's frames.ffconcat becomes tour.mp4 first) and the app icon are
// copied to public/, Remotion renders build/<id>.mp4 (1920×1080, 60 fps), webp.py makes the WebP (30 fps; 1200 wide
// and quality 74 unless given, as for the tour, which has to stay under 8 MB).
// Next to the WebP it puts an AVIF, a quarter as big, which most browsers take. The still picture for people who asked
// for less motion is one good moment of the film: ffmpeg -ss <s> -i build/<id>.mp4 -frames:v 1 ../../assets/<x>-still.webp
// To look at single pictures first: npx remotion still src/index.jsx Tour build/look.png --frame=300
// Needs ffmpeg and Python with Pillow and numpy on PATH. Runs at low priority, so the PC stays usable.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const [id, recordings, target, width = '1200', quality = '74'] = process.argv.slice(2)
if (!id || !recordings || !target) throw new Error('usage: node render.mjs <composition> <recordings dir> <out.webp> [width] [quality]')
const from = path.resolve(recordings)
// The programs started here take the priority over.
os.setPriority(os.constants.priority.PRIORITY_LOW)

// The tour is a list of screenshots, each shown until the next one: as a video of steady frames. The last one stays for
// a moment, so a cut can rest on it.
if (fs.existsSync(path.join(from, 'frames.ffconcat'))) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', 'frames.ffconcat',
    '-vf', 'fps=30,tpad=stop_mode=clone:stop_duration=3,format=yuv420p', '-c:v', 'libx264', '-crf', '14', 'tour.mp4'], { cwd: from, stdio: 'inherit' })
}

const pub = path.join(HERE, 'public')
fs.mkdirSync(pub, { recursive: true })
for (const file of fs.readdirSync(from).filter(f => /\.(mp4|png|json)$/.test(f))) fs.copyFileSync(path.join(from, file), path.join(pub, file))
fs.copyFileSync(path.join(HERE, '..', '..', 'void', 'assets', 'icons', 'black-universal-1024.png'), path.join(pub, 'icon.png'))

// Relative: on Windows the command runs through the shell, and the checkout path may contain spaces.
const mp4 = path.join(HERE, 'build', `${id}.mp4`)
execFileSync('npx', ['remotion', 'render', 'src/index.jsx', id, `build/${id}.mp4`, '--codec=h264', '--crf=16', '--concurrency=4', '--log=warn'], { cwd: HERE, stdio: 'inherit', shell: process.platform === 'win32' })

execFileSync('python', [path.join(HERE, 'webp.py'), mp4, path.resolve(target), width, quality], { stdio: 'inherit' })

// Two pictures are in an AVIF film: a still one, and the film itself, which browsers play.
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-an', '-vf', 'fps=30,scale=1440:-2:flags=lanczos', '-c:v', 'libsvtav1',
  '-preset', '5', '-crf', '32', '-svtav1-params', 'lp=4:tune=0', '-pix_fmt', 'yuv420p10le', '-loop', '0', path.resolve(target).replace(/\.webp$/, '.avif')], { stdio: 'inherit' })
