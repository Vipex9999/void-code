/**
 * What Cloud Sync reads out of the database: a real thread of a running server, with subagents, a
 * picture, a fork and side chats. Every CLI is scripted and every folder is temporary.
 */
import { assert, it } from "@effect/vitest";
import {
  type OrchestrationV2Command,
  ThreadId,
  type ThreadPullRequestSnapshot,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId } from "../attachmentStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  type VoidSyncExportOptions,
  type VoidSyncPlace,
  voidSyncExport,
  voidSyncRevision,
} from "./VoidSyncExport.ts";
import {
  addProject,
  allRows,
  asWritten,
  copySessions,
  exportThread,
  forkThreadId,
  json,
  layerSource,
  mainThreadId,
  makeCopy,
  makePc,
  nextCommandId,
  onPc,
  type Pc,
  projectId,
  projectionOf,
  PROJECTION,
  type Row,
  rowsOf,
  run,
  sendMessage,
  Source,
  THREADS,
  writePackage,
} from "./VoidSyncTestkit.ts";

const FOLDER = "<folder>";
/** Like `toPackage` in lib/paths.mjs, as far as the folders of these threads need it. */
const placeholders = ({ folders }: VoidSyncPlace) =>
  Effect.succeed({
    keepsFolder: false,
    toPackage: (table: string, row: Row): Row => {
      if (folders.includes(String(row.workspace_root))) return { ...row, workspace_root: FOLDER };
      if (table !== `${PROJECTION}checkpoint_scopes`) return row;
      const payload = json(row.payload_json);
      if (!folders.includes(String(payload.cwd))) return row;
      return { ...row, payload_json: JSON.stringify({ ...payload, cwd: FOLDER }) };
    },
  });

const refusal = (options: Partial<VoidSyncExportOptions<never, never>> & { threadId: ThreadId }) =>
  voidSyncExport({ place: asWritten, ...options }).pipe(
    Effect.flip,
    Effect.map((error) =>
      error._tag === "VoidSyncExportRefused" ? [error.reason, error.detail] : [error._tag, null],
    ),
  );

/** Also waits for what the command leaves to be done, a moment in which the thread is busy. */
const dispatch = (command: OrchestrationV2Command) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.dispatch(command));
    yield* Effect.sleep("10 millis").pipe(
      Effect.andThen(sql`
        SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')
      `),
      Effect.repeat({ until: (open) => open.length === 0, times: 2_000 }),
    );
  });

const makeSideChat = (threadId: ThreadId, sourceThreadId: ThreadId) =>
  Effect.gen(function* () {
    const { runs } = yield* projectionOf(sourceThreadId);
    return yield* run(
      threadId,
      {
        type: "thread.fork",
        createdBy: "user",
        creationSource: "web",
        commandId: nextCommandId(),
        sourceThreadId,
        targetThreadId: threadId,
        sourcePoint: { type: "run", runId: runs.at(-1)!.id },
        title: "Aside",
        sideChat: true,
      },
      sendMessage(threadId, "A question on the side."),
    );
  });

const RECOVERY = [
  "queued-runs",
  "runtime",
  "restart-continuations",
  "subagent-results",
  "delegated-completions",
  "unread-steers",
] as const;
/** The threads T3 Code would go on with by itself at its next start. */
const wouldContinue = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const found = yield* Effect.forEach(RECOVERY, (kind) => store.getRecoveryThreadIds(kind));
  return [...new Set(found.flat())];
});

const PULL_REQUEST = { host: "github.com", repository: "example/example", number: 7 };
const PULL_REQUEST_STATE: ThreadPullRequestSnapshot = {
  state: "open",
  title: "Example",
  headBranch: "feature",
  baseBranch: "main",
  isDraft: false,
  updatedAt: "2026-01-01T00:00:00.000Z",
  syncedAt: "2026-01-01T00:00:00.000Z",
};

