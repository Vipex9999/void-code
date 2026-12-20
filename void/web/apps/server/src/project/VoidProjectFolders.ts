// Void Code: where new projects and threads without a project keep their folders.
//
// Settings → Worktrees → "Project folders" names two folders (server settings voidProjectsDirectory and
// voidScratchDirectory). Empty means T3 Code's own places in the data folder (~/.t3/projects, ~/.t3/scratch).
// relocateVoidFolders moves what still lives in the data folder to the chosen folders: projects that were made
// there (a No project thread turned into a project stays in ~/.t3/scratch otherwise) and the folders of No
// project threads. It never moves a folder outside the data folder.
import {
  CommandId,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type VoidRelocateFoldersItem,
  type VoidRelocateFoldersResult,
} from "@t3tools/contracts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { newProjectFolderName } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import type * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as ManagedProjectFolders from "./ManagedProjectFolders.ts";
import type * as ProjectService from "./ProjectService.ts";

export interface VoidFolderSettings {
  readonly voidProjectsDirectory?: string | undefined;
  readonly voidScratchDirectory?: string | undefined;
}

export interface VoidFolderRoots {
  /** Where No project threads get their folders now. */
  readonly scratchRoot: string;
  /** Where new projects get their folders now. */
  readonly projectsRoot: string;
  readonly defaultScratchRoot: string;
  readonly defaultProjectsRoot: string;
  readonly customScratch: boolean;
  readonly customProjects: boolean;
}

const windowsPaths = (path: Path.Path) => path.sep === "\\";

/** Compares folders the way the file system does: Windows ignores case and the trailing separator. */
export const voidPathKey = (path: Path.Path, folder: string) => {
  const resolved = path.resolve(folder);
  return windowsPaths(path) ? resolved.toLowerCase() : resolved;
};

export const voidSameFolder = (path: Path.Path, left: string, right: string) =>
  voidPathKey(path, left) === voidPathKey(path, right);

/** True when `child` lies below `parent` (not the folder itself). */
export const voidIsInside = (path: Path.Path, parent: string, child: string) => {
  const relative = path.relative(voidPathKey(path, parent), voidPathKey(path, child));
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};

/** A folder the user typed, or "" when it is empty, relative or a drive root. */
const usableFolder = (path: Path.Path, home: string, value: string | undefined) => {
  const trimmed = (value ?? "").trim();
  if (trimmed === "") return "";
  const expanded = expandHomePath(trimmed, home);
  if (!path.isAbsolute(expanded)) return "";
  const resolved = path.resolve(expanded);
  return path.parse(resolved).root === resolved ? "" : resolved;
};

export const voidFolderRoots = (
  settings: VoidFolderSettings | undefined,
  baseDir: string,
  home: string,
  path: Path.Path,
): VoidFolderRoots => {
  const defaultScratchRoot = path.resolve(baseDir, "scratch");
  const defaultProjectsRoot = path.resolve(baseDir, "projects");
  const projects = usableFolder(path, home, settings?.voidProjectsDirectory);
  let scratch = usableFolder(path, home, settings?.voidScratchDirectory);
  // The No project folder may sit inside the projects folder, but never be it or hold it: its subfolders
  // would look like projects, and projects like thread folders.
  if (
    scratch !== "" &&
    projects !== "" &&
    (voidSameFolder(path, scratch, projects) || voidIsInside(path, scratch, projects))
  ) {
    scratch = "";
  }
  return {
    scratchRoot: scratch || defaultScratchRoot,
    projectsRoot: projects || defaultProjectsRoot,
    defaultScratchRoot,
    defaultProjectsRoot,
    customScratch: scratch !== "" && !voidSameFolder(path, scratch, defaultScratchRoot),
    customProjects: projects !== "" && !voidSameFolder(path, projects, defaultProjectsRoot),
  };
};

/** The nearest folder of `folder` that exists, to ask Git about a folder that is not there yet. */
export const voidExistingAncestor = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  folder: string,
) =>
  Effect.gen(function* () {
    let current = path.resolve(folder);
    for (;;) {
      if (yield* fileSystem.exists(current).pipe(Effect.orElseSucceed(() => false))) return current;
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  });

/** `<parent>/<name>`, or `<name>-2`, `-3` … when that is taken. */
export const voidFreeFolder = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  parent: string,
  name: string,
) =>
  Effect.gen(function* () {
    for (let attempt = 1; attempt <= 100; attempt++) {
      const candidate = path.join(parent, attempt === 1 ? name : `${name}-${attempt}`);
      if (!(yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => true)))) {
        return candidate;
      }
    }
    return yield* Effect.fail(new Error(`Every folder name for "${name}" in ${parent} is taken.`));
  });

