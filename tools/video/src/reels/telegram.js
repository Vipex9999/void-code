// The Telegram film: one chat, three moments. The cards are Telegram Remote's own, made by telegram-cards.mjs, only the
// threads are invented. Times are seconds of each scene; the phone stays from scene to scene,
// so each one names what already stands in the chat (at: -2).
const chat = [
  { at: 0.5, card: 'approval', tap: { at: 3.7, button: [0, 0] }, becomes: { at: 4.0, card: 'approved' } },
]
const settled = [{ at: -2, card: 'approved' }]
const done = { card: 'done', gap: 60 } // the message before is then out of sight, not cut

export default {
  data: 'telegram.json',
  cut: () => [
    { type: 'title', seconds: 2.6, title: 'Your threads, in your pocket', subtitle: 'Telegram Remote, built into Void Code' },
    { type: 'phone', seconds: 5.6, step: 1, clock: '14:34', caption: 'An agent needs your OK', text: 'You see the exact command and answer with one tap.', chat },
    { type: 'phone', seconds: 5, near: true, step: 2, clock: '14:46', caption: 'Done, at a glance', text: 'How long it took, what changed and how much of your limits is used.', chat: [...settled, { at: 0.8, ...done }] },
    { type: 'phone', seconds: 6.2, near: true, down: 0.6, step: 3, clock: '14:52', caption: 'Who is waiting for you?', text: 'Send /threads: who waits, and how far the others are.', chat: [...settled, { at: -2, ...done }, { at: 0.7, me: '/threads', gap: 26 }, { at: 1.4, card: 'threads' }] },
    { type: 'outro', seconds: 2.6 },
  ],
}
