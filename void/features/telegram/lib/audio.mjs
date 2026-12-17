// Audio for Telegram voice messages (plan 7.1, 7.2), without ffmpeg:
//   in   Ogg/Opus voice note → Ogg pages → Opus packets → libopus (vendor/opus, WebAssembly) → 16 kHz mono PCM, the
//        samples T3's speech recognition reads (POST /api/voice/transcribe).
//   out  WAV from the system voice → mono → 48 kHz → libopus → Ogg/Opus, what Telegram shows as a voice message.
//
// libopus comes from opusscript 0.1.1 (MIT; libopus BSD-3-Clause), unmodified. Its own index.js is not used: its
// views of the WebAssembly memory start at twice the address it allocates, so two coders alive at once can write over
// each other. The wrapper here allocates what the bindings really touch. The bindings move PCM one byte per 16-bit
// slot (src/opusscript_encoder.cpp): _encode reads `bytes` such slots and packs them into samples in place; _decode
// writes every sample as two slots, low byte first.
//
// Everything runs synchronously and is fast (a minute of speech decodes in well under a second); callers that care
// about the event loop work in slices (see decodeOggOpus's `yieldEvery`).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const OPUS_DIR = join(HERE, '..', 'vendor', 'opus')

/** Rates libopus encodes and decodes at. Ogg granule positions always count 48 kHz samples. */
export const OPUS_RATES = Object.freeze([8000, 12000, 16000, 24000, 48000])
const OPUS_APPLICATION_VOIP = 2048
const OPUS_SET_BITRATE = 4002
const OPUS_SET_SIGNAL = 4024
const OPUS_SIGNAL_VOICE = 3001
const MAX_PACKET = 1276 * 3
const MAX_FRAME = 960 * 6 // samples per channel, the bindings' out_pcm size
/** What libopus's encoder holds back at the start (2.5 ms + 4 ms look-ahead at 48 kHz); decoders skip it. */
export const OPUS_PRE_SKIP = 312
/** The rate T3's speech models read (packages/shared/src/speech.ts). */
export const SPEECH_RATE = 16000

export class AudioError extends Error {
  /** @param {'not_ogg'|'not_opus'|'empty'|'not_wav'|'unsupported_wav'|'opus_unavailable'|'opus_failed'} code */
  constructor(code, message) {
    super(message)
    this.name = 'AudioError'
    this.code = code
  }
}

// ---- libopus ----

let opusModule = null
let opusLoadError = null

/** The Emscripten module, loaded once. Throws AudioError('opus_unavailable') when the vendored files are missing. */
export function loadOpus({ dir = OPUS_DIR } = {}) {
  if (opusModule) return opusModule
  if (opusLoadError) throw opusLoadError
  try {
    const require = createRequire(join(dir, 'package.json'))
    const factory = require('./build/opusscript_native_wasm.js')
    const mod = factory()
    if (typeof mod?.OpusScriptHandler !== 'function' || typeof mod._malloc !== 'function') throw new Error('unexpected module shape')
    opusModule = mod
    return mod
  } catch (error) {
    opusLoadError = new AudioError('opus_unavailable', `libopus could not be loaded: ${error?.message ?? error}`)
    throw opusLoadError
  }
}

/** Whether the vendored libopus is present (for the panel; does not load it). */
export function opusPresent({ dir = OPUS_DIR } = {}) {
  try {
    return fs.statSync(join(dir, 'build', 'opusscript_native_wasm.wasm')).size > 100_000 && fs.existsSync(join(dir, 'build', 'opusscript_native_wasm.js'))
  } catch {
    return false
  }
}

/**
 * One libopus encoder+decoder pair with its own buffers. Always `close()` it (the memory is the module's).
 * @param {number} rate one of OPUS_RATES
 * @param {number} [channels]
 */
