// The change between two scenes: the old one steps back into the dark, the new one comes up from below, a little
// tilted, and lands flat. The ground and the words do not move.
import { AbsoluteFill } from 'remotion'
import { smooth } from './camera.js'

const Depth = ({ children, presentationDirection, presentationProgress: p }) => {
  const style = presentationDirection === 'exiting'
    ? { opacity: 1 - smooth(p / 0.62), transform: `perspective(2400px) translateY(${-26 * smooth(p)}px) scale(${1 - 0.09 * smooth(p)})`, filter: p > 0.02 ? `blur(${8 * smooth(p / 0.7)}px)` : undefined }
    : { opacity: smooth((p - 0.22) / 0.5), transform: `perspective(2400px) translateY(${(1 - smooth((p - 0.1) / 0.9)) * 120}px) rotateX(${(1 - smooth((p - 0.1) / 0.9)) * 9}deg)` }
  return <AbsoluteFill style={{ ...style, transformOrigin: '50% 60%' }}>{children}</AbsoluteFill>
}

export const depth = () => ({ component: Depth, props: {} })
