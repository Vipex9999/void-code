// Telegram pairing (link, code, import confirm), importing a token from another program's file, and the DPAPI
// secret store. void/features/telegram/lib/{pairing,importfile,secrets}.mjs
//   node --test void/tests/telegram-pairing.test.mjs
// No network. The DPAPI round-trip runs the real Windows PowerShell with a dummy value and is skipped elsewhere.
import './lib/isolate.mjs'
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import util from 'node:util'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import {
  createPairing, createMemoryPairingRepo, normalizeCode, parseStart, formatCode, deepLinks, isOwnerChat,
  senderLockedUntil, globalPausedUntil, CODE_ALPHABET, PAIRING_TTL_MS, CONFIRM_TTL_MS, IMPORT_TTL_MS, LIMITS,
} from '../features/telegram/lib/pairing.mjs'
import { extractCredentials, findToken, readCredentialsFile, decodeText, MAX_FILE_BYTES } from '../features/telegram/lib/importfile.mjs'
import { createSecrets, SecretsError, powershellScript, classifyFailure, ENTROPY } from '../features/telegram/lib/secrets.mjs'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0)

function setup({ pepper } = {}) {
  const clock = { t: T0, now() { return this.t } }
  const repo = createMemoryPairingRepo()
  const lines = []
  const pairing = createPairing({ repo, clock, pepper, log: line => lines.push(line) })
  return { clock, repo, pairing, lines }
}

/** A private-chat message as Telegram delivers it. */
const msg = (id, text, extra = {}) => ({
  from: { id, is_bot: false, first_name: `User${id}`, username: `user${id}`, language_code: 'de', ...extra.from },
  chat: { id: extra.chatId ?? id, type: extra.chatType ?? 'private' },
  text,
})

/** A wrong code that is still a well-formed code, so it is evaluated and counted. */
const wrongCodeFor = code => (code === 'ABCD2345' ? 'ABCD2346' : 'ABCD2345')

// Built at runtime so no token-shaped literal sits in the repository for secret scanners to flag.
const FAKE_TOKEN = ['123456789', 'AAH' + 'f'.repeat(12) + '_' + 'Q'.repeat(12) + '-z9'].join(':')
const OTHER_TOKEN = ['987654321', 'BBx' + 'k'.repeat(30)].join(':')

describe('pairing helpers', () => {
  test('codes are typed loosely but only real codes count', () => {
    assert.equal(normalizeCode('KQ7M-4PXH'), 'KQ7M4PXH')
    assert.equal(normalizeCode('  kq7m 4pxh '), 'KQ7M4PXH')
    assert.equal(normalizeCode('Kq7m–4pxh'), 'KQ7M4PXH', 'en dash from a phone keyboard')
    assert.equal(normalizeCode('STRENGTH'), null, 'an eight-letter word is no guess')
    assert.equal(normalizeCode('23456789'), null, 'digits only never comes out of issue()')
    assert.equal(normalizeCode('KQ7M4PX0'), null, '0 is not in the alphabet')
    assert.equal(normalizeCode('KQ7M4PX'), null)
    assert.equal(normalizeCode('hello there'), null)
    assert.equal(formatCode('KQ7M4PXH'), 'KQ7M-4PXH')
  })

  test('/start is parsed exactly; other commands are not starts', () => {
    assert.deepEqual(parseStart('/start'), { payload: null })
    assert.deepEqual(parseStart('/start p_abc'), { payload: 'p_abc' })
    assert.deepEqual(parseStart('/start@my_bot p_abc '), { payload: 'p_abc' })
    assert.equal(parseStart('/starting'), null)
    assert.equal(parseStart('/start a b'), null)
    assert.equal(parseStart('please /start'), null)
  })

  test('deep links refuse anything that is not a bot username or a nonce', () => {
    const nonce = 'p_' + 'A'.repeat(22)
    assert.deepEqual(deepLinks('@vpex_voidcode_bot', nonce), {
      https: `https://t.me/vpex_voidcode_bot?start=${nonce}`,
      tg: `tg://resolve?domain=vpex_voidcode_bot&start=${nonce}`,
    })
    assert.throws(() => deepLinks('evil.com/x', nonce), /bot username/)
    assert.throws(() => deepLinks('vpex_bot', 'p_short'), /nonce/)
  })

  test('the owner gate wants the owner in the owner\'s private chat', () => {
    const owner = { userId: 7, chatId: 7 }
    assert.equal(isOwnerChat(owner, { id: 7 }, { id: 7, type: 'private' }), true)
    assert.equal(isOwnerChat(owner, { id: 7 }, { id: -100, type: 'supergroup' }), false)
    assert.equal(isOwnerChat(owner, { id: 8 }, { id: 7, type: 'private' }), false)
    assert.equal(isOwnerChat(null, { id: 7 }, { id: 7, type: 'private' }), false)
  })

  test('a sender is locked by 5 failures inside 10 minutes, not by 5 spread out', () => {
    const f = at => ({ fromId: 1, at, ok: false })
    const tight = [0, 1, 2, 3, 4].map(i => f(T0 + i * MIN))
    assert.equal(senderLockedUntil(tight, T0 + 5 * MIN), T0 + 4 * MIN + LIMITS.perSender.lockMs)
    assert.equal(senderLockedUntil(tight, T0 + 4 * MIN + LIMITS.perSender.lockMs), null, 'the lock ends')
    const spread = [0, 3, 6, 9, 12].map(i => f(T0 + i * MIN))
    assert.equal(senderLockedUntil(spread, T0 + 13 * MIN), null)
    assert.equal(senderLockedUntil([...tight.slice(0, 4), { fromId: 1, at: T0 + 5 * MIN, ok: true }], T0 + 6 * MIN), null, 'successes do not count')
  })

  test('the global pause starts at 30 attempts in 10 minutes and lasts a minute after the last', () => {
    const a = Array.from({ length: 30 }, (_, i) => ({ fromId: i, at: T0 + i * 1000, ok: false }))
    assert.equal(globalPausedUntil(a.slice(0, 29), T0 + 30_000), null)
    assert.equal(globalPausedUntil(a, T0 + 30_000), T0 + 29_000 + LIMITS.global.pauseMs)
    assert.equal(globalPausedUntil(a, T0 + 29_000 + LIMITS.global.pauseMs), null)
  })
})