function openCoder(rate, channels = 1) {
  if (!OPUS_RATES.includes(rate)) throw new AudioError('opus_failed', `libopus cannot work at ${rate} Hz`)
  const m = loadOpus()
  let handler
  try {
    handler = new m.OpusScriptHandler(rate, channels, OPUS_APPLICATION_VOIP)
  } catch (error) {
    throw new AudioError('opus_failed', `libopus refused ${rate} Hz/${channels} ch: ${error?.message ?? error}`)
  }
  // _encode reads `bytes` slots of 16 bits and packs pairs of them; it touches 2*bytes slots: 4 bytes per PCM byte.
  const frameBytes = MAX_FRAME * channels * 2
  const inPcm = m._malloc(frameBytes * 4)
  const outOpus = m._malloc(MAX_PACKET)
  const inOpus = m._malloc(MAX_PACKET)
  // _decode writes two slots (4 bytes) per sample.
  const outPcm = m._malloc(MAX_FRAME * channels * 4)
  let open = true
  return {
    m,
    handler,
    channels,
    /** @param {Int16Array} samples one frame (interleaved), @returns {Uint8Array} the packet (a copy) */
    encode(samples, frameSize) {
      const bytes = samples.length * 2
      const slots = inPcm >> 1
      const heap = m.HEAPU16
      for (let i = 0; i < samples.length; i++) {
        const v = samples[i] & 0xffff
        heap[slots + 2 * i] = v & 0xff
        heap[slots + 2 * i + 1] = v >> 8
      }
      const len = handler._encode(inPcm, bytes, outOpus, frameSize)
      if (len < 0) throw new AudioError('opus_failed', `opus_encode failed (${len})`)
      return m.HEAPU8.slice(outOpus, outOpus + len)
    },
    /** @param {Uint8Array} packet @returns {Int16Array} decoded samples (interleaved, a copy) */
    decode(packet) {
      if (packet.length > MAX_PACKET) throw new AudioError('opus_failed', 'Opus packet too large')
      m.HEAPU8.set(packet, inOpus)
      const len = handler._decode(inOpus, packet.length, outPcm)
      if (len < 0) throw new AudioError('opus_failed', `opus_decode failed (${len})`)
      const n = len * channels
      const out = new Int16Array(n)
      const slots = outPcm >> 1
      const heap = m.HEAPU16
      for (let i = 0; i < n; i++) out[i] = ((heap[slots + 2 * i] & 0xff) | ((heap[slots + 2 * i + 1] & 0xff) << 8)) << 16 >> 16
      return out
    },
    ctl(request, value) {
      const r = handler._encoder_ctl(request, value)
      if (r < 0) throw new AudioError('opus_failed', `opus_encoder_ctl ${request} failed (${r})`)
    },
    close() {
      if (!open) return
      open = false
      try {
        m.OpusScriptHandler.destroy_handler(handler)
      } catch {}
      for (const p of [inPcm, outOpus, inOpus, outPcm]) m._free(p)
    },
  }
}

// ---- Ogg ----

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let r = i << 24
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? ((r << 1) ^ 0x04c11db7) >>> 0 : (r << 1) >>> 0
    table[i] = r >>> 0
  }
  return table
})()

/** The CRC-32 Ogg pages carry (polynomial 0x04c11db7, not reflected, start 0). */
export function oggCrc(bytes) {
  let crc = 0
  for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0
  return crc >>> 0
}

