// The words of Claude for the README tour, where nobody is signed in to one: a small local server that speaks the
// Messages API. The real Claude Code runs against it (ANTHROPIC_BASE_URL), so everything it does is real: it reads and
// edits files, runs the tests, asks and reports as always. Only what the model would say comes from a script. The film
// never claims that a model wrote it.
//
// A run is { match, title, steps }: `match` is a part of the user's message, and each answer of the model is one step
// { say, tools: [{ name, input }], wait }, `wait` in ms before it. The last step has no tools and ends the turn.
import http from 'node:http'

const text = content => (typeof content === 'string' ? content : (content ?? []).filter(b => b?.type === 'text').map(b => b.text).join('\n'))
const sleep = ms => new Promise(r => setTimeout(r, ms))

/** The run a conversation belongs to and which of its steps comes next; null for a message no run is written for. */
export function nextStep(runs, messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue
    const said = text(messages[i].content)
    const run = runs.find(r => said.includes(r.match))
    if (run) return { run, step: run.steps[Math.min(messages.slice(i + 1).filter(m => m.role === 'assistant').length, run.steps.length - 1)] }
  }
  return null
}

/** The form's fields: the title where words belong, the plainest value elsewhere. */
const fill = (schema, title) => Object.fromEntries(Object.entries(schema?.properties ?? {}).map(([key, { type, enum: choices }]) =>
  [key, choices ? choices[0] : type === 'string' ? title : type === 'boolean' ? false : type === 'array' ? [] : type === 'object' ? {} : type === 'null' ? null : 0]))

/** The blocks of one answer: words, then the tools it uses. */
export function answerTo(runs, body) {
  const tools = body.tools ?? []
  const found = nextStep(runs, body.messages ?? [])
  const form = tools.find(t => t.name === 'StructuredOutput')
  if (form) {
    // Void Code asks for a thread's title as a form to fill in.
    if (!found || (body.messages ?? []).some(m => m.role === 'assistant')) return { blocks: [{ type: 'text', text: 'Done.' }], wait: 0 }
    return { blocks: [{ type: 'tool_use', name: form.name, input: fill(form.input_schema, found.run.title) }], wait: 0 }
  }
  if (!found) return { blocks: [{ type: 'text', text: 'OK.' }], wait: 0 }
  const { say, tools: uses = [], wait = 600 } = found.step
  return { blocks: [...(say ? [{ type: 'text', text: say }] : []), ...uses.map(t => ({ type: 'tool_use', ...t }))], wait }
}

/** Starts the server on a free port of this computer only. `usage(n)`: the figures of the nth answer. */
export async function startScriptedClaude(runs, { log = () => {}, usage = () => ({}) } = {}) {
  let count = 0
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    let body = null
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
    const url = (req.url ?? '').split('?')[0]
    log({ method: req.method, url, model: body?.model, tools: body?.tools?.length, messages: body?.messages?.length, form: body?.tools?.find(t => t.name === 'StructuredOutput')?.input_schema?.properties, last: JSON.stringify(body?.messages?.at(-1)?.content ?? '').slice(0, 700) })
    const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
    if (url.endsWith('/count_tokens')) return json(200, { input_tokens: 41_000 })
    if (!url.endsWith('/v1/messages') || !body) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'not part of the tour' } })
    const n = ++count
    const { blocks, wait } = answerTo(runs, body)
    const id = `msg_tour_${n}`
    const figures = { input_tokens: 12, cache_creation_input_tokens: 900, cache_read_input_tokens: 40_000, output_tokens: 320, ...usage(n) }
    const content = blocks.map((b, i) => (b.type === 'tool_use' ? { ...b, id: `toolu_tour_${n}_${i}` } : b))
    const stop = content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn'
    const message = { id, type: 'message', role: 'assistant', model: body.model, stop_sequence: null, usage: figures }
    if (!body.stream) return json(200, { ...message, content, stop_reason: stop })
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send('message_start', { message: { ...message, content: [], stop_reason: null, usage: { ...figures, output_tokens: 1 } } })
    await sleep(wait)
    for (const [index, block] of content.entries()) {
      if (block.type === 'text') {
        send('content_block_start', { index, content_block: { type: 'text', text: '' } })
        // A few words at a time, as a model writes.
        for (const part of block.text.match(/\s*\S+(?:\s+\S+)?/g) ?? []) {
          send('content_block_delta', { index, delta: { type: 'text_delta', text: part } })
          await sleep(45)
        }
      } else {
        send('content_block_start', { index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } })
        send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } })
      }
      send('content_block_stop', { index })
    }
    send('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: figures })
    send('message_stop', {})
    res.end()
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close() } }
}
