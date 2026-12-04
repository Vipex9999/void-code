import { AbsoluteFill, Easing, Img, OffthreadVideo, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import { TransitionSeries, linearTiming, springTiming } from '@remotion/transitions'
import { fade } from '@remotion/transitions/fade'
import { slide } from '@remotion/transitions/slide'
import { loadFont } from '@remotion/google-fonts/Inter'

export const FPS = 60
const FADE = 24 // frames of the fade around title and outro
const SLIDE = 32 // frames of the slide between two clips
const SOURCE = { width: 1920, height: 1080 } // the desktop recordings; a scene's size says otherwise (the tour: 1280×800)
const GOLD = '#ffc85a'
const { fontFamily } = loadFont('normal', { weights: ['400', '500', '600', '700'], subsets: ['latin'] })

// ---- timing

const sceneFrames = scene => scene.type === 'clip'
  ? Math.round(((scene.to - scene.from) / (scene.rate ?? 1)) * FPS)
  : Math.round(scene.seconds * FPS)

// A clip that goes on where the last one stopped is a straight cut; other clips slide, title and outro fade.
const between = (a, b) => (a.type !== 'clip' || b.type !== 'clip' ? FADE : a.src === b.src && a.to === b.from ? 0 : SLIDE)

export const reelFrames = reel => reel.scenes.reduce((sum, scene, i) => sum + sceneFrames(scene) - (i ? between(reel.scenes[i - 1], scene) : 0), 0)

// ---- look: Void Code's dark with a gold accent

const Backdrop = ({ children }) => (
  <AbsoluteFill style={{ background: 'radial-gradient(120% 90% at 50% 0%, #1b1a17 0%, #0b0b0c 55%, #070708 100%)', fontFamily }}>
    {children}
  </AbsoluteFill>
)

/** The "VOID" mark of the app (void/assets/Wordmark.tsx). */
const Wordmark = ({ height = 40, color = '#fff' }) => (
  <svg height={height} viewBox="0 0 196 57" fill="none">
    <path d="M6 0 27 51 48 0M67 6H105V51H67ZM126 0V57M147 6H172L188 21V36L172 51H147Z" stroke={color} strokeWidth={12} strokeLinejoin="bevel" />
  </svg>
)

// delay in thirtieths of a second, so the timing reads the same at any frame rate.
const rise = (frame, fps, delay = 0) => spring({ frame: frame - (delay * fps) / 30, fps, config: { damping: 200 }, durationInFrames: (18 * fps) / 30 })

/** The app icon with a slow gold glow behind it. */
const Logo = ({ size, glow }) => (
  <div style={{ position: 'relative', width: size, height: size }}>
    <div style={{ position: 'absolute', inset: -size * 0.5, borderRadius: '50%', background: `radial-gradient(circle, rgba(255,200,90,${0.22 * glow}) 0%, rgba(255,200,90,0) 62%)` }} />
    {/* The PNG has a light rim; clip it away so only the black tile shows. */}
    <div style={{ position: 'absolute', inset: 0, borderRadius: size * 0.2, overflow: 'hidden', boxShadow: '0 18px 50px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.12)' }}>
      <Img src={staticFile('icon.png')} style={{ position: 'absolute', width: size * 1.12, height: size * 1.12, left: -size * 0.06, top: -size * 0.06 }} />
    </div>
  </div>
)

const TitleScene = ({ scene }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const pop = spring({ frame, fps, config: { damping: 12, stiffness: 140 } })
  const a = rise(frame, fps, 8)
  const b = rise(frame, fps, 16)
  const c = rise(frame, fps, 24)
  const glow = 0.7 + 0.3 * Math.sin(frame / (0.3 * fps))
  return (
    <Backdrop>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', gap: 24 }}>
        <div style={{ transform: `scale(${0.4 + pop * 0.6}) rotate(${(1 - pop) * -8}deg)`, opacity: Math.min(1, pop * 2) }}>
          <Logo size={150} glow={glow} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, opacity: a, transform: `translateY(${(1 - a) * 16}px)` }}>
          <Wordmark height={34} />
          <span style={{ color: '#fff', fontSize: 40, fontWeight: 500, letterSpacing: -0.5 }}>Code</span>
        </div>
        <div style={{ color: GOLD, fontSize: 52, fontWeight: 700, letterSpacing: -1, opacity: b, transform: `translateY(${(1 - b) * 14}px)` }}>{scene.title}</div>
        {scene.subtitle && (
          <div style={{ color: '#c9c5bc', fontSize: 28, fontWeight: 400, maxWidth: 1000, textAlign: 'center', opacity: c, transform: `translateY(${(1 - c) * 12}px)` }}>{scene.subtitle}</div>
        )}
      </AbsoluteFill>
    </Backdrop>
  )
}