const concat = parts => {
  if (parts.length === 1) return parts[0]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/**
 * The packets of the first logical stream of an Ogg file, in order (a cut-off last page ends the list).
 * @param {Uint8Array} buf
 * @returns {Uint8Array[]}
 */
export function oggPackets(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  const packets = []
  let serial = null
  let partial = []
  let at = 0
  while (at + 27 <= bytes.length) {
    if (bytes[at] !== 0x4f || bytes[at + 1] !== 0x67 || bytes[at + 2] !== 0x67 || bytes[at + 3] !== 0x53) {
      if (!packets.length && serial === null) throw new AudioError('not_ogg', 'not an Ogg stream')
      break // trailing garbage after good pages
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset + at, 27)
    const pageSerial = view.getUint32(14, true)
    const segments = bytes[at + 26]
    let body = at + 27 + segments
    if (body > bytes.length) break
    const lacing = bytes.subarray(at + 27, body)
    if (serial === null) serial = pageSerial
    const mine = pageSerial === serial
    let cut = false
    for (const len of lacing) {
      if (body + len > bytes.length) {
        cut = true
        break
      }
      if (mine) partial.push(bytes.subarray(body, body + len))
      body += len
      if (mine && len < 255) {
        packets.push(concat(partial))
        partial = []
      }
    }
    if (cut) break
    at = body
  }
  if (serial === null) throw new AudioError('not_ogg', 'not an Ogg stream')
  return packets
}

/** @param {Uint8Array} packet @returns {{ channels: number, preSkip: number, inputRate: number }} */
export function parseOpusHead(packet) {
  const magic = packet && packet.length >= 19 ? new TextDecoder().decode(packet.subarray(0, 8)) : ''
  if (magic !== 'OpusHead') throw new AudioError('not_opus', 'the Ogg stream is not Opus')
  const view = new DataView(packet.buffer, packet.byteOffset, packet.length)
  const channels = packet[9]
  if (!channels) throw new AudioError('not_opus', 'OpusHead names no channels')
  return { channels, preSkip: view.getUint16(10, true), inputRate: view.getUint32(12, true) }
}

function oggPage({ flags, granule, serial, seq, packets }) {
  const lacing = []
  for (const p of packets) {
    let n = p.length
    while (n >= 255) {
      lacing.push(255)
      n -= 255
    }
    lacing.push(n)
  }
  if (lacing.length > 255) throw new Error('ogg page: too many segments')
  const bodyLength = packets.reduce((n, p) => n + p.length, 0)
  const page = new Uint8Array(27 + lacing.length + bodyLength)
  page.set([0x4f, 0x67, 0x67, 0x53, 0, flags], 0)
  const view = new DataView(page.buffer)
  view.setBigInt64(6, BigInt(granule), true)
  view.setUint32(14, serial >>> 0, true)
  view.setUint32(18, seq >>> 0, true)
  page[26] = lacing.length
  page.set(lacing, 27)
  let at = 27 + lacing.length
  for (const p of packets) {
    page.set(p, at)
    at += p.length
  }
  view.setUint32(22, oggCrc(page), true)
  return page
}

/**
 * An Ogg/Opus file (RFC 7845) from Opus packets of `frame48` samples each (counted at 48 kHz).
 * @param {Uint8Array[]} packets
 * @param {{ channels?: number, inputRate?: number, preSkip?: number, frame48?: number, samples48?: number, serial?: number, vendor?: string }} [o]
 *   samples48 the real length at 48 kHz; the last page's granule trims the padding of the last frame
 */
export function oggOpusFile(packets, { channels = 1, inputRate = 48000, preSkip = OPUS_PRE_SKIP, frame48 = 960, samples48, serial = (Math.random() * 0xffffffff) >>> 0, vendor = 'Void Code' } = {}) {
  const head = new Uint8Array(19)
  head.set(new TextEncoder().encode('OpusHead'), 0)
  const hv = new DataView(head.buffer)
  head[8] = 1
  head[9] = channels
  hv.setUint16(10, preSkip, true)
  hv.setUint32(12, inputRate, true)
  hv.setInt16(16, 0, true)
  head[18] = 0
  const vendorBytes = new TextEncoder().encode(vendor)
  const tags = new Uint8Array(8 + 4 + vendorBytes.length + 4)
  tags.set(new TextEncoder().encode('OpusTags'), 0)
  new DataView(tags.buffer).setUint32(8, vendorBytes.length, true)
  tags.set(vendorBytes, 12)
  const pages = [oggPage({ flags: 0x02, granule: 0, serial, seq: 0, packets: [head] }), oggPage({ flags: 0, granule: 0, serial, seq: 1, packets: [tags] })]
  const total = preSkip + (samples48 ?? packets.length * frame48)
  let seq = 2
  let granule = preSkip
  let group = []
  let segs = 0
  let size = 0
  const flush = last => {
    const end = last ? Math.min(total, granule) : granule
    pages.push(oggPage({ flags: last ? 0x04 : 0, granule: Math.max(0, end), serial, seq: seq++, packets: group }))
    group = []
    segs = 0
    size = 0
  }
  packets.forEach((p, i) => {
    const need = Math.floor(p.length / 255) + 1
    if (group.length && (segs + need > 255 || size + p.length > 4096)) flush(false)
    group.push(p)
    segs += need
    size += p.length
    granule += frame48
    if (i === packets.length - 1) flush(true)
  })
  if (!packets.length) pages.push(oggPage({ flags: 0x04, granule: preSkip, serial, seq: seq++, packets: [] }))
  return concat(pages)
}

// ---- decoding a voice note ----

/**
 * Ogg/Opus (a Telegram voice note) → mono PCM at `rate`. libopus mixes stereo down and resamples itself.
 * @param {Uint8Array} buf
 * @param {{ rate?: number, maxSeconds?: number, yieldEvery?: number }} [o] yieldEvery: packets between event-loop turns
 * @returns {Promise<{ samples: Int16Array, rate: number, seconds: number, channels: number }>}
 */
export async function decodeOggOpus(buf, { rate = SPEECH_RATE, maxSeconds = 15 * 60, yieldEvery = 250 } = {}) {
  const packets = oggPackets(buf)
  if (packets.length < 2) throw new AudioError('not_opus', 'the Ogg stream has no Opus header')
  const head = parseOpusHead(packets[0])
  const coder = openCoder(rate, 1)
  const chunks = []
  let total = 0
  const limit = Math.round(maxSeconds * rate)
  try {
    for (let i = 2; i < packets.length && total < limit; i++) {
      let pcm
      try {
        pcm = coder.decode(packets[i])
      } catch {
        continue // one damaged packet costs 20 ms, not the message
      }
      chunks.push(pcm)
      total += pcm.length
      if (yieldEvery && (i - 1) % yieldEvery === 0) await new Promise(r => setImmediate(r))
    }
  } finally {
    coder.close()
  }
  const skip = Math.min(total, Math.round((head.preSkip * rate) / 48000))
  const samples = new Int16Array(Math.max(0, Math.min(total, limit) - skip))
  let at = -skip
  for (const c of chunks) {
    const from = Math.max(0, -at)
    const to = Math.min(c.length, samples.length - at)
    if (to > from) samples.set(c.subarray(from, to), at + from)
    at += c.length
  }
  if (!samples.length) throw new AudioError('empty', 'the voice message holds no audio')
  return { samples, rate, seconds: samples.length / rate, channels: head.channels }
}

// ---- encoding a spoken answer ----

/**
 * Mono PCM → Ogg/Opus voice message (32 kbit/s, 20 ms frames, tuned for speech).
 * @param {Int16Array} samples
 * @param {number} rate
 * @param {{ bitrate?: number, yieldEvery?: number }} [o]
 * @returns {Promise<{ ogg: Uint8Array, seconds: number }>}
 */
export async function encodeOggOpus(samples, rate, { bitrate = 32000, yieldEvery = 250 } = {}) {
  let pcm = samples
  let at = rate
  if (!OPUS_RATES.includes(at)) {
    pcm = resample(samples, rate, 48000)
    at = 48000
  }
  if (!pcm.length) throw new AudioError('empty', 'nothing to encode')
  const frame = at / 50
  const coder = openCoder(at, 1)
  const packets = []
  try {
    coder.ctl(OPUS_SET_BITRATE, bitrate)
    coder.ctl(OPUS_SET_SIGNAL, OPUS_SIGNAL_VOICE)
    const buf = new Int16Array(frame)
    for (let i = 0, n = 0; i < pcm.length; i += frame, n++) {
      const part = pcm.subarray(i, i + frame)
      buf.fill(0)
      buf.set(part)
      packets.push(coder.encode(buf, frame))
      if (yieldEvery && n % yieldEvery === yieldEvery - 1) await new Promise(r => setImmediate(r))
    }
  } finally {
    coder.close()
  }
  const samples48 = Math.round((pcm.length * 48000) / at)
  return { ogg: oggOpusFile(packets, { inputRate: rate, samples48 }), seconds: pcm.length / at }
}

// ---- WAV and resampling ----

/**
 * A PCM WAV file → mono 16-bit samples. Reads 8/16/24/32-bit integer and 32-bit float, any channel count.
 * @param {Uint8Array} buf
 * @returns {{ samples: Int16Array, rate: number }}
 */
export function parseWav(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  const text = (at, n) => String.fromCharCode(...bytes.subarray(at, at + n))
  if (bytes.length < 12 || text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE') throw new AudioError('not_wav', 'not a WAV file')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  let fmt = null
  let data = null
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = text(at, 4)
    let size = view.getUint32(at + 4, true)
    const body = at + 8
    // Streamed WAVs (and some synthesizers) leave the data size at 0 or past the end: read what is there.
    if (id === 'data' && (size === 0 || size === 0xffffffff || body + size > bytes.length)) size = bytes.length - body
    if (id === 'fmt ') {
      let format = view.getUint16(body, true)
      const bits = view.getUint16(body + 14, true)
      if (format === 0xfffe && size >= 40) format = view.getUint16(body + 24, true) // WAVE_FORMAT_EXTENSIBLE
      fmt = { format, channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), align: view.getUint16(body + 12, true), bits }
    } else if (id === 'data') {
      data = { at: body, size }
    }
    at = body + size + (size & 1)
  }
  if (!fmt || !data) throw new AudioError('not_wav', 'the WAV file has no format or no data')
  const { format, channels, rate, bits } = fmt
  const width = bits / 8
  if (!channels || !rate || !(format === 1 && [8, 16, 24, 32].includes(bits)) && !(format === 3 && bits === 32)) {
    throw new AudioError('unsupported_wav', `WAV format ${format}/${bits} bit is not supported`)
  }
  const frameBytes = width * channels
  const frames = Math.floor(data.size / frameBytes)
  const out = new Int16Array(frames)
  const read = at => {
    if (format === 3) return Math.max(-1, Math.min(1, view.getFloat32(at, true))) * 32767
    if (bits === 8) return (bytes[at] - 128) << 8
    if (bits === 16) return view.getInt16(at, true)
    if (bits === 24) return ((bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16)) << 8 >> 8) >> 8
    return view.getInt32(at, true) >> 16
  }
  for (let f = 0; f < frames; f++) {
    let sum = 0
    const base = data.at + f * frameBytes
    for (let c = 0; c < channels; c++) sum += read(base + c * width)
    out[f] = Math.max(-32768, Math.min(32767, Math.round(sum / channels)))
  }
  return { samples: out, rate }
}

