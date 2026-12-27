// Telegram voice messages both ways (plan 7.1, 7.2): lib/audio.mjs (Ogg/Opus in and out, WAV, resampling, T3's
// speech request), lib/voice.mjs (speakable text, T3's speech recognition and voices, the Windows voice first) and
// lib/systemvoice.mjs (PowerShell, here with a fake spawn). Nothing here talks to a real T3 or a real bot.
//   node --test void/tests/telegram-voice.test.mjs
//   VOID_TEST_SYSTEM_VOICE=1 also speaks once with a real Windows voice (win32 only).
import './lib/isolate.mjs'
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import {
  AudioError, OPUS_PRE_SKIP, SPEECH_RATE, decodeOggOpus, encodeOggOpus, oggCrc, oggOpusFile, oggPackets, opusPresent,
  parseOpusHead, parseWav, pcm16Bytes, resample, speechRequestBody, wavFile,
} from '../features/telegram/lib/audio.mjs'
import { LISTEN_MAX_SECONDS, SPEAK_MAX_CHARS, VOICE_DEFAULTS, createVoice, speechText, transcribeFailure } from '../features/telegram/lib/voice.mjs'
import { SAY_PS1, createSystemVoice, powershellPath } from '../features/telegram/lib/systemvoice.mjs'
import { extractContent } from '../features/telegram/lib/router.mjs'
import { T3Error } from '../features/telegram/lib/t3client.mjs'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-tg-voice-'))
after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  } catch {}
})
let dirNo = 0
const freshDir = () => {
  const d = path.join(tmp, `d${++dirNo}`)
  fs.mkdirSync(d, { recursive: true })
  return d
}

/** Speech-like test signal: two tones with a slow swell, so a codec has something to keep. */
function tones(seconds, rate, { freqs = [220, 880], amp = 9000 } = {}) {
  const n = Math.round(seconds * rate)
  const out = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const swell = 0.6 + 0.4 * Math.sin(2 * Math.PI * 1.5 * t)
    let v = 0
    for (const f of freqs) v += Math.sin(2 * Math.PI * f * t)
    out[i] = Math.round((amp * swell * v) / freqs.length)
  }
  return out
}
const rms = (s, from = 0, to = s.length) => {
  let sum = 0
  for (let i = from; i < to; i++) sum += s[i] * s[i]
  return Math.sqrt(sum / Math.max(1, to - from))
}
/** Best normalised correlation of b against a within ±maxLag samples, over a's middle. */
function bestCorrelation(a, b, maxLag = 400) {
  const from = Math.floor(a.length * 0.2)
  const to = Math.floor(a.length * 0.8)
  let best = -1
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let ab = 0
    let aa = 0
    let bb = 0
    for (let i = from; i < to; i++) {
      const j = i + lag
      if (j < 0 || j >= b.length) continue
      ab += a[i] * b[j]
      aa += a[i] * a[i]
      bb += b[j] * b[j]
    }
    if (aa && bb) best = Math.max(best, ab / Math.sqrt(aa * bb))
  }
  return best
}
/** The pages of an Ogg file, header fields read back. */
function pagesOf(bytes) {
  const pages = []
  for (let at = 0; at < bytes.length;) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + at)
    const segs = bytes[at + 26]
    const lacing = [...bytes.subarray(at + 27, at + 27 + segs)]
    const size = 27 + segs + lacing.reduce((a, b) => a + b, 0)
    const page = bytes.slice(at, at + size)
    const stored = new DataView(page.buffer).getUint32(22, true)
    page.fill(0, 22, 26)
    pages.push({ flags: bytes[at + 5], granule: Number(view.getBigInt64(6, true)), serial: view.getUint32(14, true), seq: view.getUint32(18, true), lacing, crcOk: oggCrc(page) === stored })
    at += size
  }
  return pages
}
/** A raw Ogg page with exactly these lacing values (to build cases the muxer never writes). */
function rawPage({ flags = 0, granule = 0, serial = 1, seq = 0, lacing, body }) {
  const page = new Uint8Array(27 + lacing.length + body.length)
  page.set([0x4f, 0x67, 0x67, 0x53, 0, flags], 0)
  const view = new DataView(page.buffer)
  view.setBigInt64(6, BigInt(granule), true)
  view.setUint32(14, serial, true)
  view.setUint32(18, seq, true)
  page[26] = lacing.length
  page.set(lacing, 27)
  page.set(body, 27 + lacing.length)
  view.setUint32(22, oggCrc(page), true)
  return page
}
const join = parts => Buffer.concat(parts.map(p => Buffer.from(p)))
const filled = (n, v) => new Uint8Array(n).fill(v)

// ─── audio.mjs ───────────────────────────────────────────────────────────────────────────────────────────────────

