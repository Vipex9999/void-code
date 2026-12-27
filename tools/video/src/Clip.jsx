// A piece of a recording (or a still picture) as a window on the stage, with a camera, a spotlight, a lens and a pointer.
import { Img, OffthreadVideo, staticFile, useCurrentFrame } from 'remotion'
import { STAGE, STAGE_BESIDE, clamp, during, inside, place, pointerAt, smooth, viewAt } from './camera.js'
import { FPS, filmTime } from './timing.js'
import { GOLD } from './look.jsx'

const SOURCE = { width: 1920, height: 1080 } // the desktop recordings; a scene's size says otherwise (the tour: 1280×800)
const RADIUS = 18

const Media = ({ scene }) => scene.image
  ? <Img src={staticFile(scene.image)} style={{ width: '100%', height: '100%', display: 'block' }} />
  : (
    <OffthreadVideo
      src={staticFile(scene.src)}
      muted
      playbackRate={scene.rate ?? 1}
      trimBefore={Math.round(scene.from * FPS)}
      trimAfter={Math.round(scene.to * FPS)}
      style={{ width: '100%', height: '100%', display: 'block' }}
    />
  )

/** The whole recording, `scale` film pixels per pixel, moved so that its point (x, y) is at the corner of the box. */
const Sheet = ({ scene, size, scale, x, y }) => (
  <div style={{ position: 'absolute', left: -x * scale, top: -y * scale, width: size.width * scale, height: size.height * scale }}><Media scene={scene} /></div>
)

/** One part in the light, the rest dimmed: a gold line around it. */
const Spot = ({ t, spot, map }) => {
  const p = during(t, spot.from, spot.to)
  if (p <= 0) return null
  const pad = spot.pad ?? 6
  const a = map(spot.rect[0] - pad, spot.rect[1] - pad)
  const b = map(spot.rect[0] + spot.rect[2] + pad, spot.rect[1] + spot.rect[3] + pad)
  const grow = (1 - smooth((t - spot.from) / 0.5)) * 18
  return (
    <div style={{
      position: 'absolute', left: a.x - grow, top: a.y - grow, width: b.x - a.x + 2 * grow, height: b.y - a.y + 2 * grow, borderRadius: spot.radius ?? 14, opacity: p,
      boxShadow: `0 0 0 3px ${GOLD}, 0 0 34px rgba(224,167,78,0.34), 0 0 0 4000px rgba(6,6,8,${spot.dim ?? 0.58})`,
    }} />
  )
}

/** A magnifying glass: the part grows out of its place, the rest is dimmed. dx, dy: film pixels away from there. */
const Lens = ({ t, lens, scene, size, view, stage, map, children }) => {
  const p = during(t, lens.from, lens.to, 0.55)
  if (p <= 0) return null
  const [x, y, w, h] = lens.rect
  const from = map(x, y)
  const full = Math.min(view.scale * (lens.zoom ?? 2), (stage.width - 60) / w, (stage.height - 60) / h)
  const scale = view.scale * (full / view.scale) ** p
  const width = w * scale, height = h * scale
  // Its place on the film, kept on the stage; the box it lies in starts at view.x, view.y.
  const cx = view.x + from.x + (w * view.scale) / 2 + (lens.dx ?? 0) * p
  const cy = view.y + from.y + (h * view.scale) / 2 + (lens.dy ?? 0) * p
  const left = clamp(cx - width / 2, stage.x + 20 * p, stage.x + stage.width - width - 20 * p)
  const top = clamp(cy - height / 2, stage.y + 20 * p, stage.y + stage.height - height - 20 * p)
  return (
    <>
      <div style={{ position: 'absolute', left: view.x, top: view.y, width: view.width, height: view.height, borderRadius: RADIUS, background: `rgba(6,6,8,${0.55 * p})` }} />
      <div style={{
        position: 'absolute', left, top, width, height, overflow: 'hidden', borderRadius: 18 * Math.max(p, 0.4), opacity: smooth((p - 0.02) / 0.12), background: '#000',
        boxShadow: `0 0 0 3px ${GOLD}, 0 0 44px rgba(224,167,78,0.28), 0 40px 90px rgba(0,0,0,0.75)`,
      }}>
        <Sheet scene={scene} size={size} scale={scale} x={x} y={y} />
        {children((px, py) => ({ x: (px - x) * scale, y: (py - y) * scale }))}
      </div>
    </>
  )
}