describe('pairing by link', () => {
  test('issue gives a short nonce and a readable code, and stores neither in plain', () => {
    const { pairing, repo } = setup()
    const issued = pairing.issue()
    assert.match(issued.nonce, /^p_[A-Za-z0-9_-]{22}$/)
    assert.ok(issued.nonce.length <= 64, 'Telegram start parameters are at most 64 chars')
    assert.match(issued.code, new RegExp(`^[${CODE_ALPHABET}]{8}$`))
    assert.match(issued.code, /\d/)
    assert.match(issued.code, /[A-Z]/)
    assert.equal(issued.codeDisplay, formatCode(issued.code))
    assert.equal(issued.expiresAt, T0 + PAIRING_TTL_MS)
    const stored = JSON.stringify(repo.loadSession())
    assert.ok(!stored.includes(issued.nonce) && !stored.includes(issued.nonce.slice(2)), 'nonce not stored')
    assert.ok(!stored.includes(issued.code), 'code not stored')
    assert.deepEqual(pairing.current(), { nonce: issued.nonce, code: issued.code, codeDisplay: issued.codeDisplay, expiresAt: issued.expiresAt })
  })

  test('tap "Starten" → candidate → confirmed in Void Code → owner', () => {
    const { pairing, lines } = setup()
    const { nonce, code } = pairing.issue()
    const claimed = pairing.handleMessage(msg(4242, `/start ${nonce}`))
    assert.equal(claimed.kind, 'claimed')
    assert.equal(claimed.handled, true)
    assert.equal(claimed.via, 'link')
    assert.deepEqual([claimed.candidate.userId, claimed.candidate.name, claimed.candidate.username], [4242, 'User4242', 'user4242'])
    assert.equal(pairing.owner(), null, 'nothing is bound before the window confirms')
    assert.equal(pairing.status().session.state, 'confirming')
    assert.equal(pairing.current(), null, 'the QR is gone once claimed')

    assert.deepEqual(pairing.confirm({ fromId: 999 }), { ok: false, reason: 'stale' })
    const done = pairing.confirm({ fromId: 4242 })
    assert.equal(done.ok, true)
    assert.equal(done.previousOwner, null)
    assert.deepEqual(pairing.owner(), { userId: 4242, chatId: 4242, name: 'User4242', username: 'user4242', pairedAt: T0, pairedVia: 'link' })
    assert.equal(pairing.isOwner({ id: 4242 }, { id: 4242, type: 'private' }), true)
    assert.equal(pairing.status().session, null)
    assert.ok(!lines.join('\n').includes(nonce) && !lines.join('\n').includes(code), 'logs never carry nonce or code')
  })

  test('a link works once: a second tap (or a second person) cannot replace the candidate', () => {
    const { pairing } = setup()
    const { nonce, code } = pairing.issue()
    assert.equal(pairing.handleMessage(msg(1, `/start ${nonce}`)).kind, 'claimed')
    assert.equal(pairing.handleMessage(msg(2, `/start ${nonce}`)).kind, 'link_invalid')
    assert.deepEqual(pairing.handleMessage(msg(2, code)), { kind: 'no_window', handled: false }, 'the code dies with the link')
    assert.equal(pairing.status().session.candidate.userId, 1)
  })

  test('expired, replaced and made-up links all say "make a new one"', () => {
    const { pairing, clock } = setup()
    const first = pairing.issue()
    const second = pairing.issue()
    assert.equal(pairing.handleMessage(msg(1, `/start ${first.nonce}`)).kind, 'link_invalid', 'replaced')
    assert.equal(pairing.handleMessage(msg(1, `/start p_${'x'.repeat(22)}`)).kind, 'link_invalid', 'made up')
    assert.equal(pairing.handleMessage(msg(1, '/start p_short')).kind, 'link_invalid', 'malformed')
    clock.t += PAIRING_TTL_MS
    assert.equal(pairing.handleMessage(msg(1, `/start ${second.nonce}`)).kind, 'link_invalid', 'expired')
    assert.equal(pairing.status().session.state, 'expired')
    assert.equal(pairing.current(), null)
  })

  test('the window must confirm within its own time limit', () => {
    const { pairing, clock } = setup()
    const { nonce } = pairing.issue()
    clock.t += PAIRING_TTL_MS - 1000
    pairing.handleMessage(msg(5, `/start ${nonce}`))
    clock.t += CONFIRM_TTL_MS - 1000
    assert.equal(pairing.status().session.state, 'confirming', 'claim late in the window still leaves time to confirm')
    clock.t += 2000
    assert.deepEqual(pairing.confirm({ fromId: 5 }), { ok: false, reason: 'expired' })
    assert.equal(pairing.owner(), null)
  })

  test('"Nein, das bin ich nicht" closes the window; the leaked link stays dead', () => {
    const { pairing } = setup()
    const { nonce } = pairing.issue()
    pairing.handleMessage(msg(66, `/start ${nonce}`))
    pairing.decline()
    assert.deepEqual(pairing.confirm({ fromId: 66 }), { ok: false, reason: 'no_candidate' })
    assert.equal(pairing.handleMessage(msg(66, `/start ${nonce}`)).kind, 'link_invalid')
  })

  test('only private chats with a human sender can pair', () => {
    const { pairing } = setup()
    const { nonce } = pairing.issue()
    assert.deepEqual(pairing.handleMessage(msg(3, `/start ${nonce}`, { chatId: -1001, chatType: 'supergroup' })), { kind: 'rejected', handled: true, reason: 'not_private' })
    assert.deepEqual(pairing.handleMessage(msg(3, `/start ${nonce}`, { from: { is_bot: true } })), { kind: 'rejected', handled: true, reason: 'bot' })
    assert.deepEqual(pairing.handleMessage(msg(3, `/start ${nonce}`, { chatId: 4 })), { kind: 'rejected', handled: true, reason: 'not_private' })
    assert.equal(pairing.handleMessage(msg(3, `/start ${nonce}`)).kind, 'claimed', 'rejections did not use the link up')
  })

  test('everything that is not about pairing goes back to the router untouched', () => {
    const { pairing, repo } = setup()
    assert.deepEqual(pairing.handleMessage(msg(1, '/start')), { kind: 'no_window', handled: false }, 'a plain hello with no window')
    pairing.issue()
    assert.deepEqual(pairing.handleMessage(msg(1, 'hallo, wie geht es?')), { kind: 'not_pairing', handled: false })
    assert.deepEqual(pairing.handleMessage(msg(1, 'STRENGTH')), { kind: 'not_pairing', handled: false })
    assert.deepEqual(pairing.handleMessage(msg(1, '/start t_K7')), { kind: 'not_pairing', handled: false }, 'focus links belong to the router')
    assert.deepEqual(pairing.handleMessage({ ...msg(1, ''), text: undefined }), { kind: 'not_pairing', handled: false }, 'photo without caption')
    assert.equal(repo.attemptsSince(0).length, 0, 'none of this counted as a guess')
  })

  test('a later restart keeps the open window when the install secret is the same, and not otherwise', () => {
    const repo = createMemoryPairingRepo()
    const clock = { now: () => T0 }
    const before = createPairing({ repo, clock, pepper: 'install-secret-A' })
    const { nonce } = before.issue()
    const sameSecret = createPairing({ repo, clock, pepper: 'install-secret-A' })
    assert.equal(sameSecret.current(), null, 'plain values never survive a restart')
    const otherSecret = createPairing({ repo, clock, pepper: 'install-secret-B' })
    assert.equal(otherSecret.handleMessage(msg(1, `/start ${nonce}`)).kind, 'link_invalid')
    assert.equal(sameSecret.handleMessage(msg(1, `/start ${nonce}`)).kind, 'claimed')
  })
})

