// What every scene shares: Void Code's dark, its gold as an accent (void/web/apps/web/src/void-theme.css), Inter.
import { AbsoluteFill, Img, staticFile } from 'remotion'
import { Ban, Check, ChevronLeft, CircleQuestionMark, Clipboard, FastForward, FileText, Lock, MessageSquare, Mic, Search, Square } from 'lucide-static'
import { loadFont } from '@remotion/google-fonts/Inter'
import { smooth } from './camera.js'

export const { fontFamily } = loadFont('normal', { weights: ['400', '500', '600', '700'], subsets: ['latin'] })
export const GOLD = '#e0a74e'
export const METAL = 'linear-gradient(105deg, #f6dfa8 0%, #e0a74e 38%, #f3d493 58%, #b67c2c 100%)'
export const INK = { strong: '#f5f3ee', soft: '#aeaaa1', faint: '#7d7a73' }

/** Stands still for the whole film: a calm ground, lighter than the app's black, warm where the light comes from. */
export const Backdrop = ({ children }) => (
  <AbsoluteFill style={{
    background: 'radial-gradient(70% 62% at 50% 34%, rgba(224,167,78,0.15) 0%, rgba(224,167,78,0.05) 45%, rgba(224,167,78,0) 78%), linear-gradient(180deg, #262321 0%, #1b1a1b 46%, #111113 100%)',
    fontFamily, color: INK.strong,
  }}>
    {children}
  </AbsoluteFill>
)

/** Comes up softly: seconds since the scene began, and when it starts. */
export const rise = (t, at = 0, way = 18, over = 0.6) => {
  const p = smooth((t - at) / over)
  return { opacity: p, transform: `translateY(${(1 - p) * way}px)` }
}

/** The "VOID" mark of the app (void/assets/Wordmark.tsx). */
export const Wordmark = ({ height = 40, color = '#fff' }) => (
  <svg height={height} viewBox="0 0 196 57" fill="none">
    <path d="M6 0 27 51 48 0M67 6H105V51H67ZM126 0V57M147 6H172L188 21V36L172 51H147Z" stroke={color} strokeWidth={12} strokeLinejoin="bevel" />
  </svg>
)

/** The app icon. The PNG has a light rim; it is clipped away so only the black tile shows. */
export const Logo = ({ size }) => (
  <div style={{ position: 'relative', width: size, height: size, flex: 'none', borderRadius: size * 0.22, overflow: 'hidden', boxShadow: `0 ${size * 0.14}px ${size * 0.4}px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.14)` }}>
    <Img src={staticFile('icon.png')} style={{ position: 'absolute', width: size * 1.12, height: size * 1.12, left: -size * 0.06, top: -size * 0.06 }} />
  </div>
)

export const Brand = ({ size = 34 }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: size * 0.42 }}>
    <Wordmark height={size} />
    <span style={{ fontSize: size * 1.18, fontWeight: 500, letterSpacing: -0.5, lineHeight: 1 }}>Code</span>
  </div>
)

/** Lucide's line icons, as in the app: `icon` for the HTML of a chat card, `Icon` for everything else. */
const ICONS = { check: Check, lock: Lock, ban: Ban, message: MessageSquare, file: FileText, search: Search, question: CircleQuestionMark, clipboard: Clipboard, stop: Square, back: ChevronLeft, mic: Mic, forward: FastForward }
export const icon = (name, size, color = 'currentColor', width = 2) => ICONS[name].replace(/<svg[^>]*>/, () =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" style="flex:none;vertical-align:-0.14em">`).replace(/\n\s*/g, '')
export const Icon = ({ name, size = 24, color, width }) => <span style={{ display: 'inline-flex' }} dangerouslySetInnerHTML={{ __html: icon(name, size, color, width) }} />
