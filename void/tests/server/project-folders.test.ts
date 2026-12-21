// Void Code: project folders (void/web/apps/server/src/project/VoidProjectFolders.ts), tested with T3 Code's own
// orchestration. void/folders-source.mjs puts this block into apps/server/src/orchestration-v2/runtimeLayer.test.ts,
// next to T3 Code's tests for turning a No project thread into a project, whose test layer it reuses.
const VOID_TEST_ROOT = "/tmp/void-project-folders-test";
const VOID_SCRATCH = `${VOID_TEST_ROOT}/data/scratch`;
const VOID_PROJECTS = `${VOID_TEST_ROOT}/projects`;
const VOID_NEW_SCRATCH = `${VOID_TEST_ROOT}/projects/Kein Projekt`;
const VOID_SCRATCH_PROJECT_ID = ProjectId.make("void-folders-scratch");
const voidFoldersFake = ManagedProjectFolders.ManagedProjectFolders.of({
  scratchRoot: Effect.succeedSome(VOID_SCRATCH),
  settledScratchRoot: Effect.succeedSome(VOID_SCRATCH),
  ensureScratchProject: Effect.succeed({ projectId: VOID_SCRATCH_PROJECT_ID }),
  isScratchProject: (projectId) => Effect.succeed(projectId === VOID_SCRATCH_PROJECT_ID),
  folderForThread: () => Effect.succeedNone,
  namedProjectsRoot: VOID_PROJECTS,
  createNamedProject: () => Effect.die("unused createNamedProject"),
});
const layerVoidFoldersTest = ThreadWorkspaceService.layer.pipe(
  Layer.provide(Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, voidFoldersFake)),
  Layer.provide(ServerSettings.layerTest({ voidProjectsDirectory: VOID_PROJECTS })),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(layerProjectDeletionTest),
);

