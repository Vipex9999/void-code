// The Computer Use film, cut from the recordings of the workflow "Computer Use demo" (tools/record-computer-use.mjs;
// their <variant>.json says when what happened). Times are seconds of the recordings, rectangles [x, y, width, height]
// pixels of their 1920×1080 desktop.
const EXPLORER = [406, 203, 1125, 636]
const NOTEPAD = [33, 26, 1421, 744]
const DESKTOP = [0, 0, 1920, 1080]

export default {
  scenes: [
    { type: 'title', seconds: 2.6, title: 'Computer Use', subtitle: 'Agents work in your desktop apps, with your OK for each one' },
    {
      type: 'clip', src: 'explorer.mp4', from: 2.6, to: 14.4, rate: 3, step: 1, caption: 'Ask in a thread',
      camera: [{ rect: [210, 70, 1500, 920] }, { at: 4, rect: [560, 340, 880, 310] }],
    },
    {
      type: 'clip', src: 'explorer.mp4', from: 20.2, to: 23.9, step: 2, caption: 'One card names every app it may use',
      camera: [{ rect: [210, 70, 1500, 920] }, { at: 20.4, rect: [628, 340, 594, 450] }],
      spots: [{ from: 22.4, to: 24.6, rect: [1026, 740, 172, 30], dim: 0.35, radius: 10 }],
    },
    {
      type: 'clip', src: 'explorer.mp4', from: 28.6, to: 31.4, step: 3, caption: 'You always see when it is in control', text: 'A gold frame, and Esc stops it at once.',
      camera: [{ rect: DESKTOP }],
      lenses: [{ from: 29, to: 31.3, rect: [756, 8, 404, 56], zoom: 3, dy: 130 }],
    },
    {
      type: 'clip', src: 'explorer.mp4', from: 31.4, to: 36, rate: 1.3, step: 4, caption: 'It finds its way through your folders',
      camera: [{ at: 31.4, rect: EXPLORER }],
    },
    {
      type: 'clip', src: 'explorer.mp4', from: 38, to: 48, rate: 2.2, step: 5, caption: 'and writes where you want it',
      camera: [{ rect: NOTEPAD }, { at: 38.6, rect: [33, 26, 722, 520] }],
    },
    {
      type: 'clip', src: 'explorer-in-view.mp4', from: 32, to: 42, rate: 1.9, step: 6, caption: 'Keep the chat in view if you like',
      camera: [{ rect: DESKTOP }, { at: 34, rect: [404, 0, 1496, 860] }],
    },
    { type: 'outro', seconds: 2.6 },
  ],
}
