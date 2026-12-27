// The words of a scene, never on the picture: a row under the window, or a column beside the phone. They live above
// all scenes, so a change of the picture does not tear them along.
import { useCurrentFrame } from 'remotion'
import { FILM, STAGE, smooth } from './camera.js'
import { INK, Icon, METAL } from './look.jsx'

const Step = ({ n, size }) => (
  <span style={{ width: size, height: size, borderRadius: size / 2, flex: 'none', background: METAL, color: '#1d1409', fontWeight: 700, fontSize: size * 0.52, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{n}</span>
)

const Words = ({ item }) => {
  const frame = useCurrentFrame()
  // Under the window the words wait until the picture coming up from below has left their row.
  const come = smooth((frame - item.start - (item.beside ? 10 : 22)) / 26)
  const show = come * smooth((item.end - frame) / 14)
  if (show <= 0) return null
  const move = (1 - come) * 16
  if (item.beside) {
    return (
      <div style={{ position: 'absolute', left: 150, top: 0, width: 720, height: FILM.height, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 28, opacity: show, transform: `translateY(${move}px)` }}>
        {item.step != null && <Step n={item.step} size={56} />}
        <div style={{ fontSize: 68, fontWeight: 600, letterSpacing: -1.6, lineHeight: 1.12, textWrap: 'balance' }}>{item.caption}</div>
        {item.text && <div style={{ fontSize: 34, color: INK.soft, lineHeight: 1.4, maxWidth: 680, textWrap: 'balance' }}>{item.text}</div>}
      </div>
    )
  }
  const top = STAGE.y + STAGE.height
  return (
    <div style={{ position: 'absolute', left: STAGE.x, width: STAGE.width, top: top + 24, height: 122, display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: show, transform: `translateY(${move}px)` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
        {item.step != null && <Step n={item.step} size={54} />}
        <div>
          <div style={{ fontSize: 45, fontWeight: 600, letterSpacing: -0.9, lineHeight: 1.2, whiteSpace: 'nowrap' }}>{item.caption}</div>
          {item.text && <div style={{ fontSize: 30, color: INK.soft, lineHeight: 1.35, marginTop: 4, whiteSpace: 'nowrap' }}>{item.text}</div>}
        </div>
      </div>
      {item.rate > 1.2 && (
        <div style={{ position: 'absolute', right: 0, display: 'flex', alignItems: 'center', gap: 9, color: INK.faint, fontSize: 25, fontWeight: 500 }}>
          <Icon name="forward" size={24} /> {item.rate}×
        </div>
      )}
    </div>
  )
}

/** How far the film is: one short line per chapter, the current one in gold. */
const Chapters = ({ list, beside }) => {
  const frame = useCurrentFrame()
  const total = Math.max(0, ...list.map(c => c.step ?? 0))
  if (total < 2) return null
  const seen = smooth((frame - list[0].start) / 30) * smooth((list.at(-1).end - frame) / 24)
  const now = list.findLast(c => c.start + 10 <= frame)?.step ?? 0
  return (
    <div style={{ position: 'absolute', left: beside ? 150 : 0, right: 0, top: 1048, display: 'flex', justifyContent: beside ? 'flex-start' : 'center', gap: 10, opacity: seen }}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} style={{ width: 46, height: 5, borderRadius: 3, background: i + 1 === now ? METAL : i + 1 < now ? 'rgba(224,167,78,0.38)' : 'rgba(255,255,255,0.13)' }} />
      ))}
    </div>
  )
}

export const Captions = ({ list }) => (
  <div style={{ position: 'absolute', inset: 0 }}>
    {list.map((item, i) => <Words key={i} item={item} />)}
    {list.length > 0 && <Chapters list={list} beside={list.every(c => c.beside)} />}
  </div>
)
