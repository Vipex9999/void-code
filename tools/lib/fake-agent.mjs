// A stand-in for a real agent in the tests on GitHub, where nobody is signed in to one: it answers like the command
// line "fx" (fx --version, fx status, fx models, and fx acp, the agent protocol over stdin and stdout), which Void Code
// starts from the path in its settings. Whatever one writes to it, it writes answer.txt into the project folder and
// says so, so a run has a change, an answer and an end, and Void Code takes its checkpoint.
//
// With a folder of its own (writeCommand(folder, { memory }), VOID_FAKE_AGENT) it also is one that remembers: it knows
// only the conversations it had itself, like the agent of a real PC, writes down everything it is told (prompts.ndjson),
// and a message with [[wait:name]] in it is only answered once the file go-name lies in there.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

export const MODEL = 'void/test-model'
export const ANSWER_FILE = 'answer.txt'
/** What the agent writes for a message: the user's own words, without what Void Code says to an agent around them. */
export const answerText = prompt => `Answer to: ${asked(prompt)}\n`
// A thread whose agent does not know it comes with its history in front ("Context handoff"), and then "User message:".
const asked = prompt => (/<user_request>([\s\S]*?)<\/user_request>/.exec(prompt)?.[1] ?? prompt).replace(/^\s*Context handoff[\s\S]*\nUser message:\n/, '').trim()
/** What the agent with a memory was told so far: [{ session, cwd, text }]. */
export function promptsOf(memory) {
  const file = path.join(memory, 'prompts.ndjson')
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
}

const select = (id, category, currentValue, values) => ({ id, name: id, category, type: 'select', currentValue, options: values.map(value => ({ value, name: value })) })

/** The agent's side of the protocol: `handle` takes one message from Void Code, `send` gets each message to it. */
export function agent(send, { memory = null } = {}) {
  const chosen = { provider: 'gateway', model: MODEL, mode: 'ask', effort: 'medium' }
  const options = () => [
    select('provider', 'model', chosen.provider, ['gateway']),
    select('model', 'model', chosen.model, [MODEL]),
    select('mode', 'mode', chosen.mode, ['auto', 'ask', 'full-access']),
    select('effort', 'thought_level', chosen.effort, ['low', 'medium', 'high']),
  ]
  const modes = () => ({ currentModeId: chosen.mode, availableModes: ['auto', 'ask', 'full-access'].map(id => ({ id, name: id })) })
  const folders = new Map()
  const sessionFile = id => path.join(memory, 'sessions', id)
  const answers = {
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true } }, agentInfo: { name: 'fx', title: 'fx', version: '0.0.18' }, authMethods: [] }),
    'session/new': ({ cwd }) => {
      const sessionId = memory ? crypto.randomUUID() : `test-session-${folders.size + 1}`
      folders.set(sessionId, cwd)
      if (memory) {
        fs.mkdirSync(path.join(memory, 'sessions'), { recursive: true })
        fs.writeFileSync(sessionFile(sessionId), '')
      }
      return { sessionId, configOptions: options(), modes: modes() }
    },
    'session/load': ({ sessionId, cwd }) => {
      if (memory && !fs.existsSync(sessionFile(path.basename(sessionId)))) throw Object.assign(new Error(`Session not found: ${sessionId}`), { rpc: -32002 })
      folders.set(sessionId, cwd)
      return { configOptions: options(), modes: modes() }
    },
    'session/set_config_option': ({ configId, value }) => {
      chosen[configId] = value
      return { configOptions: options() }
    },
    'session/set_mode': ({ modeId }) => {
      chosen.mode = modeId
      return {}
    },
    'session/prompt': async ({ sessionId, prompt }) => {
      const text = (prompt ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n')
      const cwd = folders.get(sessionId)
      if (memory) fs.appendFileSync(path.join(memory, 'prompts.ndjson'), `${JSON.stringify({ session: sessionId, cwd, text })}\n`)
      const gate = memory && /\[\[wait:([\w-]+)\]\]/.exec(asked(text))?.[1]
      while (gate && !fs.existsSync(path.join(memory, `go-${gate}`))) await sleep(100)
      fs.writeFileSync(path.join(cwd, ANSWER_FILE), answerText(text))
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: memory ? `Done with: ${asked(text)}` : `The test agent wrote ${ANSWER_FILE}.` } } } })
      return { stopReason: 'end_turn' }
    },
  }
  return async message => {
    // Notifications (session/cancel) and answers to us need none.
    if (message.id === undefined || message.method === undefined) return
    const answer = answers[message.method]
    if (!answer) return send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `the test agent does not know ${message.method}` } })
    try {
      send({ jsonrpc: '2.0', id: message.id, result: await answer(message.params ?? {}) })
    } catch (error) {
      send({ jsonrpc: '2.0', id: message.id, error: { code: error?.rpc ?? -32603, message: String(error?.message ?? error) } })
    }
  }
}

/**
 * The file Void Code gets as its "fx": it starts this program with the Node that runs the test. Returns its path.
 * `memory`: the folder of an agent that remembers (above).
 */
export function writeCommand(folder, { memory = null, node = process.execPath, script = import.meta.filename } = {}) {
  fs.mkdirSync(folder, { recursive: true })
  const windows = process.platform === 'win32'
  const file = path.join(folder, windows ? 'fx.cmd' : 'fx')
  const own = !memory ? '' : windows ? `set "VOID_FAKE_AGENT=${memory}"\r\n` : `export VOID_FAKE_AGENT="${memory}"\n`
  fs.writeFileSync(file, windows ? `@echo off\r\n${own}"${node}" "${script}" %*\r\n` : `#!/bin/sh\n${own}exec "${node}" "${script}" "$@"\n`, { mode: 0o755 })
  return file
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [command] = process.argv.slice(2)
  if (command === '--version') console.log('fx 0.0.18')
  else if (command === 'status') console.log(JSON.stringify({ auth: 'test', model: MODEL, modes: [{ id: 'auto' }, { id: 'ask' }, { id: 'full-access' }] }))
  else if (command === 'models') console.log(JSON.stringify({ ids: [MODEL] }))
  else if (command === 'acp') {
    const handle = agent(message => process.stdout.write(`${JSON.stringify(message)}\n`), { memory: process.env.VOID_FAKE_AGENT || null })
    for await (const line of readline.createInterface({ input: process.stdin })) if (line.trim()) void handle(JSON.parse(line))
    // A message that still waits for its file must not keep the agent of an ended app alive.
    if (process.env.VOID_FAKE_AGENT) setTimeout(() => process.exit(), 200)
  } else process.exitCode = 1
}