describe('audio: Ogg, Opus, WAV', () => {
  test('the vendored libopus is there', () => {
    assert.equal(opusPresent(), true)
  })

  test('Ogg CRC: polynomial 0x04c11db7, start 0, not reflected (check value of "123456789")', () => {
    assert.equal(oggCrc(new TextEncoder().encode('123456789')), 0x89a1897f)
    assert.equal(oggCrc(new Uint8Array(0)), 0)
  })

  test('a spoken answer round-trips through Ogg/Opus: same length, same sound', async () => {
    const input = tones(2.0, 16000)
    const { ogg, seconds } = await encodeOggOpus(input, 16000)
    assert.ok(Math.abs(seconds - 2.0) < 0.021, `seconds ${seconds}`)
    assert.ok(ogg.length > 2000 && ogg.length < 16000, `32 kbit/s for 2 s is about 8 kB: ${ogg.length}`)
    const out = await decodeOggOpus(ogg, { rate: 16000 })
    assert.equal(out.rate, 16000)
    assert.equal(out.channels, 1)
    // The last frame is padded to 20 ms; the pre-skip is removed.
    assert.ok(Math.abs(out.samples.length - input.length) <= 320, `${out.samples.length} vs ${input.length}`)
    const ratio = rms(out.samples) / rms(input)
    assert.ok(ratio > 0.7 && ratio < 1.3, `loudness kept: ${ratio}`)
    assert.ok(bestCorrelation(input, out.samples) > 0.85, `the waveform survives: ${bestCorrelation(input, out.samples)}`)
  })

  test('pages: valid CRCs, BOS head, tags, rising granules, EOS granule = pre-skip + real length', async () => {
    const input = tones(1.234, 16000)
    const { ogg } = await encodeOggOpus(input, 16000)
    const pages = pagesOf(ogg)
    assert.ok(pages.length >= 3)
    assert.ok(pages.every(p => p.crcOk), 'every CRC checks out')
    assert.equal(pages[0].flags, 0x02)
    assert.equal(pages.at(-1).flags, 0x04)
    assert.equal(new Set(pages.map(p => p.serial)).size, 1)
    assert.deepEqual(pages.map(p => p.seq), pages.map((_, i) => i))
    for (let i = 3; i < pages.length; i++) assert.ok(pages[i].granule >= pages[i - 1].granule)
    assert.equal(pages.at(-1).granule, OPUS_PRE_SKIP + Math.round((input.length * 48000) / 16000))
    const packets = oggPackets(ogg)
    assert.deepEqual(parseOpusHead(packets[0]), { channels: 1, preSkip: OPUS_PRE_SKIP, inputRate: 16000 })
    assert.equal(new TextDecoder().decode(packets[1].subarray(0, 8)), 'OpusTags')
    assert.equal(packets.length - 2, Math.ceil(input.length / 320), 'one packet per 20 ms frame')
  })

  test('rates Opus has no mode for go through 48 kHz (22.05 kHz SAPI voices)', async () => {
    const input = tones(1.0, 22050)
    const { ogg, seconds } = await encodeOggOpus(input, 22050)
    assert.ok(Math.abs(seconds - 1.0) < 0.021)
    assert.equal(parseOpusHead(oggPackets(ogg)[0]).inputRate, 22050)
    const out = await decodeOggOpus(ogg)
    assert.ok(Math.abs(out.seconds - 1.0) < 0.03, `${out.seconds}`)
  })

  test('demux: packets across pages, 255-byte multiples, other streams, garbage and cut-off ends', () => {
    const a = filled(300, 1) // spans two pages
    const b = filled(510, 2) // exactly 2 × 255: needs a 0 lacing value
    const c = filled(7, 3)
    const other = filled(9, 9)
    const file = join([
      rawPage({ flags: 2, serial: 5, seq: 0, lacing: [255], body: a.subarray(0, 255) }),
      rawPage({ flags: 2, serial: 6, seq: 0, lacing: [9], body: other }), // a second logical stream: ignored
      rawPage({ flags: 1, serial: 5, seq: 1, lacing: [45, 255, 255, 0, 7], body: join([a.subarray(255), b, c]) }),
      Buffer.from('trailing junk that is not a page'),
    ])
    const packets = oggPackets(file)
    assert.equal(packets.length, 3)
    assert.deepEqual([...packets[0]], [...a])
    assert.deepEqual([...packets[1]], [...b])
    assert.deepEqual([...packets[2]], [...c])
    // A page cut off in the middle ends the list with what was complete.
    const cut = join([rawPage({ serial: 5, lacing: [7], body: c }), rawPage({ serial: 5, seq: 1, lacing: [200], body: filled(200, 4) }).subarray(0, 120)])
    assert.equal(oggPackets(cut).length, 1)
    assert.throws(() => oggPackets(Buffer.from('RIFF....WAVEfmt not ogg at all, long enough')), e => e instanceof AudioError && e.code === 'not_ogg')
    assert.throws(() => oggPackets(new Uint8Array(10)), e => e instanceof AudioError && e.code === 'not_ogg')
  })

  test('decode refuses what is not a voice note, and says when it holds nothing', async () => {
    await assert.rejects(decodeOggOpus(Buffer.from('definitely not an ogg file, but long enough to look')), e => e.code === 'not_ogg')
    const vorbis = join([rawPage({ flags: 2, lacing: [30], body: Buffer.from('\x01vorbis' + 'x'.repeat(23)) }), rawPage({ seq: 1, lacing: [10], body: filled(10, 0) })])
    await assert.rejects(decodeOggOpus(vorbis), e => e.code === 'not_opus')
    await assert.rejects(decodeOggOpus(oggOpusFile([], { serial: 1 })), e => e.code === 'empty')
    // A damaged packet costs its 20 ms, not the message.
    const { ogg } = await encodeOggOpus(tones(0.5, 16000), 16000)
    const packets = oggPackets(ogg).slice(2)
    packets[5] = new Uint8Array([0xff, 0xff, 0xff])
    const out = await decodeOggOpus(oggOpusFile(packets, { serial: 7, inputRate: 16000 }))
    assert.ok(out.seconds > 0.4, `${out.seconds}`)
  })

  test('decode stops at maxSeconds', async () => {
    const { ogg } = await encodeOggOpus(tones(3, 16000), 16000)
    const out = await decodeOggOpus(ogg, { maxSeconds: 1 })
    assert.ok(out.seconds <= 1.0 && out.seconds > 0.9, `${out.seconds}`)
  })

  test('two coders at once do not share memory', async () => {
    const [x, y] = await Promise.all([encodeOggOpus(tones(1, 16000, { freqs: [300] }), 16000), encodeOggOpus(tones(1, 16000, { freqs: [1500] }), 16000)])
    const together = await Promise.all([decodeOggOpus(x.ogg), decodeOggOpus(y.ogg), decodeOggOpus(x.ogg)])
    const alone = [await decodeOggOpus(x.ogg), await decodeOggOpus(y.ogg)]
    assert.deepEqual(together[0].samples, alone[0].samples)
    assert.deepEqual(together[1].samples, alone[1].samples)
    assert.deepEqual(together[2].samples, alone[0].samples)
  })

  test('WAV: 16-bit round trip, 8/24/32-bit, float, stereo mixed down, extensible, streamed size, odd chunks', () => {
    const s = Int16Array.from([0, 1000, -1000, 32767, -32768, 12345])
    assert.deepEqual(parseWav(wavFile(s, 16000)), { samples: s, rate: 16000 })

    const make = ({ format = 1, channels = 1, rate = 8000, bits = 16, data, extensible = false, extra = [], dataSize }) => {
      const fmtSize = extensible ? 40 : 16
      const fmt = Buffer.alloc(fmtSize)
      fmt.writeUInt16LE(extensible ? 0xfffe : format, 0)
      fmt.writeUInt16LE(channels, 2)
      fmt.writeUInt32LE(rate, 4)
      fmt.writeUInt32LE((rate * channels * bits) / 8, 8)
      fmt.writeUInt16LE((channels * bits) / 8, 12)
      fmt.writeUInt16LE(bits, 14)
      if (extensible) fmt.writeUInt16LE(format, 24)
      const chunk = (id, body, size = body.length) => {
        const head = Buffer.alloc(8)
        head.write(id, 0, 'latin1')
        head.writeUInt32LE(size, 4)
        return Buffer.concat([head, body, body.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)])
      }
      const chunks = [chunk('fmt ', fmt), ...extra.map(([id, body]) => chunk(id, body)), chunk('data', data, dataSize ?? data.length)]
      const body = Buffer.concat(chunks)
      const riff = Buffer.alloc(12)
      riff.write('RIFF', 0, 'latin1')
      riff.writeUInt32LE(4 + body.length, 4)
      riff.write('WAVE', 8, 'latin1')
      return new Uint8Array(Buffer.concat([riff, body]))
    }
    // 8-bit is unsigned around 128.
    assert.deepEqual([...parseWav(make({ bits: 8, data: Buffer.from([128, 255, 0]) })).samples], [0, 127 << 8, -128 << 8])
    // 24-bit stereo: the two channels are averaged.
    const s24 = Buffer.alloc(12)
    s24.writeIntLE(0x100000, 0, 3) // L = 4096 after >> 8
    s24.writeIntLE(0x300000, 3, 3) // R = 12288
    s24.writeIntLE(-0x200000, 6, 3)
    s24.writeIntLE(-0x200000, 9, 3)
    assert.deepEqual([...parseWav(make({ bits: 24, channels: 2, data: s24 })).samples], [8192, -8192])
    const s32 = Buffer.alloc(8)
    s32.writeInt32LE(0x40000000, 0)
    s32.writeInt32LE(-0x40000000, 4)
    assert.deepEqual([...parseWav(make({ bits: 32, data: s32 })).samples], [16384, -16384])
    const f32 = Buffer.alloc(12)
    f32.writeFloatLE(0.5, 0)
    f32.writeFloatLE(-2, 4) // clipped
    f32.writeFloatLE(1, 8)
    assert.deepEqual([...parseWav(make({ format: 3, bits: 32, data: f32, extensible: true })).samples], [16384, -32767, 32767])
    // A LIST chunk of odd size before the data, and a data size left at 0 by a streaming writer.
    const pcm = Buffer.from(pcm16Bytes(Int16Array.from([5, -5, 7])))
    const odd = make({ data: pcm, extra: [['LIST', Buffer.from('abc')]], dataSize: 0 })
    assert.deepEqual([...parseWav(odd).samples], [5, -5, 7])
    assert.throws(() => parseWav(Buffer.from('not a wav file at all')), e => e.code === 'not_wav')
    assert.throws(() => parseWav(make({ format: 2, bits: 4, data: Buffer.alloc(4) })), e => e.code === 'unsupported_wav')
  })

  test('resample: same rate is the same array; down-sampling keeps speech and removes what would alias', () => {
    const s = tones(0.1, 16000)
    assert.equal(resample(s, 16000, 16000), s)
    const up = resample(s, 16000, 48000)
    assert.equal(up.length, s.length * 3)
    assert.ok(Math.abs(rms(up) / rms(s) - 1) < 0.02)
    const speech = tones(0.5, 48000, { freqs: [1000], amp: 10000 })
    const kept = resample(speech, 48000, 16000)
    assert.equal(kept.length, speech.length / 3)
    assert.ok(Math.abs(rms(kept, 200, kept.length - 200) / rms(speech, 600, speech.length - 600) - 1) < 0.05, 'a 1 kHz tone keeps its level')
    // 12 kHz is above the new Nyquist (8 kHz): without the low-pass it would come back as a 4 kHz tone.
    const high = tones(0.5, 48000, { freqs: [12000], amp: 10000 })
    const gone = resample(high, 48000, 16000)
    assert.ok(rms(gone, 200, gone.length - 200) < rms(high) * 0.05, `aliasing suppressed: ${rms(gone, 200, gone.length - 200)}`)
  })

  test('the transcription body is what T3 decodes: length with the PCM flag, options JSON, little-endian samples', () => {
    const samples = Int16Array.from([1, -2, 300, -32768])
    const body = speechRequestBody(samples, { speechLanguage: 'de', speechHints: ['  Void   Code ', '', 'x'.repeat(80), 'a', 'b', 'c', 'd', 'e', 'f', 'g'] })
    const view = new DataView(body.buffer, body.byteOffset, body.length)
    const head = view.getUint32(0, true)
    assert.equal((head & 0x8000_0000) >>> 0, 0x8000_0000, 'top bit marks 16-bit PCM')
    const metaLength = head & 0x7fff_ffff
    const meta = JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + metaLength)))
    assert.deepEqual(meta, {
      speechLanguage: 'de',
      speechTranslateToEnglish: false,
      speechCustomWords: [],
      speechRemoveFillerWords: true,
      speechSilenceFiltering: true,
      speechHints: ['Void Code', 'x'.repeat(50), 'a', 'b', 'c', 'd', 'e', 'f'],
    })
    const audio = body.subarray(4 + metaLength)
    assert.equal(audio.length, samples.length * 2)
    const back = new DataView(audio.buffer, audio.byteOffset, audio.length)
    assert.deepEqual([0, 1, 2, 3].map(i => back.getInt16(i * 2, true)), [...samples])
    assert.equal(JSON.parse(new TextDecoder().decode(speechRequestBody(samples).subarray(4, 4 + (new DataView(speechRequestBody(samples).buffer).getUint32(0, true) & 0x7fff_ffff)))).speechLanguage, 'auto')
  })
})