/**
 * Moves a folder. Windows refuses while a program still works in it (an agent that is just stopping, a
 * terminal), so it tries again for a few seconds. Across drives it copies and then removes the original.
 */
export const voidMoveFolder = (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  from: string,
  to: string,
) =>
  Effect.gen(function* () {
    yield* fileSystem.makeDirectory(path.dirname(to), { recursive: true });
    if (path.parse(path.resolve(from)).root.toLowerCase() !== path.parse(path.resolve(to)).root.toLowerCase()) {
      yield* fileSystem.copy(from, to);
      yield* fileSystem.remove(from, { recursive: true });
      return;
    }
    yield* fileSystem
      .rename(from, to)
      .pipe(Effect.retry({ times: 8, schedule: Schedule.spaced("750 millis") }));
  });

export interface VoidThreadMoveDeps {
  readonly threads: ThreadManagementService.ThreadManagementService["Service"];
  readonly randomId: Effect.Effect<string, unknown>;
}

const commandId = (deps: VoidThreadMoveDeps, kind: string) =>
  deps.randomId.pipe(Effect.map((id) => CommandId.make(`void-folders-${kind}:${id}`)));

const movable = (thread: OrchestrationV2ThreadShell) =>
  thread.lineage.relationshipToParent !== "subagent";

/** Ends the agent sessions working in a thread's folder, so the folder can move. */
export const voidDetachSessions = (
  deps: VoidThreadMoveDeps,
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
) =>
  Effect.forEach(
    threads.filter((thread) => thread.archivedAt === null && movable(thread)),
    (thread) =>
      commandId(deps, "detach").pipe(
        Effect.flatMap((id) =>
          deps.threads.dispatch({
            type: "thread.workspace.move",
            commandId: id,
            threadId: thread.id,
            projectId: thread.projectId,
            worktreePath: thread.worktreePath,
            expectedProjectId: thread.projectId,
            expectedWorktreePath: thread.worktreePath,
          }),
        ),
        Effect.catchCause(() => Effect.void),
      ),
    { discard: true },
  );

/** Points a thread at its new project and folder; an archived thread is reopened for that and archived again. */
export const voidRepointThread = (
  deps: VoidThreadMoveDeps,
  thread: OrchestrationV2ThreadShell,
  target: { readonly projectId: ProjectId; readonly worktreePath: string | null },
) =>
  Effect.gen(function* () {
    if (!movable(thread)) return;
    const archived = thread.archivedAt !== null;
    if (archived) {
      yield* deps.threads.dispatch({
        type: "thread.unarchive",
        commandId: yield* commandId(deps, "unarchive"),
        threadId: thread.id,
      });
    }
    const moved = deps.threads.dispatch({
      type: "thread.workspace.move",
      commandId: yield* commandId(deps, "move"),
      threadId: thread.id,
      projectId: target.projectId,
      worktreePath: target.worktreePath,
      expectedProjectId: thread.projectId,
      expectedWorktreePath: thread.worktreePath,
    });
    yield* archived
      ? moved.pipe(
          Effect.ensuring(
            commandId(deps, "archive").pipe(
              Effect.flatMap((id) =>
                deps.threads.dispatch({ type: "thread.archive", commandId: id, threadId: thread.id }),
              ),
              Effect.ignoreCause,
            ),
          ),
        )
      : moved;
  });

/** "busy" when one of the threads is still working or saving a checkpoint. */
const anyBusy = (deps: VoidThreadMoveDeps, threads: ReadonlyArray<OrchestrationV2ThreadShell>) =>
  Effect.gen(function* () {
    for (const thread of threads) {
      if (thread.archivedAt !== null) continue;
      const blocker = yield* deps.threads
        .getThreadRecords(thread.id, ["runs", "runtimeRequests"], { turnItemTypes: [] })
        .pipe(
          Effect.flatMap(deps.threads.getWorkspaceMoveBlocker),
          Effect.orElseSucceed(() => "unfinished-work" as const),
        );
      if (blocker !== null) return true;
    }
    return false;
  });

const describe = (cause: unknown) =>
  cause instanceof Error ? cause.message : typeof cause === "string" ? cause : String(cause);

export interface VoidRelocateDeps extends VoidThreadMoveDeps {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly projects: ProjectService.ProjectService["Service"];
  readonly managedFolders: ManagedProjectFolders.ManagedProjectFolders["Service"];
  readonly roots: VoidFolderRoots;
}

const threadsOf = (deps: VoidRelocateDeps, projectId: ProjectId) =>
  deps.threads
    .getShellSnapshot({ projectId })
    .pipe(Effect.map((snapshot) => [...snapshot.threads, ...snapshot.archivedThreads]));

