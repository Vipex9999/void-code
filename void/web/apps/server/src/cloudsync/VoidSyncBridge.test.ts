/**
 * What the extension reaches the server with, called the way it calls it: through the object in the
 * process, with promises and plain values. The PCs are scripted and all data is invented.
 */
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import { DatabaseSync } from "node:sqlite";

import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import { VOID_SYNC_BRIDGE, type VoidSyncBridge, VoidSyncBridgeRefused } from "./VoidSyncBridge.ts";
import type { VoidSyncSection } from "./VoidSyncExport.ts";
import { voidSyncServerReady } from "./VoidSyncReady.ts";
import { VOID_SYNC_SCHEMA } from "./VoidSyncTables.ts";
import {
  addProject,
  allRows,
  copySessions,
  effectsDone,
  foldersOf,
  forkThreadId,
  layerSource,
  mainThreadId,
  makePc,
  onPc,
  type Pc,
  projectId,
  type Row,
  run,
  sendMessage,
  Source,
  startBridge,
  bridgeHere as there,
} from "./VoidSyncTestkit.ts";

/** Runs `use` with the bridge of this PC's server. */
const withBridge = <A, E, R>(pc: Pc, use: (bridge: VoidSyncBridge) => Effect.Effect<A, E, R>) =>
  onPc(
    pc,
    Effect.scoped(startBridge(pc).pipe(Effect.andThen(Effect.suspend(() => use(there()!))))),
  );
const failure = (promise: () => Promise<unknown>) =>
  Effect.promise(() =>
    promise().then(
      () => assert.fail("was done"),
      (error: unknown) => error,
    ),
  );
const refusal = (promise: () => Promise<unknown>) =>
  failure(promise).pipe(
    Effect.map((error) => {
      assert.instanceOf(error, VoidSyncBridgeRefused);
      const { threadId, reason, detail } = error as VoidSyncBridgeRefused;
      return { threadId, reason, detail };
    }),
  );
/** The folders of a PC as the extension gives them, without anything of Effect. */
const places = (pc: Pc) => {
  const { fromPackage } = foldersOf(pc);
  return {
    fromPackage,
    place: async () => ({
      keepsFolder: false,
      toPackage: (_table: string, row: Row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            typeof value === "string" ? value.replaceAll(pc.workspace, "<here>") : value,
          ]),
        ),
    }),
  };
};
const take = (bridge: VoidSyncBridge, pc: Pc, threadId: string) =>
  Effect.promise(async () => {
    const sections: Array<VoidSyncSection> = [];
    const header = await bridge.exportThread({
      threadId,
      place: places(pc).place,
      onSection: async (section) => void sections.push(section),
    });
    return { header, sections: sections.map(({ text }) => text) };
  });

