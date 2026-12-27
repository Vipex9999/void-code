// The README tour, cut from the workflow "README tour" (tools/record-tour.mjs); render.mjs turns its frames into
// tour.mp4. Times are seconds of tour.mp4, rectangles [x, y, width, height] pixels of its 1280×800 window.
const tour = { type: 'clip', src: 'tour.mp4', size: { width: 1280, height: 800 } }
const WINDOW = [0, 0, 1280, 800]
const SETTINGS = [42, 39, 1200, 722]
const SETUP = [352, 16, 576, 768]

export default {
  scenes: [
    { type: 'title', seconds: 2.6, title: 'Your coding agents, with the tools they were missing' },
    {
      ...tour, from: 5.4, to: 13.4, rate: 2, step: 1, caption: 'Start a thread',
      camera: [{ rect: WINDOW }, { at: 6.4, rect: [290, 190, 678, 330] }],
    },
    {
      ...tour, from: 13.8, to: 20.6, rate: 1.2, step: 2, caption: 'See what it costs while it works', text: 'Context, prompt cache and usage limits, right at the prompt.',
      camera: [{ rect: WINDOW }],
      lenses: [{ from: 16, to: 20.4, rect: [322, 626, 436, 50], zoom: 3, dx: 80, dy: -150 }],
    },
    {
      ...tour, from: 24.4, to: 29.6, rate: 1.4, step: 3, caption: 'Every feature has its place in the settings',
      camera: [{ rect: WINDOW }, { at: 24.6, rect: SETTINGS }],
    },
    {
      ...tour, from: 32, to: 41.8, rate: 2.2, step: 4, beside: true, caption: 'Computer Use sets itself up', text: 'One click, and every step tells you when it is ready.',
      camera: [{ rect: SETUP }],
      spots: [{ from: 37, to: 40.6, rect: [376, 266, 524, 178], dim: 0.4 }],
    },
    { type: 'outro', seconds: 2.6 },
  ],
}
