// A finished run on the phone: a picture with its numbers and the words below it, or a text that says it all.
//
// Nothing stands there twice. What the picture shows is left out of its caption, and every picture carries a whole text
// card beside it, which goes out when it cannot be drawn or Telegram refuses it. A caption starts with ✅ and the
// thread's title: that is what the phone's notification shows.
//
// readFacts() collects what T3 knows about a run; the list of changed files comes a moment after the run's end.
import { cardSvg } from './cardimage.mjs'
import { CAPTION_LIMIT, captionLength, doneCard, LIMITS_OLD_MS, meterLevel } from './render.mjs'
import { CONTEXT_FIELDS, contextOf, FILE_FIELDS, filesOfRun, filesReady, openTask, STEP_FIELDS, stepsOfRun, tableOf } from './runfacts.mjs'
import { withoutTables } from './tables.mjs'

/** From when a run is worth a picture; a table that fits always is. */
export const PICTURE_FROM_MS = 2 * 60_000
export const PICTURE_FROM_FILES = 3

/**
 * @typedef {object} RunFacts  what is known about a run; what is not known (yet) is null
 * @property {ReturnType<typeof filesOfRun>} files
 * @property {ReturnType<typeof openTask>} open
 * @property {number|null} context  how full the context window is, in percent
 * @property {import('./limits.mjs').Window[]} limits  of the thread's own account
 */
export const NO_FACTS = Object.freeze({ files: null, open: null, context: null, limits: Object.freeze([]) })

/** The meters a card shows: the context window and the short limit always, a longer one only near its end. */
function metersOf(facts, now) {
  const limits = facts.limits.filter(w => !w.resetsAt || w.resetsAt > now).map(({ kind, hours, label, percent, resetsAt }) => ({ kind, hours, label, percent, resetsAt }))
  return [...(facts.context === null ? [] : [{ kind: 'context', percent: facts.context }]), ...limits.filter(m => ['hours', 'day'].includes(m.kind) || meterLevel(m))]
}

/**
 * The card of a run that ended well.
 * @param {{ lang: string, thread: import('./render.mjs').ThreadRef, view?: 'flat'|'topic', loud?: boolean, timeZone?: string, now: number,
 *   source?: string, text: string, detail: 'full'|'summary'|'hint', asksBack?: boolean, facts?: RunFacts, shared?: boolean,
 *   durationMs?: number|null, startedAt?: number|null, completedAt?: number|null, pictures?: boolean }} o
 *   source and text: the answer as the agent wrote it and with its secrets hidden; only text is shown
 *   shared: another thread works in the same folder
 * @param {(spec: object) => boolean} [drawable]  whether a picture can be drawn with the fonts of this PC
 * @returns {{ msg: object, image: { spec: object, caption: object }|null }}
 */
export function composeDone(o, drawable = spec => cardSvg(spec) !== null) {
  // A font file that cannot be read costs the picture, never the message.
  const canDraw = spec => {
    try {
      return drawable(spec)
    } catch {
      return false
    }
  }
  const durationMs = Number.isFinite(o.durationMs) ? o.durationMs : undefined
  const base = { lang: o.lang, thread: o.thread, asksBack: o.asksBack, detail: o.detail, view: o.view, loud: o.loud, now: o.now, timeZone: o.timeZone }
  // Text that stays on the PC has no picture and no facts either. Neither has a question back: its card is edited once
  // it is answered, and a picture cannot become a text.
  if (o.detail === 'hint' || o.asksBack) return { msg: doneCard({ ...base, markdown: o.text, durationMs }), image: null }

  const facts = o.facts ?? NO_FACTS
  const files = facts.files && { ...facts.files, shared: o.shared === true }
  const meters = metersOf(facts, o.now)
  const range = Number.isFinite(o.startedAt) && Number.isFinite(o.completedAt) ? { from: o.startedAt, to: o.completedAt } : null
  const common = { kind: 'done', lang: o.lang, timeZone: o.timeZone, durationMs, meters }

  // Only a table the picture can show whole, and none with something hidden in or around it.
  const table = tableOf(o.source ?? o.text) && tableOf(o.text)
  const withTable = table && !JSON.stringify(table).includes('••••') ? { ...common, table } : null
  const showsTable = withTable !== null && canDraw(withTable)
  const due = showsTable || durationMs >= PICTURE_FROM_MS || files?.count >= PICTURE_FROM_FILES

  const msg = doneCard({
    ...base, markdown: o.text, durationMs, files, open: facts.open,
    // A short run gets no numbers it was not asked for, only a warning when a limit is near.
    meters: due ? meters : meters.filter(m => m.kind !== 'context' && meterLevel(m)),
    range: due && !showsTable ? range : null,
  })
  if (!o.pictures || !due) return { msg, image: null }

  const spec = showsTable ? withTable : {
    ...common, range,
    files: files && { count: files.count, additions: files.additions, deletions: files.deletions },
    open: facts.open && { text: facts.open.text },
  }
  // How long it took alone is no picture; the text's last line says that as well.
  if (!showsTable && !files && !facts.open && !meters.length) return { msg, image: null }
  if (!showsTable && !canDraw(spec)) return { msg, image: null }
  const caption = doneCard({
    ...base, caption: true,
    ...(showsTable ? { markdown: withoutTables(o.text), files, open: facts.open } : { markdown: o.text }),
  })
  return { msg, image: captionLength(caption.text) <= CAPTION_LIMIT ? { spec, caption } : null }
}