// One after the other: they share the place in the process.
it.layer(layerSource, { excludeTestServices: true, timeout: "60 seconds" })(
  "the bridge of Cloud Sync",
  (it) => {
    it.effect("is there while the server runs, and changes nothing by being there", () =>
      Effect.gen(function* () {
        const { pc } = yield* Source;
        assert.isUndefined(there());
        yield* onPc(
          pc,
          Effect.gen(function* () {
            yield* effectsDone;
            const before = yield* allRows;
            const old = yield* Scope.make();
            yield* startBridge(pc).pipe(Scope.provide(old));
            const first = there();
            assert.isDefined(first);
            assert.deepEqual(yield* allRows, before);
            // A server that starts while the old one still stops keeps its own.
            const next = yield* Scope.make();
            yield* startBridge(pc).pipe(Scope.provide(next));
            assert.notStrictEqual(there(), first);
            const second = there();
            yield* Scope.close(old, Exit.void);
            assert.strictEqual(there(), second);
            yield* Scope.close(next, Exit.void);
            assert.isUndefined(there());
            assert.notInclude(Reflect.ownKeys(globalThis), VOID_SYNC_BRIDGE);
          }),
        );
      }),
    );

    it.effect("says when the server takes commands and when it ends", () =>
      Effect.gen(function* () {
        const { pc } = yield* Source;
        const scope = yield* Scope.make();
        yield* onPc(
          pc,
          Effect.gen(function* () {
            yield* startBridge(pc).pipe(Scope.provide(scope));
            const { ready, closing } = there()!;
            let isReady = false;
            void ready.then(() => (isReady = true));
            yield* Effect.sleep("20 millis");
            assert.isFalse(isReady);
            yield* voidSyncServerReady;
            yield* Effect.promise(() => ready);
            assert.isFalse(closing.aborted);
            yield* Scope.close(scope, Exit.void);
            assert.isTrue(closing.aborted);
          }),
        );
      }),
    );

    it.effect("tells the folders and the accounts of this PC, as the user has set them", () =>
      Effect.gen(function* () {
        const { pc } = yield* Source;
        const path = yield* Path.Path;
        const { baseDir, attachmentsDir } = pc.config;
        const [scratch, work] = [path.join(baseDir, "loose"), path.join(baseDir, "work")];
        const ask = (settings?: Parameters<typeof startBridge>[1]) =>
          onPc(
            pc,
            Effect.scoped(
              startBridge(pc, settings).pipe(Effect.andThen(Effect.promise(() => there()!.host()))),
            ),
          );
        const usual = yield* ask();
        assert.equal(usual.attachments, attachmentsDir);
        assert.equal(usual.scratchRoot, path.join(baseDir, "scratch"));
        assert.equal(usual.projectsRoot, path.join(baseDir, "projects"));
        const claude = usual.accounts.find(({ id }) => id === "claudeAgent")!;
        assert.equal(claude.driver, "claudeAgent");
        assert.isTrue(path.isAbsolute(claude.configDir!));
        assert.isUndefined(usual.accounts.find(({ id }) => id === "codex")!.configDir);

        const own = yield* ask({
          voidScratchDirectory: scratch,
          voidProjectsDirectory: work,
          providerInstances: {
            [ProviderInstanceId.make("claude_home")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              config: { homePath: path.join(baseDir, "home") },
            },
            [ProviderInstanceId.make("claude_env")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: false,
              environment: [
                { name: "CLAUDE_CONFIG_DIR", value: path.join(baseDir, "env"), sensitive: false },
              ],
            },
          },
        });
        assert.equal(own.scratchRoot, scratch);
        assert.deepEqual(own.scratchRoots, [scratch, usual.scratchRoot]);
        assert.equal(own.projectsRoot, work);
        const accounts = new Map(own.accounts.map((account) => [account.id, account]));
        assert.deepEqual(accounts.get("claude_home"), {
          id: "claude_home",
          driver: "claudeAgent",
          enabled: true,
          configDir: path.join(baseDir, "home"),
        });
        assert.deepEqual(accounts.get("claude_env"), {
          id: "claude_env",
          driver: "claudeAgent",
          enabled: false,
          configDir: path.join(baseDir, "env"),
        });
      }),
    );

    it.effect("carries a thread to another PC and says what is there", () =>
      Effect.gen(function* () {
        const source = yield* Source;
        const exported = yield* withBridge(source.pc, (bridge) =>
          Effect.gen(function* () {
            yield* effectsDone;
            const listed = yield* Effect.promise(() => bridge.listThreads());
            assert.sameMembers(
              listed.map(({ threadId }) => threadId),
              [mainThreadId, forkThreadId],
            );
            for (const { threadId, projectId: project, revision, deleted } of listed) {
              assert.equal(project, projectId);
              assert.isFalse(deleted);
              assert.equal(yield* Effect.promise(() => bridge.revision(threadId)), revision);
              assert.isNull(yield* Effect.promise(() => bridge.quietState(threadId)));
            }
            return yield* take(bridge, source.pc, mainThreadId);
          }),
        );
        const pc = yield* makePc("bridge");
        yield* copySessions(source.main, pc);
        yield* withBridge(pc, (bridge) =>
          Effect.gen(function* () {
            assert.equal(yield* Effect.promise(() => bridge.schema()), VOID_SYNC_SCHEMA);
            assert.deepEqual(yield* Effect.promise(() => bridge.listThreads()), []);
            yield* addProject(pc);
            const steps: Array<string> = [];
            const told: Array<unknown> = [];
            const result = yield* Effect.promise(() =>
              bridge.applyPackage({
                ...exported,
                ...places(pc),
                projectId,
                base: null,
                placeFiles: async () => void steps.push("files placed"),
                placeSessions: async () => void steps.push("sessions placed"),
                onStep: (step, done) => {
                  steps.push(step);
                  if (done !== undefined) told.push(done);
                },
              }),
            );
            // Whoever notes it at once knows what came in, also when the end is cut off.
            assert.deepEqual(told, [result, result]);
            assert.equal(result.threadId, mainThreadId);
            assert.isTrue(result.same);
            assert.deepEqual(steps, [
              "checked",
              "files placed",
              "files",
              "quiet",
              "written",
              "sessions placed",
              "sessions",
            ]);
            assert.equal(
              yield* Effect.promise(() => bridge.revision(mainThreadId)),
              result.revision,
            );
            const again = yield* take(bridge, pc, mainThreadId);
            assert.equal(again.header.fingerprint, exported.header.fingerprint);

            // The run came from the other PC, one made here did not.
            const sql = yield* SqlClient.SqlClient;
            const latest = Effect.map(
              sql<{ readonly run_id: string }>`
              SELECT run_id FROM orchestration_v2_projection_runs
              WHERE thread_id = ${mainThreadId} ORDER BY ordinal DESC LIMIT 1
            `,
              ([row]) => row!.run_id,
            );
            assert.isTrue(bridge.isMuted(mainThreadId, yield* latest));
            yield* run(mainThreadId, sendMessage(mainThreadId, "And here?"));
            assert.isFalse(bridge.isMuted(mainThreadId, yield* latest));
            assert.isFalse(bridge.isMuted(mainThreadId, null));
            yield* effectsDone;

            // The message opened a session, and after the detach the next one opens another.
            const opened = pc.claude.opened.length;
            yield* Effect.promise(() => bridge.detach(mainThreadId));
            yield* run(mainThreadId, sendMessage(mainThreadId, "Still here?"));
            assert.lengthOf(pc.claude.opened, opened + 1);
          }),
        );
      }),
    );

    it.effect("says why something was not done, and hands the extension's own errors back", () =>
      Effect.gen(function* () {
        const source = yield* Source;
        const exported = yield* withBridge(source.pc, (bridge) =>
          effectsDone.pipe(Effect.andThen(take(bridge, source.pc, mainThreadId))),
        );
        const pc = yield* makePc("bridge-refused");
        yield* withBridge(pc, (bridge) =>
          Effect.gen(function* () {
            const unknown = { threadId: "nowhere", reason: "unknown", detail: null };
            const { place } = places(pc);
            assert.deepEqual(yield* Effect.promise(() => bridge.quietState("nowhere")), {
              reason: "unknown",
              detail: null,
            });
            assert.deepEqual(
              yield* refusal(() => bridge.exportThread({ threadId: "nowhere", place })),
              unknown,
            );
            assert.deepEqual(yield* refusal(() => bridge.detach("nowhere")), unknown);

            const options = { ...exported, ...places(pc), projectId, base: null };
            const refused = yield* refusal(() => bridge.applyPackage(options));
            assert.equal(refused.reason, "project_missing");
            assert.equal(refused.threadId, mainThreadId);

            yield* addProject(pc);
            const before = yield* allRows;
            const full = new Error("the disk is full");
            for (const broken of [
              { placeFiles: () => Promise.reject(full) },
              {
                placeFiles: () => {
                  throw full;
                },
              },
              {
                onStep: (step: string) => {
                  if (step === "quiet") throw full;
                },
              },
            ]) {
              assert.strictEqual(
                yield* failure(() => bridge.applyPackage({ ...options, ...broken })),
                full,
              );
            }

            // Stopped by the extension, before and in the middle of it.
            const reason = new Error("switched off");
            assert.strictEqual(
              yield* failure(() =>
                bridge.applyPackage({ ...options, signal: AbortSignal.abort(reason) }),
              ),
              reason,
            );
            const stop = new AbortController();
            assert.strictEqual(
              yield* failure(() =>
                bridge.applyPackage({
                  ...options,
                  signal: stop.signal,
                  onStep: (step) => {
                    if (step === "files") stop.abort(reason);
                  },
                }),
              ),
              reason,
            );
            assert.deepEqual(yield* allRows, before);
            // Nothing is left locked by it.
            assert.isTrue((yield* Effect.promise(() => bridge.applyPackage(options))).same);
          }),
        );
      }),
    );

    it.effect("knows who looks at a thread and finds or makes the project of a folder", () =>
      Effect.gen(function* () {
        const source = yield* Source;
        const pc = yield* makePc("bridge-project");
        yield* withBridge(source.pc, (bridge) =>
          Effect.gen(function* () {
            const viewers = yield* ThreadViewers.ThreadViewers;
            const viewed = () => Effect.promise(() => bridge.isViewed(mainThreadId));
            assert.isFalse(yield* viewed());
            const sub = source.threadIds.find((id) => id !== mainThreadId && id !== forkThreadId)!;
            for (const threadId of [mainThreadId, sub]) {
              const during = viewers.view(threadId).pipe(Effect.andThen(viewed()), Effect.scoped);
              assert.isTrue(yield* during);
            }
            assert.isFalse(yield* viewed());
          }),
        );
        yield* withBridge(pc, (bridge) =>
          Effect.gen(function* () {
            const project = { folder: pc.workspace, title: "From PC A" };
            const made = yield* Effect.promise(() => bridge.ensureProject(project));
            assert.isTrue(made.created);
            assert.deepEqual(
              yield* Effect.promise(() => bridge.ensureProject({ ...project, title: "Other" })),
              { projectId: made.projectId, created: false },
            );
            const sql = yield* SqlClient.SqlClient;
            assert.deepEqual(yield* sql`SELECT project_id, title FROM projection_projects`, [
              { project_id: made.projectId, title: "From PC A" },
            ]);
          }),
        );
      }),
    );

    it.effect(
      "lists projects, deletes a side chat and copies the database while it is in use",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const pc = yield* makePc("bridge-more");
          const exported = yield* withBridge(source.pc, (bridge) =>
            effectsDone.pipe(Effect.andThen(take(bridge, source.pc, mainThreadId))),
          );
          yield* withBridge(pc, (bridge) =>
            Effect.gen(function* () {
              yield* addProject(pc);
              assert.deepEqual(yield* Effect.promise(() => bridge.listProjects()), [
                { projectId, title: "Example", folder: pc.workspace },
              ]);
              yield* Effect.promise(() =>
                bridge.applyPackage({ ...exported, ...places(pc), projectId, base: null }),
              );
              const below = exported.header.threadIds.find((id) => id !== mainThreadId)!;
              yield* Effect.promise(() => bridge.deleteThread(below));
              yield* effectsDone;
              const sql = yield* SqlClient.SqlClient;
              const deleted = yield* sql<{ readonly id: string }>`
              SELECT thread_id AS id FROM orchestration_v2_projection_threads
              WHERE deleted_at IS NOT NULL
            `;
              assert.deepEqual(
                deleted.map(({ id }) => id),
                [below],
              );

              const file = path.join(pc.config.baseDir, "copy.sqlite");
              assert.isAbove(yield* Effect.promise(() => bridge.databaseSize()), 4096);
              const reason = new Error("switched off");
              assert.strictEqual(
                yield* failure(() => bridge.backup({ file, signal: AbortSignal.abort(reason) })),
                reason,
              );
              assert.isFalse(yield* fs.exists(file));
              yield* Effect.promise(() => bridge.backup({ file }));
              // A copy never goes over another one.
              yield* failure(() => bridge.backup({ file }));
              const copy = new DatabaseSync(file, { readOnly: true });
              const count = "SELECT COUNT(*) AS n FROM orchestration_v2_projection_messages";
              const inCopy = copy.prepare(count).get();
              copy.close();
              const [here] = yield* sql.unsafe(count);
              assert.deepEqual({ ...inCopy }, { ...here });
            }),
          );
        }),
    );
  },
);
