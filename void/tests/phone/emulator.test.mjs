// tools/phone-emulator.mjs: what it reads from the phone. The run itself happens on GitHub (.github/workflows/phone.yml).
import test from 'node:test'
import assert from 'node:assert/strict'
import { WORDS, brokenStart, find, hostsInCapture, readScreen, wrongHosts } from '../../../tools/phone-emulator.mjs'

test('reads the screen and finds the field, not the word beside it', () => {
  const nodes = readScreen(`<hierarchy><node text="Adresse" class="android.widget.TextView" package="a" content-desc="" clickable="false" bounds="[10,20][30,40]">
<node text="" class="android.widget.EditText" package="a" content-desc="Adresse" clickable="true" bounds="[100,200][300,400]" /></node>
<node text="Freigabe &amp; Zugriff" class="android.widget.TextView" package="a" content-desc="" bounds="[0,0][0,0]" /></hierarchy>`)
  assert.equal(nodes.length, 3)
  assert.deepEqual([find(nodes, WORDS.de.address, 'EditText').x, find(nodes, WORDS.de.address, 'EditText').y], [200, 300])
  assert.equal(nodes[2].text, 'Freigabe & Zugriff')
  // Nothing of it is on the screen.
  assert.equal(find(nodes, /Freigabe/), undefined)
})

test('knows an app that runs but never started', () => {
  assert.match(brokenStart('E ReactNativeJS: [runtime not ready]: Error: Project ID is required\nI ReactNativeJS: Running "main"'), /^Error: Project ID/)
  assert.equal(brokenStart('I ReactNativeJS: Running "main"'), '')
})

test('both languages look for the same things', () => {
  assert.deepEqual(Object.keys(WORDS.en), Object.keys(WORDS.de))
})

function capture(names, link = 113) {
  const head = Buffer.alloc(24)
  head.writeUInt32LE(0xa1b2c3d4, 0); head.writeUInt32LE(link, 20)
  return Buffer.concat([head, ...names.flatMap(name => {
    const question = Buffer.concat([...name.split('.').map(l => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0, 0, 1, 0, 1])])
    const ip = Buffer.alloc(20); ip[0] = 0x45; ip[9] = 17
    const udp = Buffer.alloc(8); udp.writeUInt16BE(53, 2)
    const packet = Buffer.concat([Buffer.alloc({ 1: 14, 113: 16, 276: 20 }[link]), ip, udp, Buffer.alloc(12), question])
    const record = Buffer.alloc(16); record.writeUInt32LE(packet.length, 8)
    return [record, packet]
  })])
}

test('reads the names a phone asked for', () => {
  for (const link of [1, 113, 276]) assert.deepEqual([...hostsInCapture(capture(['clerk.t3.codes', 'U.Expo.dev'], link))], ['clerk.t3.codes', 'u.expo.dev'])
  assert.equal(hostsInCapture(Buffer.alloc(0)).size, 0)
})

test('T3 Connect may be asked, T3 Code\'s other servers never', () => {
  assert.deepEqual(wrongHosts(new Set(['clerk.t3.codes', 'www.google.com', 'github.com'])), [])
  assert.deepEqual(wrongHosts(new Set(['u.expo.dev', 'app.t3.codes', 'exp.host'])), ['u.expo.dev', 'app.t3.codes', 'exp.host'])
})
