// Void Code: a turn that ended on another PC and came here with Cloud Sync was seen there. The server says so with the
// thread itself, which counts as visited when the turn ended. So nothing rings for it here: no sound, no toast, no
// notification of Windows, and the screen reader stays quiet about it as well.
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

type Shell = Pick<
  EnvironmentThreadShell,
  | "latestRun"
  | "lastVisitedAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
>;

/** `before`: the thread as it was last seen here. A turn that was at work then ended here, whoever has read it. */
export function seenElsewhere(thread: Shell, before?: Pick<Shell, "latestRun">): boolean {
  const run = thread.latestRun;
  if (!run?.completedAt || !thread.lastVisitedAt) return false;
  // Somebody is asked something, and that is never old news.
  if (thread.hasPendingApprovals || thread.hasPendingUserInput || thread.pendingSubagentRequest) {
    return false;
  }
  if (before?.latestRun?.runId === run.runId && !before.latestRun.completedAt) return false;
  return Date.parse(thread.lastVisitedAt) >= Date.parse(run.completedAt);
}
