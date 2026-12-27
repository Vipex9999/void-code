import { Composition, staticFile } from 'remotion'
import { Reel } from './Reel.jsx'
import { FILM } from './camera.js'
import { FPS, reelFrames } from './timing.js'
import computerUse from './reels/computer-use.js'
import telegram from './reels/telegram.js'
import tour from './reels/tour.js'

// One composition per README film. Its recordings are copied to public/ by render.mjs. A reel is { scenes }, or
// { data, cut }: then cut(json) makes the scenes from public/<data>, the times and places the recording wrote down.
const reels = [{ id: 'ComputerUse', reel: computerUse }, { id: 'Telegram', reel: telegram }, { id: 'Tour', reel: tour }]

const load = async reel => {
  if (!reel.data) return { reel, cards: null }
  const answer = await fetch(staticFile(reel.data))
  if (!answer.ok) throw new Error(`public/${reel.data} is missing: render.mjs copies it from the recordings`)
  const json = await answer.json()
  return { reel: { scenes: reel.cut(json) }, cards: json.cards ?? null }
}

export const Root = () => (
  <>
    {reels.map(({ id, reel }) => (
      <Composition
        key={id} id={id} component={Reel} fps={FPS} width={FILM.width} height={FILM.height} defaultProps={{}}
        calculateMetadata={async () => { const props = await load(reel); return { props, durationInFrames: reelFrames(props.reel) } }}
      />
    ))}
  </>
)
