// The Computer Use video. Times are seconds of the recordings (tools/record-computer-use.mjs), points and widths are
// pixels of their 1920×1080 desktop. rate > 1 speeds up the waiting; camera keyframes zoom to where it happens, so the
// text stays readable at README width; marks pulse a gold ring on a spot.
export default {
  scenes: [
    { type: 'title', seconds: 2.6, title: 'Computer Use', subtitle: 'Your agent works in desktop apps, with your OK for each one.' },
    {
      type: 'clip', src: 'chat-hidden.mp4', from: 1.4, to: 10.4, rate: 1.8, step: 1, caption: 'Ask in any Claude thread',
      camera: [{ at: 1.4, x: 1005, y: 470, w: 1500 }, { at: 4, x: 1005, y: 505, w: 900 }],
    },
    {
      type: 'clip', src: 'chat-hidden.mp4', from: 16.6, to: 21.2, step: 2, caption: 'Approve exactly the apps it may use',
      camera: [{ at: 16.6, x: 1150, y: 450, w: 1500 }, { at: 17.8, x: 924, y: 474, w: 760 }],
      marks: [{ at: 20.1, x: 1120, y: 590 }],
    },
    {
      // The takeover: the gold frame around the screen, then the bar at its top.
      type: 'clip', src: 'chat-hidden.mp4', from: 22.2, to: 24.8, step: 3, caption: 'You always see when it is in control',
      camera: [{ at: 22.2, x: 960, y: 540, w: 1920 }, { at: 23.1, x: 960, y: 540, w: 1920 }, { at: 23.9, x: 960, y: 175, w: 640 }],
      glow: { from: 22.25, to: 23.4 },
      tags: [
        { from: 22.35, to: 23.4, x: 6, y: 470, dx: 80, dy: 0, text: 'Gold frame: Void Code is at the wheel' },
        { from: 23.8, to: 24.75, x: 1068, y: 46, dx: 40, dy: 80, text: 'Esc stops it at any time' },
      ],
    },
    {
      type: 'clip', src: 'chat-hidden.mp4', from: 24.8, to: 32.6, rate: 1.5, step: 4, caption: 'It uses the real mouse and keyboard',
      camera: [{ at: 24.8, x: 960, y: 175, w: 640 }, { at: 25.9, x: 540, y: 330, w: 760 }, { at: 30.5, x: 560, y: 330, w: 760 }, { at: 32.6, x: 960, y: 420, w: 1700 }],
    },
    {
      type: 'clip', src: 'chat-in-view.mp4', from: 20.2, to: 29.4, rate: 1.4, step: 5, caption: 'Or keep the chat in view while it works',
      camera: [{ at: 20.2, x: 1080, y: 440, w: 1820 }, { at: 21.4, x: 1690, y: 380, w: 760 }, { at: 23.2, x: 1690, y: 380, w: 760 }, { at: 24.4, x: 560, y: 330, w: 820 }],
    },
    { type: 'outro', seconds: 3, title: 'Built into Void Code', subtitle: 'github.com/Vipex9999/void-code' },
  ],
}