describe('pairing by code', () => {
  test('the code from the window pairs, typed any way a phone types it', () => {
    const { pairing } = setup()
    const { code } = pairing.issue()
    const typed = `${code.slice(0, 4).toLowerCase()} ${code.slice(4)}`
    const claimed = pairing.handleMessage(msg(77, typed))
    assert.equal(claimed.kind, 'claimed')
    assert.equal(claimed.via, 'code')
    assert.equal(pairing.confirm({ fromId: 77 }).owner.pairedVia, 'code')
  })

  test('/start <code> works too (someone typed it after a lost payload)', () => {
    const { pairing } = setup()
    const { code } = pairing.issue()
    assert.equal(pairing.handleMessage(msg(1, '/start')).kind, 'need_code', 'bare /start while waiting asks for the code')
    assert.equal(pairing.handleMessage(msg(1, `/start ${formatCode(code)}`)).kind, 'claimed')
  })

  test('5 wrong codes lock that sender for an hour, but never the owner-to-be', () => {
    const { pairing, clock } = setup()
    const { code, nonce } = pairing.issue()
    const wrong = wrongCodeFor(code)
    for (let i = 1; i <= 4; i++) {
      const r = pairing.handleMessage(msg(666, wrong))
      assert.deepEqual(r, { kind: 'wrong_code', handled: true, remaining: 5 - i })
      clock.t += 1000
    }
    const fifth = pairing.handleMessage(msg(666, wrong))
    assert.equal(fifth.kind, 'locked')
    assert.equal(fifth.justLocked, true)
    assert.equal(fifth.until, clock.t + LIMITS.perSender.lockMs)
    const right = pairing.handleMessage(msg(666, code))
    assert.equal(right.kind, 'locked', 'even the right code is not evaluated while locked')
    assert.equal(right.justLocked, false)

    const foreign = pairing.status().foreign
    assert.deepEqual(foreign.map(f => [f.fromId, f.failures, !!f.lockedUntil]), [[666, 5, true]])

    // The stranger did not lock anyone else, and the link path is never locked.
    assert.equal(pairing.handleMessage(msg(1, code)).kind, 'claimed')
    pairing.decline()
    const again = pairing.issue()
    assert.equal(pairing.handleMessage(msg(666, `/start ${again.nonce}`)).kind, 'claimed', 'a locked sender can still use the link')
    assert.notEqual(nonce, again.nonce)
  })

  test('the lock lifts after an hour and survives a restart meanwhile', () => {
    const { pairing, clock, repo } = setup()
    const { code } = pairing.issue()
    for (let i = 0; i < 5; i++) pairing.handleMessage(msg(9, wrongCodeFor(code)))
    const restarted = createPairing({ repo, clock })
    const { code: code2 } = restarted.issue()
    assert.equal(restarted.handleMessage(msg(9, code2)).kind, 'locked', 'computed from stored attempts')
    clock.t += LIMITS.perSender.lockMs
    const { code: code3 } = restarted.issue()
    assert.equal(restarted.handleMessage(msg(9, code3)).kind, 'claimed')
  })

  test('a crowd of senders hits the global rate limit; it eases after a minute', () => {
    const { pairing, clock } = setup()
    const { code } = pairing.issue()
    const wrong = wrongCodeFor(code)
    for (let i = 0; i < LIMITS.global.attempts; i++) {
      assert.equal(pairing.handleMessage(msg(1000 + i, wrong)).kind, 'wrong_code')
      clock.t += 100
    }
    const paused = pairing.handleMessage(msg(1, code))
    assert.equal(paused.kind, 'rate_limited')
    assert.ok(paused.until > clock.t && paused.until <= clock.t + LIMITS.global.pauseMs)
    assert.ok(pairing.status().pausedUntil)
    clock.t = paused.until
    assert.equal(pairing.handleMessage(msg(1, code)).kind, 'claimed')
  })

  test('a code after the window closed is not a guess and not counted', () => {
    const { pairing, clock, repo } = setup()
    const { code } = pairing.issue()
    clock.t += PAIRING_TTL_MS + 1
    assert.deepEqual(pairing.handleMessage(msg(1, code)), { kind: 'no_window', handled: false })
    assert.equal(repo.attemptsSince(0).length, 0)
  })

  test('foreign attempts leave out the owner and the candidate', () => {
    const { pairing } = setup()
    const { code } = pairing.issue()
    pairing.handleMessage(msg(1, wrongCodeFor(code)))
    pairing.handleMessage(msg(2, wrongCodeFor(code)))
    pairing.handleMessage(msg(2, wrongCodeFor(code)))
    pairing.handleMessage(msg(1, code))
    assert.deepEqual(pairing.status().foreign.map(f => [f.fromId, f.failures]), [[2, 2]])
  })

  test('code generation draws unbiased characters and redraws codes without a digit or a letter', () => {
    const draws = [...Array(8).fill(0), ...Array(8).fill(CODE_ALPHABET.indexOf('2')), 0, 0, 0, 0, 23, 24, 25, 26]
    const seen = []
    const random = {
      bytes: n => Buffer.alloc(n, 7),
      int: max => { seen.push(max); return draws.shift() },
    }
    const pairing = createPairing({ repo: createMemoryPairingRepo(), clock: { now: () => T0 }, random })
    const { code } = pairing.issue()
    assert.equal(code, 'AAAA2345', 'AAAAAAAA and 22222222 were redrawn')
    assert.ok(seen.every(m => m === CODE_ALPHABET.length))
  })
})

