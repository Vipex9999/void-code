import { Composition } from 'remotion'
import { FPS, Reel, reelFrames } from './Reel.jsx'
import computerUse from './reels/computer-use.js'
import tour from './reels/tour.js'

// One composition per README video. A reel is a list of scenes (reels/*.js); the recordings it cuts from are copied
// to public/ by render.mjs.
const reels = [{ id: 'ComputerUse', reel: computerUse }, { id: 'Tour', reel: tour }]

export const Root = () => (
  <>
    {reels.map(({ id, reel }) => (
      <Composition key={id} id={id} component={Reel} durationInFrames={reelFrames(reel)} fps={FPS} width={1280} height={720} defaultProps={{ reel }} />
    ))}
  </>
)
