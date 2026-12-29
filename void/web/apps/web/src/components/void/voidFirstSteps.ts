// Void Code: "First steps", the small list in the sidebar after someone's first start. Its rules without React:
// the app ticks each step itself, a tick stays, and nobody who was here before sees the list unless they open it
// (Settings → System → About Void Code). Kept on this computer only, not part of any sync.
import * as Schema from "effect/Schema";

export const FIRST_STEPS = ["agent", "project", "tour", "task", "features"] as const;
export type FirstStep = (typeof FIRST_STEPS)[number];

export const FIRST_STEPS_KEY = "void:first-steps:v1";

export const FirstStepsState = Schema.Struct({
  /** From when on a message counts as the first task (ISO). null: the list was never started, so there is none. */
  since: Schema.NullOr(Schema.String),
  hidden: Schema.Boolean,
  folded: Schema.Boolean,
  done: Schema.Array(Schema.Literals(FIRST_STEPS)),
  /** The start of the app in which the last tick came, or the finished list was opened again: it shows until then. */
  finishedIn: Schema.NullOr(Schema.String),
});
export type FirstStepsState = typeof FirstStepsState.Type;

export const NO_FIRST_STEPS: FirstStepsState = {
  since: null,
  hidden: false,
  folded: false,
  done: [],
  finishedIn: null,
};

export const allDone = (state: FirstStepsState) =>
  FIRST_STEPS.every((step) => state.done.includes(step));

/** Whether the list shows in this start of the app. A finished one says so once and is gone at the next start. */
export const firstStepsVisible = (state: FirstStepsState, start: string) =>
  state.since !== null && !state.hidden && (!allDone(state) || state.finishedIn === start);

/** After the Welcome page of a first start. Messages that came along with imported threads are older than `now`. */
export const startFirstSteps = (state: FirstStepsState, now: Date): FirstStepsState =>
  state.since === null ? { ...NO_FIRST_STEPS, since: now.toISOString() } : state;

/**
 * Opened by the user in the settings, whether the list was there before or not. For someone who has used Void Code
 * for a while every message ever sent counts, so the list does not ask for a "first" task.
 */
export const reopenFirstSteps = (state: FirstStepsState, start: string): FirstStepsState => ({
  ...state,
  since: state.since ?? new Date(0).toISOString(),
  hidden: false,
  folded: false,
  finishedIn: allDone(state) ? start : state.finishedIn,
});

/** Ticks steps. Without a started list nothing is remembered; without a new tick the state stays the same object. */
export function tickFirstSteps(
  state: FirstStepsState,
  steps: ReadonlyArray<FirstStep>,
  start: string,
): FirstStepsState {
  if (state.since === null) return state;
  const done = FIRST_STEPS.filter((step) => state.done.includes(step) || steps.includes(step));
  if (done.length === state.done.length) return state;
  const next = { ...state, done };
  return allDone(next) ? { ...next, finishedIn: start } : next;
}

/** The steps the app can see for itself. The tour and the features tick themselves when their window closes. */
export function stepsSeen(input: {
  readonly since: string | null;
  readonly readyAgents: number;
  readonly projectCount: number;
  /** The user's newest message in any thread, in epoch milliseconds; null without one. */
  readonly lastMessageAt: number | null;
}): ReadonlyArray<FirstStep> {
  const since = input.since === null ? Number.NaN : Date.parse(input.since);
  return [
    ...(input.readyAgents > 0 ? (["agent"] as const) : []),
    ...(input.projectCount > 0 ? (["project"] as const) : []),
    ...(input.lastMessageAt !== null && input.lastMessageAt > since ? (["task"] as const) : []),
  ];
}

/** The step to do next: the first open one in the order of the list. */
export const nextFirstStep = (state: FirstStepsState): FirstStep | null =>
  FIRST_STEPS.find((step) => !state.done.includes(step)) ?? null;
