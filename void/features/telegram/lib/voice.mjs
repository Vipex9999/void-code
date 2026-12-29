// Telegram voice messages both ways (plan 7.1, 7.2).
//   in   a voice note → lib/audio.mjs (Ogg/Opus → 16 kHz PCM) → T3's own speech recognition, the model the user set up
//        in Void Code under Settings → General → Voice (POST /api/voice/transcribe). Nothing new to download, nothing leaves
//        the PC. Without a model the thread gets the audio file as before, and the user is told how to set one up.
//   out  an answer → speakable text (speechText) → a voice: the Windows voices (lib/systemvoice.mjs, default there) or a
//        voice model of T3's own (Settings → General → Voice → Read aloud → Local model; POST /api/voice/synthesis/local/stream,
//        then the MP3 from /api/voice/synthesis/audio) → a file for sendVoice (Ogg/Opus, or MP3, which Telegram
//        also shows as a voice message). Linux has no voices of its own for us: there T3's models speak.
// A failure here never blocks a text: the transcript falls back to the file, the spoken answer to the text answer.
import fs from 'node:fs'
import path from 'node:path'
import { AudioError, decodeOggOpus, encodeOggOpus, parseWav, speechRequestBody } from './audio.mjs'

/** Settings this module reads (service DEFAULT_SETTINGS merges them). */
export const VOICE_DEFAULTS = Object.freeze({
  voiceIn: true, // transcribe voice notes
  voiceReplies: 'voice', // 'off' | 'voice' (answer with a voice message when I spoke) | 'always'
  voiceEngine: 'system', // 'system' (Windows voices; elsewhere the same as 't3') | 't3' (a voice model of T3)
  voiceName: '', // a Windows voice ('Microsoft Katja'), or the T3 model's voice; '' = the first for the language
  voiceModel: '', // the T3 voice model; '' = the first installed one that speaks the language
  voiceSpeed: 1.1, // 0.75 … 1.5; a touch faster than the voices' own pace, which sounds slow on a phone
})

/** Longest text spoken in one voice message; the rest stays in the text answer (≈ 2½ min of speech). */
export const SPEAK_MAX_CHARS = 2200
/** Longest voice note transcribed (Telegram allows more, but a 15-minute monologue is not a chat message). */
export const LISTEN_MAX_SECONDS = 15 * 60

const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu
const SPOKEN = {
  de: { code: 'Code steht im Text.', link: 'Link', table: 'Die Tabelle steht in der Nachricht.', more: 'Der Rest steht im Text.', and: 'und', hidden: 'ausgeblendet' },
  en: { code: 'The code is in the text.', link: 'link', table: 'The table is in the message.', more: 'The rest is in the text.', and: 'and', hidden: 'hidden' },
}

/**
 * Markdown as one reads it out: code blocks and tables named instead of read, links by their text, paths by their
 * file name, no emoji or markup, every line ending as a sentence. Cut at a sentence end near SPEAK_MAX_CHARS.
 * @param {string} markdown
 * @param {{ lang?: string, maxChars?: number }} [o]
 * @returns {string}
 */