// ─── speechText ──────────────────────────────────────────────────────────────────────────────────────────────────

describe('speechText: an answer as one reads it out', () => {
  test('markup, links, paths, arrows and emoji', () => {
    const md = [
      '## Fertig ✅',
      'Ich habe **drei** Dateien geändert → alles grün.',
      '- `src/app.ts` in C:\\Users\\me\\Projekt\\src\\app.ts angepasst',
      '- Doku: [die Anleitung](https://example.com/docs) und https://example.com/x?y=1',
      '> Tests & Lint laufen',
      '---',
      '![Bild](a.png)',
      '1. erster Schritt',
    ].join('\n')
    assert.equal(
      speechText(md),
      'Fertig. Ich habe drei Dateien geändert, alles grün. src/app.ts in app.ts angepasst. Doku: die Anleitung und Link. Tests und Lint laufen. erster Schritt.',
    )
  })

  test('code blocks and tables are named once, not read', () => {
    const md = 'Vorher:\n```js\nconst a = 1\n```\nNachher:\n~~~\nb\n~~~\n| A | B |\n|---|---|\n| 1 | 2 |\nEnde'
    assert.equal(speechText(md), 'Vorher: Code steht im Text. Nachher: Die Tabelle steht in der Nachricht. Ende.')
    assert.equal(speechText('```\nx\n```\n| a |', { lang: 'en' }), 'The code is in the text. The table is in the message.')
  })

  test('long answers end at a sentence and say where the rest is', () => {
    const sentence = 'Das ist ein ganz normaler Satz mit ein paar Wörtern. '
    const text = speechText(sentence.repeat(80))
    assert.ok(text.length <= SPEAK_MAX_CHARS + 30, `${text.length}`)
    assert.match(text, /Wörtern\. Der Rest steht im Text\.$/)
    assert.match(speechText('word '.repeat(1000), { lang: 'en', maxChars: 100 }), /word\. The rest is in the text\.$/)
    assert.equal(speechText(''), '')
    assert.equal(speechText('```\nonly code\n```'), 'Code steht im Text.')
    assert.equal(speechText('🎉✨'), '')
  })
})

