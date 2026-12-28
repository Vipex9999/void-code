/**
 * When the server is ready to take commands, for the bridge. In a file of its own: the server's
 * startup says so, and must not load the whole of Cloud Sync for it.
 */
import * as Effect from "effect/Effect";

let waiting: PromiseWithResolvers<void> | null = null;

/** For the bridge of a server that starts now: done when that server says it is ready. */
export const voidSyncReadiness = () => (waiting = Promise.withResolvers<void>()).promise;

/** The server takes commands from here on. */
export const voidSyncServerReady = Effect.sync(() => waiting?.resolve());
