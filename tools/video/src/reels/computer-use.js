// The Computer Use video, cut from the recordings of the workflow "Computer Use demo" (tools/record-computer-use.mjs;
// their <variant>.json says when what happened). Times are seconds of the recordings, points and widths pixels of
// their 1920×1080 desktop. rate > 1 speeds up the waiting; the camera zooms to where it happens, so the text stays
// readable at README width.
export default {
  scenes: [
    { type: 'title', seconds: 2.4, title: 'Computer Use', subtitle: 'Your agent works in desktop apps, with your OK for each one.' },
    {
      type: 'clip', src: 'explorer.mp4', from: 1.6, to: 14.6, rate: 2.6, step: 1, caption: 'Ask in any Claude thread',
      camera: [{ at: 1.6, x: 1005, y: 470, w: 1500 }, { at: 3.4, x: 1005, y: 500, w: 1050 }],
    },
    {
      type: 'clip', src: 'explorer.mp4', from: 22.1, to: 26.9, rate: 1.15, step: 2, caption: 'One card: exactly the apps it may use',
      camera: [{ at: 22.1, x: 1100, y: 520, w: 1500 }, { at: 23.1, x: 925, y: 553, w: 860 }],
      marks: [{ at: 26.2, x: 1114, y: 730 }],
    },
    {
      // The takeover: the gold frame around the screen, then the bar at its top.
      type: 'clip', src: 'explorer.mp4', from: 27.4, to: 30, step: 3, caption: 'You always see when it is in control',
      camera: [{ at: 27.4, x: 960, y: 540, w: 1920 }, { at: 28.4, x: 960, y: 540, w: 1920 }, { at: 29.1, x: 960, y: 175, w: 640 }],
      glow: { from: 27.45, to: 28.7 },
      tags: [
        { from: 27.55, to: 28.6, x: 6, y: 470, dx: 80, dy: 0, text: 'Gold frame: Void Code is at the wheel' },
        { from: 29.0, to: 29.95, x: 1068, y: 46, dx: 40, dy: 80, text: 'Esc stops it at any time' },
      ],
    },
    {
      type: 'clip', src: 'explorer.mp4', from: 31.9, to: 41.4, rate: 1.3, step: 4, caption: 'It clicks through your folders',
      camera: [{ at: 31.9, x: 968, y: 524, w: 1300 }, { at: 33.2, x: 650, y: 470, w: 900 }],
      marks: [{ at: 34.0, x: 495, y: 527 }, { at: 37.9, x: 638, y: 500 }, { at: 40.9, x: 625, y: 392 }],
    },
    {
      type: 'clip', src: 'explorer.mp4', from: 41.4, to: 55.8, rate: 2.2, step: 5, caption: 'and types with the real keyboard',
      camera: [{ at: 41.4, x: 900, y: 560, w: 1500 }, { at: 43, x: 560, y: 420, w: 820 }, { at: 46.5, x: 560, y: 420, w: 820 }, { at: 54, x: 560, y: 610, w: 820 }],
    },
    {
      type: 'clip', src: 'explorer-in-view.mp4', from: 33, to: 44, rate: 1.7, step: 6, caption: 'Or keep the chat in view while it works',
      camera: [{ at: 33, x: 960, y: 520, w: 1920 }, { at: 35, x: 1680, y: 400, w: 820 }, { at: 38.2, x: 1680, y: 400, w: 820 }, { at: 39.6, x: 420, y: 250, w: 820 }],
    },
    { type: 'outro', seconds: 3, title: 'Built into Void Code', subtitle: 'github.com/Vipex9999/void-code' },
  ],
}