it.layer(layerSource, { concurrent: true, excludeTestServices: true, timeout: "60 seconds" })(
  "cloud sync export",
  (it) => {
    it.effect(
      "takes a thread with its subagents and what belongs to it, and writes nothing",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          yield* onPc(
            source.pc,
            Effect.gen(function* () {
              const before = yield* allRows;
              const main = yield* exportThread(mainThreadId, { place: placeholders });
              const fork = yield* exportThread(forkThreadId, { place: placeholders });
              assert.deepEqual(yield* allRows, before);

              assert.deepEqual(main.threadIds, source.threadIds.slice(0, 3));
              assert.deepEqual([main.needs, main.awaits, main.sources], [[], [], []]);
              assert.deepEqual(fork.threadIds, [forkThreadId]);
              assert.deepEqual([fork.needs, fork.awaits, fork.sources], [[mainThreadId], [], []]);
              assert.notEqual(fork.fingerprint, main.fingerprint);

              const taken = [...main.package].filter(([, rows]) => rows.length > 0);
              assert.deepEqual(
                main.rows,
                Object.fromEntries(taken.map(([table, rows]) => [table, rows.length])),
              );
              assert.equal(main.rows[THREADS], 3);
              assert.deepEqual(main.sections, [
                { name: "rest", rows: taken.reduce((sum, [, rows]) => sum + rows.length, 0) },
              ]);
              assert.isTrue(
                main.texts[0]!.text.startsWith(`["${THREADS}",{"thread_id":"${mainThreadId}"`),
              );

              const [migration] = before.effect_sql_migrations!.slice(-1);
              assert.equal(main.schema, migration!.migration_id);
              assert.deepEqual(main.project, {
                project_id: projectId,
                title: "Example",
                workspace_root: FOLDER,
                scripts_json: "[]",
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2026-01-01T00:00:00.000Z",
                project_icon_json: null,
                favicon_path: null,
                has_custom_title: 0,
              });
              assert.equal(main.info.title, "Thread from PC A");
              assert.equal(main.info.projectId, projectId);
              assert.deepEqual(main.attachments, [source.attachmentId]);
              assert.deepEqual(fork.attachments, []);
              assert.isFalse(main.deleted);
              assert.deepEqual(main.worktrees, []);
              const [thread, ...subagents] = source.projections.slice(0, 3);
              const natives = [thread!, ...subagents].flatMap((projection) =>
                projection.providerThreads.map((entry) => entry.nativeThreadRef!),
              );
              assert.isAbove(natives.length, 0);
              assert.sameDeepMembers(
                [...main.sessions],
                natives.map(({ driver, nativeId }) => ({ driver, nativeId: nativeId! })),
              );
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "gives the same rows and the same fingerprint on both PCs, whatever their folders are called",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("same");
          assert.notEqual(b.workspace, source.pc.workspace);
          const read = (pc: Pc, options: Partial<VoidSyncExportOptions<never, never>>) =>
            onPc(
              pc,
              Effect.forEach([mainThreadId, forkThreadId], (threadId) =>
                exportThread(threadId, options),
              ),
            );
          const onA = yield* read(source.pc, { place: placeholders });
          const onB = yield* read(b, { place: placeholders });
          for (const [index, there] of onB.entries()) {
            const here = onA[index]!;
            assert.deepEqual(there.package, here.package);
            assert.deepEqual(there.texts, here.texts);
            assert.equal(there.fingerprint, here.fingerprint);
            assert.deepEqual(there.project, here.project);
            assert.deepEqual(there.info, here.info);
          }
          // The folders are in the rows all the same, or the placeholders would prove nothing.
          const written = yield* read(source.pc, {});
          assert.notDeepEqual(written[0]!.package, onA[0]!.package);
          // Without anybody who wants the rows the answer is the same.
          const only = yield* onPc(
            b,
            voidSyncExport({ threadId: mainThreadId, place: placeholders }),
          );
          assert.equal(only.fingerprint, onA[0]!.fingerprint);
          assert.deepEqual(only.sections, []);
          // It is about the rows as they are in the package.
          const messages = `${PROJECTION}messages`;
          const other = yield* onPc(
            b,
            voidSyncExport({
              threadId: mainThreadId,
              place: () =>
                Effect.succeed({
                  keepsFolder: false,
                  toPackage: (table, row) =>
                    table === messages
                      ? {
                          ...row,
                          payload_json: JSON.stringify({ ...json(row.payload_json), text: "" }),
                        }
                      : row,
                }),
            }),
          );
          assert.notEqual(other.fingerprint, only.fingerprint);
        }),
      60_000,
    );

    it.effect(
      "counts nothing of a deleted subagent, and not in which order the rows were stored",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("gone");
          const childId = source.threadIds[1]!;
          yield* onPc(
            b,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const { fingerprint } = yield* exportThread(mainThreadId);
              for (const table of ["messages", "turn_items"]) {
                yield* sql`
                  UPDATE ${sql(PROJECTION + table)} SET rowid = rowid + 1000000
                  WHERE rowid = (SELECT MIN(rowid) FROM ${sql(PROJECTION + table)})
                `;
              }
              assert.equal((yield* exportThread(mainThreadId)).fingerprint, fingerprint);

              // T3 Code marks the thread first, and empties it once no fork shows it any more.
              yield* sql`
                UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-01-01'
                WHERE thread_id = ${childId}
              `;
              const marked = yield* exportThread(mainThreadId);
              assert.include(marked.threadIds, childId);
              assert.notEqual(marked.fingerprint, fingerprint);
              for (const table of ["messages", "turn_items", "runs", "plans"]) {
                yield* sql`DELETE FROM ${sql(PROJECTION + table)} WHERE thread_id = ${childId}`;
              }
              const emptied = yield* exportThread(mainThreadId);
              assert.notDeepEqual(emptied.rows, marked.rows);
              assert.equal(emptied.fingerprint, marked.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "keeps its fingerprint while the user only looks, sorts and renames, and changes it with a turn",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("still");
          yield* copySessions(source.main, b);
          const state = Effect.gen(function* () {
            const { fingerprint, revision } = yield* exportThread(mainThreadId);
            assert.equal(yield* voidSyncRevision(mainThreadId), revision);
            return { fingerprint, revision };
          });
          const thread = () => ({ commandId: nextCommandId(), threadId: mainThreadId });
          const now = yield* DateTime.now;
          const time = DateTime.formatIso(now);
          const later = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
          const quiet: ReadonlyArray<OrchestrationV2Command> = [
            { type: "thread.visit", ...thread(), visitedAt: time, opened: true, searchQuery: "z" },
            { type: "thread.mark-unread", ...thread() },
            { type: "thread.metadata.update", ...thread(), title: "Renamed", branch: "feature" },
            { type: "thread.pin", ...thread(), orderKey: "a0" },
            { type: "thread.pin.reorder", ...thread(), orderKey: "a1" },
            { type: "thread.unpin", ...thread() },
            { type: "thread.active.reorder", ...thread(), orderKey: "a2" },
            { type: "thread.tag.set", ...thread(), tag: "later", tagged: true },
            { type: "thread.auto-settle.set", ...thread(), enabled: false },
            {
              type: "thread.pull-request.link",
              ...thread(),
              ...PULL_REQUEST,
              url: "https://github.com/example/example/pull/7",
              source: "manual",
            },
            {
              type: "thread.pull-request-link.sync",
              ...thread(),
              ...PULL_REQUEST,
              snapshot: PULL_REQUEST_STATE,
              stack: null,
            },
            { type: "thread.runtime-mode.set", ...thread(), runtimeMode: "approval-required" },
            { type: "thread.runtime-mode.set", ...thread(), runtimeMode: "full-access" },
            { type: "thread.interaction-mode.set", ...thread(), interactionMode: "plan" },
            { type: "thread.interaction-mode.set", ...thread(), interactionMode: "default" },
            { type: "thread.snooze", ...thread(), snoozedUntil: later },
            { type: "thread.unsnooze", ...thread(), reason: "user" },
            { type: "thread.settle", ...thread() },
            { type: "thread.unsettle", ...thread(), reason: "user" },
            { type: "thread.archive", ...thread() },
            { type: "thread.unarchive", ...thread() },
            { type: "thread.pull-request.watch", ...thread(), ...PULL_REQUEST, watching: true },
          ];
          const before = yield* onPc(
            b,
            Effect.gen(function* () {
              const before = yield* state;
              for (const command of quiet) {
                yield* dispatch(command);
                const after = yield* state;
                assert.equal(after.fingerprint, before.fingerprint, command.type);
              }
              const { revision } = yield* state;
              assert.isAbove(revision, before.revision);
              // The title is told, and the watch stays here.
              const { info, package: rows } = yield* exportThread(mainThreadId);
              assert.equal(info.title, "Renamed");
              const payload = json(rows.get(THREADS)![0]!.payload_json);
              const links = payload.pullRequests as ReadonlyArray<Row>;
              assert.deepEqual(
                links.map((link) => [
                  link.snapshot !== null,
                  "watch" in link,
                  "endedWatch" in link,
                ]),
                [[true, false, false]],
              );
              const { thread: stored } = yield* projectionOf(mainThreadId);
              assert.isDefined(stored.pullRequests![0]!.watch);
              return before;
            }),
          );
          yield* onPc(
            b,
            Effect.gen(function* () {
              assert.equal((yield* state).fingerprint, before.fingerprint, "after a restart");
              yield* run(mainThreadId, sendMessage(mainThreadId, "One more turn."));
              assert.notEqual((yield* state).fingerprint, before.fingerprint);
            }),
            { recoverOnStartup: true },
          );
        }),
      60_000,
    );

    it.effect(
      "takes side chats along like subagents, also those of a fork, but no fork",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("aside");
          yield* copySessions(source.main, b);
          yield* copySessions(source.fork, b);
          const asideId = ThreadId.make("thread-cloud-sync-aside");
          const deeperId = ThreadId.make("thread-cloud-sync-aside-of-fork");
          const { main, fork, aside } = yield* onPc(
            b,
            Effect.gen(function* () {
              const aside = yield* makeSideChat(asideId, mainThreadId);
              yield* makeSideChat(deeperId, forkThreadId);
              assert.deepEqual(yield* refusal({ threadId: asideId }), ["nested", mainThreadId]);
              assert.deepEqual(yield* refusal({ threadId: deeperId }), ["nested", forkThreadId]);
              return {
                aside: yield* projectionOf(aside.thread.id),
                main: yield* exportThread(mainThreadId),
                fork: yield* exportThread(forkThreadId),
              };
            }),
          );
          assert.sameMembers([...main.threadIds], [...source.threadIds.slice(0, 3), asideId]);
          assert.sameMembers([...fork.threadIds], [forkThreadId, deeperId]);
          assert.deepEqual([main.needs, fork.needs], [[], [mainThreadId]]);
          // On the next PC the side chat has what was said in it.
          const c = yield* makePc("aside-c");
          yield* onPc(
            c,
            Effect.gen(function* () {
              yield* addProject(c);
              yield* writePackage(main.package);
              const copy = yield* projectionOf(asideId);
              assert.deepEqual(copy.messages, aside.messages);
              assert.deepEqual(copy.visibleTurnItems, aside.visibleTurnItems);
              assert.equal((yield* exportThread(mainThreadId)).fingerprint, main.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "refuses a thread that is unknown, nested, deleted or not brought over from the first format",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("refused");
          yield* onPc(
            b,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const unknown = ThreadId.make("thread-nobody-has");
              assert.deepEqual(yield* refusal({ threadId: unknown }), ["unknown", null]);
              for (const threadId of source.threadIds.slice(1, 3)) {
                assert.deepEqual(yield* refusal({ threadId }), ["nested", mainThreadId]);
              }
              yield* sql`
                INSERT INTO orchestration_v2_legacy_imports
                  (thread_id, source_updated_at, shell_imported_at)
                VALUES (${mainThreadId}, '2026-01-01', '2026-01-01')
              `;
              assert.deepEqual(yield* refusal({ threadId: mainThreadId }), ["not_loaded", null]);
              yield* sql`
                UPDATE orchestration_v2_legacy_imports SET transcript_imported_at = '2026-01-01'
              `;
              const { fingerprint } = yield* exportThread(mainThreadId);
              yield* dispatch({
                type: "thread.delete",
                commandId: nextCommandId(),
                threadId: mainThreadId,
              });
              assert.deepEqual(yield* refusal({ threadId: mainThreadId }), ["deleted", null]);
              // Its fork still shows the turns that are left, so its shell can be asked for.
              const shell = yield* exportThread(mainThreadId, { includeDeleted: true });
              assert.isTrue(shell.deleted);
              assert.notEqual(shell.fingerprint, fingerprint);
              assert.deepEqual((yield* exportThread(forkThreadId)).needs, [mainThreadId]);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "refuses a thread in every state T3 Code would go on with at its next start",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("busy");
          const [, childId] = source.threadIds;
          yield* onPc(
            b,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const time = "2026-01-01T00:00:00.000Z";
              const lastRun = sql`
                run_id = (SELECT run_id FROM orchestration_v2_projection_runs
                  WHERE thread_id = ${mainThreadId} ORDER BY ordinal DESC LIMIT 1)
              `;
              const oneItem = (type: string) => sql`
                turn_item_id = (SELECT turn_item_id FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${mainThreadId} AND type = ${type} LIMIT 1)
              `;
              const task = sql`child_thread_id = ${childId}`;
              const childRun = sql`
                INSERT INTO orchestration_v2_projection_runs
                SELECT 'run-of-child', ${childId}, 1, provider, provider_thread_id, 'completed',
                  requested_at, completed_at,
                  json_set(payload_json, '$.threadId', ${childId}, '$.id', 'run-of-child'),
                  provider_instance_id
                FROM orchestration_v2_projection_runs WHERE ${lastRun}
              `;
              const states = [
                ...["queued", "preparing", "starting", "running", "waiting"].map((status) => ({
                  reason: "run",
                  change: sql`
                    UPDATE orchestration_v2_projection_runs SET status = ${status} WHERE ${lastRun}
                  `,
                })),
                {
                  reason: "question",
                  change: sql`
                    INSERT INTO orchestration_v2_projection_runtime_requests
                      (runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json)
                    VALUES ('q1', ${childId}, 'n1', 'user_input', 'pending', ${time}, '{}')
                  `,
                },
                {
                  reason: "agent",
                  change: sql`
                    UPDATE orchestration_v2_projection_provider_threads SET status = 'active'
                    WHERE thread_id = ${mainThreadId}
                  `,
                },
                {
                  reason: "agent",
                  change: sql`
                    UPDATE orchestration_v2_projection_provider_threads
                    SET payload_json = json_set(payload_json, '$.pendingBackgroundTasks',
                      json('[{"taskId":"t","kind":"command"}]'))
                    WHERE thread_id = ${mainThreadId}
                  `,
                },
                {
                  reason: "background",
                  change: sql`
                    INSERT INTO orchestration_v2_projection_nodes
                      (node_id, thread_id, root_node_id, kind, status, payload_json)
                    VALUES ('n1', ${childId}, 'n1', 'root_turn', 'running', '{}')
                  `,
                },
                {
                  reason: "subagent",
                  change: sql`
                    UPDATE orchestration_v2_projection_subagents SET status = 'running' WHERE ${task}
                  `,
                },
                {
                  reason: "step",
                  change: sql`
                    UPDATE orchestration_v2_projection_turn_items SET status = 'running'
                    WHERE ${oneItem("subagent")}
                  `,
                },
                {
                  reason: "step",
                  change: sql`
                    UPDATE orchestration_v2_projection_turn_items SET status = 'pending',
                      payload_json = json_set(payload_json, '$.inputIntent', 'steer')
                    WHERE ${oneItem("user_message")}
                  `,
                },
                {
                  reason: "result",
                  change: sql`
                    UPDATE orchestration_v2_projection_runs
                    SET payload_json = json_set(payload_json, '$.delegatedCompletion',
                      json('{"disposition":"open","delivery":{"generation":1}}'))
                    WHERE ${lastRun}
                  `,
                },
                {
                  // The task of another agent is done, and nobody told the one that asked for it.
                  reason: "result",
                  change: Effect.andThen(
                    childRun,
                    sql`
                      UPDATE orchestration_v2_projection_subagents SET origin = 'app_owned'
                      WHERE ${task}
                    `,
                  ),
                },
                {
                  reason: "effect",
                  change: sql`
                    INSERT INTO orchestration_v2_effect_outbox ${sql.insert(
                      yield* effectRow(sql, childId!, time),
                    )}
                  `,
                },
              ];
              const settled = (yield* exportThread(mainThreadId)).fingerprint;
              assert.deepEqual(yield* wouldContinue, []);
              const tables = [
                "runs",
                "runtime_requests",
                "provider_threads",
                "nodes",
                "subagents",
                "turn_items",
              ].map((name) => `${PROJECTION}${name}`);
              for (const [index, { reason, change }] of states.entries()) {
                const touched = [...tables, "orchestration_v2_effect_outbox"];
                const kept = yield* Effect.forEach(touched, (table) =>
                  Effect.map(sql<Row>`SELECT rowid AS rowid, * FROM ${sql(table)}`, (rows) => rows),
                );
                yield* change;
                const what = `${index} ${reason}`;
                assert.isAbove((yield* wouldContinue).length, 0, what);
                assert.deepEqual(
                  yield* refusal({ threadId: mainThreadId }),
                  ["busy", reason],
                  what,
                );
                // A thread that has nothing to do with it goes on.
                yield* exportThread(forkThreadId);
                yield* sql.withTransaction(
                  Effect.gen(function* () {
                    for (const [at, table] of touched.entries()) {
                      yield* sql`DELETE FROM ${sql(table)}`;
                      for (const row of kept[at]!) {
                        yield* sql`INSERT INTO ${sql(table)} ${sql.insert(row)}`;
                      }
                    }
                  }),
                );
              }
              assert.equal((yield* exportThread(mainThreadId)).fingerprint, settled);

              // An agent's own subagent the user went on with is no open task.
              yield* childRun;
              yield* exportThread(mainThreadId);

              // Nor is a task whose thread is deleted, or in which nothing ever ran.
              yield* sql`
                UPDATE orchestration_v2_projection_subagents SET origin = 'app_owned' WHERE ${task}
              `;
              assert.deepEqual(yield* refusal({ threadId: mainThreadId }), ["busy", "result"]);
              yield* sql`
                UPDATE orchestration_v2_projection_threads SET deleted_at = ${time}
                WHERE thread_id = ${childId}
              `;
              yield* exportThread(mainThreadId);
              yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = NULL`;
              yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE thread_id = ${childId}`;
              yield* exportThread(mainThreadId);

              // Going back to an earlier turn leaves the steps after it as they were.
              yield* sql`
                UPDATE orchestration_v2_projection_turn_items SET status = 'running'
                WHERE ${oneItem("subagent")}
              `;
              assert.deepEqual(yield* refusal({ threadId: mainThreadId }), ["busy", "step"]);
              yield* sql`
                UPDATE orchestration_v2_projection_runs SET status = 'rolled_back'
                WHERE run_id = (SELECT run_id FROM orchestration_v2_projection_turn_items
                  WHERE ${oneItem("subagent")})
              `;
              yield* exportThread(mainThreadId);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "finds an agent's conversation in the three ways T3 Code does, and names its session",
      () =>
        Effect.gen(function* () {
          const b = yield* makeCopy("three-ways");
          yield* onPc(
            b,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const before = yield* exportThread(mainThreadId);
              const add = (id: string, thread: string | null, node: string | null) => sql`
                INSERT INTO orchestration_v2_projection_provider_threads
                SELECT ${id}, ${thread}, ${node}, provider, provider_session_id, status,
                  first_run_ordinal, last_run_ordinal, updated_at,
                  json_set(payload_json, '$.id', ${id}, '$.nativeThreadRef.nativeId', ${`n-${id}`}),
                  driver, provider_instance_id
                FROM orchestration_v2_projection_provider_threads
                WHERE thread_id = ${mainThreadId} LIMIT 1
              `;
              const [node] = yield* sql<{ readonly id: string }>`
                SELECT node_id AS id FROM orchestration_v2_projection_nodes
                WHERE thread_id = ${mainThreadId} LIMIT 1
              `;
              yield* add("by-node", null, node!.id);
              yield* add("by-subagent", null, null);
              yield* add("of-nobody", null, null);
              yield* sql`
                UPDATE orchestration_v2_projection_subagents SET provider_thread_id = 'by-subagent'
                WHERE rowid = (SELECT MIN(rowid) FROM orchestration_v2_projection_subagents
                  WHERE thread_id = ${mainThreadId})
              `;
              const after = yield* exportThread(mainThreadId);
              const table = `${PROJECTION}provider_threads`;
              const idsOf = (rows: ReadonlyArray<Row>) => rows.map((row) => row.provider_thread_id);
              assert.deepEqual(idsOf(after.package.get(table)!), [
                ...idsOf(before.package.get(table)!),
                "by-node",
                "by-subagent",
              ]);
              const nativeIds = after.sessions.map(({ nativeId }) => nativeId);
              assert.includeMembers(nativeIds, ["n-by-node", "n-by-subagent"]);
              assert.notInclude(nativeIds, "n-of-nobody");
              assert.equal(after.fingerprint, before.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "lists the files of answers and tools, and the folders, worktrees and origins of a thread",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("belongings");
          yield* onPc(
            b,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const [answered, recorded] = [1, 2].map(() => createAttachmentId(mainThreadId)!);
              const change = (type: string, payload: object) => sql`
                UPDATE orchestration_v2_projection_turn_items
                SET payload_json = json_patch(payload_json, ${JSON.stringify(payload)})
                WHERE turn_item_id = (SELECT turn_item_id FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${mainThreadId} AND type = ${type} LIMIT 1)
              `;
              yield* change("user_message", {
                questionAnswer: { attachmentsByQuestionId: { q: [{ id: answered }] } },
              });
              yield* change("subagent", {
                type: "dynamic_tool",
                toolName: "mcp__t3-code__preview_recording_stop",
                output: { id: recorded },
              });
              const worktree = "/somewhere/worktree";
              yield* sql`
                UPDATE orchestration_v2_projection_threads
                SET payload_json = json_set(payload_json, '$.worktreePath', ${worktree})
                WHERE thread_id = ${mainThreadId}
              `;
              yield* sql`
                INSERT INTO orchestration_v2_projection_context_transfers
                SELECT 'transfer-2', ${forkThreadId}, ${mainThreadId}, target_run_id, 'merge_back',
                  status, source_provider, target_provider, updated_at, payload_json,
                  source_provider_instance_id, target_provider_instance_id
                FROM orchestration_v2_projection_context_transfers LIMIT 1
              `;
              // Where an agent of this thread worked last, although its session stays here.
              yield* sql`
                INSERT INTO orchestration_v2_projection_provider_sessions
                  (provider_session_id, provider, status, updated_at, payload_json)
                SELECT provider_session_id, 'claudeAgent', 'stopped', updated_at,
                  '{"cwd":"/somewhere/session"}'
                FROM orchestration_v2_projection_provider_threads
                WHERE thread_id = ${mainThreadId} LIMIT 1
              `;
              const places: Array<VoidSyncPlace> = [];
              const read = (keepsFolder: boolean) =>
                exportThread(mainThreadId, {
                  place: (place) => {
                    places.push(place);
                    return Effect.succeed({ keepsFolder, toPackage: (_table, row: Row) => row });
                  },
                });
              const stays = yield* read(false);
              const moves = yield* read(true);
              assert.deepEqual(places[0], places[1]);
              const { folders, ...place } = places[0]!;
              assert.deepEqual(place, {
                projectId,
                projectFolder: b.workspace,
                threadFolder: worktree,
              });
              // The rows still name the folder of the PC they come from.
              assert.sameMembers(
                [...folders],
                [b.workspace, worktree, source.pc.workspace, "/somewhere/session"],
              );
              const folderIn = (result: typeof stays) =>
                json(result.package.get(THREADS)![0]!.payload_json).worktreePath;
              assert.deepEqual([folderIn(stays), stays.worktrees], [null, [mainThreadId]]);
              assert.deepEqual([folderIn(moves), moves.worktrees], [worktree, []]);
              assert.equal(stays.fingerprint, moves.fingerprint);
              assert.sameMembers(
                [...stays.attachments],
                [source.attachmentId, answered!, recorded!],
              );
              // It can be read without the thread some context came from.
              assert.deepEqual(
                [stays.needs, stays.awaits, stays.sources],
                [[], [], [forkThreadId]],
              );
              // Until the next message has read it: that one fails without the thread.
              yield* sql`
                UPDATE orchestration_v2_projection_context_transfers SET status = 'pending'
                WHERE context_transfer_id = 'transfer-2'
              `;
              const waits = yield* read(false);
              assert.deepEqual(
                [waits.needs, waits.awaits, waits.sources],
                [[], [forkThreadId], []],
              );
              assert.equal(waits.fingerprint, stays.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "leaves out the steps of a workflow, takes a subagent whose thread names no parent, and says when a fork's source is missing",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const [, first, second] = source.threadIds;
          const b = yield* makeCopy("kinship");
          yield* onPc(
            b,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const setLineage = (threadId: string, field: string, value: string | null) => sql`
                UPDATE orchestration_v2_projection_threads
                SET payload_json = json_set(payload_json, ${`$.lineage.${field}`}, json(${value}))
                WHERE thread_id = ${threadId}
              `;
              // A fork of a subagent needs the package that subagent is in.
              yield* sql`
                UPDATE orchestration_v2_projection_threads
                SET payload_json = json_set(payload_json, '$.forkedFrom.threadId', ${first})
                WHERE thread_id = ${forkThreadId}
              `;
              yield* sql`
                UPDATE orchestration_v2_projection_context_transfers SET source_thread_id = ${first}
                WHERE target_thread_id = ${forkThreadId}
              `;
              assert.deepEqual((yield* exportThread(forkThreadId)).needs, [mainThreadId]);

              yield* setLineage(first!, "parentThreadId", "null");
              yield* setLineage(second!, "workflowStep", "true");
              const main = yield* exportThread(mainThreadId);
              assert.deepEqual(main.threadIds, [mainThreadId, first!]);

              yield* setLineage(mainThreadId, "workflowStep", "true");
              assert.deepEqual(yield* refusal({ threadId: mainThreadId }), ["nested", null]);
              yield* sql`
                DELETE FROM orchestration_v2_projection_threads WHERE thread_id = ${first}
              `;
              assert.deepEqual((yield* exportThread(forkThreadId)).needs, [first!]);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "reads 20,000 rows as they were when it began, without holding up the server or its writes",
      () =>
        Effect.gen(function* () {
          const b = yield* makeCopy("long");
          yield* onPc(
            b,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* fillThread(sql, 20_000);
              yield* addLargeSteps(sql, 80);
              const first = yield* exportThread(mainThreadId);
              const total = Object.values(first.rows).reduce((sum, rows) => sum + rows, 0);
              assert.isAtLeast(total, 20_000);

              // Other programs of a busy machine can take the processor away; one calm run counts.
              const stalls: Array<number> = [];
              for (let attempt = 0; attempt < 5 && !(Math.min(...stalls) < 50); attempt += 1) {
                const taken: Array<string> = [];
                const watch = watchEventLoop();
                const { fingerprint } = yield* voidSyncExport({
                  threadId: mainThreadId,
                  place: placeholders,
                  onSection: ({ text }) => Effect.sync(() => void taken.push(text)),
                });
                stalls.push(watch());
                assert.equal(fingerprint, first.fingerprint);
                assert.equal(taken.length, first.sections.length);
              }
              yield* Effect.log(`longest stop per export: ${stalls.map(Math.round).join(", ")} ms`);
              assert.isBelow(Math.min(...stalls), 50);

              // A long thread is cut into sections, and a turn changes only the last of them.
              const names = first.sections.map(({ name }) => name);
              assert.isAbove(names.length, 5);
              assert.equal(names.at(-1), "rest");
              assert.equal(new Set(names).size, names.length);
              for (const { text } of first.texts.slice(0, -1)) {
                assert.isBelow(text.length, 3 * 1024 * 1024);
              }
              const stored = yield* sql<{ readonly id: string }>`
                SELECT turn_item_id AS id FROM orchestration_v2_projection_turn_items
                WHERE thread_id IN (SELECT value FROM json_each(${JSON.stringify(first.threadIds)}))
                ORDER BY rowid
              `;
              assert.deepEqual(
                first.package.get(`${PROJECTION}turn_items`)!.map((row) => row.turn_item_id),
                stored.map(({ id }) => id),
              );

              // A write in the middle of the next export is done before that ends, and not in it.
              const reading = yield* Deferred.make<void>();
              const wrote = yield* Deferred.make<void>();
              const write = yield* Deferred.await(reading).pipe(
                Effect.andThen(sql`
                  UPDATE orchestration_v2_projection_messages
                  SET payload_json = json_set(payload_json, '$.text', 'Changed meanwhile')
                  WHERE rowid = (SELECT MAX(rowid) FROM orchestration_v2_projection_messages)
                `),
                Effect.andThen(Deferred.succeed(wrote, undefined)),
                Effect.forkScoped,
              );
              const sections: Array<string> = [];
              const during = yield* voidSyncExport({
                threadId: mainThreadId,
                place: asWritten,
                onSection: ({ text }) =>
                  Effect.gen(function* () {
                    sections.push(text);
                    yield* Deferred.succeed(reading, undefined);
                    yield* Deferred.await(wrote);
                  }),
              });
              yield* Fiber.join(write);
              assert.equal(during.fingerprint, first.fingerprint);
              assert.deepEqual(
                sections,
                first.texts.map(({ text }) => text),
              );
              const after = yield* exportThread(mainThreadId);
              assert.notEqual(after.fingerprint, first.fingerprint);
              const changed = after.texts.filter(({ name, text }) =>
                first.texts.every((old) => old.name !== name || old.text !== text),
              );
              assert.deepEqual(
                changed.map(({ name }) => name),
                ["rest"],
              );
              assert.deepEqual(rowsOf(after.texts), after.package);
            }),
          );
        }),
      120_000,
    );
  },
);

/** An effect that still has to run, with whatever this version of the table asks for. */
const effectRow = Effect.fn("effectRow")(function* (
  sql: SqlClient.SqlClient,
  threadId: string,
  time: string,
) {
  const columns = yield* sql<{
    readonly name: string;
    readonly type: string;
    readonly needed: number;
  }>`
    SELECT name, type, "notnull" AND dflt_value IS NULL AS needed
    FROM pragma_table_info('orchestration_v2_effect_outbox')
  `;
  const row: Record<string, unknown> = Object.fromEntries(
    columns
      .filter(({ needed }) => needed !== 0)
      .map(({ name, type }) => [name, type === "INTEGER" ? 0 : time]),
  );
  return { ...row, effect_id: "e1", thread_id: threadId, status: "pending", payload_json: "{}" };
});

/** Fills the main thread with invented messages and steps of about a kilobyte each. */
const fillThread = Effect.fn("fillThread")(function* (sql: SqlClient.SqlClient, rows: number) {
  const each = rows / 4;
  const text = "Something an agent said or a tool printed, long enough to be real. ".repeat(12);
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${each})
        INSERT INTO orchestration_v2_projection_messages
        SELECT 'filled-m-' || i, thread_id, run_id, node_id, role, streaming, created_at, updated_at,
          json_set(payload_json, '$.id', 'filled-m-' || i, '$.text', i || ${text}), i || ${text}
        FROM n, (SELECT * FROM orchestration_v2_projection_messages
          WHERE thread_id = ${mainThreadId} AND role = 'assistant' LIMIT 1)
      `;
      yield* sql`
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${each * 2})
        INSERT INTO orchestration_v2_projection_turn_items
        SELECT 'filled-i-' || i, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          parent_item_id, 1000 + i, type, status, updated_at,
          json_set(payload_json, '$.id', 'filled-i-' || i, '$.text', i || ${text}),
          inline_work_output
        FROM n, (SELECT * FROM orchestration_v2_projection_turn_items
          WHERE thread_id = ${mainThreadId} AND type = 'assistant_message' LIMIT 1)
      `;
      yield* sql`
        INSERT OR IGNORE INTO orchestration_v2_turn_item_positions
        SELECT thread_id, turn_item_id, ordinal FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id LIKE 'filled-i-%' LIMIT ${each}
      `;
    }),
  );
});

/** Steps of a megabyte each, as some tools print them. */
const addLargeSteps = (sql: SqlClient.SqlClient, steps: number) => sql`
  WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${steps})
  INSERT INTO orchestration_v2_projection_turn_items
  SELECT 'large-' || i, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
    parent_item_id, 100000 + i, type, status, updated_at,
    json_set(payload_json, '$.id', 'large-' || i, '$.text', i || ${"Printed by a tool. ".repeat(52_000)}),
    inline_work_output
  FROM n, (SELECT * FROM orchestration_v2_projection_turn_items
    WHERE thread_id = ${mainThreadId} AND type = 'assistant_message' LIMIT 1)
`;

/** Until it is called: the longest time the event loop did not come round, in milliseconds. */
const watchEventLoop = () => {
  let last = performance.now();
  let longest = 0;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const timer = setInterval(tick, 1);
  return () => {
    tick();
    clearInterval(timer);
    return longest;
  };
};