export function speechText(markdown, { lang = 'de', maxChars = SPEAK_MAX_CHARS } = {}) {
  const w = SPOKEN[lang === 'en' ? 'en' : 'de']
  const lines = []
  let fence = null
  let codeSaid = false
  let tableSaid = false
  for (const raw of String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(raw)
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null
      continue
    }
    if (f) {
      fence = f[1]
      if (!codeSaid) lines.push(w.code)
      codeSaid = true
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(raw)) {
      if (!tableSaid) lines.push(w.table)
      tableSaid = true
      continue
    }
    tableSaid = false
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(raw)) continue // horizontal rule
    let line = raw
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s{0,3}>\s?/, '')
      .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/, '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\((?:[^()\s]+)\)/g, '$1')
      .replace(/https?:\/\/\S+/g, w.link)
      .replace(/`([^`\n]*)`/g, (_, code) => code)
      .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
      .replace(/(^|[\s(])[*_](?=\S)([^*_\n]+?)(?<=\S)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
      // A path is read by its last part: "C:\Users\me\src\app.ts" → "app.ts".
      .replace(/(?:[A-Za-z]:)?(?:[\\/][\w .@~+-]+){2,}[\\/]?/g, p => p.split(/[\\/]/).filter(Boolean).at(-1) ?? '')
      .replace(/\s*(?:→|->|=>)\s*/g, ', ')
      .replace(/\s+&\s+/g, ` ${w.and} `)
      .replace(EMOJI, '')
      .replace(/•{2,}/g, w.hidden) // a secret the redactor took out
      .replace(/[*_#<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!line) continue
    if (!/[.!?:;…]$/.test(line)) line += '.'
    lines.push(line)
  }
  let text = lines.join(' ').replace(/\s+/g, ' ').trim()
  if (text.length > maxChars) {
    const cut = text.slice(0, maxChars)
    const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '))
    text = `${(end > maxChars * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, '') + '.').trim()} ${w.more}`
  }
  return text
}

/** What a failed T3 speech call means for the user (codes of T3's EnvironmentRequestInvalidError, speech/http.ts). */
export function transcribeFailure(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '')
  if (status === 401 || status === 403) return 'no_access'
  if (/speech_unavailable/.test(text)) return 'unsupported'
  if (/speech_busy/.test(text)) return 'busy'
  if (/invalid_command|missing-model/.test(text) && status < 500) return 'no_model'
  if (/invalid_audio/.test(text)) return 'not_audio'
  return 'failed'
}

/**
 * @param {object} deps
 * @param {{ http(path: string, o?: object): Promise<{ok: boolean, status: number, data: any}>, state?: string }} deps.t3
 * @param {ReturnType<typeof import('./systemvoice.mjs').createSystemVoice>|null} [deps.systemVoice]
 * @param {string} deps.dir  data/voice: spoken answers wait here until sent
 * @param {() => typeof VOICE_DEFAULTS} [deps.settings]
 * @param {(level: string, message: string) => void} [deps.log]
 * @param {() => number} [deps.now]
 */
export function createVoice({ t3, systemVoice = null, dir, settings = () => VOICE_DEFAULTS, log = () => {}, now = Date.now } = {}) {
  if (!t3) throw new TypeError('voice: t3 required')
  if (!dir) throw new TypeError('voice: dir required')
  const cfg = () => ({ ...VOICE_DEFAULTS, ...(settings() ?? {}) })
  let seq = 0

  async function speechStatus() {
    try {
      const r = await t3.http('/api/voice/status', { timeoutMs: 15_000, readyWaitMs: 5_000 })
      if (!r.ok) return { state: r.status === 401 || r.status === 403 ? 'no_access' : 'failed' }
      const d = r.data ?? {}
      if (d.supported === false) return { state: 'unsupported', reason: d.reason ?? null }
      return { state: d.state === 'missing-model' ? 'no_model' : 'ready', model: d.model ?? d.modelId ?? null }
    } catch {
      return { state: 'offline' }
    }
  }

  /**
   * A voice note to text with T3's speech recognition.
   * @param {string} file the saved Ogg/Opus file
   * @param {{ lang?: string|null }} [o] null/'auto': the model detects the language
   * @returns {Promise<{ ok: true, text: string, seconds: number } | { ok: false, reason: string, seconds?: number }>}
   */
  async function transcribe(file, { lang = null } = {}) {
    let decoded
    try {
      decoded = await decodeOggOpus(fs.readFileSync(file), { maxSeconds: LISTEN_MAX_SECONDS })
    } catch (error) {
      log('warn', `voice: could not decode ${path.basename(file)}: ${error?.message ?? error}`)
      return { ok: false, reason: error instanceof AudioError && error.code === 'empty' ? 'empty' : 'not_audio' }
    }
    const seconds = decoded.seconds
    const body = speechRequestBody(decoded.samples, { speechLanguage: lang === 'de' || lang === 'en' ? lang : 'auto' })
    let r
    try {
      // A CPU model needs about a tenth of the audio's length; a model that loads first needs longer.
      r = await t3.http('/api/voice/transcribe', { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' }, timeoutMs: Math.max(90_000, seconds * 2000), readyWaitMs: 10_000 })
    } catch (error) {
      log('warn', `voice: transcription failed: ${error?.message ?? error}`)
      return { ok: false, reason: error?.code === 'no-access' ? 'no_access' : 'offline', seconds }
    }
    if (!r.ok) {
      let reason = transcribeFailure(r.status, r.data)
      if (reason === 'failed' || reason === 'not_audio') {
        const st = await speechStatus()
        if (st.state === 'no_model' || st.state === 'unsupported') reason = st.state
      }
      log('warn', `voice: T3 refused the transcription (${r.status}, ${reason})`)
      return { ok: false, reason, seconds }
    }
    const text = String(r.data?.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) return { ok: false, reason: 'empty', seconds }
    return { ok: true, text, seconds }
  }

  /** T3's local voice models, for the panel and for speaking. */
  async function t3Models() {
    try {
      const r = await t3.http('/api/voice/synthesis/local/models', { timeoutMs: 20_000, readyWaitMs: 5_000 })
      if (!r.ok) return []
      return (r.data?.models ?? []).map(m => ({
        id: String(m.id),
        name: String(m.name ?? m.id),
        voices: (m.voices ?? []).map(String),
        voiceNames: m.voiceNames ?? {},
        languages: (m.languages ?? []).map(String),
        installed: m.install ? m.install.state === 'installed' : true,
      }))
    } catch {
      return []
    }
  }

  function outFile(ext) {
    fs.mkdirSync(dir, { recursive: true })
    return path.join(dir, `answer-${new Date(now()).toISOString().replace(/[-:.]/g, '').replace('T', '-')}-${process.pid}-${++seq}.${ext}`)
  }

  async function speakSystem(text, s, lang) {
    if (!systemVoice?.supported) throw new Error('no Windows voice here')
    const wav = outFile('wav')
    try {
      await systemVoice.say(text, { voice: s.voiceEngine === 'system' ? s.voiceName : '', lang, rate: s.voiceSpeed, outFile: wav })
      const { samples, rate } = parseWav(fs.readFileSync(wav))
      const { ogg, seconds } = await encodeOggOpus(samples, rate)
      const file = wav.replace(/\.wav$/, '.ogg')
      fs.writeFileSync(file, ogg)
      return { file, mime: 'audio/ogg', filename: 'answer.ogg', seconds }
    } finally {
      try {
        // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut.
        fs.unlinkSync(wav)
      } catch {}
    }
  }

  async function speakT3(text, s, lang) {
    const models = (await t3Models()).filter(m => m.installed)
    const model = models.find(m => m.id === s.voiceModel) ?? models.find(m => m.languages.includes(lang)) ?? null
    if (!model) throw new Error('no T3 voice model installed')
    const voice = model.voices.includes(s.voiceName) ? s.voiceName : (model.voices[0] ?? '')
    const speed = Math.min(1.5, Math.max(0.7, Number(s.voiceSpeed) || 1))
    const start = await t3.http('/api/voice/synthesis/local/stream', {
      method: 'POST',
      body: JSON.stringify({ text, model: model.id, voice, speed, language: lang }),
      headers: { 'content-type': 'application/json' },
      timeoutMs: 60_000,
    })
    const token = start.ok ? start.data?.token : null
    if (!token) throw new Error(`T3 did not start the voice (${start.status})`)
    // The MP3 is produced while it streams; the request ends when the whole answer is spoken.
    const audio = await t3.http(`/api/voice/synthesis/audio?token=${encodeURIComponent(token)}`, { as: 'bytes', timeoutMs: Math.max(120_000, text.length * 200) })
    if (!audio.ok || !(audio.data?.length > 256)) throw new Error(`T3 sent no audio (${audio.status})`)
    const file = outFile('mp3')
    fs.writeFileSync(file, audio.data)
    return { file, mime: 'audio/mpeg', filename: 'answer.mp3', seconds: null }
  }

  /**
   * An answer as a voice message file. Tries the chosen voice, then the other one.
   * @param {string} markdown the answer as the agent wrote it
   * @param {{ lang?: string }} [o]
   * @returns {Promise<{ ok: true, file: string, mime: string, filename: string, seconds: number|null, text: string } | { ok: false, reason: string }>}
   */
  async function speak(markdown, { lang = 'de' } = {}) {
    const s = cfg()
    const text = speechText(markdown, { lang })
    if (!text) return { ok: false, reason: 'empty' }
    const order = !systemVoice?.supported ? [speakT3] : s.voiceEngine === 't3' ? [speakT3, speakSystem] : [speakSystem, speakT3]
    const errors = []
    for (const engine of order) {
      try {
        return { ok: true, ...(await engine(text, s, lang)), text }
      } catch (error) {
        errors.push(error?.message ?? String(error))
      }
    }
    log('warn', `voice: no spoken answer (${errors.join('; ')})`)
    return { ok: false, reason: 'no_voice' }
  }

  /** Spoken answers older than a day (sent, or given up on by the outbox) are removed. */
  function sweep(maxAgeMs = 24 * 3600_000) {
    let names = []
    try {
      names = fs.readdirSync(dir)
    } catch {
      return
    }
    for (const name of names) {
      if (!/^answer-.*\.(ogg|mp3|wav|txt)$/.test(name)) continue
      const file = path.join(dir, name)
      try {
        if (fs.statSync(file).mtimeMs < now() - maxAgeMs) fs.unlinkSync(file)
      } catch {}
    }
  }

  /** For the settings page: what works on this PC. */
  async function status() {
    const [stt, models, voices] = await Promise.all([
      speechStatus(),
      t3Models(),
      systemVoice?.supported ? systemVoice.voices().catch(() => []) : Promise.resolve([]),
    ])
    return {
      listen: stt,
      system: { supported: !!systemVoice?.supported, voices },
      t3: { models },
    }
  }

  return { transcribe, speak, speechStatus, t3Models, status, sweep }
}
