// What moves on the page. Everything is there without it; this lets the visitor use it.
const $ = (selector, from = document) => from.querySelector(selector)
const $$ = (selector, from = document) => [...from.querySelectorAll(selector)]
const calm = matchMedia('(prefers-reduced-motion: reduce)')
document.documentElement.classList.add('js')

// Clawd's motion is in his drawing, not in the style sheet: who wants less motion sees him stand still.
if (calm.matches) for (const svg of $$('.figure svg, .figures svg')) svg.pauseAnimations()

/** Shows the pieces of a part that belong to its state, hides the others. */
const now = {}
function show(part, state) {
  now[part] = state
  for (const el of $$(`[data-of="${part}"]`)) el.hidden = !el.dataset.when.split(' ').includes(state)
}

// ---- the window at the top ----

const open = id => {
  for (const row of $$('[data-open]')) row.setAttribute('aria-pressed', String(row.dataset.open === id))
  for (const thread of $$('[data-thread]')) thread.hidden = thread.dataset.thread !== id
}
const toEnd = () => { for (const talk of $$('.app-hero .talk')) talk.scrollTop = talk.scrollHeight }
function set(part, state) {
  show(part, state)
  show('left', ['two', 'one', 'none'][(now.invoices ? 1 : 0) + (now.mail ? 1 : 0)])
  toEnd()
  if (state === 'working') setTimeout(() => { if (now[part] === 'working') set(part, 'done') }, 3200)
}
for (const row of $$('[data-open]')) row.addEventListener('click', () => { open(row.dataset.open); toEnd() })
for (const button of $$('[data-do]')) {
  button.addEventListener('click', () => {
    const thread = button.closest('[data-thread]')
    set(...button.dataset.do.split(':'))
    // The button is gone; the keyboard goes on in the same thread.
    thread.tabIndex = -1
    thread.focus({ preventScroll: true })
  })
}
// The search is at work from the start and is done after a while.
setTimeout(() => show('search', 'done'), 14_000)
$('[data-ask]').addEventListener('submit', event => {
  event.preventDefault()
  const input = $('#ask')
  if (!input.value.trim()) return
  const told = $('[data-told]')
  told.textContent = told.dataset.text
  input.value = ''
  input.addEventListener('input', () => { told.textContent = '' }, { once: true })
})

// ---- one window, five moments: the one whose words are in the middle ----

let checks = []
function scene(id) {
  if (now.scene === id) return
  show('scene', id)
  checks.forEach(clearTimeout)
  if (id !== 'ship') return
  show('checks', 'red')
  checks = [setTimeout(() => show('checks', 'fixing'), 2600), setTimeout(() => show('checks', 'green'), 5200)]
}
const small = matchMedia('(max-width: 62rem)')
function watch(items, pick, line = 50) {
  let observer
  const start = () => {
    observer?.disconnect()
    const at = small.matches ? Math.max(line, 72) : line
    observer = new IntersectionObserver(seen => { for (const entry of seen) if (entry.isIntersecting) pick(entry.target) }, { rootMargin: `-${at}% 0px -${99 - at}% 0px` })
    items.forEach(item => observer.observe(item))
  }
  start()
  small.addEventListener('change', start)
}
watch($$('[data-chapter]'), el => scene(el.dataset.chapter))

// ---- Computer Use, on this page ----

const cu = $('#computer-use'), layer = $('[data-takeover]')
const pointer = $('.pointer', layer), tag = $('.tag', layer)
const { rows, names, typing, click } = JSON.parse(cu.dataset.jobs)
const field = name => $(`[data-field="${name}"]`, cu)
const first = $('[data-rows]', cu).innerHTML
let run = null, at = { x: 0, y: 0 }

