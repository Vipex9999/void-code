// The tiles at the top of the README and the symbols in its headings, as pictures of our own in assets/readme. Every
// extension with a "readme" block in its feature.json has one, plus the other things worth a look.
//   node tools/readme-tiles.mjs            writes assets/readme/*.svg and the tiles in README.md
//
// A tile has two shapes: a card with a small drawing, and a flat row that <picture> takes on narrow screens. The
// drawings move once, one after the other; then they take turns for good, one every four seconds, while the others
// rest. With "reduce motion" they stand still from the start. GitHub shows SVG as pictures, so there is no script, no
// hover (a picture never hears of the pointer) and no font from elsewhere: texts leave room for wider system fonts.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { COLOURS, ROOT } from './badges.mjs'

export const DIR = 'assets/readme'
const FONT = 'Segoe UI,system-ui,-apple-system,Roboto,Helvetica,Arial,sans-serif'

// Symbols from Lucide, https://lucide.dev, ISC License, Copyright (c) Lucide Contributors.
const SYMBOLS = {
  pointer: '<path d="M14 4.1 12 6"/><path d="m5.1 8-2.9-.8"/><path d="m6 12-1.9 2"/><path d="M7.2 2.2 8 5.1"/><path d="M9.037 9.69a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"/>',
  send: '<path d="M10.03 15.76a3 3 0 0 0-1.8-1.8l-5.71-2.08a1 1 0 0 1 .1-1.8l17-7a1 1 0 0 1 1.3 1.3l-7 17a1 1 0 0 1-1.86-.04z"/><path d="M20.7 3.3 9.34 14.66"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  blocks: '<path d="M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2"/><rect x="14" y="2" width="8" height="8" rx="1"/>',
  moon: '<path d="M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"/>',
  search: '<path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/>',
}
const symbol = (name, x, y, size, colour) => `<g transform="translate(${x} ${y}) scale(${+(size / 24).toFixed(4)})" fill="none" stroke="${colour}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SYMBOLS[name]}</g>`
const at = seconds => +seconds.toFixed(2)
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const text = (x, y, size, colour, words, more = '') => `<text x="${x}" y="${y}" font-size="${size}" fill="${colour}"${more}>${escape(words)}</text>`
const middle = ' text-anchor="middle"'

