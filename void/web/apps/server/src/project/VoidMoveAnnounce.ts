/**
 * Void Code: tells the clients where the folders are after the data folder moved from `~/.t3` to `~/.void`.
 *
 * The mover rewrites the paths in the database while no server runs, so no event carries them. A client that already
 * has everything up to the last event (a paired phone, a second computer) would keep the old paths and ask for folders
 * that are gone. So the first start after a move repeats each folder once, as it is, and every client hears it.
 */
import { CommandId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "./ProjectService.ts";
import { markVoidMoveAnnounced, readVoidFormerHome } from "./VoidMovedMark.ts";
import { voidDetachSessions, voidIsInside, voidSameFolder } from "./VoidProjectFolders.ts";

/** Best effort: a folder that cannot be announced is left out, and the start never waits for this. */
export const voidAnnounceMove = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const former = yield* readVoidFormerHome(fileSystem, path, baseDir);
  if (former === null || former.announced) return;

  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const randomId = Effect.sync(() => globalThis.crypto.randomUUID());
  const here = (folder: string | null) =>
    folder !== null &&
    (voidSameFolder(path, folder, baseDir) || voidIsInside(path, baseDir, folder));

  const moved = (yield* projects.listShells()).filter((project) => here(project.workspaceRoot));
  yield* Effect.forEach(
    moved,
    (project) =>
      randomId.pipe(
        Effect.flatMap((id) =>
          projects.update({
            commandId: CommandId.make(`void-moved-project:${id}`),
            projectId: project.id,
            workspaceRoot: project.workspaceRoot,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not announce a project's new folder", {
            projectId: project.id,
            cause,
          }),
        ),
      ),
    { discard: true },
  );
  // Archived threads and subagents cannot be repeated this way; they carry their path when someone opens them.
  const { threads: listed } = yield* threads.getShellSnapshot();
  const affected = listed.filter((thread) => here(thread.worktreePath));
  yield* voidDetachSessions({ threads, randomId }, affected);

  yield* markVoidMoveAnnounced(fileSystem, path, baseDir);
  yield* Effect.logInfo("Announced the folders after the move to Void Code's data folder", {
    projects: moved.length,
    threads: affected.length,
  });
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not announce the folders after the move; the next start tries again", {
      cause,
    }),
  ),
  Effect.withSpan("void.announceMove"),
);