const place = (x, y) => {
  at = { x, y }
  pointer.style.transform = `translate(${x - 3}px, ${y - 2}px)`
  tag.style.transform = `translate(${Math.min(x + 22, innerWidth - tag.offsetWidth - 12)}px, ${y + 22}px)`
}
/** Waits, and ends the run where it stands once it was stopped. */
const wait = (ms, job) => new Promise((done, fail) => {
  const timer = setTimeout(done, ms)
  job.signal.addEventListener('abort', () => { clearTimeout(timer); fail(job.signal.reason) }, { once: true })
})
async function glide(name, job) {
  const from = { ...at }, began = performance.now(), ms = calm.matches ? 0 : 520
  for (;;) {
    const box = field(name).getBoundingClientRect()
    const to = { x: box.left + Math.min(box.width / 2, 40), y: box.top + box.height / 2 }
    const t = ms ? Math.min(1, (performance.now() - began) / ms) : 1
    const e = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2
    place(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e - Math.sin(e * Math.PI) * 26)
    if (t === 1) return
    await wait(12, job)
  }
}
async function press(name, job) {
  tag.textContent = `${click} ${names[name]}`
  await glide(name, job)
  const ring = document.createElement('i')
  ring.className = 'tap'
  ring.style.cssText = `left:${at.x}px;top:${at.y}px`
  layer.append(ring)
  setTimeout(() => ring.remove(), 600)
  for (const el of $$('[data-on]', cu)) el.removeAttribute('data-on')
  field(name).dataset.on = ''
  await wait(170, job)
}
function finish(state) {
  run = null
  layer.hidden = true
  for (const el of $$('[data-on]', cu)) el.removeAttribute('data-on')
  for (const input of $$('.old input')) input.value = ''
  show('cu', state)
  $('[data-cu="again"]').focus({ preventScroll: true })
}
async function takeOver() {
  const job = run = new AbortController()
  show('cu', 'work')
  layer.hidden = false
  $('[data-cu="stop"]').focus({ preventScroll: true })
  place(innerWidth / 2, innerHeight / 2)
  tag.textContent = 'Void Code'
  try {
    const box = $('[data-stock]').getBoundingClientRect()
    if (box.top < 70 || box.bottom > innerHeight) $('[data-stock]').scrollIntoView({ block: 'center' })
    await wait(1100, job)
    for (const values of rows) {
      for (const [i, name] of ['article', 'quantity', 'shelf'].entries()) {
        await press(name, job)
        tag.textContent = `${typing} „${values[i]}“`
        if (document.documentElement.lang !== 'de') tag.textContent = `${typing} “${values[i]}”`
        for (const letter of values[i]) { field(name).value += letter; await wait(calm.matches ? 10 : 55, job) }
        await wait(130, job)
      }
      await press('save', job)
      const line = $('[data-rows]', cu).insertRow()
      line.dataset.new = ''
      for (const value of values) line.insertCell().textContent = value
      const count = $('[data-count]', cu)
      count.textContent = count.dataset.words.replace('{n}', $('[data-rows]', cu).rows.length)
      for (const input of $$('.old input')) input.value = ''
      await wait(420, job)
    }
    await wait(500, job)
    finish('done')
  } catch (error) {
    if (!job.signal.aborted) throw error
    finish('stopped')
  }
}
const stop = () => run?.abort(new Error('stopped'))
addEventListener('keydown', event => { if (event.key === 'Escape') stop() })
for (const button of $$('[data-cu]')) {
  button.addEventListener('click', () => {
    const what = button.dataset.cu
    if (what === 'stop') return stop()
    if (what === 'yes') return void (run || takeOver())
    if (what === 'no') { show('cu', 'no'); return $('[data-cu="again"]').focus({ preventScroll: true }) }
    $('[data-rows]', cu).innerHTML = first
    const count = $('[data-count]', cu)
    count.textContent = count.dataset.words.replace('{n}', '2')
    show('cu', 'ask')
    $('[data-cu="yes"]').focus({ preventScroll: true })
  })
}

// ---- the token bar ----

const picked = name => $(`input[name="${name}"]:checked`).value
const limits = () => {
  show('situation', picked('situation'))
  show('kind', picked('figure'))
  show('figure', `${picked('figure')}-${picked('situation')}`)
}
$('.limits-pick').addEventListener('change', limits)
limits()

// ---- the night, and what reaches the phone ----

const hours = $$('[data-hour]'), order = hours.map(li => li.dataset.hour)
let hour = 0, tapped = false
function phone() {
  const reached = from => hour >= order.indexOf(from) || (tapped && from === 'done')
  for (const card of $$('[data-from]')) card.hidden = !reached(card.dataset.from)
  const answered = reached('done') || tapped
  $('[data-card="approval"]').hidden = answered || !reached('ask')
  $('[data-card="approved"]').hidden = !answered
  $('[data-clock]').textContent = $('time', hours[tapped ? Math.max(hour, 2) : hour]).textContent.replace(/ Uhr$/, '')
}
const phones = matchMedia('(max-width: 45rem)')
const night = i => {
  hour = i
  hours.forEach((li, n) => li.toggleAttribute('data-now', n === i))
  phone()
}
// On a phone the picture stands below the hours, waiting for a tap; then the rest of the night follows.
night(phones.matches ? 1 : 0)
watch(hours, li => { if (!phones.matches) night(hours.indexOf(li)) })
$('[data-tap="approve"]').addEventListener('click', () => {
  $('[data-card="approval"]').hidden = true
  $('[data-card="approved"]').hidden = false
  setTimeout(() => { tapped = true; phone() }, 1400)
  if (phones.matches) setTimeout(() => night(5), 5200)
})

// ---- the search ----

const find = $('#find'), only = $('[data-only]')
const plain = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
const feats = $$('.feat').map(el => ({ el, words: plain(el.dataset.words), own: 'own' in el.dataset }))
// Words that say nothing about what is looked for.
const FILLERS = new Set('how can my the and for what with does you are is it to do in on of an wie kann ich mein meine meinen meinem der die das den dem ein eine einen und fur was mit es ist zu im am auf man geht'.split(' '))
function search() {
  const said = plain(find.value).split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 1)
  const asked = said.filter(word => !FILLERS.has(word))
  const pool = feats.filter(f => f.own || !only.checked)
  const score = f => asked.filter(word => f.words.includes(word)).length
  // What has every word; for a whole sentence, what has the most of them.
  const best = Math.max(0, ...pool.map(score))
  const hits = said.length ? pool.filter(f => best && score(f) === best) : pool
  for (const f of feats) f.el.hidden = !hits.includes(f)
  for (const area of $$('.area')) area.hidden = !$('.feat:not([hidden])', area)
  $('[data-none]').hidden = hits.length > 0
}
find.addEventListener('input', search)
only.addEventListener('change', search)

// ---- opened from a folder instead of a server: there a link to a folder would only list its files ----

if (location.protocol === 'file:') for (const a of $$('a[href]')) if (a.protocol === 'file:' && a.pathname.endsWith('/')) a.pathname += 'index.html'
