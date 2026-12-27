// The cut of the README films (tools/video): camera and timing are plain arithmetic, and every reel keeps to the rules
// that make a film readable. No Remotion, nothing is rendered.
//   node --test void/tests/video.test.mjs
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { FILM, STAGE, STAGE_BESIDE, during, glide, inside, place, pointerAt, viewAt } from '../../tools/video/src/camera.js'
import { FPS, TURN, between, captions, filmTime, goesOn, isClip, reelFrames, sceneFrames } from '../../tools/video/src/timing.js'
import computerUse from '../../tools/video/src/reels/computer-use.js'
import telegram from '../../tools/video/src/reels/telegram.js'
import tour from '../../tools/video/src/reels/tour.js'

const WINDOW = [0, 0, 1280, 800], PANEL = [300, 600, 650, 160]
const near = (a, b, text) => assert.ok(Math.abs(a - b) < 0.01, `${text}: ${a} is not ${b}`)

describe('camera', () => {
  test('a view is shown whole, on the stage and in its own shape', () => {
    for (const stage of [STAGE, STAGE_BESIDE]) {
      for (const rect of [WINDOW, PANEL, [0, 0, 300, 900], [10, 10, 40, 40]]) {
        const box = place(rect, { stage })
        assert.ok(box.x >= stage.x - 0.01 && box.y >= stage.y - 0.01 && box.x + box.width <= stage.x + stage.width + 0.01 && box.y + box.height <= stage.y + stage.height + 0.01)
        near(box.width / box.height, rect[2] / rect[3], 'shape')
        assert.ok(box.scale <= 2.2, 'never blown up beyond what a recording holds')
      }
    }
    assert.ok(STAGE.y + STAGE.height < FILM.height - 180, 'room for the words under the window')
  })

  test('a move starts and ends exactly, and never leaves the way between', () => {
    assert.deepEqual(glide(WINDOW, PANEL, 0), WINDOW)
    assert.deepEqual(glide(WINDOW, PANEL, 1), PANEL)
    for (let p = 0.05; p < 1; p += 0.05) {
      const [x, y, w, h] = glide(WINDOW, PANEL, p)
      assert.ok(x >= 0 && y >= 0 && x + w <= 1280.01 && y + h <= 800.01, `inside at ${p}`)
      assert.ok(x <= PANEL[0] + 0.01 && x + w >= PANEL[0] + PANEL[2] - 0.01, `the target stays in the picture at ${p}`)
    }
    const side = glide([0, 0, 400, 300], [500, 0, 400, 300], 0.5)
    near(side[0], 250, 'a way without a zoom'); near(side[2], 400, 'keeps its size')
  })

  test('moves follow each other without a jump', () => {
    const moves = [{ at: 1, rect: PANEL, over: 1 }, { at: 1.6, rect: WINDOW, over: 1 }]
    let last = viewAt(WINDOW, moves, 0)
    for (let t = 0; t < 4; t += 1 / FPS) {
      const now = viewAt(WINDOW, moves, t)
      now.forEach((v, i) => assert.ok(Math.abs(v - last[i]) < 40, `a jump at ${t}`))
      last = now
    }
    assert.deepEqual(last, WINDOW)
  })

  test('a rectangle over the edge is moved in', () => {
    assert.deepEqual(inside([1200, -20, 200, 900], { width: 1280, height: 800 }), [1080, 0, 200, 800])
  })

  test('the pointer is at its stops in time and rests between them', () => {
    const stops = [{ at: 1, x: 0, y: 0 }, { at: 5, x: 800, y: 300, click: true }]
    assert.deepEqual(pointerAt([], 1), null)
    for (const t of [0, 1, 3]) assert.deepEqual(pointerAt(stops, t), { x: 0, y: 0 }, `rests at ${t}`)
    for (const t of [5, 9]) { near(pointerAt(stops, t).x, 800, 'x'); near(pointerAt(stops, t).y, 300, 'y') }
    assert.equal(during(2, 2, 5), 0)
    assert.equal(during(3, 2, 5), 1)
  })
})

