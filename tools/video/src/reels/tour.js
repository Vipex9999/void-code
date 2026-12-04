// The README tour, cut from the workflow "README tour" (tools/record-tour.mjs); render.mjs turns its frames into
// tour.mp4. Times are seconds of tour.mp4, points and widths pixels of its 1280×800 window.
const tour = { src: 'tour.mp4', size: { width: 1280, height: 800 } }

export default {
  scenes: [
    { type: 'title', seconds: 2.2, title: 'A quick tour', subtitle: 'T3 Code with extras: same engine, a few more tools.' },
    {
      ...tour, type: 'clip', from: 0.2, to: 4.8, step: 1, caption: 'After each update: what is new',
      camera: [{ at: 0.2, x: 640, y: 400, w: 1280 }, { at: 1.2, x: 528, y: 330, w: 760 }],
    },
    {
      ...tour, type: 'clip', from: 5, to: 13.6, rate: 1.8, step: 2, caption: 'Every Claude thread gets the Token Optimizer bar',
      camera: [{ at: 5, x: 640, y: 400, w: 1280 }, { at: 6.4, x: 627, y: 350, w: 780 }],
    },
    {
      ...tour, type: 'clip', from: 13.6, to: 23.4, rate: 1.3, step: 3, caption: 'It reads the thread as Claude works',
      camera: [{ at: 13.6, x: 627, y: 350, w: 1000 }, { at: 16.4, x: 560, y: 230, w: 820 }, { at: 18.6, x: 560, y: 230, w: 820 }, { at: 19.8, x: 627, y: 560, w: 780 }],
      tags: [{ from: 20.2, to: 23.3, x: 600, y: 600, dx: 0, dy: -90, text: 'Context, cache and limits, live' }],
    },
    {
      ...tour, type: 'clip', from: 23.5, to: 33.3, rate: 1.7, step: 4, caption: 'Every extension in Settings, with its switch',
      camera: [{ at: 23.5, x: 640, y: 400, w: 1280 }, { at: 26.2, x: 720, y: 360, w: 1000 }, { at: 28.4, x: 760, y: 300, w: 860 }],
    },
    {
      ...tour, type: 'clip', from: 33.3, to: 45.6, rate: 1.8, step: 5, caption: 'Computer Use sets itself up in one go',
      camera: [{ at: 33.3, x: 640, y: 400, w: 1280 }, { at: 34.4, x: 624, y: 480, w: 1000 }, { at: 43, x: 640, y: 400, w: 1280 }],
      marks: [{ at: 35.4, x: 826, y: 726 }, { at: 42.3, x: 860, y: 737 }],
    },
    { type: 'outro', seconds: 2.8, title: 'Free and open, on top of T3 Code', subtitle: 'github.com/Vipex9999/void-code' },
  ],
}