describe('re-pairing, unpairing, import confirmation', () => {
  test('"Neu koppeln" keeps the old owner until the new one is confirmed', () => {
    const { pairing, clock } = setup()
    pairing.handleMessage(msg(1, `/start ${pairing.issue().nonce}`))
    pairing.confirm({ fromId: 1 })
    clock.t += MIN
    const { nonce } = pairing.issue()
    assert.equal(pairing.owner().userId, 1)
    assert.equal(pairing.status().owner.userId, 1)
    pairing.handleMessage(msg(2, `/start ${nonce}`))
    assert.equal(pairing.owner().userId, 1, 'still the old owner while the window asks')
    const done = pairing.confirm({ fromId: 2 })
    assert.equal(done.previousOwner.userId, 1)
    assert.equal(pairing.owner().userId, 2)
    assert.equal(pairing.isOwner({ id: 1 }, { id: 1, type: 'private' }), false)
  })

  test('unpair removes the owner and closes any window', () => {
    const { pairing } = setup()
    pairing.handleMessage(msg(1, `/start ${pairing.issue().nonce}`))
    pairing.confirm()
    const { nonce } = pairing.issue()
    assert.equal(pairing.unpair().userId, 1)
    assert.equal(pairing.owner(), null)
    assert.equal(pairing.handleMessage(msg(1, `/start ${nonce}`)).kind, 'link_invalid')
    assert.equal(pairing.unpair(), null, 'twice is harmless')
  })

  test('import: only the expected user in the expected private chat can answer', () => {
    const { pairing, repo } = setup()
    const { token, expiresAt } = pairing.beginImport({ chatId: 31337 })
    assert.equal(expiresAt, T0 + IMPORT_TTL_MS)
    assert.ok(`v1|pair|${token}|yes`.length <= 64, 'fits callback_data')
    assert.ok(!JSON.stringify(repo.loadSession()).includes(token), 'token stored as hash only')
    const tap = (id, chat, extra = {}) => pairing.handleImportAnswer({ from: { id }, chat, token, choice: 'yes', ...extra })

    assert.deepEqual(tap(1, { id: 1, type: 'private' }), { kind: 'ignored', reason: 'wrong_sender' })
    assert.deepEqual(tap(31337, { id: -5, type: 'group' }), { kind: 'ignored', reason: 'wrong_sender' })
    assert.deepEqual(tap(31337, { id: 31337, type: 'private' }, { token: 'i' + 'A'.repeat(12) }), { kind: 'ignored', reason: 'unknown' })
    assert.equal(pairing.owner(), null)

    const done = tap(31337, { id: 31337, type: 'private' })
    assert.equal(done.kind, 'paired')
    assert.equal(done.owner.pairedVia, 'import')
    assert.equal(pairing.owner().chatId, 31337)
    assert.deepEqual(tap(31337, { id: 31337, type: 'private' }), { kind: 'ignored', reason: 'unknown' }, 'single use')
  })

  test('import: "Nein" and silence both end in the QR path, never in a pairing', () => {
    const { pairing, clock } = setup()
    const a = pairing.beginImport({ chatId: 5 })
    assert.deepEqual(pairing.handleImportAnswer({ from: { id: 5 }, chat: { id: 5, type: 'private' }, token: a.token, choice: 'no' }), { kind: 'declined' })
    assert.equal(pairing.status().session, null)
    const b = pairing.beginImport({ chatId: 5 })
    clock.t += IMPORT_TTL_MS
    assert.deepEqual(pairing.handleImportAnswer({ from: { id: 5 }, chat: { id: 5, type: 'private' }, token: b.token, choice: 'yes' }), { kind: 'expired' })
    assert.equal(pairing.owner(), null)
    assert.throws(() => pairing.beginImport({ chatId: -100123 }), /positive/)
    assert.throws(() => pairing.beginImport({ chatId: '5' }), /positive/)
  })

  test('an open import question does not accept link messages, and a new QR replaces it', () => {
    const { pairing } = setup()
    const { token } = pairing.beginImport({ chatId: 5 })
    assert.deepEqual(pairing.handleMessage(msg(5, '/start')), { kind: 'no_window', handled: false })
    pairing.issue()
    assert.deepEqual(pairing.handleImportAnswer({ from: { id: 5 }, chat: { id: 5, type: 'private' }, token, choice: 'yes' }), { kind: 'ignored', reason: 'unknown' })
  })

  test('a store transaction wraps every multi-step change', () => {
    const base = createMemoryPairingRepo()
    let depth = 0
    let maxDepth = 0
    let outside = 0
    const wrap = fn => (...args) => { if (depth === 0) outside++; return fn(...args) }
    const repo = {
      ...base,
      setOwner: wrap(base.setOwner),
      tx: fn => { depth++; maxDepth = Math.max(maxDepth, depth); try { return fn() } finally { depth-- } },
    }
    const pairing = createPairing({ repo, clock: { now: () => T0 } })
    pairing.handleMessage(msg(1, `/start ${pairing.issue().nonce}`))
    pairing.confirm()
    pairing.unpair()
    assert.equal(outside, 0, 'owner changes only inside tx')
    assert.ok(maxDepth >= 1)
  })
})

