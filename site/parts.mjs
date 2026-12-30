// The pieces the page is made of: symbols, the app's window as it looks in Void Code's dark design, the figures and the
// Telegram chat. The window is rebuilt in HTML so that it stays sharp at every size and can be used; its words are the
// app's own (void/i18n, T3 Code's catalogue), its threads are invented.
import fs from 'node:fs'

const read = name => JSON.parse(fs.readFileSync(new URL(`./material/${name}`, import.meta.url), 'utf8'))
// Symbols from Lucide, https://lucide.dev, ISC License, Copyright (c) Lucide Contributors.
const ICONS = read('../lucide/icons.json')
const AGENTS = read('agents.json')
export const FIGURES = { ...read('../clawd/clawd.json'), ...read('figures.json') }
export const TELEGRAM = read('telegram.json')

export const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const icon = name => {
  if (!ICONS[name]) throw new Error(`no symbol ${name}`)
  return `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`
}
export const agent = kind => kind === 'antigravity'
  ? '<img class="agent" src="{root}material/antigravity.png" alt="" width="16" height="16" />'
  : `<svg class="agent agent-${kind}" viewBox="${AGENTS[kind].box}" aria-hidden="true"><path fill-rule="evenodd" d="${AGENTS[kind].d}"/></svg>`

export const wordmark = id => `<svg class="wordmark" viewBox="0 0 196 57" fill="none" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="57" gradientUnits="userSpaceOnUse"><stop stop-color="#ebc487"/><stop offset=".55" stop-color="#e0a74e"/><stop offset="1" stop-color="#bf8532"/></linearGradient></defs><path d="M6 0 27 51 48 0" stroke="url(#${id})" stroke-width="12" stroke-linejoin="bevel"/><path d="M67 6H105V51H67ZM126 0V57M147 6H172L188 21V36L172 51H147Z" stroke="currentColor" stroke-width="12" stroke-linejoin="bevel"/></svg>`

/** Shown only while its part (`of`) is in one of these states; main.js switches it. */
export const when = (of, states, now) => `data-of="${of}" data-when="${states}"${states.split(' ').includes(now) ? '' : ' hidden'}`

export const say = text => `<p class="say">${text}</p>`
export const you = text => `<p class="you">${text}</p>`
export const step = (name, text) => `<p class="step">${icon(name)}<span>${text}</span></p>`
export const file = name => `<span class="file"><i class="${/test/.test(name) ? 'red' : ''}">TS</i>${name}</span>`

export const ring = (share, tone = 'good') => `<svg class="ring" data-tone="${tone}" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="6" pathLength="100" stroke-dasharray="${share} 100"/></svg>`

/** The message box. `input` makes it a real one. */
export const composer = ({ l, kind, model, text = '', input = '', extra = '' }) => `<div class="composer">${extra}
  ${input || `<p class="${text ? 'typed' : 'hint'}">${text || l('Ask anything. @ files, $ skills, / commands', 'Frag irgendwas. @ Dateien, $ Skills, / Befehle')}</p>`}
  <div class="composer-row">${icon('paperclip')}<span class="model">${agent(kind)}${model}</span>${icon('mic')}${input ? `<button class="send" type="submit" aria-label="${l('Send', 'Senden')}">${icon('arrow-up')}</button>` : `<span class="send">${icon('arrow-up')}</span>`}</div>
</div>`

export const bar = ({ l, items }) => `<div class="pill">${items.map(([share, value, label, tone]) => `<span>${ring(share, tone)}<b${tone && tone !== 'good' ? ` data-tone="${tone}"` : ''}>${value}</b> ${label}</span>`).join('')}</div>`

/** A card of the bot, from its own Telegram HTML. */
export function telegramCard(card, { picture = '', buttons = true, attrs = '' } = {}) {
  const words = card.text.replaceAll('\n', '<br />').replaceAll(/<pre>(.*?)<\/pre>(<br \/>)?/g, '<code>$1</code>')
  const keys = buttons && card.buttons.length ? `<div class="keys">${card.buttons.map((line, y) => `<div>${line.map((b, x) => {
    const tap = y === 0 && b.style === 'success'
    return `<${tap ? 'button type="button" data-tap="approve"' : 'span'} class="key ${b.style ?? ''}">${esc(b.text)}</${tap ? 'button' : 'span'}>`
  }).join('')}</div>`).join('')}</div>` : ''
  return `<div class="tg" ${attrs}><div class="tg-card">${picture}<p>${words}</p></div>${keys}</div>`
}