describe('transcribeFailure', () => {
  test('T3 refusal codes map to what the user is told', () => {
    assert.equal(transcribeFailure(401, ''), 'no_access')
    assert.equal(transcribeFailure(403, {}), 'no_access')
    assert.equal(transcribeFailure(400, { code: 'invalid_request', reason: 'speech_unavailable' }), 'unsupported')
    assert.equal(transcribeFailure(409, { reason: 'speech_busy' }), 'busy')
    assert.equal(transcribeFailure(400, { reason: 'invalid_command', detail: 'model not found' }), 'no_model')
    assert.equal(transcribeFailure(500, { reason: 'invalid_command' }), 'failed', 'a crash is not a missing model')
    assert.equal(transcribeFailure(400, 'invalid_audio'), 'not_audio')
    assert.equal(transcribeFailure(400, { message: 'model weights corrupt' }), 'failed', 'the word "model" alone is not "no model"')
  })
})

// ─── createVoice ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A T3 that answers voice routes from a table; records every call. */
function fakeT3(routes) {
  const calls = []
  return {
    calls,
    async http(pathname, o = {}) {
      calls.push({ pathname, ...o })
      const key = `${o.method ?? 'GET'} ${pathname.split('?')[0]}`
      const r = routes[key]
      if (!r) return { ok: false, status: 404, data: { error: 'not_found' } }
      return typeof r === 'function' ? r(pathname, o) : r
    },
  }
}
/** A Windows voice that writes a WAV of `seconds` of tones at `rate`. */
function fakeSystemVoice({ rate = 22050, seconds = 0.6, fail = null } = {}) {
  const said = []
  return {
    supported: true,
    said,
    async voices() {
      return [{ name: 'Microsoft Katja', lang: 'de-DE', gender: 'female', engine: 'onecore' }]
    },
    async say(text, o) {
      said.push({ text, ...o })
      if (fail) throw new Error(fail)
      fs.writeFileSync(o.outFile, wavFile(tones(seconds, rate), rate))
      return { file: o.outFile, voice: o.voice || 'Microsoft Katja' }
    },
  }
}
async function voiceNote(seconds = 1.2) {
  const file = path.join(freshDir(), 'note.oga')
  fs.writeFileSync(file, (await encodeOggOpus(tones(seconds, 16000), 16000)).ogg)
  return file
}
const MODELS = {
  ok: true,
  status: 200,
  data: {
    models: [
      { id: 'kokoro', name: 'Kokoro', voices: ['af_heart'], languages: ['en'], install: { state: 'installed' } },
      { id: 'supertonic-3', name: 'Supertonic 3', voices: ['F1', 'M1'], languages: ['de', 'en'], install: { state: 'not-installed' } },
      { id: 'qwen3-tts', name: 'Qwen3-TTS', voices: ['Serena', 'Ryan'], languages: ['de', 'en', 'zh'], install: { state: 'installed' } },
    ],
  },
}

