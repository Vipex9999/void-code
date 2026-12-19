import type { TimelineEntry, WorkLogEntry } from "../../session-logic";

/**
 * Claude's tool calls that only fill the task list. The list itself stays right above the composer (VoidTaskDock),
 * so these calls and the grey "Tasks 2/5 · …" rows would only repeat it in the chat. The server still turns them into
 * the list; only the chat leaves them out.
 */
export const VOID_TASK_LIST_TOOLS: ReadonlySet<string> = new Set([
  "TaskCreate",
  "TaskUpdate",
  "TaskGet",
  "TaskList",
  "TodoWrite",
]);

/** A grey task-list row (every provider's list: Claude, Codex's plan, …) or a call that only fills that list. */
export function isVoidTaskListWork(entry: WorkLogEntry): boolean {
  if (entry.itemType === "todo_list") return true;
  const item = entry.projectedItem?.item;
  return (
    item?.type === "dynamic_tool" &&
    typeof item.toolName === "string" &&
    VOID_TASK_LIST_TOOLS.has(item.toolName)
  );
}

function isVoidTaskRow(entry: TimelineEntry): boolean {
  return entry.kind === "work" && isVoidTaskListWork(entry.entry);
}

/**
 * The timeline without those rows, before anything is grouped: the rows around them group exactly as they would if
 * the list rows had never been there. Returns the same array when there is nothing to leave out.
 */
export function withoutVoidTaskRows<T extends TimelineEntry>(
  entries: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const kept = entries.filter((entry) => !isVoidTaskRow(entry));
  return kept.length === entries.length ? entries : kept;
}
