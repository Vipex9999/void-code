// Void Code: a run the user started is announced when it answers, even while a workflow or background agent keeps
// the thread busy (T3 waits for all of it, and a thread that always starts the next workflow never rings). Wake
// runs keep T3's rule, so a workflow's progress does not ring on every step.
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export function answeredWhileBackgroundWorks(
  thread: Pick<OrchestrationV2ThreadShell, "latestRunBackgroundWake" | "pendingBackgroundTasks">,
  runtimeStatus: string | null | undefined,
): boolean {
  return (
    // T3 parks a finished run at "idle" while background work holds it.
    runtimeStatus === "idle" &&
    thread.latestRunBackgroundWake !== true &&
    backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? [])
  );
}