export const relocateVoidFolders = (
  deps: VoidRelocateDeps,
  input: { readonly dryRun: boolean },
): Effect.Effect<VoidRelocateFoldersResult, unknown> =>
  Effect.gen(function* () {
    const { fileSystem, path, roots } = deps;
    const items: Array<VoidRelocateFoldersItem> = [];
    // Resolving the No project folder first lets the No project follow a changed setting.
    const scratchRoot = yield* deps.managedFolders.scratchRoot;
    const shells = yield* deps.projects.listShells();
    const scratchProject = shells.find(
      (project) =>
        scratchRoot._tag === "Some" && voidSameFolder(path, project.workspaceRoot, scratchRoot.value),
    );
    const inDataFolder = (folder: string) =>
      voidSameFolder(path, path.dirname(folder), roots.defaultScratchRoot) ||
      voidSameFolder(path, path.dirname(folder), roots.defaultProjectsRoot);

    // Projects made in the data folder.
    if (roots.customProjects) {
      for (const project of shells) {
        if (project.id === scratchProject?.id || !inDataFolder(project.workspaceRoot)) continue;
        const from = project.workspaceRoot;
        const item = { kind: "project" as const, title: project.title, from };
        const outcome = yield* Effect.gen(function* () {
          const to = yield* voidFreeFolder(
            fileSystem,
            path,
            roots.projectsRoot,
            newProjectFolderName(project.title),
          );
          if (input.dryRun) return { ...item, to, status: "planned" as const };
          const threads = yield* threadsOf(deps, project.id);
          if (yield* anyBusy(deps, threads)) {
            return { ...item, to, status: "skipped" as const, reason: "busy" as const };
          }
          if (yield* fileSystem.exists(from)) {
            yield* voidDetachSessions(deps, threads);
            const moved = yield* voidMoveFolder(fileSystem, path, from, to).pipe(
              Effect.as(true),
              Effect.catchCause(() => Effect.succeed(false)),
            );
            if (!moved) {
              return { ...item, to, status: "skipped" as const, reason: "in-use" as const };
            }
          } else {
            yield* fileSystem.makeDirectory(to, { recursive: true });
          }
          yield* Effect.uninterruptible(
            Effect.gen(function* () {
              yield* deps.projects.update({
                commandId: yield* commandId(deps, "project"),
                projectId: project.id,
                workspaceRoot: to,
              });
              for (const thread of threads) {
                if (thread.worktreePath === null) continue;
                if (
                  !voidSameFolder(path, thread.worktreePath, from) &&
                  !voidIsInside(path, from, thread.worktreePath)
                ) {
                  continue;
                }
                const worktreePath = path.join(to, path.relative(from, thread.worktreePath));
                yield* voidRepointThread(deps, thread, { projectId: project.id, worktreePath }).pipe(
                  Effect.catchCause(() => Effect.void),
                );
              }
              // Sessions that started again meanwhile still run in the old folder.
              yield* voidDetachSessions(
                deps,
                threads.filter((thread) => thread.worktreePath === null),
              );
            }),
          ).pipe(
            Effect.tapError(() =>
              voidMoveFolder(fileSystem, path, to, from).pipe(Effect.ignoreCause),
            ),
          );
          return { ...item, to, status: "moved" as const };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.succeed({
              ...item,
              to: "",
              status: "skipped" as const,
              reason: "failed" as const,
              detail: describe(cause),
            }),
          ),
        );
        items.push(outcome);
      }
    }

    // Folders of No project threads in the data folder.
    if (roots.customScratch && scratchProject !== undefined) {
      const threads = yield* threadsOf(deps, scratchProject.id);
      const byFolder = new Map<string, Array<OrchestrationV2ThreadShell>>();
      for (const thread of threads) {
        if (thread.worktreePath === null || !movable(thread)) continue;
        // Only T3 Code's own thread folders; a thread moved into some other folder stays there.
        if (!voidSameFolder(path, path.dirname(thread.worktreePath), roots.defaultScratchRoot)) {
          continue;
        }
        // A folder that became a project moves with that project.
        if (shells.some((project) => voidSameFolder(path, project.workspaceRoot, thread.worktreePath!)))
          continue;
        const key = voidPathKey(path, thread.worktreePath);
        byFolder.set(key, [...(byFolder.get(key) ?? []), thread]);
      }
      for (const group of byFolder.values()) {
        const from = group[0]!.worktreePath!;
        const item = { kind: "thread" as const, title: group[0]!.title, from };
        const outcome = yield* Effect.gen(function* () {
          const to = yield* voidFreeFolder(fileSystem, path, roots.scratchRoot, path.basename(from));
          if (input.dryRun) return { ...item, to, status: "planned" as const };
          if (yield* anyBusy(deps, group)) {
            return { ...item, to, status: "skipped" as const, reason: "busy" as const };
          }
          if (yield* fileSystem.exists(from)) {
            yield* voidDetachSessions(deps, group);
            const moved = yield* voidMoveFolder(fileSystem, path, from, to).pipe(
              Effect.as(true),
              Effect.catchCause(() => Effect.succeed(false)),
            );
            if (!moved) {
              return { ...item, to, status: "skipped" as const, reason: "in-use" as const };
            }
          } else {
            // Storage cleanup removed the empty folder; the thread gets a new empty one.
            yield* fileSystem.makeDirectory(to, { recursive: true });
          }
          for (const thread of group) {
            yield* voidRepointThread(deps, thread, {
              projectId: scratchProject.id,
              worktreePath: to,
            }).pipe(Effect.catchCause(() => Effect.void));
          }
          return { ...item, to, status: "moved" as const };
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.succeed({
              ...item,
              to: "",
              status: "skipped" as const,
              reason: "failed" as const,
              detail: describe(cause),
            }),
          ),
        );
        items.push(outcome);
      }
    }

    return {
      projectsRoot: roots.projectsRoot,
      scratchRoot: roots.scratchRoot,
      customProjects: roots.customProjects,
      customScratch: roots.customScratch,
      items,
    };
  });