/** A step label: number in gold, sliding in from below. */
const Caption = ({ step, text }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const p = rise(frame, fps, 8)
  const at = (frame / fps) * 30 // thirtieths of a second
  const shown = Math.round(interpolate(at, [8, 8 + text.length * 0.9], [0, text.length], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }))
  return (
    <div style={{
      position: 'absolute', left: 46, bottom: 44, display: 'flex', alignItems: 'center', gap: 16, padding: '14px 24px 14px 16px',
      borderRadius: 16, background: 'rgba(12,12,14,0.9)', border: '1px solid rgba(255,200,90,0.35)', boxShadow: '0 14px 44px rgba(0,0,0,0.6)',
      opacity: p, transform: `translateY(${(1 - p) * 28}px)`, fontFamily,
    }}>
      {step != null && (
        <span style={{ width: 42, height: 42, borderRadius: 21, background: GOLD, color: '#16130c', fontWeight: 700, fontSize: 23, display: 'flex', alignItems: 'center', justifyContent: 'center', transform: `scale(${0.6 + p * 0.4})` }}>{step}</span>
      )}
      {/* Typed in, the full text keeps the width from the start. */}
      <span style={{ color: '#f6f4ef', fontSize: 30, fontWeight: 600, letterSpacing: -0.2, position: 'relative' }}>
        <span style={{ visibility: 'hidden' }}>{text}</span>
        <span style={{ position: 'absolute', left: 0, top: 0, whiteSpace: 'nowrap' }}>{text.slice(0, shown)}</span>
      </span>
    </div>
  )
}

/** "1.8×" when a clip runs faster than real time. */
const Speed = ({ rate }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const p = rise(frame, fps, 14)
  return (
    <div style={{ position: 'absolute', right: 46, top: 40, padding: '6px 12px', borderRadius: 10, background: 'rgba(12,12,14,0.82)', border: '1px solid rgba(255,255,255,0.12)', color: '#d9d5cc', fontSize: 20, fontWeight: 600, opacity: p * 0.95, fontFamily }}>
      ▶▶ {rate}×
    </div>
  )
}

/**
 * A piece of a recording with a camera: keyframes { at, x, y, w } – at is a second of the recording, x/y the centre and
 * w the visible width in pixels of the recording (size, 1920×1080 unless given); between them the camera glides. Without keyframes the whole
 * desktop shows. marks { at, x, y } pulse a gold ring on a spot (a click) for a moment; tags { from, to, x, y, dx, dy,
 * text } pin a label to a spot, dx/dy screen pixels away; glow { from, to } lights the edge of the picture in gold.
 */
const PAD = 22
/** Seen for a moment: 0 → 1 → 0 over [from, to] (seconds of the recording). */
const blink = (t, from, to, edge = 0.25) =>
  interpolate(t, [from, from + edge, to - edge, to], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.quad) })

const EdgeGlow = ({ t, from, to }) => {
  const p = blink(t, from, to)
  const pulse = 0.75 + 0.25 * Math.sin((t - from) * 9)
  return <div style={{ position: 'absolute', inset: 0, borderRadius: 14, boxShadow: `inset 0 0 0 ${3 * p}px ${GOLD}, inset 0 0 ${60 * p}px rgba(255,200,90,${0.5 * p * pulse})` }} />
}

/** A label pinned to a spot: a dot on the spot, a thin gold line, the label. */
const Tag = ({ t, tag, at }) => {
  const p = blink(t, tag.from, tag.to)
  if (p <= 0) return null
  const end = { x: at.x + tag.dx * p, y: at.y + tag.dy * p }
  return (
    <>
      <svg style={{ position: 'absolute', inset: 0, overflow: 'visible' }} width="100%" height="100%">
        <line x1={at.x} y1={at.y} x2={end.x} y2={end.y} stroke={GOLD} strokeWidth={2.5} opacity={p} />
        <circle cx={at.x} cy={at.y} r={7 * p} fill={GOLD} />
        <circle cx={at.x} cy={at.y} r={7 + 14 * p} fill="none" stroke={GOLD} strokeWidth={2} opacity={0.5 * p} />
      </svg>
      <div style={{
        position: 'absolute', left: end.x, top: end.y, transform: `translate(${tag.dx < 0 ? '-100%' : tag.dx > 0 ? '0' : '-50%'}, ${tag.dy < 0 ? '-100%' : tag.dy > 0 ? '0' : '-50%'}) scale(${0.85 + 0.15 * p})`,
        padding: '9px 16px', borderRadius: 12, background: GOLD, color: '#17130a', fontSize: 25, fontWeight: 700, whiteSpace: 'nowrap', opacity: p, fontFamily,
        boxShadow: '0 10px 30px rgba(0,0,0,0.55)',
      }}>{tag.text}</div>
    </>
  )
}

