// How the tests ask one of Void Code's local services: every try has a time limit. Without one Node waits 300 s for the
// answer of a service that took the connection and then hangs, longer than any test waits, and what the test says then
// ("the app did not come up") is wrong.

/**
 * A request with a time limit, its answer read to the end. `body` is the JSON of the answer, null when it is none. Throws
 * when nobody listens (as fetch does) and, in clear words, when somebody does and does not answer.
 */
export async function ask(url, init = {}, ms = 30_000) {
  let text
  let response
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
    text = await response.text()
  } catch (error) {
    if (error?.name !== 'TimeoutError') throw error
    throw new Error(`the service at ${new URL(url).host} took the request but did not answer within ${Math.round(ms / 100) / 10} s (${init.method ?? 'GET'} ${new URL(url).pathname})`)
  }
  let body = null
  try {
    body = JSON.parse(text)
  } catch {}
  return { ok: response.ok, status: response.status, body }
}