describe('import from file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'void-telegram-import-'))
  const write = (name, content) => {
    const file = path.join(tmp, name)
    fs.writeFileSync(file, content)
    return file
  }

  test('a telegram.local.json from another bot program gives token and chat id, nothing else', () => {
    const json = JSON.stringify({ bot_token: FAKE_TOKEN, chat_id: 123456789, openai_key: 'sk-not-ours', autopilot: true }, null, 2)
    const r = extractCredentials(Buffer.from(json))
    assert.equal(r.ok, true)
    assert.equal(r.token, FAKE_TOKEN)
    assert.equal(r.chatId, 123456789)
    assert.equal(r.format, 'json')
    assert.deepEqual(Object.keys(r).sort(), ['chatId', 'format', 'notes', 'ok', 'token'])
  })

  test('BOMs: UTF-8, UTF-16 LE and UTF-16 BE all read', () => {
    const json = JSON.stringify({ bot_token: FAKE_TOKEN, chat_id: '42' })
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(json, 'utf16le')])
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(json, 'utf16le').swap16()])
    for (const content of [Buffer.from('\uFEFF' + json), le, be, '\uFEFF' + json]) {
      const r = extractCredentials(content)
      assert.deepEqual([r.ok, r.token, r.chatId], [true, FAKE_TOKEN, 42])
    }
    assert.equal(decodeText(Buffer.from([0xfe, 0xff, 0x00])), '', 'odd UTF-16 tail does not throw')
  })

  test('.env with export, quotes and comments', () => {
    const env = [
      '# Telegram',
      `export TELEGRAM_BOT_TOKEN="${FAKE_TOKEN}"`,
      "TELEGRAM_CHAT_ID='555000111' # mine",
      'OTHER=value',
    ].join('\r\n')
    const r = extractCredentials(env)
    assert.deepEqual([r.ok, r.token, r.chatId, r.format], [true, FAKE_TOKEN, 555000111, 'env'])
  })

  test('the whole BotFather answer pasted as text', () => {
    const text = `Done! Congratulations on your new bot.\nUse this token to access the HTTP API:\n${FAKE_TOKEN}\nKeep your token secure and store it safely.`
    const r = extractCredentials(text)
    assert.deepEqual([r.ok, r.token, r.chatId, r.format], [true, FAKE_TOKEN, null, 'text'])
    assert.equal(findToken(text), FAKE_TOKEN)
    assert.equal(findToken(`  ${FAKE_TOKEN}  `), FAKE_TOKEN)
    assert.equal(findToken(`${FAKE_TOKEN} and ${OTHER_TOKEN}`), null, 'two tokens: the user decides')
    assert.equal(findToken('no token here'), null)
    assert.equal(findToken(`Use this token to access the HTTP API:${FAKE_TOKEN} Keep it secure`), FAKE_TOKEN, 'line break lost after "API:"')
  })

  test('group and channel ids are no owner chat; several ids are no answer', () => {
    const neg = extractCredentials(JSON.stringify({ bot_token: FAKE_TOKEN, chat_id: -1001234567890 }))
    assert.deepEqual([neg.ok, neg.chatId, neg.notes], [true, null, ['chat_id_not_private']])
    const many = extractCredentials(JSON.stringify({ bot_token: FAKE_TOKEN, chat_id: 1, owner_chat_id: 2 }))
    assert.deepEqual([many.chatId, many.notes], [null, ['chat_id_ambiguous']])
    const list = extractCredentials(JSON.stringify({ bot_token: FAKE_TOKEN, allowed_chat_ids: [77] }))
    assert.equal(list.chatId, 77)
    const junk = extractCredentials(JSON.stringify({ bot_token: FAKE_TOKEN, chat_id: 'abc' }))
    assert.deepEqual([junk.chatId, junk.notes], [null, ['chat_id_invalid']])
    const unsafe = extractCredentials(JSON.stringify({ bot_token: FAKE_TOKEN, chat_id: 1.5 }))
    assert.equal(unsafe.chatId, null)
  })

  test('two tokens: the one under a token key wins, otherwise the file is ambiguous', () => {
    const keyed = extractCredentials(JSON.stringify({ bot_token: FAKE_TOKEN, backup: { note: OTHER_TOKEN } }))
    assert.equal(keyed.token, FAKE_TOKEN)
    const unkeyed = extractCredentials(JSON.stringify({ a: FAKE_TOKEN, b: OTHER_TOKEN }))
    assert.deepEqual(unkeyed, { ok: false, reason: 'ambiguous_token' })
    const same = extractCredentials(JSON.stringify({ bot_token: FAKE_TOKEN, nested: { token: FAKE_TOKEN } }))
    assert.equal(same.token, FAKE_TOKEN, 'the same token twice is one token')
  })

  test('things that only look like tokens are not taken', () => {
    const shortSecret = '123456:' + 'a'.repeat(29)
    assert.deepEqual(extractCredentials(JSON.stringify({ bot_token: shortSecret })), { ok: false, reason: 'no_token' })
    assert.deepEqual(extractCredentials(`url=https://x.test/abc${FAKE_TOKEN}`), { ok: false, reason: 'no_token' }, 'glued to other text')
    assert.deepEqual(extractCredentials(''), { ok: false, reason: 'empty' })
    assert.deepEqual(extractCredentials(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), { ok: false, reason: 'binary' })
    assert.deepEqual(extractCredentials('x'.repeat(MAX_FILE_BYTES + 1)), { ok: false, reason: 'too_large' })
  })

  test('broken JSON is still searched, and its parse error (which would quote the token) goes nowhere', () => {
    const broken = `{ "bot_token": "${FAKE_TOKEN}", "chat_id": 99, }`
    const r = extractCredentials(broken)
    assert.equal(r.ok, true)
    assert.equal(r.token, FAKE_TOKEN)
  })

  test('the result never shows the token when logged or serialised', () => {
    const r = extractCredentials(JSON.stringify({ bot_token: FAKE_TOKEN, chat_id: 1 }))
    assert.ok(!util.inspect(r).includes(FAKE_TOKEN))
    assert.ok(!JSON.stringify(r).includes(FAKE_TOKEN))
    assert.ok(!`${util.format('%o', r)}`.includes(FAKE_TOKEN))
    assert.equal({ ...r }.token, FAKE_TOKEN, 'the code that needs it still gets it')
  })

  test('reading a file: size first, then content; errors never carry content', async () => {
    const file = write('telegram.local.json', JSON.stringify({ bot_token: FAKE_TOKEN, chat_id: 8 }))
    const r = await readCredentialsFile(file)
    assert.deepEqual([r.ok, r.token, r.chatId], [true, FAKE_TOKEN, 8])
    assert.deepEqual(await readCredentialsFile(path.join(tmp, 'missing.json')), { ok: false, reason: 'unreadable' })
    assert.deepEqual(await readCredentialsFile(tmp), { ok: false, reason: 'unreadable' })
    let read = false
    const big = await readCredentialsFile('x', { fs: { stat: async () => ({ isFile: () => true, size: MAX_FILE_BYTES + 1 }), readFile: async () => { read = true } } })
    assert.deepEqual(big, { ok: false, reason: 'too_large' })
    assert.equal(read, false)
    assert.equal(fs.readFileSync(file, 'utf8').includes(FAKE_TOKEN), true, 'the source file is left exactly as it was')
  })

  after(() => fs.rmSync(tmp, { recursive: true, force: true }))
})