/**
 * Resamples mono 16-bit PCM. Downsampling low-passes first (windowed sinc), so speech keeps its clarity without
 * aliasing; upsampling interpolates linearly, which is clean for speech.
 * @param {Int16Array} samples
 * @param {number} from
 * @param {number} to
 */
export function resample(samples, from, to) {
  if (from === to || !samples.length) return samples
  const ratio = to / from
  const n = Math.max(1, Math.round(samples.length * ratio))
  const out = new Int16Array(n)
  if (ratio > 1) {
    for (let i = 0; i < n; i++) {
      const x = i / ratio
      const j = Math.floor(x)
      const t = x - j
      const a = samples[j] ?? 0
      const b = samples[Math.min(samples.length - 1, j + 1)] ?? a
      out[i] = Math.round(a + (b - a) * t)
    }
    return out
  }
  // Low-pass at the new Nyquist frequency with a Blackman-windowed sinc of 16 zero crossings per side.
  const cutoff = ratio * 0.95
  const half = Math.ceil(16 / cutoff)
  for (let i = 0; i < n; i++) {
    const center = i / ratio
    const lo = Math.ceil(center - half)
    const hi = Math.floor(center + half)
    let acc = 0
    let norm = 0
    for (let j = lo; j <= hi; j++) {
      const d = j - center
      const x = d * cutoff
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
      const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / half) + 0.08 * Math.cos((2 * Math.PI * d) / half)
      const k = sinc * w
      norm += k
      if (j >= 0 && j < samples.length) acc += samples[j] * k
    }
    out[i] = Math.max(-32768, Math.min(32767, Math.round(acc / (norm || 1))))
  }
  return out
}