const ClipScene = ({ scene }) => {
  const frame = useCurrentFrame()
  const { width, height } = useVideoConfig()
  const boxW = width - 2 * PAD
  const boxH = height - 2 * PAD
  const size = scene.size ?? SOURCE
  // Without a camera: the middle of the recording, as wide as the box allows.
  const keys = scene.camera?.length ? scene.camera : [{ at: 0, x: size.width / 2, y: size.height / 2, w: size.width }]
  const t = scene.from + (frame / FPS) * (scene.rate ?? 1)
  const ease = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.cubic) }
  const pick = key => (keys.length === 1 ? keys[0][key] : interpolate(t, keys.map(k => k.at), keys.map(k => k[key]), ease))
  // Never smaller than the box: a recording taller than 16:9 fits by its height.
  const w = Math.min(pick('w'), size.width, (size.height * boxW) / boxH)
  const k = boxW / w
  const h = boxH / k
  // Keep the view on the recording.
  const x = Math.min(size.width - w / 2, Math.max(w / 2, pick('x')))
  const y = Math.min(size.height - h / 2, Math.max(h / 2, pick('y')))
  return (
    <Backdrop>
      <div style={{ position: 'absolute', left: PAD, top: PAD, width: boxW, height: boxH, borderRadius: 14, overflow: 'hidden', background: '#000', boxShadow: '0 30px 80px rgba(0,0,0,0.65), 0 0 0 1px rgba(255,255,255,0.08)' }}>
        <div style={{ position: 'absolute', left: boxW / 2 - x * k, top: boxH / 2 - y * k, width: size.width * k, height: size.height * k }}>
          <OffthreadVideo
            src={staticFile(scene.src)}
            muted
            playbackRate={scene.rate ?? 1}
            trimBefore={Math.round(scene.from * FPS)}
            trimAfter={Math.round(scene.to * FPS)}
            style={{ width: '100%', height: '100%' }}
          />
          {(scene.marks ?? []).map((m, i) => {
            const p = (t - m.at) / 0.9
            if (p < 0 || p > 1) return null
            const r = 18 + p * 46 // screen pixels
            return <div key={i} style={{ position: 'absolute', left: m.x * k - r, top: m.y * k - r, width: 2 * r, height: 2 * r, borderRadius: '50%', border: `${4 * (1 - p) + 1}px solid ${GOLD}`, opacity: 1 - p, boxShadow: `0 0 24px rgba(255,200,90,${0.6 * (1 - p)})` }} />
          })}
        </div>
        {/* A soft vignette pulls the eye to the middle. */}
        <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(130% 100% at 50% 45%, rgba(0,0,0,0) 60%, rgba(0,0,0,0.45) 100%)' }} />
        {scene.glow && <EdgeGlow t={t} {...scene.glow} />}
      </div>
      {(scene.tags ?? []).map((tag, i) => (
        <Tag key={i} t={t} tag={tag} at={{ x: PAD + boxW / 2 + (tag.x - x) * k, y: PAD + boxH / 2 + (tag.y - y) * k }} />
      ))}
      {scene.rate > 1.2 && <Speed rate={scene.rate} />}
      {scene.caption && <Caption step={scene.step} text={scene.caption} />}
    </Backdrop>
  )
}

const OutroScene = ({ scene }) => {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const pop = spring({ frame, fps, config: { damping: 14, stiffness: 120 } })
  const a = rise(frame, fps, 6)
  const b = rise(frame, fps, 14)
  return (
    <Backdrop>
      <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', gap: 22 }}>
        <div style={{ color: GOLD, fontSize: 46, fontWeight: 700, letterSpacing: -0.8, opacity: a, transform: `translateY(${(1 - a) * 14}px)` }}>{scene.title}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, marginTop: 10, opacity: b, transform: `scale(${0.9 + pop * 0.1})` }}>
          <Logo size={64} glow={0.6} />
          <Wordmark height={30} />
          <span style={{ color: '#fff', fontSize: 36, fontWeight: 500 }}>Code</span>
        </div>
        {scene.subtitle && <div style={{ color: '#9a968d', fontSize: 24, opacity: b }}>{scene.subtitle}</div>}
      </AbsoluteFill>
    </Backdrop>
  )
}

const SCENES = { title: TitleScene, clip: ClipScene, outro: OutroScene }

export const Reel = ({ reel }) => (
  <TransitionSeries>
    {reel.scenes.flatMap((scene, i) => {
      const Scene = SCENES[scene.type]
      const parts = [
        <TransitionSeries.Sequence key={`s${i}`} durationInFrames={sceneFrames(scene)}>
          <Scene scene={scene} />
        </TransitionSeries.Sequence>,
      ]
      const next = reel.scenes[i + 1]
      if (next && between(scene, next)) {
        const clips = between(scene, next) === SLIDE
        parts.push(
          <TransitionSeries.Transition
            key={`t${i}`}
            presentation={clips ? slide({ direction: 'from-right' }) : fade()}
            timing={clips ? springTiming({ config: { damping: 200 }, durationInFrames: SLIDE }) : linearTiming({ durationInFrames: FADE })}
          />,
        )
      }
      return parts
    })}
  </TransitionSeries>
)