describe('createVoice: listening with T3', () => {
  test('a voice note goes to T3 as 16 kHz PCM and comes back as text', async () => {
    const t3 = fakeT3({ 'POST /api/voice/transcribe': { ok: true, status: 200, data: { text: '  Bitte   die Tests\nlaufen lassen ' } } })
    const v = createVoice({ t3, dir: freshDir() })
    const heard = await v.transcribe(await voiceNote(1.2), { lang: 'de' })
    assert.equal(heard.ok, true)
    assert.equal(heard.text, 'Bitte die Tests laufen lassen')
    assert.ok(Math.abs(heard.seconds - 1.2) < 0.03)
    const call = t3.calls[0]
    assert.equal(call.method, 'POST')
    assert.equal(call.headers['content-type'], 'application/octet-stream')
    assert.ok(call.timeoutMs >= 90_000)
    const head = new DataView(call.body.buffer, call.body.byteOffset).getUint32(0, true)
    const meta = JSON.parse(new TextDecoder().decode(call.body.subarray(4, 4 + (head & 0x7fff_ffff))))
    assert.equal(meta.speechLanguage, 'de')
    const pcmBytes = call.body.length - 4 - (head & 0x7fff_ffff)
    assert.ok(Math.abs(pcmBytes / 2 / SPEECH_RATE - 1.2) < 0.03, 'the samples are 16 kHz')
    // Without a language the model detects it.
    await v.transcribe(await voiceNote(0.3), { lang: null })
    const head2 = new DataView(t3.calls[1].body.buffer, t3.calls[1].body.byteOffset).getUint32(0, true)
    assert.equal(JSON.parse(new TextDecoder().decode(t3.calls[1].body.subarray(4, 4 + (head2 & 0x7fff_ffff)))).speechLanguage, 'auto')
  })

  test('why there is no text: no model, no speech recognition, busy, offline, silence, not audio', async () => {
    const note = await voiceNote(0.4)
    const refuse = (status, data, statusData = { supported: true, state: 'ready' }) =>
      createVoice({ t3: fakeT3({ 'POST /api/voice/transcribe': { ok: false, status, data }, 'GET /api/voice/status': { ok: true, status: 200, data: statusData } }), dir: freshDir() })
    assert.equal((await refuse(400, { code: 'invalid_request', reason: 'invalid_command' }).transcribe(note)).reason, 'no_model')
    assert.equal((await refuse(400, { code: 'invalid_request', reason: 'speech_unavailable' }).transcribe(note)).reason, 'unsupported')
    assert.equal((await refuse(409, { reason: 'speech_busy' }).transcribe(note)).reason, 'busy')
    // A vague failure asks T3's status what is missing.
    assert.equal((await refuse(500, 'boom', { supported: true, state: 'missing-model', modelId: 'x' }).transcribe(note)).reason, 'no_model')
    assert.equal((await refuse(500, 'boom', { supported: false, reason: 'unsupported-platform' }).transcribe(note)).reason, 'unsupported')
    assert.equal((await refuse(500, 'boom').transcribe(note)).reason, 'failed')
    const offline = createVoice({ t3: { http: async () => { throw new T3Error('offline', 'T3 is not running') } }, dir: freshDir() })
    assert.equal((await offline.transcribe(note)).reason, 'offline')
    const silent = createVoice({ t3: fakeT3({ 'POST /api/voice/transcribe': { ok: true, status: 200, data: { text: '   ' } } }), dir: freshDir() })
    assert.equal((await silent.transcribe(note)).reason, 'empty')
    const junk = path.join(freshDir(), 'junk.oga')
    fs.writeFileSync(junk, 'this is no voice note at all, just text')
    const t3 = fakeT3({})
    assert.equal((await createVoice({ t3, dir: freshDir() }).transcribe(junk)).reason, 'not_audio')
    assert.equal(t3.calls.length, 0, 'nothing undecodable is sent to T3')
  })

  test('status for the settings page', async () => {
    const t3 = fakeT3({
      'GET /api/voice/status': { ok: true, status: 200, data: { supported: true, state: 'ready', modelId: 'handy-computer/parakeet-ultra-gguf' } },
      'GET /api/voice/synthesis/local/models': MODELS,
    })
    const s = await createVoice({ t3, systemVoice: fakeSystemVoice(), dir: freshDir() }).status()
    assert.deepEqual(s.listen, { state: 'ready', model: 'handy-computer/parakeet-ultra-gguf' })
    assert.equal(s.system.supported, true)
    assert.equal(s.system.voices[0].name, 'Microsoft Katja')
    assert.deepEqual(s.t3.models.map(m => [m.id, m.installed]), [['kokoro', true], ['supertonic-3', false], ['qwen3-tts', true]])
    const none = await createVoice({ t3: fakeT3({ 'GET /api/voice/status': { ok: true, status: 200, data: { supported: true, state: 'missing-model' } } }), dir: freshDir() }).status()
    assert.equal(none.listen.state, 'no_model')
    assert.deepEqual(none.system, { supported: false, voices: [] })
    assert.deepEqual(none.t3.models, [])
    assert.equal((await createVoice({ t3: { http: async () => { throw new Error('down') } }, dir: freshDir() }).speechStatus()).state, 'offline')
    assert.equal((await createVoice({ t3: fakeT3({ 'GET /api/voice/status': { ok: false, status: 401, data: {} } }), dir: freshDir() }).speechStatus()).state, 'no_access')
  })
})