/** Little-endian bytes of 16-bit samples (Windows, Node and WebAssembly are all little-endian; still explicit). */
export function pcm16Bytes(samples) {
  const out = new Uint8Array(samples.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i], true)
  return out
}

/** A 16-bit mono WAV file, for tests and for keeping a decoded voice note next to the original. */
export function wavFile(samples, rate) {
  const data = pcm16Bytes(samples)
  const out = new Uint8Array(44 + data.length)
  const view = new DataView(out.buffer)
  out.set(new TextEncoder().encode('RIFF'), 0)
  view.setUint32(4, 36 + data.length, true)
  out.set(new TextEncoder().encode('WAVEfmt '), 8)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  out.set(new TextEncoder().encode('data'), 36)
  view.setUint32(40, data.length, true)
  out.set(data, 44)
  return out
}

// ---- T3's speech request ----

const PCM16_FLAG = 0x8000_0000
/** T3's SPEECH_MAX_OPTIONS_BYTES. */
export const SPEECH_MAX_OPTIONS_BYTES = 300_000

/**
 * The body of POST /api/voice/transcribe (T3 packages/shared/src/speech.ts encodeSpeechPcmRequest): a four-byte
 * little-endian JSON length whose top bit marks 16-bit PCM, the options as UTF-8 JSON, then the samples.
 * @param {Int16Array} samples 16 kHz mono
 * @param {{ speechLanguage?: string, speechTranslateToEnglish?: boolean, speechRemoveFillerWords?: boolean, speechSilenceFiltering?: boolean, speechHints?: string[] }} [options]
 */
export function speechRequestBody(samples, options = {}) {
  const o = {
    speechLanguage: options.speechLanguage ?? 'auto',
    speechTranslateToEnglish: options.speechTranslateToEnglish ?? false,
    speechCustomWords: [],
    speechRemoveFillerWords: options.speechRemoveFillerWords ?? true,
    speechSilenceFiltering: options.speechSilenceFiltering ?? true,
  }
  const hints = (options.speechHints ?? []).map(h => String(h).replace(/\s+/g, ' ').trim().slice(0, 50)).filter(Boolean).slice(0, 8)
  if (hints.length) o.speechHints = hints
  const meta = new TextEncoder().encode(JSON.stringify(o))
  if (meta.length > SPEECH_MAX_OPTIONS_BYTES) throw new Error('speech options are too large')
  const audio = pcm16Bytes(samples)
  const body = new Uint8Array(4 + meta.length + audio.length)
  new DataView(body.buffer).setUint32(0, (meta.length + PCM16_FLAG) >>> 0, true)
  body.set(meta, 4)
  body.set(audio, 4 + meta.length)
  return body
}