/** The folders as of the last time the server read the settings, for the clients' config. */
let latestProjectsRoot: string | undefined;
export const voidRememberRoots = (roots: VoidFolderRoots) => {
  latestProjectsRoot = roots.projectsRoot;
};

/** The roots a client's config carries. `scratch`: "keep" while Git has not answered, null when off. */
export interface VoidConfigRoots {
  readonly scratch: string | null | "keep";
  readonly projects: string | undefined;
}

/** Read when the settings change, so a client sees a new folder at once. */
export const voidConfigRoots = (
  scratchRoot: Effect.Effect<Option.Option<string>>,
): Effect.Effect<VoidConfigRoots> =>
  scratchRoot.pipe(
    Effect.timeoutOption("5 seconds"),
    Effect.map(
      (resolved): VoidConfigRoots => ({
        scratch: Option.isNone(resolved) ? "keep" : Option.getOrNull(resolved.value),
        projects: latestProjectsRoot,
      }),
    ),
    Effect.catchCause(() => Effect.succeed<VoidConfigRoots>({ scratch: "keep", projects: undefined })),
  );

export const voidWithRoots = <
  C extends { readonly scratchWorkspaceRoot?: string; readonly newProjectsRoot?: string },
>(
  config: C,
  roots: VoidConfigRoots,
): C => {
  if (roots.scratch === "keep" && roots.projects === undefined) return config;
  const { scratchWorkspaceRoot, newProjectsRoot, ...rest } = config;
  const scratch = roots.scratch === "keep" ? (scratchWorkspaceRoot ?? null) : roots.scratch;
  const projects = roots.projects ?? newProjectsRoot;
  return {
    ...rest,
    ...(scratch === null ? {} : { scratchWorkspaceRoot: scratch }),
    ...(projects === undefined ? {} : { newProjectsRoot: projects }),
  } as unknown as C;
};

export const voidSameRoots = (
  left: { readonly scratchWorkspaceRoot?: string; readonly newProjectsRoot?: string },
  right: { readonly scratchWorkspaceRoot?: string; readonly newProjectsRoot?: string },
) =>
  left.scratchWorkspaceRoot === right.scratchWorkspaceRoot &&
  left.newProjectsRoot === right.newProjectsRoot;

let relocating = false;

/** The "void.relocateFolders" request: one run at a time. */
export const voidRelocateFoldersRpc = (
  services: Pick<VoidRelocateDeps, "projects" | "threads" | "managedFolders">,
  input: { readonly dryRun: boolean },
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const settings = yield* ServerSettings.ServerSettingsService;
    const home = yield* HostProcess.HomeDirectory;
    const roots = voidFolderRoots(yield* settings.getSettings, config.baseDir, home, path);
    if (!input.dryRun) {
      if (relocating) return yield* Effect.fail(new Error("Folders are being moved already."));
      relocating = true;
    }
    return yield* relocateVoidFolders(
      {
        ...services,
        fileSystem,
        path,
        roots,
        randomId: Effect.sync(() => globalThis.crypto.randomUUID()),
      },
      input,
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (!input.dryRun) relocating = false;
        }),
      ),
    );
  });