describe('createVoice: speaking', () => {
  test('the Windows voice first: WAV → Ogg/Opus voice message, the WAV is removed', async () => {
    const dir = freshDir()
    const sys = fakeSystemVoice({ rate: 22050, seconds: 0.8 })
    const v = createVoice({ t3: fakeT3({}), systemVoice: sys, dir, settings: () => ({ voiceName: 'Microsoft Katja', voiceSpeed: 1.25 }) })
    const made = await v.speak('**Fertig.** Alle Tests sind grün ✅', { lang: 'de' })
    assert.equal(made.ok, true)
    assert.equal(made.mime, 'audio/ogg')
    assert.equal(made.filename, 'answer.ogg')
    assert.equal(made.text, 'Fertig. Alle Tests sind grün.')
    assert.deepEqual(sys.said.map(s => [s.text, s.voice, s.lang, s.rate]), [['Fertig. Alle Tests sind grün.', 'Microsoft Katja', 'de', 1.25]])
    assert.ok(Math.abs(made.seconds - 0.8) < 0.03)
    assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.wav')), [])
    const back = await decodeOggOpus(fs.readFileSync(made.file))
    assert.ok(Math.abs(back.seconds - 0.8) < 0.03)
  })

  test('falls back to T3\'s voice model for the language, and T3 first when chosen', async () => {
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000, 7)])
    const routes = {
      'GET /api/voice/synthesis/local/models': MODELS,
      'POST /api/voice/synthesis/local/stream': { ok: true, status: 200, data: { token: 'tok/1' } },
      'GET /api/voice/synthesis/audio': { ok: true, status: 200, data: mp3 },
    }
    const t3 = fakeT3(routes)
    const sys = fakeSystemVoice({ fail: 'no Windows voice for de' })
    const v = createVoice({ t3, systemVoice: sys, dir: freshDir(), settings: () => ({ voiceSpeed: 2 }) })
    const made = await v.speak('Alles erledigt.', { lang: 'de' })
    assert.equal(made.ok, true)
    assert.equal(made.mime, 'audio/mpeg')
    assert.equal(made.filename, 'answer.mp3')
    assert.deepEqual(fs.readFileSync(made.file), mp3)
    assert.equal(sys.said.length, 1, 'the Windows voice was tried first')
    const start = t3.calls.find(c => c.pathname === '/api/voice/synthesis/local/stream')
    // Kokoro speaks no German and Supertonic is not installed: Qwen3-TTS with its first voice, speed clamped.
    assert.deepEqual(JSON.parse(start.body), { text: 'Alles erledigt.', model: 'qwen3-tts', voice: 'Serena', speed: 1.5, language: 'de' })
    const audio = t3.calls.find(c => c.pathname.startsWith('/api/voice/synthesis/audio'))
    assert.equal(audio.pathname, '/api/voice/synthesis/audio?token=tok%2F1')
    assert.equal(audio.as, 'bytes')

    // voiceEngine 't3': T3 first, the chosen model and voice; the Windows voice is not asked.
    const sys2 = fakeSystemVoice()
    const t3b = fakeT3(routes)
    const v2 = createVoice({ t3: t3b, systemVoice: sys2, dir: freshDir(), settings: () => ({ voiceEngine: 't3', voiceModel: 'kokoro', voiceName: 'af_heart' }) })
    assert.equal((await v2.speak('Done.', { lang: 'en' })).mime, 'audio/mpeg')
    assert.equal(sys2.said.length, 0)
    assert.deepEqual(JSON.parse(t3b.calls.find(c => c.method === 'POST').body).voice, 'af_heart')
  })

  test('no voice anywhere, or nothing to say: no voice message, and no throw', async () => {
    const logs = []
    const v = createVoice({ t3: fakeT3({ 'GET /api/voice/synthesis/local/models': { ok: true, status: 200, data: { models: [] } } }), systemVoice: fakeSystemVoice({ fail: 'PowerShell exited 1' }), dir: freshDir(), log: (l, m) => logs.push(m) })
    assert.deepEqual(await v.speak('Hallo.'), { ok: false, reason: 'no_voice' })
    assert.match(logs.join('\n'), /PowerShell exited 1; no T3 voice model installed/)
    assert.deepEqual(await v.speak('🎉'), { ok: false, reason: 'empty' })
    // A token but no audio is a failure too.
    const t3 = fakeT3({ 'GET /api/voice/synthesis/local/models': MODELS, 'POST /api/voice/synthesis/local/stream': { ok: true, status: 200, data: { token: 't' } }, 'GET /api/voice/synthesis/audio': { ok: true, status: 200, data: Buffer.alloc(10) } })
    assert.equal((await createVoice({ t3, dir: freshDir(), settings: () => ({ voiceEngine: 't3' }) }).speak('Hallo.')).ok, false)
  })

  test('sweep removes spoken answers older than a day, and nothing else', () => {
    const dir = freshDir()
    let clock = Date.UTC(2026, 11, 17, 12)
    const v = createVoice({ t3: fakeT3({}), dir, now: () => clock })
    const old = Date.UTC(2026, 11, 15) / 1000
    for (const name of ['answer-old.ogg', 'answer-old.mp3', 'answer-new.ogg', 'say.ps1', 'other.ogg']) fs.writeFileSync(path.join(dir, name), 'x')
    for (const name of ['answer-old.ogg', 'answer-old.mp3', 'say.ps1', 'other.ogg']) fs.utimesSync(path.join(dir, name), old, old)
    fs.utimesSync(path.join(dir, 'answer-new.ogg'), clock / 1000 - 60, clock / 1000 - 60)
    v.sweep()
    assert.deepEqual(fs.readdirSync(dir).sort(), ['answer-new.ogg', 'other.ogg', 'say.ps1'])
    createVoice({ t3: fakeT3({}), dir: path.join(dir, 'missing') }).sweep()
  })

  test('defaults: transcribe on, answer by voice when I spoke, the Windows voice, a touch faster', () => {
    assert.deepEqual({ ...VOICE_DEFAULTS }, { voiceIn: true, voiceReplies: 'voice', voiceEngine: 'system', voiceName: '', voiceModel: '', voiceSpeed: 1.1 })
    assert.equal(LISTEN_MAX_SECONDS, 900)
    assert.throws(() => createVoice({ dir: tmp }), /t3 required/)
    assert.throws(() => createVoice({ t3: fakeT3({}) }), /dir required/)
  })
})