describe('timing', () => {
  const clip = (from, to, more) => ({ type: 'clip', src: 'a.mp4', from, to, ...more })

  test('a clip that goes on is one shot, everything else turns', () => {
    const scenes = [{ type: 'title', seconds: 2 }, clip(0, 4, { rate: 2, caption: 'One' }), clip(4, 6, { caption: 'One' }), clip(8, 9, { caption: 'Two' })]
    assert.equal(goesOn(scenes[1], scenes[2]), true)
    assert.equal(goesOn(clip(0, 4), clip(4, 5, { beside: true })), false, 'the window stands elsewhere')
    assert.deepEqual(scenes.slice(1).map((s, i) => between(scenes[i], s)), [TURN, 0, TURN])
    assert.equal(reelFrames({ scenes }), 7 * FPS - 2 * TURN)
    assert.equal(filmTime(scenes[1], 3), 1.5)
    assert.equal(filmTime({ type: 'clip', image: 'a.png', seconds: 3 }, 2), 2)
  })

  test('words that stay the same are one caption, and one leaves before the next', () => {
    const list = captions({ scenes: [clip(0, 2, { step: 1, caption: 'One' }), clip(2, 4, { step: 1, caption: 'One' }), clip(5, 7, { step: 2, caption: 'Two' })] })
    assert.deepEqual(list.map(c => c.caption), ['One', 'Two'])
    assert.ok(list[0].end <= list[1].start + 10)
  })
})

describe('the films', () => {
  const films = { 'Computer Use': computerUse, Telegram: telegram, Tour: tour }
  for (const [name, reel] of Object.entries(films)) {
    test(name, () => {
      const scenes = reel.scenes ?? reel.cut({})
      const seconds = reelFrames({ scenes }) / FPS
      assert.ok(seconds >= 12 && seconds <= 42, `${seconds} s`)
      assert.equal(scenes[0].type, 'title')
      assert.equal(scenes.at(-1).type, 'outro')
      const steps = [...new Set(scenes.map(s => s.step).filter(Boolean))]
      assert.deepEqual(steps, steps.map((_, i) => i + 1), 'chapters count up from 1')
      assert.ok(steps.length <= 6, 'at most six chapters')
      for (const scene of scenes) {
        const words = [scene.title, scene.subtitle, scene.caption, scene.text].filter(Boolean)
        for (const text of words) assert.doesNotMatch(text, /[\u2013\u2014]|open source|free and open|\p{Extended_Pictographic}/iu, text)
        if (scene.type !== 'title' && scene.type !== 'outro') assert.ok(scene.caption.length <= 46, `too long to read in passing: ${scene.caption}`)
        assert.ok(sceneFrames(scene) > 2 * TURN, `${scene.caption ?? scene.type}: gone before it stands`)
        if (scene.type !== 'clip') continue
        const { width, height } = scene.size ?? { width: 1920, height: 1080 }
        for (const { rect } of [...scene.camera ?? [], ...scene.spots ?? [], ...scene.lenses ?? []]) {
          assert.deepEqual(inside(rect, { width, height }), rect, `${scene.caption}: a rectangle outside the recording`)
        }
        if (isClip(scene)) {
          assert.ok(scene.to > scene.from)
          // The camera's first view stands from the start; a later one, a light or a lens belongs into the scene.
          for (const at of [...(scene.camera ?? []).slice(1).map(m => m.at), ...[...scene.spots ?? [], ...scene.lenses ?? []].map(s => s.from), ...(scene.pointer ?? []).map(p => p.at)]) {
            assert.ok(at >= scene.from && at <= scene.to, `${scene.caption}: ${at} is not in ${scene.from} to ${scene.to}`)
          }
        }
      }
    })
  }
})
