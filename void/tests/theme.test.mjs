// The gold of the default design: one value in void/brand.json, the same in void-theme.css and the overlay,
// readable where it carries text, and only in the default design.
//   node --test void/tests/theme.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const VOID = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = file => fs.readFileSync(path.join(VOID, file), 'utf8')
const brand = JSON.parse(read('brand.json'))
const css = read('web/apps/web/src/void-theme.css').replace(/\/\*[\s\S]*?\*\//g, '')
const OTHER_DESIGNS = 'html[data-theme-id]:not([data-theme-id=""])'

/** The custom properties of the first rule with exactly this selector. */
function block(selector) {
  const start = css.indexOf(`${selector} {`)
  assert.notEqual(start, -1, `void-theme.css has no rule for ${selector}`)
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]))
}
const light = block(':root')
const dark = { ...light, ...block(':root:is(.dark, .dark *)') }
const resolve = (vars, value) => value.replace(/var\((--[\w-]+)\)/g, (_, name) => resolve(vars, vars[name]))

const channels = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
const luminance = hex => {
  const [r, g, b] = channels(hex).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
/** color-mix(in srgb, <hex> p%, transparent) laid over a background. */
const over = (hex, percent, background) => {
  const [a, b] = [channels(hex), channels(background)]
  return `#${a.map((c, i) => Math.round((c * percent + b[i] * (1 - percent)) * 255).toString(16).padStart(2, '0')).join('')}`
}
const surfacePercent = vars => Number(/color-mix\(in srgb, var\(--void-gold\) (\d+)%, transparent\)/.exec(vars['--void-gold-surface'])?.[1]) / 100

test('brand.json "accent" is the gold of void-theme.css, in light and dark', () => {
  assert.match(brand.accent, /^#[0-9a-f]{6}$/)
  assert.equal(light['--void-gold'], brand.accent)
  assert.equal(resolve(dark, dark['--void-gold']), brand.accent)
})

test('the Computer Use overlay draws with the brand gold, not a colour of its own', () => {
  const overlay = read('features/computer-use/overlay.cjs')
  assert.match(overlay, /--gold:\$\{GOLD\}/)
  assert.match(overlay, /'void-brand\.json'/)
  // Its fallback, should brand.json be missing next to it, is the same gold.
  assert.match(overlay, new RegExp(`return '${brand.accent}'`))
  assert.doesNotMatch(overlay, /ffc85a|rgba\(255,200,90/i)
  assert.match(read('apply-dist.mjs'), /'void-brand\.json'/)
})

test('gold text and icons are readable (WCAG AA): light on white and on the gold surface, dark on black', () => {
  const fgLight = resolve(light, light['--void-gold-foreground'])
  assert.ok(contrast(fgLight, '#ffffff') >= 4.5, `light foreground ${fgLight} on white`)
  const surfaceLight = over(resolve(light, light['--void-gold']), surfacePercent(light), '#ffffff')
  assert.ok(contrast(fgLight, surfaceLight) >= 4.5, `light foreground ${fgLight} on ${surfaceLight}`)
  const fgDark = resolve(dark, dark['--void-gold-foreground'])
  assert.ok(contrast(fgDark, '#000000') >= 4.5, `dark foreground ${fgDark} on black`)
  assert.ok(contrast(fgDark, over(brand.accent, surfacePercent(dark), '#0a0a0a')) >= 4.5, 'dark foreground on the gold surface')
  assert.ok(contrast(resolve(light, light['--void-gold-ink']), brand.accent) >= 4.5, 'ink on a gold button')
})

test('gold stays in the default design: other designs fall back, T3 Code\'s parts unchanged', () => {
  const other = block(OTHER_DESIGNS)
  assert.equal(other['--void-accent-line'], 'transparent')
  for (const name of ['--void-wordmark-light', '--void-wordmark-accent', '--void-wordmark-deep']) assert.equal(other[name], 'currentColor', name)
  for (const name of ['--void-gold', '--void-gold-foreground']) assert.equal(other[name], 'var(--primary)', name)
  // Every token the default design sets has a fallback there.
  for (const name of Object.keys(light)) assert.ok(name in other, `${name} has no fallback for other designs`)
})

test('buttons stay blue: the send button, primary buttons and the focus ring are not touched', () => {
  assert.doesNotMatch(css, /--(message-action|primary|ring)[\w-]*\s*:/)
  assert.doesNotMatch(read('apply-source.mjs'), /messageAction/)
})

test('colours live in void-theme.css; our components use its classes', () => {
  const files = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]))
  for (const file of [...files(path.join(VOID, 'web')), path.join(VOID, 'assets/Wordmark.tsx')].filter(f => /\.tsx?$/.test(f))) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /#[0-9a-f]{6}\b|oklch\(|rgba?\(/i, path.relative(VOID, file))
  }
  // T3 Code's lint lets only button.tsx colour a <Button>, so the gold "Allow" is a variant there.
  assert.match(read('web/apps/web/src/components/chat/VoidComputerAccessCard.tsx'), /variant="void-gold"/)
  assert.match(read('apply-source.mjs'), /"void-gold":\\n {10}"[^"]*bg-void-gold text-void-gold-ink[^"]*\[:hover,\[data-pressed\]\]:bg-void-gold\/90"/)
})

test('index.css imports the theme right after Tailwind, while @import is still allowed', () => {
  const source = read('apply-source.mjs')
  assert.ok(source.includes(`edit('apps/web/src/index.css', ['@import "tailwindcss";', '@import "tailwindcss";\\n@import "./void-theme.css";'])`))
  assert.ok(source.includes('before:bg-void-accent-line'))
})