// ─── systemvoice.mjs ─────────────────────────────────────────────────────────────────────────────────────────────

/** A spawn that plays PowerShell: records the call, runs `act` (may write files), then exits with `code`. */
function fakeSpawn(act) {
  const calls = []
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.killed = false
    child.kill = () => {
      child.killed = true
    }
    const call = { cmd, args, opts, child }
    calls.push(call)
    setImmediate(() => {
      const r = act(call) ?? {}
      if (r.hang) return
      if (r.out) child.stdout.emit('data', Buffer.from(r.out))
      if (r.err) child.stderr.emit('data', Buffer.from(r.err))
      child.emit('close', r.code ?? 0)
    })
    return child
  }
  return { spawn, calls }
}
const argOf = (args, name) => args[args.indexOf(name) + 1]

describe('systemvoice: Windows voices through PowerShell', () => {
  test('say: Windows PowerShell by full path, the script with a BOM, the text through a UTF-8 file', async () => {
    const dir = freshDir()
    let textSeen = null
    const { spawn, calls } = fakeSpawn(({ args }) => {
      textSeen = fs.readFileSync(argOf(args, '-TextFile'), 'utf8')
      fs.writeFileSync(argOf(args, '-OutFile'), wavFile(tones(0.2, 16000), 16000))
      return { out: 'WARNING: something harmless\r\n{"voice":"Microsoft Katja"}\r\n' }
    })
    const sv = createSystemVoice({ dir, spawn, platform: 'win32', env: { SystemRoot: 'D:\\Win' } })
    assert.equal(sv.supported, true)
    const out = path.join(dir, 'answer-1.wav')
    const r = await sv.say('Größe, Übung „Straße“ – 100 %', { voice: 'Microsoft Katja', lang: 'de', rate: 1.25, outFile: out })
    assert.deepEqual(r, { file: out, voice: 'Microsoft Katja' })
    const { cmd, args, opts } = calls[0]
    assert.equal(cmd, path.join('D:\\Win', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))
    assert.deepEqual(args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'])
    assert.equal(args[5], path.join(dir, 'say.ps1'))
    assert.deepEqual([argOf(args, '-Mode'), argOf(args, '-Voice'), argOf(args, '-Lang'), argOf(args, '-Rate')], ['say', 'Microsoft Katja', 'de', '1.25'])
    assert.equal(opts.windowsHide, true)
    assert.equal(textSeen, 'Größe, Übung „Straße“ – 100 %', 'the text never goes through the command line')
    assert.equal(fs.existsSync(`${out}.txt`), false, 'the text file is removed')
    assert.equal(fs.readFileSync(path.join(dir, 'say.ps1'), 'utf8'), '\ufeff' + SAY_PS1)
    assert.equal(powershellPath({}), path.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))
  })

  test('say fails clearly: exit code, no audio written, too slow (the process is killed)', async () => {
    const dir = freshDir()
    const failing = createSystemVoice({ dir, platform: 'win32', spawn: fakeSpawn(() => ({ code: 1, err: 'Exception: no voice\r\nat line 3' })).spawn })
    await assert.rejects(failing.say('x', { outFile: path.join(dir, 'a.wav') }), /PowerShell exited 1: Exception: no voice$/)
    assert.equal(fs.existsSync(path.join(dir, 'a.wav.txt')), false)
    const silent = createSystemVoice({ dir, platform: 'win32', spawn: fakeSpawn(() => ({ out: '{"voice":null}' })).spawn })
    await assert.rejects(silent.say('x', { outFile: path.join(dir, 'b.wav') }), /wrote no audio/)
    const fake = fakeSpawn(() => ({ hang: true }))
    const slow = createSystemVoice({ dir, platform: 'win32', spawn: fake.spawn, timeoutMs: 50 })
    await assert.rejects(slow.say('x', { outFile: path.join(dir, 'c.wav') }), /took too long/)
    assert.equal(fake.calls[0].child.killed, true)
    const broken = createSystemVoice({ dir, platform: 'win32', spawn: () => { throw new Error('ENOENT') } })
    await assert.rejects(broken.say('x', { outFile: path.join(dir, 'd.wav') }), /ENOENT/)
    await assert.rejects(failing.say('x', {}), /outFile required/)
  })

  test('voices: parsed from the JSON, cached for ten minutes, one voice is a list too', async () => {
    const fake = fakeSpawn(({ args }) => {
      assert.equal(argOf(args, '-Mode'), 'list')
      return { out: 'WARNING: [noise]\r\n[{"name":"Microsoft Katja","lang":"de-DE","gender":"Female","engine":"onecore"},{"name":"Microsoft Zira Desktop","lang":"en-US","gender":"Female","engine":"sapi"},{"lang":"x"}]' }
    })
    const sv = createSystemVoice({ dir: freshDir(), platform: 'win32', spawn: fake.spawn })
    const list = await sv.voices()
    assert.deepEqual(list.map(v => [v.name, v.engine]), [['Microsoft Katja', 'onecore'], ['Microsoft Zira Desktop', 'sapi']])
    await sv.voices()
    assert.equal(fake.calls.length, 1, 'cached')
    await sv.voices({ fresh: true })
    assert.equal(fake.calls.length, 2)
    const one = createSystemVoice({ dir: freshDir(), platform: 'win32', spawn: fakeSpawn(() => ({ out: '{"name":"Microsoft Hedda","lang":"de-DE","gender":"Female","engine":"onecore"}' })).spawn })
    // One voice as a bare object (the script wraps the list in @(), but an object reads as a list of one).
    assert.deepEqual((await one.voices()).map(v => v.name), ['Microsoft Hedda'])
  })

  test('elsewhere than Windows: no voices, say refuses, nothing is spawned', async () => {
    const fake = fakeSpawn(() => ({}))
    const sv = createSystemVoice({ dir: freshDir(), platform: 'linux', spawn: fake.spawn })
    assert.equal(sv.supported, false)
    assert.deepEqual(await sv.voices(), [])
    await assert.rejects(sv.say('x', { outFile: path.join(tmp, 'x.wav') }), /no system voice/)
    assert.equal(fake.calls.length, 0)
    assert.throws(() => createSystemVoice({}), /dir required/)
  })

  test('the real Windows voice speaks German into a WAV that becomes a voice message', { skip: process.platform !== 'win32' || !process.env.VOID_TEST_SYSTEM_VOICE }, async () => {
    const dir = freshDir()
    const sv = createSystemVoice({ dir })
    const voices = await sv.voices()
    assert.ok(voices.length > 0, 'Windows has at least one voice')
    const out = path.join(dir, 'answer-real.wav')
    const r = await sv.say('Hallo, das ist ein Test. Größe, Übung und Straße.', { lang: 'de', outFile: out })
    assert.ok(r.voice)
    const { samples, rate } = parseWav(fs.readFileSync(out))
    assert.ok(samples.length / rate > 1, 'more than a second of speech')
    const { ogg } = await encodeOggOpus(samples, rate)
    assert.ok((await decodeOggOpus(ogg)).seconds > 1)
  })
})

