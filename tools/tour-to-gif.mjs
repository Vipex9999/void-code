// Turns the recorded README tour (tools/record-tour.mjs, workflow "README tour") into assets/tour.gif.
//   gh run download <run> -n tour -D build/tour
//   node tools/tour-to-gif.mjs build/tour
// Needs ffmpeg. One shared palette for the whole tour keeps the colours calm and the file small.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const input = path.resolve(process.argv[2] ?? path.join(ROOT, 'build/tour'))
const out = path.join(ROOT, 'assets/tour.gif')
const WIDTH = Number(process.argv[3] ?? 1000)
const FPS = 15

const list = path.join(input, 'frames.ffconcat')
if (!fs.existsSync(list)) throw new Error(`no frames.ffconcat in ${input}`)
const scale = `fps=${FPS},scale=${WIDTH}:-1:flags=lanczos`
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
  '-filter_complex', `[0:v]${scale},split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle`,
  '-loop', '0', out], { cwd: input, stdio: 'inherit' })
console.log(`${out}: ${(fs.statSync(out).size / 1024 / 1024).toFixed(1)} MB`)
