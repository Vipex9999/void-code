// A phone with the bot's chat, for the Telegram film. The cards come from telegram-cards.mjs: text, buttons and pictures
// as Telegram Remote sends them. chat: [{ at, card }, { at, me: '/threads' }], gap: points above it (10). A card may
// carry tap { at, button: [row, column] }, a finger on one of its buttons, and becomes { at, card } once it is answered.
// near: the camera moves in, down: it leaves the phone's head for a tall card. All times are seconds of the scene.
import { Img, staticFile, useCurrentFrame } from 'remotion'
import { FILM, clamp, smooth } from './camera.js'
import { FPS } from './timing.js'
import { Icon, icon } from './look.jsx'

const W = 390, H = 844, HEAD = 112 // the phone's own points
const WHOLE = 1.16, CLOSE = 2.2
const LINK = '#7fb2ec'

// The signs of a card in the films' own line style, with the colour that carries their meaning.
const dot = color => `<span style="display:inline-block;width:.68em;height:.68em;border-radius:50%;background:${color};margin-right:.1em"></span>`
const SIGNS = {
  '✅': icon('check', '1.05em', '#7ddc9f', 3), '🔐': icon('lock', '1em', '#e0a74e', 2.4), '⛔': icon('ban', '1em', '#f08a8a', 2.4), '💬': icon('message', '1em', 'currentColor', 2.2),
  '📄': icon('file', '1em', 'currentColor', 2.2), '🔎': icon('search', '1em', 'currentColor', 2.2), '❓': icon('question', '1em', '#e0a74e', 2.4), '📋': icon('clipboard', '1em', 'currentColor', 2.2),
  '■': icon('stop', '.9em', 'currentColor', 2.4), '✓': icon('check', '1.05em', '#7ddc9f', 3),
  '🟠': dot('#ff6f5b'), '🔵': dot('#67b0f0'), '🟣': dot('#c987dc'), '🟢': dot('#7ddc9f'), '⚪': dot('#b9b9b9'),
}
const signs = html => Object.entries(SIGNS).reduce((text, [sign, drawn]) => text.split(sign).join(drawn), html.replace(/\uFE0F/g, ''))
const linked = html => html.replace(/(^|\s)(#[A-Z0-9]{2,4})\b/g, `$1<span style="color:${LINK}">$2</span>`)
const CSS = `
.void-card b { font-weight: 600 }
.void-card pre { margin: 5px 0; padding: 8px 10px; border-radius: 8px; background: rgba(0,0,0,.3); font: 500 13px/1.45 Consolas, monospace; white-space: pre-wrap; border-left: 3px solid ${LINK} }
.void-card code { font: 500 13px/1.4 Consolas, monospace; color: ${LINK} }
.void-card blockquote { margin: 5px 0; padding: 5px 10px; border-left: 3px solid ${LINK}; border-radius: 6px; background: rgba(127,178,236,.1) }
`
// Telegram draws a line break before and after a block of its own.
const cardHtml = text => linked(signs(text.replace(/\n?(<\/?(?:pre|blockquote)[^>]*>)\n?/g, '$1')))

const FILL = { success: 'rgba(68,160,104,0.62)', danger: 'rgba(190,78,78,0.6)', primary: 'rgba(76,136,206,0.62)' }

const Button = ({ button, press }) => (
  <div style={{ position: 'relative', flex: 1, height: 42, borderRadius: 10, background: FILL[button.style] ?? 'rgba(120,130,150,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 15, fontWeight: 500, whiteSpace: 'nowrap' }}>
    <span dangerouslySetInnerHTML={{ __html: signs(button.text).replaceAll('#7ddc9f', '#fff').replaceAll('#f08a8a', '#fff') }} />
    {press != null && <Finger t={press} />}
  </div>
)

/** A fingertip: comes, presses, and a soft wave runs out. t: seconds until (−) and since (+) the tap. */
const Finger = ({ t }) => {
  const show = smooth((t + 0.55) / 0.4) * (1 - smooth((t - 0.25) / 0.35))
  const wave = clamp(t / 0.6, 0, 1)
  const size = 44 - 9 * Math.max(0, 1 - Math.abs(t) / 0.16)
  return (
    <>
      <span style={{ position: 'absolute', inset: 0, borderRadius: 10, background: `rgba(255,255,255,${t > 0 ? 0.28 * (1 - wave) : 0})` }} />
      <span style={{ position: 'absolute', left: '50%', top: '50%', width: size, height: size, margin: `${-size / 2 + (1 - smooth((t + 0.55) / 0.5)) * 46}px 0 0 ${-size / 2 + (1 - smooth((t + 0.55) / 0.5)) * 26}px`, borderRadius: '50%', opacity: show, background: 'rgba(255,255,255,0.34)', border: '1.5px solid rgba(255,255,255,0.75)', boxShadow: '0 4px 14px rgba(0,0,0,0.4)' }} />
    </>
  )
}

const Card = ({ card, tap }) => (
  <div style={{ width: 326 }}>
    <div style={{ borderRadius: 16, overflow: 'hidden', background: '#23262d' }}>
      {card.image && <Img src={staticFile(card.image.file)} style={{ width: 326, height: (326 * card.image.height) / card.image.width, display: 'block' }} />}
      <div className="void-card" style={{ padding: '9px 13px 11px', fontSize: 15.5, lineHeight: 1.42, whiteSpace: 'pre-wrap' }} dangerouslySetInnerHTML={{ __html: cardHtml(card.text) }} />
    </div>
    {card.buttons.map((row, r) => (
      <div key={r} style={{ display: 'flex', gap: 4, marginTop: 4 }}>
        {row.map((button, c) => <Button key={c} button={button} press={tap && tap.button[0] === r && tap.button[1] === c ? tap.t : null} />)}
      </div>
    ))}
  </div>
)

/** Takes its height as it comes, so what stands above moves up evenly. */
const Grow = ({ p, children, align, seen = (p - 0.25) / 0.75 }) => (
  <div style={{ display: 'grid', gridTemplateRows: `${p}fr`, justifyItems: align }}>
    <div style={{ minHeight: 0, overflow: p < 1 ? 'hidden' : 'visible', opacity: smooth(seen) }}>{children}</div>
  </div>
)

const Message = ({ item, t, cards }) => {
  const p = smooth((t - item.at) / 0.5)
  if (p <= 0) return null
  if (item.me) {
    return <Grow p={p} align="end"><div style={{ marginTop: item.gap ?? 10, padding: '8px 14px', borderRadius: 16, background: '#8a6225', fontSize: 16 }}>{item.me}</div></Grow>
  }
  const card = name => {
    if (!cards?.[name]) throw new Error(`telegram-cards.mjs made no card "${name}"`)
    return cards[name]
  }
  const turned = item.becomes ? smooth((t - item.becomes.at) / 0.5) : 0
  return (
    <Grow p={p} align="start">
      <div style={{ paddingTop: item.gap ?? 10 }}>
        <Grow p={1 - turned} seen={1 - turned / 0.55} align="start"><Card card={card(item.card)} tap={item.tap && { ...item.tap, t: t - item.tap.at }} /></Grow>
        {item.becomes && <Grow p={turned} seen={(turned - 0.25) / 0.6} align="start"><Card card={card(item.becomes.card)} /></Grow>}
      </div>
    </Grow>
  )
}

const Bar = ({ children, style }) => <div style={{ position: 'absolute', left: 0, right: 0, display: 'flex', alignItems: 'center', ...style }}>{children}</div>

export const PhoneScene = ({ scene, cards }) => {
  const t = useCurrentFrame() / FPS
  // Whole at first, then the camera moves in on the chat: the small print of a picture is still read in the README,
  // where the film is 830 pixels wide. The phone's lower end is out of the picture.
  const near = scene.near === false ? 0 : scene.near === true ? 1 : smooth((t - (scene.near ?? 0.7)) / 1.3)
  const scale = WHOLE * (CLOSE / WHOLE) ** near
  const left = 1400 - (W * scale) / 2
  // down: for a card taller than the rest of the chat the phone slides up until its head is out of the picture.
  const down = scene.down == null ? 0 : smooth((t - scene.down) / 0.9)
  const top = 50 + 14 * near - down * (64 + HEAD * scale)
  // The chat ends above the input line, or where the film ends.
  const bottom = Math.max(74, H - (FILM.height - 56 - top) / scale)
  return (
    <div style={{ position: 'absolute', left, top, width: W, height: H, transform: `scale(${scale})`, transformOrigin: '0 0', color: '#f2f1ee', fontFamily: 'inherit' }}>
      <style>{CSS}</style>
      <div style={{ position: 'absolute', inset: -11, borderRadius: 62, background: 'linear-gradient(145deg, #4a4843 0%, #1d1d1f 22%, #131315 70%, #3a3732 100%)', boxShadow: '0 0 0 1px rgba(255,240,210,0.16), 0 30px 70px rgba(0,0,0,0.6)' }} />
      <div style={{ position: 'absolute', inset: 0, borderRadius: 52, overflow: 'hidden', background: '#0f1013' }}>
        <div style={{ position: 'absolute', left: 32, right: 32, bottom, top: HEAD, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
          {scene.chat.map((item, i) => <Message key={i} item={item} t={t} cards={cards} />)}
        </div>
        <Bar style={{ top: 0, height: HEAD, background: 'linear-gradient(#17181c 84%, rgba(23,24,28,0))' }} />
        <Bar style={{ top: 15, padding: '0 30px', justifyContent: 'space-between', fontSize: 16, fontWeight: 600 }}>
          <span>{scene.clock ?? '14:33'}</span>
          <span style={{ width: 25, height: 12, borderRadius: 4, border: '1.5px solid rgba(255,255,255,0.5)', padding: 1.5, display: 'flex' }}><span style={{ width: '72%', borderRadius: 1.5, background: '#f2f1ee' }} /></span>
        </Bar>
        <div style={{ position: 'absolute', left: '50%', top: 11, width: 104, height: 29, marginLeft: -52, borderRadius: 15, background: '#000' }} />
        <Bar style={{ top: 52, padding: '0 16px', gap: 10 }}>
          <Icon name="back" size={24} color="#e0a74e" />
          <div style={{ width: 38, height: 38, borderRadius: 19, overflow: 'hidden', position: 'relative', boxShadow: '0 0 0 1px rgba(255,255,255,0.16)' }}><Img src={staticFile('icon.png')} style={{ position: 'absolute', width: 46, height: 46, left: -4, top: -4 }} /></div>
          <div style={{ lineHeight: 1.25 }}><div style={{ fontSize: 16.5, fontWeight: 600 }}>Void Code</div><div style={{ fontSize: 13, color: '#8d8b86' }}>bot</div></div>
        </Bar>
        <Bar style={{ bottom: 0, height: 66, padding: '0 14px 12px', gap: 10, background: '#17181c' }}>
          <div style={{ flex: 1, height: 38, borderRadius: 19, background: '#23262d', color: '#8d8b86', fontSize: 15, display: 'flex', alignItems: 'center', paddingLeft: 16 }}>Message</div>
          <Icon name="mic" size={24} color="#8d8b86" />
        </Bar>
      </div>
    </div>
  )
}