// ─── the router's view of a heard voice note ─────────────────────────────────────────────────────────────────────

describe('router: a transcribed voice note', () => {
  const base = { message_id: 9, date: 1, chat: { id: 1, type: 'private' }, from: { id: 1, is_bot: false, first_name: 'V' } }
  test('is media with the transcript as its text, the loaded file and "already handled"', () => {
    const c = extractContent({ ...base, voice: { file_id: 'v1', duration: 4, void_path: 'C:/inbox/voice/a.oga', void_handled: true }, void_transcript: '  Bitte die Tests laufen lassen ' })
    assert.equal(c.kind, 'media')
    assert.equal(c.voice, true)
    assert.equal(c.voiceHandled, true)
    assert.equal(c.transcript, 'Bitte die Tests laufen lassen')
    assert.equal(c.text, 'Bitte die Tests laufen lassen')
    assert.equal(c.media[0].local_path, 'C:/inbox/voice/a.oga')
  })
  test('without a transcript it stays a plain voice note', () => {
    const c = extractContent({ ...base, voice: { file_id: 'v1', duration: 4 } })
    assert.equal(c.kind, 'media')
    assert.equal(c.transcript, undefined)
    assert.equal(c.voiceHandled, undefined)
    assert.equal(c.text, '')
    assert.equal(c.media[0].local_path, undefined)
  })
})
