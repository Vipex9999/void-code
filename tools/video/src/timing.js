// How long the scenes of a reel are and when each caption stands. Pure arithmetic, tested in void/tests/video.test.mjs.
export const FPS = 60
export const TURN = 42 // frames of the change from one scene to the next

export const isClip = scene => scene.type === 'clip' && !scene.image
export const sceneFrames = scene => isClip(scene)
  ? Math.round(((scene.to - scene.from) / (scene.rate ?? 1)) * FPS)
  : Math.round(scene.seconds * FPS)

/** A clip that goes on where the last one stopped keeps the window, and so does the phone: only the words change. */
export const goesOn = (a, b) => !!a && !!b && ((a.type === 'phone' && b.type === 'phone') || (isClip(a) && isClip(b) && a.src === b.src && a.to === b.from && !a.beside === !b.beside))
export const between = (a, b) => (goesOn(a, b) ? 0 : TURN)

export const reelFrames = reel => reel.scenes.reduce((sum, scene, i) => sum + sceneFrames(scene) - (i ? between(reel.scenes[i - 1], scene) : 0), 0)

/** Seconds of the recording → seconds since the scene began. */
export const filmTime = (scene, at) => (isClip(scene) ? (at - scene.from) / (scene.rate ?? 1) : at)

/** The captions of a reel with the frames they stand: neighbours with the same words are one. */
export const captions = reel => {
  const list = []
  let start = 0
  reel.scenes.forEach((scene, i) => {
    const next = reel.scenes[i + 1]
    const stop = start + sceneFrames(scene) - (next ? between(scene, next) : 0)
    const end = next ? stop + 6 : stop // gone before the next words come and before the outro stands
    const last = list.at(-1)
    if (scene.caption) {
      const item = { step: scene.step, caption: scene.caption, text: scene.text, beside: scene.type === 'phone' || !!scene.beside, rate: isClip(scene) ? scene.rate ?? 1 : 1 }
      if (last && last.end >= start && ['step', 'caption', 'text', 'beside', 'rate'].every(k => last[k] === item[k])) last.end = end
      else list.push({ ...item, start, end })
    }
    start = stop
  })
  return list
}
