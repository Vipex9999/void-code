// Logic of the task bar above the composer (VoidTaskDock.tsx): which list it shows, and whether the user folded it.
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2PlanStep } from "@t3tools/contracts";

import { findLatestTaskList, type TaskListPlan } from "../../session-logic";

export interface TaskDockState {
  readonly plan: TaskListPlan;
  readonly done: number;
  readonly total: number;
  /** The step being worked on, else the next one; null once everything is done. */
  readonly current: OrchestrationV2PlanStep | null;
  readonly finished: boolean;
  /** Changes with every update of the list, so a dismissed bar returns when the list moves on. */
  readonly signature: string;
}

/**
 * The list the bar shows: the thread's newest one. A list that is done stays only as a quiet line for the run that
 * finished it; after that it is history (the chat keeps its rows) and the bar steps aside. An unfinished list stays,
 * because the agent may pick it up again in the next run.
 */
export function resolveTaskDock(projection: ThreadStructure | null): TaskDockState | null {
  const plan = findLatestTaskList(projection);
  if (plan === null || projection === null) return null;
  const total = plan.steps.length;
  const done = plan.steps.filter((step) => step.status === "completed").length;
  const finished = done === total;
  if (finished && plan.runId !== newestRunId(projection)) return null;
  return {
    plan,
    done,
    total,
    current:
      plan.steps.find((step) => step.status === "running") ??
      plan.steps.find((step) => step.status === "pending") ??
      null,
    finished,
    signature: `${plan.id}:${plan.steps.map((step) => `${step.id}=${step.status}`).join(",")}`,
  };
}

function newestRunId(projection: ThreadStructure) {
  let newest: (typeof projection.runs)[number] | null = null;
  for (const run of projection.runs)
    if (newest === null || run.ordinal > newest.ordinal) newest = run;
  return newest?.id ?? null;
}

/** 0..1 for the hairline under the header. */
export function taskDockProgress(state: Pick<TaskDockState, "done" | "total">): number {
  return state.total === 0 ? 0 : Math.min(1, state.done / state.total);
}

// The user's fold is remembered across threads and restarts: open is the default, and it stays folded only after they
// folded it themselves. Storage can be missing or full (private windows), then the choice lasts until the next start.
export const TASK_DOCK_FOLDED_KEY = "void:task-dock-folded";

type FoldStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): FoldStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readTaskDockFolded(storage: FoldStorage | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(TASK_DOCK_FOLDED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeTaskDockFolded(
  folded: boolean,
  storage: FoldStorage | null = defaultStorage(),
): void {
  try {
    if (folded) storage?.setItem(TASK_DOCK_FOLDED_KEY, "1");
    else storage?.removeItem(TASK_DOCK_FOLDED_KEY);
  } catch {
    // The choice then lasts only while the app runs.
  }
}