describe('secrets (DPAPI)', () => {
  /**
   * A stand-in for powershell.exe: answers like the real script with a reversible transform (Protect XORs 0x5a,
   * Unprotect undoes it) or fails as told. Records arguments and stdin.
   */
  function fakeSpawn({ fail, stderr = '', hang = false, enoent = false, garbage = false } = {}) {
    const calls = []
    const spawn = (exe, args, opts) => {
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      let input = ''
      child.killed = false
      child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)) }
      child.stdin = new Writable({
        write(chunk, _enc, cb) { input += chunk; cb() },
        final(cb) {
          cb()
          calls.push({ exe, args, opts, input })
          if (hang) return
          setImmediate(() => {
            if (fail) {
              child.stderr.write(stderr)
              child.emit('close', fail)
              return
            }
            const op = /::Protect\(/.test(args.at(-1)) ? 'Protect' : 'Unprotect'
            const data = Buffer.from(input, 'base64')
            const out = Buffer.from(data.map(b => b ^ 0x5a))
            child.stdout.write(garbage ? 'not base64 !!' : out.toString('base64'))
            child.emit('close', 0, op)
          })
        },
      })
      if (enoent) setImmediate(() => child.emit('error', Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' })))
      return child
    }
    return { spawn, calls }
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-telegram-secrets-'))
  after(() => fs.rmSync(dir, { recursive: true, force: true }))

  test('the script is the Phase-0 recipe: System.Security, fixed entropy, CurrentUser, base64 over stdin/stdout', () => {
    const s = powershellScript('Protect')
    assert.match(s, /^\$ErrorActionPreference='Stop';Add-Type -AssemblyName System\.Security;/)
    assert.ok(s.includes(`GetBytes('${ENTROPY}')`))
    assert.ok(s.includes('[Security.Cryptography.ProtectedData]::Protect($d,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser)'))
    assert.ok(s.includes('[Console]::In.ReadToEnd()') && s.includes('[Console]::Out.Write('))
    assert.ok(powershellScript('Unprotect').includes('::Unprotect('))
    assert.throws(() => powershellScript('Protect;calc'), /op must be/)
  })

  test('not Windows: a clear error instead of a silent plain-text fallback', async () => {
    const secrets = createSecrets({ dir, platform: 'linux' })
    await assert.rejects(secrets.protect(Buffer.from('x')), err => err instanceof SecretsError && err.code === 'unsupported_platform' && /Windows DPAPI/.test(err.message))
    await assert.rejects(secrets.save({ botToken: 'x' }), { code: 'unsupported_platform' })
    assert.equal(await secrets.load(), null, 'no file yet: "not set up", which keeps CI from polling')
  })

  test('data goes over stdin, never on the command line; the window stays hidden', async () => {
    const { spawn, calls } = fakeSpawn()
    const secrets = createSecrets({ dir, platform: 'win32', spawn, powershell: 'C:\\ps.exe' })
    const plain = Buffer.from('dummy-secret-value')
    const blob = await secrets.protect(plain)
    assert.notDeepEqual(blob, plain)
    assert.deepEqual(await secrets.unprotect(blob), plain)
    const [first] = calls
    assert.equal(first.exe, 'C:\\ps.exe')
    assert.deepEqual(first.args.slice(0, 6), ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command'])
    assert.ok(!first.args.join(' ').includes('dummy-secret-value') && !first.args.join(' ').includes(plain.toString('base64')))
    assert.equal(first.input, plain.toString('base64'))
    assert.equal(first.opts.windowsHide, true)
    await assert.rejects(secrets.protect(Buffer.alloc(0)), TypeError)
  })

  test('failures map to the states the panel shows, and never echo the data', async () => {
    const cases = [
      [{ fail: 1, stderr: 'Exception calling "Unprotect": "Key not valid for use in specified state." CryptographicException' }, 'decrypt_failed'],
      [{ fail: 1, stderr: 'Add-Type : Cannot add type. ... ConstrainedLanguage' }, 'blocked'],
      [{ fail: 1, stderr: 'something odd' }, 'failed'],
      [{ enoent: true }, 'no_powershell'],
      [{ garbage: true }, 'failed'],
    ]
    for (const [opts, code] of cases) {
      const secrets = createSecrets({ dir, platform: 'win32', spawn: fakeSpawn(opts).spawn, powershell: 'ps' })
      const value = Buffer.from('dummy-' + 'S'.repeat(40))
      await assert.rejects(secrets.unprotect(value), err => {
        assert.equal(err.code, code, JSON.stringify(opts))
        assert.ok(!err.message.includes(value.toString('base64')) && !err.message.includes('SSSSSSSS'))
        return true
      })
    }
    const { excerpt } = classifyFailure(`bad blob ${'QUJD'.repeat(20)} here`)
    assert.equal(excerpt, 'bad blob … here')
  })

  test('a PowerShell that never answers is killed after the time limit', async () => {
    const fake = fakeSpawn({ hang: true })
    let child
    const spawn = (...a) => (child = fake.spawn(...a))
    const secrets = createSecrets({ dir, platform: 'win32', spawn, powershell: 'ps', timeoutMs: 30 })
    await assert.rejects(secrets.protect(Buffer.from('x')), { code: 'timeout' })
    assert.equal(child.killed, true)
  })

  test('save/load: { v: 1, blob }, atomic, no plain text on disk, no temp files left', async () => {
    const own = fs.mkdtempSync(path.join(dir, 'roundtrip-'))
    const secrets = createSecrets({ dir: path.join(own, 'telegram'), platform: 'win32', spawn: fakeSpawn().spawn, powershell: 'ps' })
    assert.equal(await secrets.load(), null)
    const value = { botToken: FAKE_TOKEN, installSecret: 'dummy-install-secret' }
    await secrets.save(value)
    const raw = fs.readFileSync(secrets.file, 'utf8')
    const doc = JSON.parse(raw)
    assert.deepEqual(Object.keys(doc), ['v', 'blob'])
    assert.equal(doc.v, 1)
    assert.ok(!raw.includes(FAKE_TOKEN) && !raw.includes('dummy-install-secret'))
    assert.deepEqual(await secrets.load(), value)
    await secrets.save({ ...value, pinHash: 'h' })
    assert.equal((await secrets.load()).pinHash, 'h')
    assert.deepEqual(fs.readdirSync(path.dirname(secrets.file)), ['secret.dpapi'])
    await secrets.remove()
    await secrets.remove()
    assert.equal(await secrets.load(), null)
  })

  test('a damaged or foreign secret.dpapi is reported, not guessed at', async () => {
    const own = fs.mkdtempSync(path.join(dir, 'bad-'))
    const secrets = createSecrets({ dir: own, platform: 'win32', spawn: fakeSpawn().spawn, powershell: 'ps' })
    for (const content of ['not json', JSON.stringify({ v: 2, blob: 'AAAA' }), JSON.stringify({ v: 1, blob: 'not base64!' })]) {
      fs.writeFileSync(secrets.file, content)
      await assert.rejects(secrets.load(), { code: 'bad_file' })
    }
    // Decrypts fine but is not JSON: someone else's blob with our entropy, or corruption DPAPI did not catch.
    fs.writeFileSync(secrets.file, JSON.stringify({ v: 1, blob: Buffer.from('nope').map(b => b ^ 0x5a).toString('base64') }))
    await assert.rejects(secrets.load(), { code: 'decrypt_failed' })
  })

  test('a failed rename leaves the old secret intact and removes the temp file', async () => {
    const own = fs.mkdtempSync(path.join(dir, 'rename-'))
    const real = fs.promises
    let renames = 0
    const flaky = { ...real, open: real.open, readFile: real.readFile, rm: real.rm, mkdir: real.mkdir,
      rename: async (a, b) => { renames++; throw Object.assign(new Error('locked'), { code: 'EPERM' }) } }
    const good = createSecrets({ dir: own, platform: 'win32', spawn: fakeSpawn().spawn, powershell: 'ps' })
    await good.save({ botToken: 'old' })
    const bad = createSecrets({ dir: own, platform: 'win32', spawn: fakeSpawn().spawn, powershell: 'ps', fs: flaky, sleep: async () => {} })
    await assert.rejects(bad.save({ botToken: 'new' }), { code: 'EPERM' })
    assert.equal(renames, 5, 'retried for a scanner holding the file')
    assert.deepEqual(fs.readdirSync(own), ['secret.dpapi'])
    assert.deepEqual(await good.load(), { botToken: 'old' })
  })

  test('real DPAPI round-trip through Windows PowerShell 5.1 (dummy value)', { skip: process.platform !== 'win32', timeout: 60_000 }, async () => {
    const own = fs.mkdtempSync(path.join(dir, 'real-'))
    const secrets = createSecrets({ dir: own })
    const value = { botToken: 'dummy:not-a-real-token', installSecret: 'dummy-install-secret', n: 1 }
    await secrets.save(value)
    const doc = JSON.parse(fs.readFileSync(secrets.file, 'utf8'))
    assert.ok(Buffer.from(doc.blob, 'base64').length > 100, 'a DPAPI blob, not the plain JSON')
    assert.ok(!Buffer.from(doc.blob, 'base64').toString('latin1').includes('dummy-install-secret'))
    assert.deepEqual(await secrets.load(), value)
    // Flip a byte inside the blob: DPAPI's integrity check must refuse it.
    const blob = Buffer.from(doc.blob, 'base64')
    blob[blob.length - 5] ^= 0xff
    fs.writeFileSync(secrets.file, JSON.stringify({ v: 1, blob: blob.toString('base64') }))
    await assert.rejects(secrets.load(), { code: 'decrypt_failed' })
  })
})
