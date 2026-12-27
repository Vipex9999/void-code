// Void Code: project folders (Settings → Projects & Git → Folders & worktrees → Project folders). Read by apply-source.mjs, which calls it with
// its edit(). New projects and No project threads get their folders where the user says (empty: T3 Code's places in
// the data folder), a No project thread turned into a project moves into the projects folder, and one button moves
// what still lives in the data folder. The logic is ours (void/web/apps/server/src/project/VoidProjectFolders.ts,
// void/web/apps/web/src/components/settings/void/VoidProjectFolders.tsx); T3 Code's files only call it.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { VOID_FOLDER_SEARCH } from './settings-pages.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export function applyFolders(edit) {
  // Two server settings, empty by default.
  edit('packages/contracts/src/settings.ts',
    ['  worktreesDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),\n',
      '  worktreesDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),\n  /** Void Code: where new projects get their folders; empty means the data folder. */\n  voidProjectsDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),\n  /** Void Code: where threads without a project get their folders; empty means the data folder. */\n  voidScratchDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),\n'],
    ['  worktreesDirectory: Schema.optionalKey(TrimmedString),\n',
      '  worktreesDirectory: Schema.optionalKey(TrimmedString),\n  voidProjectsDirectory: Schema.optionalKey(TrimmedString),\n  voidScratchDirectory: Schema.optionalKey(TrimmedString),\n'])

  // The request behind the button.
  edit('packages/contracts/src/index.ts',
    ['export * from "./readAloud.ts";\n', 'export * from "./readAloud.ts";\nexport * from "./voidFolders.ts";\n'])
  edit('packages/contracts/src/rpc.ts',
    ['import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";\n',
      'import { OrchestrationDispatchCommandError } from "./orchestrationDispatch.ts";\nimport { VoidRelocateFoldersInput, VoidRelocateFoldersResult } from "./voidFolders.ts";\n'],
    ['  threadsMoveWorkspace: "threads.moveWorkspace",\n', '  threadsMoveWorkspace: "threads.moveWorkspace",\n  voidPlanFolders: "void.planFolders",\n  voidRelocateFolders: "void.relocateFolders",\n'],
    ['const WsProjectsCreateFromThreadRpc = Rpc.make(WS_METHODS.projectsCreateFromThread, {\n',
      'const WsVoidPlanFoldersRpc = Rpc.make(WS_METHODS.voidPlanFolders, {\n  payload: Schema.Struct({}),\n  success: VoidRelocateFoldersResult,\n  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),\n});\n\nconst WsVoidRelocateFoldersRpc = Rpc.make(WS_METHODS.voidRelocateFolders, {\n  payload: VoidRelocateFoldersInput,\n  success: VoidRelocateFoldersResult,\n  error: Schema.Union([OrchestrationDispatchCommandError, EnvironmentAuthorizationError]),\n});\n\nconst WsProjectsCreateFromThreadRpc = Rpc.make(WS_METHODS.projectsCreateFromThread, {\n'],
    ['  WsProjectsCreateFromThreadRpc,\n  WsThreadsMoveWorkspaceRpc,\n', '  WsProjectsCreateFromThreadRpc,\n  WsVoidPlanFoldersRpc,\n  WsVoidRelocateFoldersRpc,\n  WsThreadsMoveWorkspaceRpc,\n'])
  edit('packages/contracts/src/clientRpcPermissions.ts',
    ['  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,\n',
      '  [WS_METHODS.projectsCreateFromThread]: AuthOrchestrationOperateScope,\n  [WS_METHODS.voidRelocateFolders]: AuthOrchestrationOperateScope,\n'])
  edit('apps/server/src/observability/RpcInstrumentation.ts',
    ['  [WS_METHODS.projectsCreateFromThread]: "orchestration",\n',
      '  [WS_METHODS.projectsCreateFromThread]: "orchestration",\n  [WS_METHODS.voidPlanFolders]: "orchestration",\n  [WS_METHODS.voidRelocateFolders]: "orchestration",\n'])
  // Reading what would move needs only read access; moving it needs the right to operate (above).
  edit('apps/server/src/auth/RpcAuthorization.ts',
    ['  [WS_METHODS.subscribeProjectClones]: AuthOrchestrationReadScope,\n',
      '  [WS_METHODS.subscribeProjectClones]: AuthOrchestrationReadScope,\n  [WS_METHODS.voidPlanFolders]: AuthOrchestrationReadScope,\n'])

  // Folder names look like the project's name ("Airsoft-Ausrüstung", not "airsoft-ausrustung"), as the user names
  // the folders next to them. Only characters Windows forbids in a name are replaced.
  edit('packages/shared/src/path.ts',
    ['export function newProjectFolderName(name: string): string {\n  const slug = foldLatinDiacritics(name)\n    .toLowerCase()\n    .replace(/[^a-z0-9]+/g, "-")\n    .replace(/^-+/, "")\n    .slice(0, 64)\n    .replace(/-+$/, "");\n  if (slug.length === 0) return "project";\n  return WINDOWS_RESERVED_NAME.test(slug) ? `${slug}-project` : slug;\n}\n',
      'export function newProjectFolderName(name: string): string {\n  // Void Code: the folder keeps the name as written; only characters Windows forbids are replaced.\n  const folder = name\n    .normalize("NFC")\n    // oxlint-disable-next-line no-control-regex -- control characters are not allowed in folder names\n    .replace(/[<>:"/\\\\|?*\\u0000-\\u001f]+/g, "-")\n    .replace(/\\s+/g, " ")\n    .trim()\n    .slice(0, 64)\n    .replace(/[-. ]+$/, "")\n    .replace(/^[-. ]+/, "");\n  if (folder.length === 0) return "project";\n  return WINDOWS_RESERVED_NAME.test(folder.toLowerCase()) ? `${folder}-project` : folder;\n}\n'])

  // T3 Code's tests expect the old lowercase-dash names; the folder keeps the name as written now.
  edit('packages/shared/src/path.test.ts',
    [`    expect(newProjectFolderName("Pinball Stats")).toBe("pinball-stats");
    expect(newProjectFolderName("  Café & Crème!  ")).toBe("cafe-creme");
    expect(newProjectFolderName("Đặt tên dự án")).toBe("dat-ten-du-an");
    expect(newProjectFolderName("Straßenbahn GROẞ")).toBe("strassenbahn-gross");
    expect(newProjectFolderName("Łódź sklep")).toBe("lodz-sklep");
    expect(newProjectFolderName("Øl på Þingvellir ı")).toBe("ol-pa-thingvellir-i");
    expect(newProjectFolderName("Aŉa")).toBe("ana");
    expect(newProjectFolderName("../../etc")).toBe("etc");
    expect(newProjectFolderName("🎱🎱")).toBe("project");
    expect(newProjectFolderName(\`\${"a".repeat(63)} b\`)).toBe("a".repeat(63));
    expect(newProjectFolderName("Con")).toBe("con-project");
    expect(newProjectFolderName("LPT1")).toBe("lpt1-project");
`, `    expect(newProjectFolderName("Pinball Stats")).toBe("Pinball Stats");
    expect(newProjectFolderName("  Café & Crème!  ")).toBe("Café & Crème!");
    expect(newProjectFolderName("Straßenbahn   GROẞ")).toBe("Straßenbahn GROẞ");
    expect(newProjectFolderName("Airsoft-Ausrüstung")).toBe("Airsoft-Ausrüstung");
    expect(newProjectFolderName('a<b>c:d"e/f\\\\g|h?i*j')).toBe("a-b-c-d-e-f-g-h-i-j");
    expect(newProjectFolderName("../../etc")).toBe("etc");
    expect(newProjectFolderName("..")).toBe("project");
    expect(newProjectFolderName("Ende. ")).toBe("Ende");
    expect(newProjectFolderName(\`\${"a".repeat(63)} b\`)).toBe("a".repeat(63));
    expect(newProjectFolderName("Con")).toBe("Con-project");
    expect(newProjectFolderName("LPT1")).toBe("LPT1-project");
`])
  edit('apps/server/src/project/ManagedProjectFolders.test.ts',
    [`        const second = yield* folders.createNamedProject({ name: "pinball stats" });

        assert.equal(first.workspaceRoot, path.join(root, "pinball-stats"));
        assert.equal(second.workspaceRoot, path.join(root, "pinball-stats-2"));
`, `        const second = yield* folders.createNamedProject({ name: "Pinball Stats" });

        assert.equal(first.workspaceRoot, path.join(root, "Pinball Stats"));
        assert.equal(second.workspaceRoot, path.join(root, "Pinball Stats-2"));
`],
    [`              const expectedFolder = path.resolve(baseDir, "projects", "pinball-stats");`,
      `              const expectedFolder = path.resolve(baseDir, "projects", "Pinball Stats");`],
    [`            const expectedFolder = path.resolve(baseDir, "projects", "pinball-stats");`,
      `            const expectedFolder = path.resolve(baseDir, "projects", "Pinball Stats");`],
    // After the data folder moved from ~/.t3, a No project that still points there comes along instead of a second one.
    [`it.effect("offers a Scratch folder when Git is not installed", () =>
`, `it.effect("brings the No project along from the former data folder", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "void-former-scratch-" });
    const baseDir = path.join(root, ".void");
    const former = path.join(root, ".t3", "scratch");
    yield* fileSystem.makeDirectory(path.join(baseDir, "void"), { recursive: true });
    yield* fileSystem.makeDirectory(former, { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(baseDir, "void", "moved-from-t3.json"),
      JSON.stringify({ version: 1, from: path.join(root, ".t3"), to: baseDir, announced: true }),
    );
    const projectId = ProjectId.make("former-scratch");
    // The service looks for the No project as soon as it starts, so the project is there before its first look.
    const withFormerProject = (
      real: ProjectService.ProjectService["Service"],
    ): ProjectService.ProjectService["Service"] => ({
      ...real,
      listShells: (options) =>
        real
          .create({
            commandId: CommandId.make("former-scratch-create"),
            projectId,
            title: "No project",
            workspaceRoot: former,
          })
          .pipe(Effect.ignore, Effect.andThen(real.listShells(options))),
    });
    yield* Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const scratch = yield* requireRoot;
      assert.equal(scratch, path.join(baseDir, "scratch"));
      const project = Option.getOrThrow(yield* projects.getById(projectId));
      assert.equal(project.workspaceRoot, scratch);
    }).pipe(Effect.provide(layer(baseDir, { projects: withFormerProject })));
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("offers a Scratch folder when Git is not installed", () =>
`])

  // The folders themselves, read from the settings each time.
  const folders = 'apps/server/src/project/ManagedProjectFolders.ts'
  edit(folders,
    ['import * as ProjectService from "./ProjectService.ts";\n',
      'import * as ProjectService from "./ProjectService.ts";\nimport * as HostProcess from "@t3tools/shared/HostProcess";\nimport * as ServerSettings from "../serverSettings.ts";\nimport { readVoidFormerHome } from "./VoidMovedMark.ts";\nimport {\n  voidExistingAncestor,\n  voidFolderRoots,\n  voidPathKey,\n  voidRememberRoots,\n  voidSameFolder,\n} from "./VoidProjectFolders.ts";\n'],
    [`  // Scratch inside a checkout would inherit its git status and checkpoints; require a data dir outside work trees.
  const [probe, invalidate] = yield* Effect.cachedInvalidateWithTTL(
    gitWorkflow.repositoryRoot(config.baseDir).pipe(
      Effect.catchIf(isGitMissing, () => Effect.succeed(null)),
      Effect.flatMap(
        (repositoryRoot): Effect.Effect<Result.Result<string, ScratchUnavailableError>> => {
          if (repositoryRoot === null) {
            return Effect.succeed(Result.succeed(scratchFolderRoot(config.baseDir, path)));
          }
          const unavailable = new ScratchUnavailableError({
            baseDir: config.baseDir,
            repositoryRoot,
          });
          return Effect.logWarning(unavailable.message).pipe(Effect.as(Result.fail(unavailable)));
        },
      ),
    ),
    // A failed git check (say, a timeout on a busy machine) is not an answer; ask again next time.
    Exit.match({ onSuccess: () => Duration.infinity, onFailure: () => Duration.zero }),
  );
`, `  // Void Code: the folders come from Settings → Projects & Git → Folders & worktrees → Project folders (VoidProjectFolders.ts); empty
  // settings keep T3 Code's places in the data folder.
  const voidSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const voidHome = yield* HostProcess.HomeDirectory;
  let voidLatestRoots = voidFolderRoots(undefined, config.baseDir, voidHome, path);
  const voidRoots = (
    Option.isSome(voidSettings)
      ? voidSettings.value.getSettings.pipe(Effect.orElseSucceed(() => undefined))
      : Effect.succeed(undefined)
  ).pipe(
    Effect.map((settings) => voidFolderRoots(settings, config.baseDir, voidHome, path)),
    Effect.tap((roots) =>
      Effect.sync(() => {
        voidLatestRoots = roots;
        voidRememberRoots(roots);
      }),
    ),
  );
  // Scratch inside a checkout would inherit its git status and checkpoints; require a folder outside work trees.
  // Git's answer is kept per folder. A failed check (say, a timeout on a busy machine) is not an answer; ask again.
  const voidProbes = new Map<string, Result.Result<string, ScratchUnavailableError>>();
  const probe = voidRoots.pipe(
    Effect.flatMap(({ scratchRoot: voidScratchRoot }) => {
      const known = voidProbes.get(voidScratchRoot);
      if (known !== undefined) return Effect.succeed(known);
      return voidExistingAncestor(fileSystem, path, voidScratchRoot).pipe(
        Effect.flatMap((folder) => gitWorkflow.repositoryRoot(folder)),
        Effect.catchIf(isGitMissing, () => Effect.succeed(null)),
        Effect.flatMap(
          (repositoryRoot): Effect.Effect<Result.Result<string, ScratchUnavailableError>> => {
            if (repositoryRoot === null) return Effect.succeed(Result.succeed(voidScratchRoot));
            const unavailable = new ScratchUnavailableError({
              baseDir: voidScratchRoot,
              repositoryRoot,
            });
            return Effect.logWarning(unavailable.message).pipe(Effect.as(Result.fail(unavailable)));
          },
        ),
        Effect.tap((result) => Effect.sync(() => voidProbes.set(voidScratchRoot, result))),
      );
    }),
  );
  const invalidate = Effect.void;
  // When the No project folder changes, the No project moves along: its threads keep their folders, new ones
  // start in the new place. Looked up once per folder.
  const voidAdopted = new Set<string>();
  const voidFormerRoots = new Set<string>([voidLatestRoots.defaultScratchRoot]);
  // The No project folder of the data folder this install moved from (~/.t3), if the No project still points there.
  const voidFormerHome = yield* readVoidFormerHome(fileSystem, path, config.baseDir);
  if (voidFormerHome !== null) voidFormerRoots.add(voidFormerHome.scratchRoot);
  const voidAdoptScratchProject = (root: string) =>
    Effect.gen(function* () {
      const key = voidPathKey(path, root);
      if (voidAdopted.has(key)) return;
      voidAdopted.add(key);
      const former = [...voidFormerRoots].filter(
        (candidate) => !voidSameFolder(path, candidate, root),
      );
      voidFormerRoots.add(root);
      // Compared as text: asking for a folder's project fails while the new folder is not there yet, or the former
      // one is gone.
      const shells = yield* projects.listShells();
      const projectAt = (folder: string) =>
        shells.find((shell) => voidSameFolder(path, shell.workspaceRoot, folder));
      if (projectAt(root) !== undefined) return;
      for (const candidate of former) {
        const project = projectAt(candidate);
        if (project === undefined) continue;
        yield* fileSystem.makeDirectory(root, { recursive: true });
        const id = yield* random.uuidV4();
        yield* projects.update({
          commandId: CommandId.make("void-scratch-root:" + id),
          projectId: project.id,
          workspaceRoot: root,
        });
        return;
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => voidAdopted.delete(voidPathKey(path, root))).pipe(
          Effect.andThen(
            Effect.logWarning("Void Code could not move the No project to " + root, cause),
          ),
        ),
      ),
    );
`],
    ['  const rootFromProbe = (probed: Result.Result<string, ScratchUnavailableError>) =>\n    Result.isSuccess(probed)\n      ? scratchProjectRoot(probed.success).pipe(Effect.asSome)\n      : Effect.succeedNone;\n',
      '  const rootFromProbe = (probed: Result.Result<string, ScratchUnavailableError>) =>\n    Result.isSuccess(probed)\n      ? voidAdoptScratchProject(probed.success).pipe(\n          Effect.andThen(scratchProjectRoot(probed.success)),\n          Effect.asSome,\n        )\n      : Effect.succeedNone;\n'],
    ['  const namedProjectsRoot = path.resolve(config.baseDir, "projects");\n', '  // Void Code: the projects folder is read from the settings for each new project (voidRoots).\n'],
    ['  const claimNamedFolder = Effect.fn("ManagedProjectFolders.claimNamedFolder")(function* (\n    name: string,\n  ) {\n',
      '  const claimNamedFolder = Effect.fn("ManagedProjectFolders.claimNamedFolder")(function* (\n    name: string,\n  ) {\n    const namedProjectsRoot = (yield* voidRoots).projectsRoot;\n'],
    ['    namedProjectsRoot,\n    createNamedProject,\n  });\n',
      '    // Void Code: as of the last time the settings were read; the config snapshot reads them just before.\n    get namedProjectsRoot() {\n      return voidLatestRoots.projectsRoot;\n    },\n    createNamedProject,\n  });\n'])

  // A No project thread turned into a project: with a projects folder of its own, the folder moves there.
  const workspace = 'apps/server/src/project/ThreadWorkspaceService.ts'
  edit(workspace,
    ['import * as ProjectService from "./ProjectService.ts";\n',
      'import * as ProjectService from "./ProjectService.ts";\nimport { newProjectFolderName } from "@t3tools/shared/path";\nimport * as ServerConfig from "../config.ts";\nimport * as ServerSettings from "../serverSettings.ts";\nimport { readVoidFormerHome } from "./VoidMovedMark.ts";\nimport {\n  voidDetachSessions,\n  voidFolderRoots,\n  voidFreeFolder,\n  voidMoveFolder,\n  voidRepointThread,\n} from "./VoidProjectFolders.ts";\n'],
    ['  const fail = (reason: string) => (cause: unknown) => new ThreadWorkspaceError({ reason, cause });\n',
      `  const fail = (reason: string) => (cause: unknown) => new ThreadWorkspaceError({ reason, cause });
  // Void Code: Settings → Projects & Git → Folders & worktrees → Project folders (VoidProjectFolders.ts).
  const voidConfig = yield* ServerConfig.ServerConfig;
  const voidSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const voidRoots = Effect.gen(function* () {
    const settings = Option.isSome(voidSettings)
      ? yield* voidSettings.value.getSettings.pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
    return voidFolderRoots(settings, voidConfig.baseDir, yield* HostProcess.HomeDirectory, path);
  });
  // A No project thread's folder lies in today's No project folder, in the data folder's or in the former one's.
  const voidIsScratchFolder = (folder: string, scratchRoot: string) =>
    Effect.gen(function* () {
      const parent = yield* realPath(path.dirname(folder));
      const roots = yield* voidRoots;
      const former = yield* readVoidFormerHome(fileSystem, path, voidConfig.baseDir);
      return (
        parent === (yield* realPath(scratchRoot)) ||
        parent === (yield* realPath(roots.defaultScratchRoot)) ||
        (former !== null && parent === (yield* realPath(former.scratchRoot)))
      );
    });
`],
    ['      (yield* realPath(path.dirname(folder))) !== (yield* realPath(scratchRoot)) ||\n',
      '      !(yield* voidIsScratchFolder(folder, scratchRoot)) ||\n'],
    ['    return yield* Effect.uninterruptible(\n      Effect.gen(function* () {\n        const projectId = yield* createProject(thread.title, folder);\n',
      `    // Void Code: with a projects folder of its own, the thread's folder moves there and becomes the project.
    const voidRootsNow = yield* voidRoots;
    if (!alreadyPromoted && voidRootsNow.customProjects) {
      return yield* voidPromoteMoving(thread.title, folder, voidRootsNow.projectsRoot, [
        ...moveSet.values(),
      ]);
    }
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const projectId = yield* createProject(thread.title, folder);
`],
    ['  const randomId = random.uuidV4();\n',
      `  const randomId = random.uuidV4();

  const voidPromoteMoving = Effect.fn("ThreadWorkspaceService.voidPromoteMoving")(function* (
    title: string,
    folder: string,
    projectsRoot: string,
    moving: ReadonlyArray<OrchestrationV2ThreadShell>,
  ) {
    const deps = { threads, randomId };
    const target = yield* voidFreeFolder(
      fileSystem,
      path,
      projectsRoot,
      newProjectFolderName(title),
    ).pipe(Effect.mapError(fail("Could not choose a folder in " + projectsRoot + ".")));
    yield* voidDetachSessions(deps, moving);
    yield* voidMoveFolder(fileSystem, path, folder, target).pipe(
      Effect.mapError(
        fail(
          "Could not move the folder to " +
            target +
            ". Close programs that work in it, such as a terminal or an editor, and try again.",
        ),
      ),
    );
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const projectId = yield* createProject(title, target).pipe(
          Effect.tapError(() =>
            voidMoveFolder(fileSystem, path, target, folder).pipe(Effect.ignoreCause),
          ),
        );
        yield* scheduledTasks
          .moveThreadTasks({ threadIds: moving.map((candidate) => candidate.id), projectId })
          .pipe(Effect.mapError(fail("Could not move the thread's scheduled tasks.")));
        for (const candidate of moving) {
          yield* voidRepointThread(deps, candidate, { projectId, worktreePath: null }).pipe(
            Effect.mapError(fail('Could not move "' + candidate.title + '". Try again.')),
          );
        }
        return { projectId };
      }),
    );
  });
`])

  // The request, and clients learn of new folders as soon as the settings change.
  edit('apps/server/src/ws.ts',
    ['import * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";\n',
      'import * as ManagedProjectFolders from "./project/ManagedProjectFolders.ts";\nimport {\n  voidConfigRoots,\n  voidRelocateFoldersRpc,\n  voidSameRoots,\n  voidWithRoots,\n  type VoidConfigRoots,\n} from "./project/VoidProjectFolders.ts";\n'],
    ['            readonly event: Extract<ServerConfigStreamEvent, { type: "settingsUpdated" }>;\n            readonly label: string;\n',
      '            readonly event: Extract<ServerConfigStreamEvent, { type: "settingsUpdated" }>;\n            readonly label: string;\n            readonly voidRoots: VoidConfigRoots;\n'],
    ['          ? Effect.map(environmentLabel, (label) => ({\n              type: "settingsUpdatedWithLabel" as const,\n              event,\n              label,\n            }))\n',
      '          ? Effect.map(\n              Effect.all([environmentLabel, voidConfigRoots(scratchRoot)]),\n              ([label, voidRoots]) => ({\n                type: "settingsUpdatedWithLabel" as const,\n                event,\n                label,\n                voidRoots,\n              }),\n            )\n'],
    ['            const updated = { ...current, settings: event.event.payload.settings };\n            if (event.label === current.environment.label) return [updated, [event.event]];\n',
      '            const updated = voidWithRoots(\n              { ...current, settings: event.event.payload.settings },\n              event.voidRoots,\n            );\n            if (event.label === current.environment.label && voidSameRoots(current, updated))\n              return [updated, [event.event]];\n'],
    ['        [WS_METHODS.projectsCreateFromThread]: (input) =>\n          threadWorkspace\n            .promote(input)\n',
      '        [WS_METHODS.voidPlanFolders]: () =>\n          voidRelocateFoldersRpc(\n            { projects: projectService, threads: threadManagement, managedFolders },\n            { dryRun: true },\n          ).pipe(\n            Effect.mapError(\n              (cause) =>\n                new OrchestrationDispatchCommandError({\n                  message: "Could not read the project folders.",\n                  cause,\n                }),\n            ),\n          ),\n        [WS_METHODS.voidRelocateFolders]: (input) =>\n          voidRelocateFoldersRpc(\n            { projects: projectService, threads: threadManagement, managedFolders },\n            input,\n          ).pipe(\n            Effect.mapError(\n              (cause) =>\n                new OrchestrationDispatchCommandError({\n                  message:\n                    cause instanceof Error && cause.message.trim() !== ""\n                      ? cause.message\n                      : "Could not move the folders.",\n                  cause,\n                }),\n            ),\n          ),\n        [WS_METHODS.projectsCreateFromThread]: (input) =>\n          threadWorkspace\n            .promote(input)\n'])

  // Settings → Projects & Git → Folders & worktrees: the section, and its rows in the settings search.
  edit('apps/web/src/components/settings/WorktreesSettings.tsx',
    ['import { WorktreeCleanupSection, WorktreesDirectoryRow } from "./StorageSettings";\n',
      'import { WorktreeCleanupSection, WorktreesDirectoryRow } from "./StorageSettings";\nimport { VoidProjectFoldersSection } from "./void/VoidProjectFolders";\n'],
    ['      <SettingsSection id="worktree-branches" title={gt`Branches`}>\n',
      '      {!isProjectScope && <VoidProjectFoldersSection />}\n      <SettingsSection id="worktree-branches" title={gt`Branches`}>\n'])
  const searchItem = item => `  {\n    id: ${JSON.stringify(item.id)},\n    title: msg(${JSON.stringify(item.title)}),\n    to: "/settings/worktrees",\n    scope: "environment-defaults",\n    searchTerms: [${item.terms.map(t => `msg(${JSON.stringify(t)})`).join(", ")}],\n  },\n`
  edit('apps/web/src/components/settings/settingsSearch.ts',
    ['  {\n    id: "storage-worktrees-location",\n', `${VOID_FOLDER_SEARCH.map(searchItem).join('')}  {\n    id: "storage-worktrees-location",\n`])

  // Our tests run inside T3 Code's own test for No project threads, on its orchestration (void/tests/server).
  const runtimeTest = 'apps/server/src/orchestration-v2/runtimeLayer.test.ts'
  edit(runtimeTest,
    ['import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";\n',
      'import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";\nimport { voidAnnounceMove } from "../project/VoidMoveAnnounce.ts";\nimport { readVoidFormerHome } from "../project/VoidMovedMark.ts";\nimport { relocateVoidFolders, voidFolderRoots } from "../project/VoidProjectFolders.ts";\n'],
    ['const SCRATCH_ROOT = "/tmp/runtime-layer-promotion-scratch";\n',
      `${fs.readFileSync(path.join(HERE, 'tests/server/project-folders.test.ts'), 'utf8').replace(/^(\/\/.*\n)+/, '')}const SCRATCH_ROOT = "/tmp/runtime-layer-promotion-scratch";\n`])
}
