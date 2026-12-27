// The README tour, cut from the workflow "README tour" (tools/record-tour.mjs). render.mjs turns its frames into
// tour.mp4; desktop.mp4 is the whole screen while the window is closed. tour.json, beside them, says when what happened
// and where it stood. Times are seconds of the recording, rectangles [x, y, width, height] of its 1280×800 window or its
// 1920×1080 desktop. The phone's card comes from telegram-cards.mjs, whose files go into the same folder.
const tour = { type: 'clip', src: 'tour.mp4', size: { width: 1280, height: 800 } }
const WINDOW = [0, 0, 1280, 800]
const SETTINGS = [40, 40, 1200, 720]
const SETUP = [352, 16, 576, 768]
const DESKTOP = [0, 0, 1920, 1080]
const closed = { step: 6, caption: 'Close the window, agents keep working' }

export default {
  data: 'telegram.json',
  cut: () => [
    { type: 'title', seconds: 2.6, title: 'Your coding agents, with the tools they were missing' },
    {
      ...tour, from: 16.2, to: 22.8, step: 1, caption: 'See what it uses while it works', text: 'Context, prompt cache and usage limits, right at the prompt.',
      camera: [{ rect: WINDOW }],
      lenses: [{ from: 18.1, to: 22.4, rect: [298, 614, 658, 100], zoom: 3, dy: -190 }],
    },
    {
      ...tour, from: 29.2, to: 39.9, rate: 1.6, step: 2, caption: 'Settings: seven areas, one search', text: 'It knows everyday words too.',
      camera: [{ rect: SETTINGS }],
      spots: [{ from: 30.2, to: 33, rect: [49, 89, 223, 248], pad: 2 }],
      pointer: [{ at: 33, x: 420, y: 300 }, { at: 34.11, x: 141, y: 65, click: true }, { at: 35.9, x: 330, y: 330 }],
      lenses: [{ from: 36.3, to: 39.5, rect: [41, 46, 240, 98], zoom: 2.6, dx: 120, dy: 90 }],
    },
    {
      ...tour, from: 43, to: 49.2, rate: 1.15, step: 3, caption: 'All your skills on one page', text: 'How often Claude used them, and the room they take.',
      camera: [{ rect: SETTINGS }, { at: 43.6, over: 0.8, rect: [328, 143, 864, 590] }],
      spots: [{ from: 44.5, to: 46, rect: [1002, 352, 92, 376], dim: 0.42, pad: 4 }],
      pointer: [{ at: 45.6, x: 960, y: 560 }, { at: 46.33, x: 1152, y: 705, click: true }],
    },
    {
      ...tour, from: 56.9, to: 67.8, rate: 1.7, step: 4, beside: true, caption: 'Computer Use sets itself up', text: 'One click, and every step tells you when it is ready.',
      camera: [{ rect: SETUP }],
      lenses: [{ from: 61.2, to: 65, rect: [372, 262, 536, 190], zoom: 1.3 }],
      pointer: [{ at: 57.5, x: 700, y: 600 }, { at: 58.51, x: 820, y: 751, click: true }, { at: 66.03, x: 865, y: 751, click: true }],
    },
    {
      type: 'phone', seconds: 4.5, near: true, step: 5, clock: '14:46', caption: 'Take your threads with you', text: 'Telegram Remote: your bot, your PC.',
      chat: [{ at: -2, card: 'approved' }, { at: 0.6, card: 'done', gap: 60 }],
    },
    {
      ...tour, ...closed, from: 72.6, to: 78.2, rate: 1.7, text: 'Turn it on in Settings, General, Basics.',
      camera: [{ rect: [321, 480, 878, 208] }],
      spots: [{ from: 74.5, to: 78, rect: [338, 595, 844, 83], dim: 0.4, pad: 2 }],
      pointer: [{ at: 73, x: 960, y: 560 }, { at: 73.9, x: 1152, y: 636, click: true }],
    },
    {
      type: 'clip', ...closed, src: 'desktop.mp4', from: 4.8, to: 17, rate: 1.7, text: 'The symbol by the clock brings it back.',
      camera: [{ rect: DESKTOP }, { at: 13.6, over: 0.8, rect: [208, 50, 1484, 913] }],
      lenses: [{ from: 7.3, to: 13.6, rect: [1684, 1033, 236, 46], zoom: 4, dx: -200, dy: -220 }],
      pointer: [{ at: 5, x: 1330, y: 400 }, { at: 6.37, x: 1671, y: 72, click: true }, { at: 12.75, x: 1734, y: 1056, click: true }],
    },
    { type: 'outro', seconds: 2.6 },
  ],
}
