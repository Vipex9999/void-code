/**
 * Runs that ended on another PC and came here with Cloud Sync. The phone was told about them there.
 *
 * Anything that happens to such a thread later, like a new title, makes T3 Code publish its last
 * run again, so it is the run that stays silent and not one event. Only what this start of the
 * server brought in is held: T3 Code itself is silent about runs that ended before it started.
 */
const muted = new Map<string, ReadonlySet<string>>();

export const voidSyncMute = (threadId: string, runIds: Iterable<string>) => {
  muted.set(threadId, new Set([...(muted.get(threadId) ?? []), ...runIds]));
};

export const voidSyncIsMuted = (threadId: string, runId: string | null) =>
  runId !== null && muted.get(threadId)?.has(runId) === true;