it.layer(layerVoidFoldersTest)("Void Code project folders", (it) => {
  const prepare = Effect.fn(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const projects = yield* ProjectService.ProjectService;
    yield* fileSystem.remove(VOID_TEST_ROOT, { recursive: true }).pipe(Effect.ignore);
    yield* fileSystem.makeDirectory(VOID_SCRATCH, { recursive: true });
    yield* fileSystem.makeDirectory(VOID_PROJECTS, { recursive: true });
    if (Option.isNone(yield* projects.getById(VOID_SCRATCH_PROJECT_ID))) {
      yield* projects.create({
        commandId: CommandId.make("void-folders-scratch-project"),
        projectId: VOID_SCRATCH_PROJECT_ID,
        title: "No project",
        workspaceRoot: VOID_SCRATCH,
      });
    }
  });
  const folderWithFile = Effect.fn(function* (folder: string, file: string) {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(folder, { recursive: true });
    yield* fileSystem.writeFileString(`${folder}/${file}`, file);
  });
  const createThread = (id: string, title: string, projectId: ProjectId, worktreePath: string | null) =>
    Orchestrator.OrchestratorV2.pipe(
      Effect.flatMap((orchestrator) =>
        orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`void-folders-${id}-create`),
          threadId: ThreadId.make(`void-folders-${id}`),
          projectId,
          title,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath,
        }),
      ),
      Effect.as(ThreadId.make(`void-folders-${id}`)),
    );
  const shellOf = (threadId: ThreadId) =>
    Orchestrator.OrchestratorV2.pipe(
      Effect.flatMap((orchestrator) => orchestrator.getThreadShell(threadId)),
    );

  it.effect("moves a No project thread's folder into the projects folder when it becomes a project", () =>
    Effect.gen(function* () {
      yield* prepare();
      const fileSystem = yield* FileSystem.FileSystem;
      const promotion = yield* ThreadWorkspaceService.ThreadWorkspaceService;
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const folder = `${VOID_SCRATCH}/2026-12-20-airsoft-1234abcd`;
      yield* folderWithFile(folder, "notes.md");
      const threadId = yield* createThread("promote-main", "Airsoft-Ausrüstung", VOID_SCRATCH_PROJECT_ID, folder);
      const siblingId = yield* createThread("promote-sibling", "Airsoft list", VOID_SCRATCH_PROJECT_ID, folder);
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("void-folders-promote-sibling-archive"),
        threadId: siblingId,
      });

      const { projectId } = yield* promotion.promote({ threadId });

      const target = `${VOID_PROJECTS}/Airsoft-Ausrüstung`;
      assert.equal(Option.getOrUndefined(yield* projects.getById(projectId))?.workspaceRoot, target);
      assert.equal(yield* fileSystem.readFileString(`${target}/notes.md`), "notes.md");
      assert.isFalse(yield* fileSystem.exists(folder));
      for (const id of [threadId, siblingId]) {
        const shell = yield* shellOf(id);
        assert.equal(shell?.projectId, projectId);
        assert.isNull(shell?.worktreePath);
      }
      assert.isNotNull((yield* shellOf(siblingId))?.archivedAt);
    }),
  );

  it.effect("moves what still lives in the data folder, and nothing else", () =>
    Effect.gen(function* () {
      yield* prepare();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projects = yield* ProjectService.ProjectService;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      // A project made from a No project thread, still in the data folder, with a thread at its root.
      const madeFolder = `${VOID_SCRATCH}/2026-12-12-sweeptok-70fee451`;
      yield* folderWithFile(madeFolder, "app.ts");
      const madeId = ProjectId.make("void-folders-made");
      yield* projects.create({
        commandId: CommandId.make("void-folders-made-project"),
        projectId: madeId,
        title: "SweepTok",
        workspaceRoot: madeFolder,
      });
      const madeThread = yield* createThread("made", "SweepTok", madeId, null);
      // A No project thread with its folder in the data folder, an archived one, and one moved to a folder of its own.
      const threadFolder = `${VOID_SCRATCH}/2026-12-19-research-0157981d`;
      yield* folderWithFile(threadFolder, "notes.md");
      const scratchThread = yield* createThread("scratch", "Research", VOID_SCRATCH_PROJECT_ID, threadFolder);
      const archivedFolder = `${VOID_SCRATCH}/2026-11-24-torrent-4d9fe382`;
      yield* folderWithFile(archivedFolder, "old.md");
      const archivedThread = yield* createThread("archived", "Torrent", VOID_SCRATCH_PROJECT_ID, archivedFolder);
      yield* Orchestrator.OrchestratorV2.pipe(
        Effect.flatMap((orchestrator) =>
          orchestrator.dispatch({
            type: "thread.archive",
            commandId: CommandId.make("void-folders-archived-archive"),
            threadId: archivedThread,
          }),
        ),
      );
      const ownFolder = `${VOID_TEST_ROOT}/somewhere/own`;
      yield* folderWithFile(ownFolder, "own.md");
      const ownThread = yield* createThread("own", "Own folder", VOID_SCRATCH_PROJECT_ID, ownFolder);
      // The No project has followed the new folder already (ManagedProjectFolders does that by itself).
      yield* fileSystem.makeDirectory(VOID_NEW_SCRATCH, { recursive: true });
      yield* projects.update({
        commandId: CommandId.make("void-folders-scratch-follow"),
        projectId: VOID_SCRATCH_PROJECT_ID,
        workspaceRoot: VOID_NEW_SCRATCH,
      });
      const deps = {
        fileSystem,
        path,
        projects,
        threads,
        roots: voidFolderRoots(
          { voidProjectsDirectory: VOID_PROJECTS, voidScratchDirectory: VOID_NEW_SCRATCH },
          `${VOID_TEST_ROOT}/data`,
          "/home/void",
          path,
        ),
        randomId: Effect.sync(() => globalThis.crypto.randomUUID()),
        managedFolders: { ...voidFoldersFake, scratchRoot: Effect.succeedSome(VOID_NEW_SCRATCH) },
      };

      const plan = yield* relocateVoidFolders(deps, { dryRun: true });
      assert.deepEqual(
        plan.items.map((item) => [item.kind, item.title, item.status, item.to]),
        [
          ["project", "SweepTok", "planned", `${VOID_PROJECTS}/SweepTok`],
          ["thread", "Research", "planned", `${VOID_NEW_SCRATCH}/2026-12-19-research-0157981d`],
          ["thread", "Torrent", "planned", `${VOID_NEW_SCRATCH}/2026-11-24-torrent-4d9fe382`],
        ],
      );
      assert.isTrue(yield* fileSystem.exists(madeFolder));

      const result = yield* relocateVoidFolders(deps, { dryRun: false });
      assert.deepEqual(
        result.items.map((item) => item.status),
        ["moved", "moved", "moved"],
      );
      assert.equal(
        Option.getOrUndefined(yield* projects.getById(madeId))?.workspaceRoot,
        `${VOID_PROJECTS}/SweepTok`,
      );
      assert.equal(yield* fileSystem.readFileString(`${VOID_PROJECTS}/SweepTok/app.ts`), "app.ts");
      assert.isFalse(yield* fileSystem.exists(madeFolder));
      assert.equal((yield* shellOf(madeThread))?.projectId, madeId);
      assert.isNull((yield* shellOf(madeThread))?.worktreePath);
      assert.equal(
        (yield* shellOf(scratchThread))?.worktreePath,
        `${VOID_NEW_SCRATCH}/2026-12-19-research-0157981d`,
      );
      assert.equal(
        yield* fileSystem.readFileString(`${VOID_NEW_SCRATCH}/2026-12-19-research-0157981d/notes.md`),
        "notes.md",
      );
      const archived = yield* shellOf(archivedThread);
      assert.equal(archived?.worktreePath, `${VOID_NEW_SCRATCH}/2026-11-24-torrent-4d9fe382`);
      assert.isNotNull(archived?.archivedAt);
      // A thread in a folder of its own stays there.
      assert.equal((yield* shellOf(ownThread))?.worktreePath, ownFolder);
      assert.isTrue(yield* fileSystem.exists(`${ownFolder}/own.md`));
      assert.deepEqual((yield* relocateVoidFolders(deps, { dryRun: true })).items, []);
    }),
  );

  // Void Code moved its data folder from VOID_FORMER to VOID_TEST_ROOT/data.
  const VOID_FORMER = `${VOID_TEST_ROOT}/former`;
  const VOID_MARK = `${VOID_TEST_ROOT}/data/void/moved-from-t3.json`;
  const writeMark = Effect.fn(function* (mark: Record<string, unknown>) {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.makeDirectory(`${VOID_TEST_ROOT}/data/void`, { recursive: true });
    yield* fileSystem.writeFileString(
      VOID_MARK,
      JSON.stringify({ version: 1, from: VOID_FORMER, to: `${VOID_TEST_ROOT}/data`, ...mark }),
    );
  });

  it.effect("moves folders a program held back in the former data folder, without a chosen folder", () =>
    Effect.gen(function* () {
      yield* prepare();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projects = yield* ProjectService.ProjectService;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      // The first test moved the No project along; it is back in the data folder.
      yield* projects.update({
        commandId: CommandId.make("void-former-scratch-back"),
        projectId: VOID_SCRATCH_PROJECT_ID,
        workspaceRoot: VOID_SCRATCH,
      });
      // Still in the database with the old place: a project and a No project thread.
      const heldProject = `${VOID_FORMER}/projects/Held`;
      yield* folderWithFile(heldProject, "app.ts");
      const heldId = ProjectId.make("void-former-held");
      yield* projects.create({
        commandId: CommandId.make("void-former-held-project"),
        projectId: heldId,
        title: "Held project",
        workspaceRoot: heldProject,
      });
      // The T3 app's own project in its data folder, opened here as well: it stays where it is.
      const theirProject = `${VOID_FORMER}/projects/Theirs`;
      yield* folderWithFile(theirProject, "theirs.md");
      yield* projects.create({
        commandId: CommandId.make("void-former-theirs-project"),
        projectId: ProjectId.make("void-former-theirs"),
        title: "Their project",
        workspaceRoot: theirProject,
      });
      const heldFolder = `${VOID_FORMER}/scratch/2026-12-19-held-11111111`;
      yield* folderWithFile(heldFolder, "notes.md");
      const heldThread = yield* createThread("held", "Held thread", VOID_SCRATCH_PROJECT_ID, heldFolder);
      // Already with the new place, where only an empty folder is; the files are still in the old one.
      const lateFolder = `${VOID_SCRATCH}/2026-12-18-late-22222222`;
      yield* fileSystem.makeDirectory(lateFolder, { recursive: true });
      const lateThread = yield* createThread("late", "Late thread", VOID_SCRATCH_PROJECT_ID, lateFolder);
      yield* folderWithFile(`${VOID_FORMER}/scratch/2026-12-18-late-22222222`, "late.md");
      // The new place has files of its own by now: nothing may be laid over them.
      yield* folderWithFile(`${VOID_FORMER}/scratch/2026-12-17-both-33333333`, "old.md");
      yield* folderWithFile(`${VOID_SCRATCH}/2026-12-17-both-33333333`, "new.md");
      // Neither a project nor a thread folder.
      yield* folderWithFile(`${VOID_FORMER}/worktrees/app/main`, "tree.md");
      yield* writeMark({
        announced: true,
        leftovers: [
          { from: `${VOID_FORMER}/scratch`, to: VOID_SCRATCH },
          { from: heldProject, to: `${VOID_TEST_ROOT}/data/projects/Held` },
          { from: `${VOID_FORMER}/worktrees/app/main`, to: `${VOID_TEST_ROOT}/data/worktrees/app/main` },
          { from: "/etc", to: `${VOID_TEST_ROOT}/data/scratch/etc` },
        ],
      });
      const former = yield* readVoidFormerHome(fileSystem, path, `${VOID_TEST_ROOT}/data`);
      assert.equal(former?.home, VOID_FORMER);
      const deps = {
        fileSystem,
        path,
        projects,
        threads,
        former,
        roots: voidFolderRoots(undefined, `${VOID_TEST_ROOT}/data`, "/home/void", path),
        randomId: Effect.sync(() => globalThis.crypto.randomUUID()),
        managedFolders: voidFoldersFake,
      };

      const plan = yield* relocateVoidFolders(deps, { dryRun: true });
      assert.deepEqual(
        plan.items.map((item) => [item.kind, item.title, item.status, item.to]),
        [
          ["project", "Held project", "planned", `${VOID_TEST_ROOT}/data/projects/Held`],
          ["thread", "Held thread", "planned", `${VOID_SCRATCH}/2026-12-19-held-11111111`],
          ["thread", "Late thread", "planned", lateFolder],
        ],
      );
      const result = yield* relocateVoidFolders(deps, { dryRun: false });
      assert.deepEqual(
        result.items.map((item) => item.status),
        ["moved", "moved", "moved"],
      );
      assert.equal(
        Option.getOrUndefined(yield* projects.getById(heldId))?.workspaceRoot,
        `${VOID_TEST_ROOT}/data/projects/Held`,
      );
      assert.equal(
        (yield* shellOf(heldThread))?.worktreePath,
        `${VOID_SCRATCH}/2026-12-19-held-11111111`,
      );
      assert.equal((yield* shellOf(lateThread))?.worktreePath, lateFolder);
      assert.equal(yield* fileSystem.readFileString(`${lateFolder}/late.md`), "late.md");
      assert.isTrue(yield* fileSystem.exists(`${VOID_FORMER}/scratch/2026-12-17-both-33333333/old.md`));
      assert.isTrue(yield* fileSystem.exists(`${VOID_FORMER}/worktrees/app/main/tree.md`));
      assert.isTrue(yield* fileSystem.exists(`${theirProject}/theirs.md`));
      assert.isTrue(yield* fileSystem.exists("/etc/passwd"));
      assert.deepEqual((yield* relocateVoidFolders(deps, { dryRun: true })).items, []);
    }),
  );

  it.effect("tells clients once where the folders are after the data folder moved", () =>
    Effect.gen(function* () {
      yield* prepare();
      const fileSystem = yield* FileSystem.FileSystem;
      const projects = yield* ProjectService.ProjectService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const baseDir = `${VOID_TEST_ROOT}/data`;
      const inside = `${baseDir}/scratch/2026-12-16-inside-44444444`;
      const outside = `${VOID_TEST_ROOT}/elsewhere`;
      yield* folderWithFile(inside, "in.md");
      yield* folderWithFile(outside, "out.md");
      const insideThread = yield* createThread("inside", "Inside", VOID_SCRATCH_PROJECT_ID, inside);
      const outsideThread = yield* createThread("outside", "Outside", VOID_SCRATCH_PROJECT_ID, outside);
      const archivedThread = yield* createThread("inside-old", "Old", VOID_SCRATCH_PROJECT_ID, inside);
      // Its worktree was cleaned up long ago; a phone still has to learn the path.
      const gone = `${baseDir}/worktrees/app/gone`;
      const goneThread = yield* createThread("inside-gone", "Gone", VOID_SCRATCH_PROJECT_ID, gone);
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("void-moved-archive"),
        threadId: archivedThread,
      });
      const madeId = ProjectId.make("void-moved-made");
      yield* folderWithFile(`${baseDir}/projects/Made`, "app.ts");
      yield* projects.create({
        commandId: CommandId.make("void-moved-made-project"),
        projectId: madeId,
        title: "Made",
        workspaceRoot: `${baseDir}/projects/Made`,
      });
      const before = yield* shellOf(insideThread);
      const goneBefore = yield* shellOf(goneThread);
      const told: Array<readonly [string, string | null]> = [];
      const announce = Effect.sync(() => told.splice(0)).pipe(
        Effect.andThen(voidAnnounceMove),
        Effect.provideService(ThreadManagementService.ThreadManagementService, {
          ...threads,
          dispatch: (command) =>
            threads.dispatch(command).pipe(
              Effect.tap((result) =>
                Effect.sync(() => {
                  for (const { event } of result.storedEvents) {
                    if (event.type === "thread.metadata-updated") {
                      told.push([event.threadId, event.payload.worktreePath]);
                    }
                  }
                }),
              ),
            ),
        }),
        Effect.provideService(ProjectService.ProjectService, {
          ...projects,
          update: (input) =>
            projects.update(input).pipe(
              Effect.tap((project) =>
                Effect.sync(() => {
                  told.push([project.id, project.workspaceRoot]);
                }),
              ),
            ),
        }),
        Effect.provideService(ServerConfig.ServerConfig, {
          baseDir,
        } as ServerConfig.ServerConfig["Service"]),
        Effect.as(told),
      );

      // Without a mark, or with one that is done, nothing happens.
      yield* fileSystem.remove(VOID_MARK, { force: true });
      assert.deepEqual(yield* announce, []);
      yield* writeMark({ announced: true });
      assert.deepEqual(yield* announce, []);

      yield* writeMark({ announced: false, leftovers: [], at: "2026-12-21T10:00:00.000Z" });
      const heard = new Map(yield* announce);
      assert.equal(heard.get(madeId), `${baseDir}/projects/Made`);
      assert.equal(heard.get(VOID_SCRATCH_PROJECT_ID), VOID_SCRATCH);
      assert.equal(heard.get(insideThread), inside);
      assert.equal(heard.get(goneThread), gone);
      assert.isFalse(heard.has(outsideThread));
      assert.isFalse(heard.has(archivedThread));
      const mark = yield* fileSystem.readFileString(VOID_MARK);
      assert.match(mark, /"announced": true/);
      // What else the mover wrote there stays.
      assert.match(mark, /"at": "2026-12-21T10:00:00.000Z"/);
      assert.match(mark, /"leftovers": \[\]/);
      assert.deepEqual(yield* announce, []);
      // The threads look exactly as before: same folder, same place in the list, nothing reopened.
      assert.deepEqual((yield* shellOf(insideThread))?.updatedAt, before?.updatedAt);
      assert.equal((yield* shellOf(insideThread))?.worktreePath, inside);
      assert.deepEqual(yield* shellOf(goneThread), goneBefore);
      assert.isFalse(yield* fileSystem.exists(gone));
      assert.isNotNull((yield* shellOf(archivedThread))?.archivedAt);
      // Another folder than the thread's own still has to be there.
      const elsewhere = yield* orchestrator
        .dispatch({
          type: "thread.workspace.move",
          commandId: CommandId.make("void-moved-elsewhere"),
          threadId: insideThread,
          projectId: VOID_SCRATCH_PROJECT_ID,
          worktreePath: gone,
          expectedProjectId: VOID_SCRATCH_PROJECT_ID,
          expectedWorktreePath: inside,
        })
        .pipe(Effect.flip);
      assert.include(String(elsewhere.cause), "The destination directory is unavailable");
    }),
  );
});