/** Where a click lands: two gold rings running out, softly. */
const Wave = ({ t, at, x, y }) => (
  <>
    {[0, 0.13].map(delay => {
      const p = (t - at - delay) / 0.75
      if (p <= 0 || p >= 1) return null
      const r = 10 + 46 * (1 - (1 - p) ** 3)
      return <div key={delay} style={{ position: 'absolute', left: x - r, top: y - r, width: 2 * r, height: 2 * r, borderRadius: '50%', border: `3px solid ${GOLD}`, background: delay ? 'none' : `rgba(224,167,78,${0.22 * (1 - p)})`, opacity: 1 - p }} />
    })}
  </>
)

const Pointer = ({ t, stops, end, map }) => {
  const at = pointerAt(stops, t)
  const p = during(t, stops[0].at - 0.35, end, 0.35)
  if (!at || p <= 0) return null
  const press = Math.max(0, ...stops.filter(s => s.click).map(s => 1 - Math.abs(t - s.at) / 0.14))
  const spot = map(at.x, at.y)
  return (
    <svg width="46" height="46" viewBox="0 0 24 24" style={{ position: 'absolute', left: spot.x - 10, top: spot.y - 6, opacity: p, transform: `scale(${1 - 0.14 * press})`, transformOrigin: '10px 6px', filter: 'drop-shadow(0 5px 8px rgba(0,0,0,0.55))' }}>
      <path d="M5 3l14 9.5-6.2 1.3L9.6 20z" fill="#fff" stroke="#17130c" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  )
}

/** Where the camera of a scene ends, for a scene that goes on from there. */
export const lastView = scene => {
  const size = scene.size ?? SOURCE
  return inside(scene.camera?.at(-1)?.rect ?? [0, 0, size.width, size.height], size)
}

export const ClipScene = ({ scene, start }) => {
  const t = useCurrentFrame() / FPS
  const size = scene.size ?? SOURCE
  const film = at => filmTime(scene, at)
  const moves = (scene.camera ?? []).map(m => ({ rect: inside(m.rect, size), at: film(m.at ?? scene.from ?? 0), over: m.over }))
  // The first view is where the scene opens, unless the camera comes from the scene before.
  const open = start ?? moves[0]?.rect ?? [0, 0, size.width, size.height]
  const rect = viewAt(open, start ? moves : moves.slice(1), t)
  const stage = scene.beside ? STAGE_BESIDE : STAGE
  const view = place(rect, { stage, max: scene.max })
  const map = (x, y) => ({ x: (x - rect[0]) * view.scale, y: (y - rect[1]) * view.scale })
  const timed = list => (list ?? []).map(s => ({ ...s, from: film(s.from), to: film(s.to) }))
  const stops = (scene.pointer ?? []).map(s => ({ ...s, at: film(s.at) }))
  const marks = [...(scene.marks ?? []).map(m => ({ ...m, at: film(m.at) })), ...stops.filter(s => s.click)]
  const end = film(scene.to ?? scene.seconds)
  // The pointer and its clicks, on the window and again in a lens over them.
  const hand = map => (
    <>
      {marks.map((m, i) => <Wave key={i} t={t} at={m.at} {...map(m.x, m.y)} />)}
      {stops.length > 0 && <Pointer t={t} stops={stops} end={end} map={map} />}
    </>
  )
  const box = { position: 'absolute', left: view.x, top: view.y, width: view.width, height: view.height, borderRadius: RADIUS }
  return (
    <>
      {/* The shadow lies deep and wide, so the window floats instead of sticking to the ground. */}
      <div style={{ ...box, background: '#000', boxShadow: '0 2px 6px rgba(0,0,0,0.5), 0 24px 60px rgba(0,0,0,0.5), 0 60px 130px rgba(0,0,0,0.55)' }} />
      <div style={{ ...box, overflow: 'hidden' }}>
        <Sheet scene={scene} size={size} scale={view.scale} x={rect[0]} y={rect[1]} />
        {timed(scene.spots).map((spot, i) => <Spot key={i} t={t} spot={spot} map={map} />)}
        {hand(map)}
      </div>
      {/* The edge catches light at its top and fades to the sides. */}
      <div style={{ ...box, boxShadow: 'inset 0 0 0 1.5px rgba(255,255,255,0.11), inset 0 1.5px 0 rgba(255,240,210,0.3)' }} />
      {timed(scene.lenses).map((lens, i) => <Lens key={i} t={t} lens={lens} scene={scene} size={size} view={view} stage={stage} map={map}>{hand}</Lens>)}
    </>
  )
}