const INK = { back: '#101013', panel: '#1b1b20', line: '#33333b', bright: '#f4f4f6', quiet: '#a5a5af', dim: '#55555f' }
const window_ = (x, y, w, h, stroke = INK.line, more = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${INK.panel}" stroke="${stroke}"${more}/>`
const bar = (x, y, w, colour = INK.line) => `<rect x="${x}" y="${y}" width="${w}" height="5" rx="2.5" fill="${colour}"/>`
const arrow = '<path d="M0 0v15.5l4-3.6 2.7 6 2.8-1.2-2.7-5.9h5.4z" fill="#fff" stroke="#101013" stroke-width="1.2" stroke-linejoin="round"/>'

// The first round follows quickly, 0.4 s apart. The later ones begin when it is over, one tile every TURN seconds.
// The tiles are separate pictures without a common clock: they keep their order because all have the same ROUND.
const TURN = 4
const REWIND = 0.5
const PAUSE = 0.2
const shown = () => TILES.filter(t => !t.hidden).length

/** Moves the parts of the tile at `index`. A part is given as its class, when it starts within the drawing, how long it
 *  takes, its easing, and its frames from 0 to 100 percent; the last frame is how it rests. The loop first brings
 *  it back to its first frame, gently, then plays it again. */
const mover = index => (part, after, take, ease, frames, times = 1) => {
  const round = shown() * TURN
  const percent = seconds => `${+(seconds / round * 100).toFixed(3)}%`
  const start = REWIND + PAUSE + after
  const rest = frames.at(-1)[1]
  const again = [`0%{${rest};animation-timing-function:ease-in-out}`, `${percent(REWIND)}{${frames[0][1]}}`]
  for (let n = 0; n < times; n++) {
    // A repetition starts a moment after the end of the one before, so that it jumps back instead of gliding.
    for (const [share, css] of frames) again.push(`${percent(start + (n + share / 100) * take + (n && !share ? 0.01 : 0))}{${css}}`)
  }
  again.push(`to{${rest}}`)
  return `.${part}{animation:${part} ${take}s ${at(0.6 + index * 0.4 + after)}s ${ease} ${times} both,${part}-again ${round}s ${at(8 + index * TURN)}s ${ease} infinite}`
    + `@keyframes ${part}{${frames.map(([share, css]) => `${share}%{${css}}`).join('')}}@keyframes ${part}-again{${again.join('')}}`
}

/** Each drawing fills 270 × 96 above the words. `c` is the tile's colour, `move` lets a part of it move. */
export const TILES = [
  {
    id: 'computer-use', name: 'Computer Use', line: 'Agents work in your desktop apps', to: '#computer-use', icon: 'pointer', colour: 'gold',
    draw: (c, move) => ({
      css: move('p', 0, 1.5, 'cubic-bezier(.4,0,.2,1)', [[0, 'transform:translate(-86px,-34px)'], [100, 'transform:none']])
        + move('r', 1.5, 0.6, 'ease-out', [[0, 'opacity:0;transform:scale(.3)'], [40, 'opacity:1;transform:scale(.78)'], [100, 'opacity:0;transform:scale(1.5)']]),
      art: window_(62, 18, 146, 70, c, ' stroke-width="1.8"') + `<circle cx="73" cy="28" r="2.4" fill="${c}"/><circle cx="81" cy="28" r="2.4" fill="${INK.dim}"/><circle cx="89" cy="28" r="2.4" fill="${INK.dim}"/>`
        + bar(74, 42, 88) + bar(74, 53, 62) + `<rect x="150" y="64" width="47" height="17" rx="5" fill="${c}"/>` + text(173.5, 76.3, 10, '#15130e', 'Save', `${middle} font-weight="600"`)
        + `<g transform="translate(184 74)"><circle class="r" r="13" fill="none" stroke="#fff" stroke-width="1.5" opacity="0"/><g class="p">${arrow}</g></g>`,
    }),
  },
  {
    id: 'telegram', name: 'Telegram Remote', line: 'Answer from your phone', to: '#telegram-remote', icon: 'send', colour: 'blue',
    draw: (c, move) => ({
      css: move('a', 0.9, 0.4, 'ease-out', [[0, 'fill:#2b2b33'], [100, `fill:${c}`]])
        + move('b', 0.9, 0.4, 'ease-out', [[0, 'fill:#f4f4f6'], [100, 'fill:#0d1720']])
        + move('t', 0.3, 1.1, 'ease-out', [[0, 'opacity:0;transform:scale(1.5)'], [50, 'opacity:.7;transform:scale(1)'], [100, 'opacity:0;transform:scale(1.2)']]),
      art: `<path d="M75 16h116a10 10 0 0 1 10 10v28a10 10 0 0 1-10 10H70l-9 5 4-9V26a10 10 0 0 1 10-10z" fill="${INK.panel}" stroke="${INK.line}"/>`
        + text(77, 34, 11, INK.bright, 'Run the tests?', ' font-weight="600"') + text(77, 50, 10, INK.quiet, 'Shop · Claude')
        + `<rect class="a" x="65" y="72" width="66" height="19" rx="6" fill="${c}"/>` + text(98, 85.3, 10, '#0d1720', 'Allow once', `${middle} font-weight="600" class="b"`)
        + `<rect x="135" y="72" width="66" height="19" rx="6" fill="#2b2b33"/>` + text(168, 85.3, 10, INK.bright, 'Deny', middle)
        + `<g transform="translate(98 82)"><circle class="t" r="12" fill="#fff" opacity="0"/></g>`,
    }),
  },
  {
    id: 'cloud-sync', name: 'Cloud Sync', line: 'Your threads on every PC', to: '#cloud-sync', icon: 'cloud', colour: 'teal',
    draw: (c, move) => {
      const pc = x => window_(x, 42, 78, 46) + `<circle cx="${x + 10}" cy="51" r="2" fill="${INK.dim}"/><circle cx="${x + 17}" cy="51" r="2" fill="${INK.dim}"/>` + bar(x + 10, 62, 46)
      return {
        css: move('u', 0, 1.8, 'ease-in-out', [[0, 'opacity:0;transform:translate(-70px,53px)'], [20, 'opacity:1;transform:translate(-70px,53px)'], [50, 'opacity:1;transform:none'], [80, 'opacity:1;transform:translate(70px,53px)'], [100, 'opacity:0;transform:translate(70px,53px)']])
          + move('n', 1.4, 0.4, 'ease-out', [[0, 'opacity:0'], [100, 'opacity:1']]),
        art: `<path d="M65 38V31a7 7 0 0 1 7-7h34M164 24h34a7 7 0 0 1 7 7v7" fill="none" stroke="${INK.dim}" stroke-width="1.4" stroke-dasharray="3 4" stroke-linecap="round"/>`
          + pc(26) + pc(166) + bar(36, 74, 58, c) + `<g class="n">${bar(176, 74, 58, c)}</g>`
          + `<g fill="${INK.back}">${symbol('cloud', 111, 0, 48, c).replace('fill="none"', '').replace('stroke-width="2"', 'stroke-width="1"')}</g>`
          + `<g class="u" opacity="0"><rect x="126" y="21" width="18" height="5" rx="2.5" fill="#fff"/></g>`
          + `<rect x="129.5" y="24" width="11" height="8.5" rx="2" fill="${c}"/><path d="M132 24v-2.4a3 3 0 0 1 6 0V24" fill="none" stroke="${c}" stroke-width="1.5"/>`,
      }
    },
  },
  {
    id: 'token-optimizer', name: 'Token Optimizer', line: 'See limits before you hit them', to: '#token-optimizer', icon: 'gauge', colour: 'coral',
    draw: (c, move) => {
      const ring = (x, share, value, label, i) => `<g transform="translate(${x} 41) rotate(-90)" fill="none" stroke-width="5"><circle r="19" stroke="#2b2b33"/><circle class="g${i}" r="19" stroke="${c}" stroke-linecap="round" pathLength="100" stroke-dasharray="${share} 100"/></g>`
        + text(x, 45, 11, INK.bright, value, `${middle} font-weight="600"`) + text(x, 78, 10.5, INK.quiet, label, middle)
      return {
        css: [41, 38, 22].map((share, i) => move(`g${i}`, i * 0.18, 1, 'ease-out', [[0, 'stroke-dasharray:1 100'], [100, `stroke-dasharray:${share} 100`]])).join(''),
        art: ring(73, 41, '41%', 'Context', 0) + ring(135, 38, '38%', '5 hours', 1) + ring(197, 22, '22%', 'Week', 2),
      }
    },
  },
  {
    id: 'skills', name: 'Skills & plugins', line: 'All of them on one page', to: '#skills--plugins', icon: 'blocks', colour: 'violet',
    draw: (c, move) => {
      const row = (y, w, on, k = '') => bar(74, y + 4.5, w, on ? '#6a6a75' : INK.line)
        + `<rect${k && ' class="s"'} x="172" y="${y}" width="25" height="14" rx="7" fill="${on ? c : '#3a3a43'}"/><circle${k && ' class="k"'} cx="${on ? 190 : 179}" cy="${y + 7}" r="4.6" fill="${on ? '#15130e' : '#a5a5af'}"/>`
      return {
        css: move('s', 0.5, 0.35, 'ease-out', [[0, `fill:${c}`], [100, 'fill:#3a3a43']])
          + move('k', 0.5, 0.35, 'ease-out', [[0, 'fill:#15130e;transform:translateX(11px)'], [100, 'fill:#a5a5af;transform:none']]),
        art: window_(62, 14, 146, 76) + row(23, 74, true) + row(45, 52, false, 'k') + row(67, 64, true),
      }
    },
  },
  {
    id: 'keeps-working', name: 'Keeps working', line: 'Even with the window closed', to: '#small-things-that-add-up', icon: 'moon', colour: 'green',
    draw: (c, move) => ({
      css: move('w', 0, 0.7, 'ease-in', [[0, 'opacity:1;transform:none'], [100, 'opacity:0;transform:translate(58px,46px) scale(.12)']])
        + move('o', 0.7, 1.4, 'ease-out', [[0, 'opacity:.8;transform:scale(1)'], [100, 'opacity:0;transform:scale(3.2)']], 2),
      art: `<rect x="72" y="14" width="102" height="50" rx="7" fill="none" stroke="${INK.dim}" stroke-dasharray="4 4"/>`
        + `<g class="w" opacity="0" style="transform-origin:123px 39px">${window_(72, 14, 102, 50)}${bar(84, 32, 60, INK.dim)}${bar(84, 43, 40, INK.dim)}</g>`
        + `<rect x="46" y="72" width="178" height="20" rx="6" fill="${INK.panel}" stroke="${INK.line}"/>`
        + `<rect x="162" y="75" width="14" height="14" rx="4" fill="#000" stroke="#fff"/><path d="m165.5 79.5 2.6 2.5-2.6 2.5" fill="none" stroke="#fff" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M170 85h3" stroke="${COLOURS.gold[0]}" stroke-width="1.6"/>`
        + `<g transform="translate(177 75)"><circle class="o" r="3" fill="${c}" opacity="0"/><circle r="3.2" fill="${c}" stroke="${INK.panel}" stroke-width="1.2"/></g>`
        + text(203, 85.8, 10, INK.quiet, '22:14', middle),
    }),
  },
  {
    id: 'settings', name: 'Easy to find', line: 'Settings that know everyday words', to: '#everything-where-you-look-for-it', icon: 'search', colour: 'teal',
    // Only its symbol, for the heading: with six tiles three, two or one stand side by side and none is left over.
    hidden: true,
    draw: (c, move) => ({
      css: move('f', 0.4, 0.5, 'ease-out', [[0, 'opacity:0;transform:translateY(-5px)'], [100, 'opacity:1;transform:none']]),
      art: `<rect x="62" y="15" width="146" height="25" rx="7" fill="${INK.panel}" stroke="${c}" stroke-width="1.4"/>` + symbol('search', 71, 21, 13, c) + text(91, 31.6, 11, INK.bright, 'phone')
        + `<g class="f">${window_(62, 47, 146, 41)}${text(74, 64, 11, INK.bright, 'Telegram Remote', ' font-weight="600"')}${text(74, 79, 10, INK.quiet, 'Connections')}</g>`,
    }),
  },
]

const STILL = '@media (prefers-reduced-motion:reduce){*{animation:none!important}}'
const svg = (w, h, name, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escape(name)}" font-family="${FONT}">\n<title>${escape(name)}</title>\n${body}\n</svg>\n`
const box = (w, h) => `<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="11.5" fill="${INK.back}" stroke="${INK.line}"/>`

export function tile({ name, line, icon, colour, draw }, index) {
  const c = COLOURS[colour][0]
  const { css, art } = draw(c, mover(index))
  return svg(270, 156, `${name}: ${line}`, `<style>${css}${STILL}</style>\n${box(270, 156)}\n${art}\n`
    + `<path d="M.5 104h269" stroke="${INK.line}"/>\n${symbol(icon, 15, 113, 15, c)}${text(37, 125.5, 14, INK.bright, name, ' font-weight="600"')}${text(15, 144.5, 12, INK.quiet, line)}`)
}

export function row({ name, line, icon, colour }) {
  return svg(270, 54, `${name}: ${line}`, `${box(270, 54)}\n${symbol(icon, 15, 17, 20, COLOURS[colour][0])}${text(48, 24, 14, INK.bright, name, ' font-weight="600"')}${text(48, 41, 12, INK.quiet, line)}`
    + `<path d="m251 22 5 5-5 5" fill="none" stroke="${INK.dim}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`)
}

/** A heading's symbol: the bright shade on dark pages, a deeper one on white. The gap to the words is part of the
 *  picture: with a space there, GitHub's link to the heading would begin with a hyphen. */
export function mark({ name, icon, colour }) {
  const [dark, light] = COLOURS[colour]
  return svg(33, 24, name, `<style>g{stroke:${light}}@media (prefers-color-scheme:dark){g{stroke:${dark}}}</style>\n${symbol(icon, 0, 0, 24, light).replace(` stroke="${light}"`, '')}`)
}

export function pictures() {
  return Object.fromEntries(TILES.flatMap((t, i) => [...(t.hidden ? [] : [[`tile-${t.id}.svg`, tile(t, i)], [`row-${t.id}.svg`, row(t)]]), [`icon-${t.id}.svg`, mark(t)]]))
}

/** The heading as it stands in the README. In a <picture>, GitHub does not make the symbol a link to its own file. */
export const heading = (id, name) => `### <picture><img src="${DIR}/icon-${id}.svg" width="30" align="center" alt="" /></picture>${name}`

/** The tiles as they stand in the README: pictures of a fixed width, so three, two or one stand side by side. */
export const grid = () => ['<p align="center">', ...TILES.filter(t => !t.hidden).map(t =>
  `  <a href="${t.to}"><picture><source media="(max-width: 600px)" srcset="${DIR}/row-${t.id}.svg" /><img src="${DIR}/tile-${t.id}.svg" width="270" alt="${escape(t.name)}: ${t.line}" /></picture></a>`), '</p>'].join('\n')

export const START = '<!-- tiles:start · made by tools/readme-tiles.mjs, do not edit by hand -->'
export const END = '<!-- tiles:end -->'
export function withTiles(readme) {
  const start = readme.indexOf(START)
  const end = readme.indexOf(END)
  if (start < 0 || end < start) throw new Error('README.md has no tile markers')
  return `${readme.slice(0, start)}${START}\n${grid()}\n${readme.slice(end)}`
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const made = pictures()
  fs.mkdirSync(path.join(ROOT, DIR), { recursive: true })
  for (const [name, content] of Object.entries(made)) fs.writeFileSync(path.join(ROOT, DIR, name), content)
  const file = path.join(ROOT, 'README.md')
  fs.writeFileSync(file, withTiles(fs.readFileSync(file, 'utf8')))
  console.log(`${Object.keys(made).length} pictures in ${DIR}`)
}
