/**
 * Runs that ended on another PC and came here with Cloud Sync. The phone was told about them there.
 *
 * Anything that happens to such a thread later, like a new title, makes T3 Code publish its last
 * run again, so it is the run that stays silent and not one event. Only what this start of the
 * server brought in is held: T3 Code itself is silent about runs that ended before it started.
 */
const muted = new Map<string, ReadonlySet<string>>();

/**
 * Holds the runs of a thread that came now, and only those: both PCs name their next run the same,
 * so one that was held before and is gone may be made here, and that is news. Gives back what takes
 * it back.
 */
export const voidSyncMute = (threadId: string, runIds: Iterable<string>) => {
  const before = muted.get(threadId);
  muted.set(threadId, new Set(runIds));
  return () => {
    if (before === undefined) muted.delete(threadId);
    else muted.set(threadId, before);
  };
};

export const voidSyncIsMuted = (threadId: string, runId: string | null) =>
  runId !== null && muted.get(threadId)?.has(runId) === true;