export const FACTS_TIMING = Object.freeze({
  // T3 counts the files after it has ended the run, with no fixed limit: looked for at 0, 1, 2 and 4 seconds.
  factsTriesMs: Object.freeze([0, 1_000, 1_000, 2_000]),
  factsMaxMs: 5_000, // what has not come by then is left out
})

/**
 * Reads what T3 knows about a finished run. Never throws; `known` fills up as the answers come in.
 * @param {{ threadId: string, runId: string, provider?: string|null, model?: string|null }} run
 * @param {{ read(threadId: string, fields: string[]): Promise<object>, limits?: (o: { instanceId?: string|null, model?: string|null }) => Promise<import('./limits.mjs').Account[]>,
 *   clock: { now(): number, setTimeout: Function, clearTimeout: Function }, timing?: Partial<typeof FACTS_TIMING> }} deps
 * @returns {{ known: RunFacts, settled: boolean, waitedMs: number|null, done: Promise<void>, stop(): void }}
 *   settled: nothing more will come. stop(): take what is there now
 */
export function readFacts({ threadId, runId, provider = null, model = null }, { read, limits = null, clock, timing = {} }) {
  const T = { ...FACTS_TIMING, ...timing }
  const from = clock.now()
  const timers = new Set()
  let finish
  const job = {
    known: { ...NO_FACTS },
    settled: false,
    waitedMs: null,
    done: new Promise(resolve => (finish = resolve)),
    stop() {
      if (job.settled) return
      job.settled = true
      job.waitedMs = clock.now() - from
      for (const timer of timers) clock.clearTimeout(timer)
      finish()
    },
  }
  const after = (ms, fn) => {
    const timer = clock.setTimeout(() => {
      timers.delete(timer)
      fn()
    }, ms)
    timer?.unref?.()
    timers.add(timer)
  }
  const know = patch => {
    if (!job.settled) Object.assign(job.known, patch)
  }

  const ofThread = async () => {
    for (const wait of T.factsTriesMs) {
      if (wait) await new Promise(resolve => after(wait, resolve))
      try {
        const p = await read(threadId, [...new Set([...FILE_FIELDS, ...STEP_FIELDS])])
        know({ open: openTask(stepsOfRun(p, runId)) })
        if (filesReady(p, runId)) {
          know({ files: filesOfRun(p, runId) })
          break
        }
      } catch {}
      if (job.settled) return
    }
    // Last, so the run's final report on it is in.
    know({ context: contextOf(await read(threadId, [...CONTEXT_FIELDS]))?.percent ?? null })
  }
  const ofAccount = async () => {
    // Which account the run used has to be known; the first one of the list would be a guess.
    if (!provider) return
    const [account] = (await limits?.({ instanceId: provider, model })) ?? []
    // Nor one of two groups, and no reading from hours ago: the card does not say how old it is.
    if (!account || !(clock.now() - account.checkedAt <= LIMITS_OLD_MS) || new Set(account.windows.map(w => w.group ?? null)).size > 1) return
    know({ limits: account.windows })
  }
  after(T.factsMaxMs, job.stop)
  void Promise.allSettled([ofThread(), ofAccount()]).then(job.stop)
  return job
}
