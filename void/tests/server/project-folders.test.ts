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
});

