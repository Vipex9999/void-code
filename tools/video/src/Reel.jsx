// A README film is a reel: a list of scenes (reels/*.js). The ground and the words stand above the scenes, only the
// picture changes. A rectangle is always [x, y, width, height] in pixels of the recording, a time a second of it.
//
// { type: 'title', seconds, title, subtitle }    { type: 'outro', seconds }    the outro's words are fixed
//
// { type: 'clip', src, from, to, rate, size }    a piece of public/<src>; rate 2 = twice as fast; size = the recording's
//   { type: 'clip', image, seconds, size }       pixels as the rectangles count them, 1920×1080 unless given (a film
//                                                of twice as many pixels stays sharp in a zoom), or a still picture
//   step, caption, text                          number, words and a smaller line, in a row under the window
//   beside: true                                 words on the left, window on the right: for something tall
//   camera: [{ rect }, { at, rect, over }]       first view, then each move: starts at `at`, takes `over` s of the film
//                                                (1.2). The window shows exactly the rectangle, so end it where a panel
//                                                ends and no text is cut. max: largest zoom (2.2)
//   spots:  [{ from, to, rect, dim, pad }]       a gold line around a part, the rest dimmed
//   lenses: [{ from, to, rect, zoom, dx, dy }]   a part enlarged, moved by dx, dy film pixels from its place;
//                                                the pointer and its clicks are in it too
//   pointer: [{ at, x, y, click }]               a drawn pointer that is there at `at`, and a wave where it clicks; for
//                                                recordings without one. marks: [{ at, x, y }] = only the wave
//   A clip that starts where the last one stopped (same src, to = from) goes on without a cut.
//
// { type: 'phone', seconds, clock, near, down, chat, step, caption, text }    see Phone.jsx; phones in a row stay one phone
//
// A reel is { scenes }, or { data, cut }: cut(json) makes the scenes, and the json's `cards` go to the phone.
import { AbsoluteFill } from 'remotion'
import { TransitionSeries, linearTiming } from '@remotion/transitions'
import { between, captions, goesOn, sceneFrames } from './timing.js'
import { Backdrop } from './look.jsx'
import { Captions } from './Caption.jsx'
import { ClipScene, lastView } from './Clip.jsx'
import { PhoneScene } from './Phone.jsx'
import { OutroScene, TitleScene } from './TitleOutro.jsx'
import { depth } from './depth.jsx'

const SCENES = { title: TitleScene, clip: ClipScene, phone: PhoneScene, outro: OutroScene }

export const Reel = ({ reel, cards }) => (
  <Backdrop>
    <TransitionSeries>
      {reel.scenes.flatMap((scene, i) => {
        const Scene = SCENES[scene.type]
        if (!Scene) throw new Error(`Scene ${i + 1}: there is no type "${scene.type}"`)
        const before = reel.scenes[i - 1], next = reel.scenes[i + 1]
        return [
          <TransitionSeries.Sequence key={`s${i}`} durationInFrames={sceneFrames(scene)}>
            <AbsoluteFill><Scene scene={scene} cards={cards} start={scene.type === 'clip' && goesOn(before, scene) ? lastView(before) : undefined} /></AbsoluteFill>
          </TransitionSeries.Sequence>,
          next && between(scene, next) > 0 && (
            <TransitionSeries.Transition key={`t${i}`} presentation={depth()} timing={linearTiming({ durationInFrames: between(scene, next) })} />
          ),
        ].filter(Boolean)
      })}
    </TransitionSeries>
    <Captions list={captions(reel)} />
  </Backdrop>
)
