// The first and the last seconds. The first picture is also what stands in the README before the film moves: the name is
// there from the start and only settles.
import { AbsoluteFill, useCurrentFrame } from 'remotion'
import { FPS } from './timing.js'
import { smooth } from './camera.js'
import { Brand, INK, Logo, METAL, rise } from './look.jsx'

export const TitleScene = ({ scene }) => {
  const t = useCurrentFrame() / FPS
  const settle = smooth(t / 1.1)
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 34, transform: `translateY(${(1 - settle) * 46}px) scale(${1.05 - 0.05 * settle})` }}>
        <Logo size={128} />
        <Brand size={58} />
      </div>
      <div style={{ marginTop: 58, fontSize: 64, fontWeight: 600, letterSpacing: -1.6, lineHeight: 1.15, textAlign: 'center', maxWidth: 1400, textWrap: 'balance', ...rise(t, 0.35) }}>{scene.title}</div>
      <div style={{ marginTop: 34, width: 96 * smooth((t - 0.6) / 0.7), height: 4, borderRadius: 2, background: METAL }} />
      {scene.subtitle && <div style={{ marginTop: 32, fontSize: 36, color: INK.soft, ...rise(t, 0.65) }}>{scene.subtitle}</div>}
    </AbsoluteFill>
  )
}

export const OutroScene = () => {
  const t = useCurrentFrame() / FPS
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 28, ...rise(t, 0.25) }}>
        <Logo size={96} />
        <Brand size={44} />
      </div>
      <div style={{ marginTop: 50, fontSize: 50, fontWeight: 600, letterSpacing: -1, ...rise(t, 0.45) }}>Free to use. Built on T3 Code. Unofficial.</div>
      <div style={{ marginTop: 26, fontSize: 32, color: INK.soft, ...rise(t, 0.65) }}>github.com/Vipex9999/void-code</div>
    </AbsoluteFill>
  )
}
