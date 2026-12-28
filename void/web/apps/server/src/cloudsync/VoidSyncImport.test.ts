/**
 * What an import does to a PC's database, with PCs that each run a server of their own. Every CLI
 * is scripted, every folder is temporary and all data is invented.
 */
import { assert, it } from "@effect/vitest";
import { type RunId, ThreadId } from "@t3tools/contracts";
import * as NodeFS from "node:fs";
import { DatabaseSync } from "node:sqlite";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointService from "../orchestration-v2/CheckpointService.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import { VoidSyncImportRefused, type VoidSyncImportStep } from "./VoidSyncImport.ts";
import { voidSyncIsMuted } from "./VoidSyncMuted.ts";
import { VOID_SYNC_TABLES, VOID_SYNC_TRANSFERS } from "./VoidSyncTables.ts";
import {
  addProject,
  allRows,
  bringIn,
  changeRows,
  copySessions,
  count,
  createThread,
  effectsDone,
  elsewhere,
  type Exported,
  exportThread,
  foldersOf,
  forkThreadId,
  hasHistory,
  isRecord,
  json,
  layerSource,
  mainThreadId,
  makePc,
  nativeIds,
  nextCommandId,
  onPc,
  type Package,
  type Pc,
  PROJECTION,
  projectId,
  projectionOf,
  repack,
  replaceIds,
  type Row,
  run,
  runStatuses,
  searchHits,
  sendMessage,
  shellOf,
  Source,
  startRelay,
  storedKeys,
  SUBAGENT_PROMPT,
  TABLES,
  THREADS,
} from "./VoidSyncTestkit.ts";

/** The thread and the fork of PC A as they come out of the cloud, with folders as placeholders. */
class Cloud extends Context.Service<Cloud, { readonly main: Exported; readonly fork: Exported }>()(
  "t3/cloudsync/VoidSyncImport.test/Cloud",
) {}
const layerCloud = Layer.effect(
  Cloud,
  Effect.gen(function* () {
    const { pc } = yield* Source;
    return yield* onPc(
      pc,
      Effect.all({
        main: exportThread(mainThreadId, foldersOf(pc)),
        fork: exportThread(forkThreadId, foldersOf(pc)),
      }),
    );
  }),
).pipe(Layer.provideMerge(layerSource));

const WATCH = {
  startedAt: "2026-02-02T00:00:00.000Z",
  headSha: null,
  failedChecks: [],
  passed: false,
  passedChecks: [],
  remarksThrough: "2026-02-02T00:00:00.000Z",
  remarkIds: [],
  conflicting: false,
  wakes: 0,
  until: "merged",
} as const;
const LINK = {
  host: "example.test",
  repository: "a/b",
  number: 7,
  url: "https://example.test/a/b/7",
  repositoryWebUrl: "https://example.test/a/b",
  source: "manual",
  linkedAt: "2026-02-02T00:00:00.000Z",
  snapshot: null,
  stack: null,
  watch: WATCH,
} as const;
const takeOut = (pc: Pc, threadId = mainThreadId) =>
  Effect.andThen(effectsDone, exportThread(threadId, foldersOf(pc)));
const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(
    Effect.map((error) => (error instanceof VoidSyncImportRefused ? error.reason : String(error))),
  );
/** What an import must not change when it is refused. */
const untouched = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const before = yield* allRows;
    const reason = yield* refusal(effect);
    const after = yield* allRows;
    assert.deepEqual(
      Object.keys(after).filter(
        (table) => JSON.stringify(after[table]) !== JSON.stringify(before[table]),
      ),
      [],
    );
    return reason;
  });
const send = (threadId: ThreadId, text: string) =>
  run(threadId, sendMessage(threadId, text)).pipe(Effect.tap(effectsDone));
const changeThread = (threadId: string, fields: Row) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_patch(payload_json, ${JSON.stringify(fields)})
      WHERE thread_id = ${threadId}
    `;
  });
const deleteThread = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) =>
    orchestrator.dispatch({ type: "thread.delete", commandId: nextCommandId(), threadId }),
  ).pipe(Effect.andThen(effectsDone));
const TRANSFER_COLUMNS = VOID_SYNC_TABLES.find(
  ({ table }) => table === VOID_SYNC_TRANSFERS,
)!.columns;
const payloadOf = (rows: Package, table: string, index = 0) =>
  json(rows.get(`${PROJECTION}${table}`)![index]!.payload_json);

/** Something happens to the thread at this very moment: what it changes and the event that says so. */
const happenNow = (pc: Pc, change: string, ...values: ReadonlyArray<string>) => {
  // The connection of the server is at work.
  const database = new DatabaseSync(pc.config.dbPath);
  try {
    const { sequence: _next, ...last } = database
      .prepare("SELECT * FROM orchestration_events WHERE stream_id = ? ORDER BY sequence DESC")
      .get(mainThreadId)!;
    const event = {
      ...last,
      event_id: crypto.randomUUID(),
      stream_version: Number(last.stream_version) + 1,
    };
    const columns = Object.keys(event);
    database.exec("BEGIN");
    database
      .prepare(
        `INSERT INTO orchestration_events (${columns.join(", ")})
         VALUES (${columns.map(() => "?").join(", ")})`,
      )
      .run(...Object.values(event));
    database.prepare(change).run(...values);
    database.exec("COMMIT");
  } finally {
    database.close();
  }
};

/** A PC that has the thread, and what it and the cloud have in common. */
const makeOwner = Effect.fn("makeOwner")(function* (name: string) {
  const { main } = yield* Cloud;
  const source = yield* Source;
  const pc = yield* makePc(name);
  yield* copySessions(source.main, pc);
  yield* onPc(pc, addProject(pc).pipe(Effect.andThen(bringIn(pc, main))));
  return { pc, base: main };
});
/** Another PC goes on from there. */
const goOn = Effect.fn("goOn")(function* (name: string, ...texts: ReadonlyArray<string>) {
  const { pc } = yield* makeOwner(name);
  return yield* onPc(
    pc,
    Effect.gen(function* () {
      for (const text of texts) yield* send(mainThreadId, text);
      return { pc, next: yield* takeOut(pc) };
    }),
  );
});

it.layer(layerCloud, { concurrent: true, excludeTestServices: true, timeout: "60 seconds" })(
  "an import of Cloud Sync",
  (it) => {
    it.effect(
      "brings a thread and its fork to a PC that has neither",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const { main, fork } = yield* Cloud;
          const b = yield* makePc("new");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              // Without the source T3 Code could not even open the fork.
              assert.equal(yield* untouched(bringIn(b, fork)), "source_missing");
              const first = yield* bringIn(b, main);
              const { revision, same, awaits, kept, deletedHere } = first;
              assert.deepEqual(
                { same, awaits, kept, deletedHere },
                { same: true, awaits: [], kept: [], deletedHere: [] },
              );
              assert.equal((yield* bringIn(b, fork)).same, true);
              assert.deepEqual(yield* storedKeys(source.threadIds), source.keys);
              for (const [index, threadId] of source.threadIds.entries()) {
                const projection = yield* projectionOf(threadId);
                const expected = elsewhere(source.projections[index]!);
                assert.deepEqual(projection.turnItems, expected.turnItems);
                assert.deepEqual(projection.messages, expected.messages);
                assert.deepEqual(projection.runs, expected.runs);
                assert.deepEqual(projection.checkpoints, expected.checkpoints);
                assert.deepEqual(projection.visibleTurnItems, expected.visibleTurnItems);
                assert.isNotNull(projection.thread.lastVisitedAt);
              }
              const again = yield* takeOut(b);
              assert.equal(again.fingerprint, main.fingerprint);
              assert.equal(again.revision, revision);
              assert.deepEqual(again.sessions, main.sessions);
              // The mark of an import stays on the PC.
              assert.notInclude(JSON.stringify([...again.package]), "void-cloud-sync");
              assert.sameMembers(yield* searchHits("zebrafish"), [mainThreadId]);
              assert.equal(yield* count("orchestration_v2_effect_outbox"), 0);
              const before = yield* allRows;
              assert.equal((yield* bringIn(b, main)).rows, 0);
              assert.deepEqual(yield* allRows, before);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a thread that comes back from another PC keeps what belongs to this one",
      () =>
        Effect.gen(function* () {
          const a = yield* makePc("back-a");
          const base = yield* onPc(
            a,
            Effect.gen(function* () {
              yield* addProject(a);
              yield* run(
                mainThreadId,
                createThread(mainThreadId),
                sendMessage(mainThreadId, "The first words."),
              );
              yield* effectsDone;
              yield* send(mainThreadId, SUBAGENT_PROMPT);
              const { checkpoints } = yield* projectionOf(mainThreadId);
              assert.isTrue(checkpoints.some(({ status }) => status === "ready"));
              yield* changeThread(mainThreadId, {
                worktreePath: a.workspace,
                branch: "feature",
                lastVisitedAt: "2026-02-02T00:00:00.000Z",
                pullRequests: [LINK],
              });
              return yield* takeOut(a);
            }),
          );
          assert.notInclude(JSON.stringify([...base.package]), a.workspace);

          const b = yield* makePc("back-b");
          yield* copySessions(base.package, b, b.workspace, a);
          const next = yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              yield* bringIn(b, base);
              const thread = yield* send(mainThreadId, "Go on with PC B.");
              assert.deepEqual(runStatuses(thread), ["completed", "completed", "completed"]);
              yield* changeThread(mainThreadId, { branch: "main" });
              return yield* takeOut(b);
            }),
          );
          assert.notEqual(next.fingerprint, base.fingerprint);

          yield* copySessions(next.package, a, a.workspace, b);
          yield* onPc(
            a,
            Effect.gen(function* () {
              // The state a client of PC A has, and the thread as the server read it before.
              const before = yield* projectionOf(mainThreadId);
              assert.deepEqual(before.thread.pullRequests![0]!.watch, WATCH);
              const sequence = yield* maxSequence;
              const { rows, same } = yield* bringIn(a, next, { base });
              assert.isTrue(same);
              // Only what the turn brought is written.
              assert.isBelow(rows, 40);

              const after = yield* projectionOf(mainThreadId);
              assert.lengthOf(after.runs, 3);
              assert.include(JSON.stringify(after.messages), "Go on with PC B.");
              assert.equal(after.thread.worktreePath, a.workspace);
              assert.equal(after.thread.branch, "feature");
              // The turn from PC B was seen there. What ended here before stays as it was.
              assert.deepEqual(after.thread.lastVisitedAt, after.runs[2]!.completedAt);
              assert.deepEqual(after.thread.pullRequests![0]!.watch, WATCH);
              const status = (projection: typeof before) =>
                Object.fromEntries(projection.checkpoints.map((entry) => [entry.id, entry.status]));
              const known = status(before);
              assert.isNotEmpty(known);
              for (const [id, value] of Object.entries(status(after))) {
                assert.equal(value, known[id] ?? "missing");
              }
              // Such a client gets the thread as a whole and not the events it missed.
              const stats = yield* OrchestrationEventStore.OrchestrationEventStore.use((store) =>
                Effect.flatMap(maxSequence, (throughSequence) =>
                  store.getAgentReplayStats({
                    threadId: mainThreadId,
                    afterSequence: sequence,
                    throughSequence,
                    maxEvents: 100,
                  }),
                ),
              ).pipe(Effect.provide(OrchestrationEventStore.layer));
              assert.isTrue(stats.hasCreateEvent);

              const again = yield* takeOut(a);
              assert.equal(again.fingerprint, next.fingerprint);
              for (const [table] of TABLES) {
                if (table === THREADS) continue;
                assert.deepEqual(again.package.get(table), next.package.get(table), table);
              }
              assert.equal((yield* bringIn(a, next, { base })).rows, 0);
              yield* send(mainThreadId, "And here again.");
            }),
          );
          // In the session PC B went on with, which knows everything.
          assert.deepEqual(a.claude.prompts.slice(-1), [
            { sessionId: nativeIds(base.package)[0]!, text: "And here again." },
          ]);
        }),
      60_000,
    );

    it.effect(
      "a running session of the thread ends first, and one of another thread goes on",
      () =>
        Effect.gen(function* () {
          const { next, pc: b } = yield* goOn("session-b", "From PC B.");
          const { pc: a, base } = yield* makeOwner("session-a");
          const { fork } = yield* Cloud;
          yield* onPc(
            a,
            Effect.gen(function* () {
              yield* copySessions(fork.package, a);
              yield* bringIn(a, fork);
              yield* send(forkThreadId, "In the fork.");
              // Opens the session of the thread, and takes the turn back out again.
              const sql = yield* SqlClient.SqlClient;
              const bindings = sql<{ readonly thread_id: string }>`
                SELECT thread_id FROM orchestration_v2_projection_provider_session_bindings
              `.pipe(Effect.map((rows) => rows.map((row) => row.thread_id)));
              yield* send(mainThreadId, "From PC A.");
              assert.sameMembers(yield* bindings, [forkThreadId, mainThreadId]);
              const own = yield* takeOut(a);
              assert.equal(yield* untouched(bringIn(a, next, { base })), "changed");
              // As if PC B had gone on from here.
              yield* bringIn(a, next, { base: own });
              assert.deepEqual(yield* bindings, [forkThreadId]);
              yield* copySessions(next.package, a, a.workspace, b);
              const opened = a.claude.opened.length;
              yield* send(forkThreadId, "Still the fork.");
              assert.lengthOf(a.claude.opened, opened);
              yield* send(mainThreadId, "And now the thread.");
              assert.lengthOf(a.claude.opened, opened + 1);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a thread somebody has open is left alone, also when it is opened in the last moment",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("viewed-b", "From PC B.");
          const { pc, base } = yield* makeOwner("viewed-a");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const viewers = yield* ThreadViewers.ThreadViewers;
              const [main, child] = next.threadIds;
              const steps: Array<VoidSyncImportStep> = [];
              const onStep = (step: VoidSyncImportStep) => Effect.sync(() => void steps.push(step));
              for (const threadId of [main!, child!]) {
                const reason = yield* viewers
                  .view(threadId)
                  .pipe(
                    Effect.andThen(untouched(bringIn(pc, next, { base, onStep }))),
                    Effect.scoped,
                  );
                assert.equal(reason, "viewed");
              }
              // Its session goes on as well.
              assert.notInclude(steps, "quiet");
              const late = yield* untouched(
                bringIn(pc, next, {
                  base,
                  onStep: (step) => (step === "quiet" ? viewers.view(main!) : Effect.void),
                }),
              ).pipe(Effect.scoped);
              assert.equal(late, "viewed");
              // In the transaction as well, after the rows were compared and after they were written.
              for (const before of [2, 3]) {
                const last = yield* untouched(
                  Effect.gen(function* () {
                    let looks = 0;
                    const watched = ThreadViewers.ThreadViewers.of({
                      ...viewers,
                      isViewed: () => ++looks > before * next.threadIds.length,
                    });
                    yield* bringIn(pc, next, { base }).pipe(
                      Effect.provideService(ThreadViewers.ThreadViewers, watched),
                    );
                  }),
                );
                assert.equal(last, "viewed");
              }
              assert.isAbove((yield* bringIn(pc, next, { base })).rows, 0);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "an end after any of the five steps leaves the old state or the new one, and can be repeated",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("abort-b", "From PC B.");
          const { pc, base } = yield* makeOwner("abort-a");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const steps: Array<VoidSyncImportStep | "placed files" | "placed sessions"> = [];
              const attempt = (end?: VoidSyncImportStep) =>
                bringIn(pc, next, {
                  base,
                  placeFiles: () => Effect.sync(() => void steps.push("placed files")),
                  placeSessions: () => Effect.sync(() => void steps.push("placed sessions")),
                  onStep: (step) =>
                    Effect.sync(() => void steps.push(step)).pipe(
                      Effect.andThen(step === end ? Effect.interrupt : Effect.void),
                    ),
                });
              const before = yield* allRows;
              for (const step of ["checked", "files", "quiet"] as const) {
                assert.isTrue(Exit.hasInterrupts(yield* Effect.exit(attempt(step))));
                assert.deepEqual(yield* allRows, before);
              }
              steps.length = 0;
              assert.isTrue(Exit.hasInterrupts(yield* Effect.exit(attempt("written"))));
              assert.deepEqual(steps, ["checked", "placed files", "files", "quiet", "written"]);
              const written = yield* allRows;
              assert.equal((yield* takeOut(pc)).fingerprint, next.fingerprint);
              // The base is still the old one: the caller did not get to note the new one.
              for (const step of ["sessions", undefined] as const) {
                steps.length = 0;
                yield* Effect.exit(attempt(step));
                assert.deepEqual(steps.slice(-3), ["written", "placed sessions", "sessions"]);
                assert.deepEqual(yield* allRows, written);
              }
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a PC that goes off in the middle of it has the old state or the new one",
      () =>
        Effect.gen(function* () {
          const { next: theirs } = yield* goOn("off-b", "From PC B.");
          const items = `${PROJECTION}turn_items`;
          const model = theirs.package.get(items)!.find((row) => row.type === "assistant_message")!;
          const more = Array.from({ length: 4_000 }, (_, index) => {
            const id = `turn-item:off:${index}`;
            const payload = {
              ...json(model.payload_json),
              id,
              text: `Answer ${index} `.repeat(50),
            };
            return { ...model, turn_item_id: id, payload_json: JSON.stringify(payload) };
          });
          const next = repack(
            theirs,
            new Map(theirs.package).set(items, [...theirs.package.get(items)!, ...more]),
          );
          const { pc, base } = yield* makeOwner("off-a");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              yield* effectsDone;
              const { dbPath } = pc.config;
              // What the disk holds at a moment is what the next start finds after a hard end.
              const copies: Array<string> = [];
              const copy = () => {
                const name = `${dbPath}.off-${copies.length}`;
                NodeFS.copyFileSync(dbPath, name);
                NodeFS.copyFileSync(`${dbPath}-wal`, `${name}-wal`);
                copies.push(name);
              };
              copy();
              let written = NodeFS.statSync(`${dbPath}-wal`).mtimeMs;
              const timer = setInterval(() => {
                const { mtimeMs } = NodeFS.statSync(`${dbPath}-wal`);
                if (mtimeMs === written) return;
                written = mtimeMs;
                copy();
              }, 1);
              assert.isTrue(
                (yield* bringIn(pc, next, { base }).pipe(
                  Effect.ensuring(Effect.sync(() => clearInterval(timer))),
                )).same,
              );
              copy();
              const states = copies.map((name) => {
                const database = new DatabaseSync(name);
                try {
                  const [check] = database.prepare("PRAGMA integrity_check").all();
                  assert.deepEqual({ ...check }, { integrity_check: "ok" });
                  return JSON.stringify(
                    [...TABLES.map(([table]) => table), "orchestration_events"].map((table) =>
                      database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
                    ),
                  );
                } finally {
                  database.close();
                }
              });
              assert.isAbove(copies.length, 4);
              assert.notEqual(states[0], states.at(-1));
              const came = states.indexOf(states.at(-1)!);
              assert.deepEqual(
                states.map((state) => state === states[0]),
                states.map((_, index) => index < came),
              );
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a thread that was changed here is not replaced, whatever the header says",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("changed-b", "From PC B.");
          const { pc, base } = yield* makeOwner("changed-a");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              // Nothing in common is known, and the thread here is another one.
              assert.equal(yield* untouched(bringIn(pc, next)), "changed");
              // Only opened and renamed here: that is no content, so the new state may come.
              yield* Orchestrator.OrchestratorV2.use((orchestrator) =>
                orchestrator.dispatch({
                  type: "thread.metadata.update",
                  commandId: nextCommandId(),
                  threadId: mainThreadId,
                  title: "Named on PC A",
                }),
              );
              const { revision } = yield* takeOut(pc);
              assert.notEqual(revision, base.revision);
              yield* bringIn(pc, next, { base });
              assert.equal((yield* shellOf(mainThreadId))!.title, "Named on PC A");
              yield* send(mainThreadId, "From PC A.");
              assert.equal(yield* untouched(bringIn(pc, next, { base })), "changed");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "what happens here while the package is compared is seen and kept",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("meanwhile-b", "From PC B.");
          const { pc: a, base } = yield* makeOwner("meanwhile-a");
          yield* onPc(
            a,
            Effect.gen(function* () {
              const own = yield* takeOut(a);
              const { fromPackage } = foldersOf(a);
              let compared = 0;
              const { same, revision } = yield* bringIn(a, next, {
                base: { ...own, info: base.info },
                fromPackage: (table, row) => {
                  if (table === THREADS && row.thread_id === mainThreadId && ++compared === 1) {
                    happenNow(
                      a,
                      `UPDATE orchestration_v2_projection_threads
                       SET payload_json = json_set(payload_json, '$.title', ?) WHERE thread_id = ?`,
                      "Renamed meanwhile",
                      mainThreadId,
                    );
                  }
                  return fromPackage(table, row);
                },
              });
              assert.equal(compared, 2);
              assert.isTrue(same);
              const { thread, runs } = yield* projectionOf(mainThreadId);
              assert.equal(thread.title, "Renamed meanwhile");
              assert.lengthOf(runs, 3);
              assert.equal(revision, yield* maxSequence);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "words a session leaves behind while it ends are not replaced",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("last-words-b", "From PC B.");
          const { pc: a, base } = yield* makeOwner("last-words-a");
          yield* onPc(
            a,
            Effect.gen(function* () {
              const last = Effect.map(projectionOf(mainThreadId), ({ messages }) =>
                messages.at(-1)!,
              );
              const { id } = yield* last;
              const reason = yield* refusal(
                bringIn(a, next, {
                  base,
                  onStep: (step) =>
                    Effect.sync(() => {
                      if (step !== "quiet") return;
                      happenNow(
                        a,
                        `UPDATE orchestration_v2_projection_messages
                         SET payload_json = json_set(payload_json, '$.text', ?) WHERE message_id = ?`,
                        "Last words",
                        id,
                      );
                    }),
                }),
              );
              assert.equal(reason, "changed");
              assert.equal((yield* last).text, "Last words");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "the title and the like: what only one PC changed counts, and of two changes the later one",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const at = (minute: number) => `2030-01-01T00:0${minute}:00.000Z`;
          const theirs = (fields: Row) =>
            repack(
              main,
              changeRows(main.package, THREADS, (_row, index) => index === 0, {
                columns: { updated_at: fields.updatedAt },
                payload: fields,
              }),
            );
          const merged = Effect.fn("merged")(function* (
            name: string,
            here: Row,
            there: Row,
            known: boolean,
          ) {
            const { pc } = yield* makeOwner(name);
            return yield* onPc(
              pc,
              Effect.gen(function* () {
                yield* changeThread(mainThreadId, here);
                yield* bringIn(pc, theirs(there), { base: known ? main : { ...main, info: {} } });
                const { title, pinnedAt, archivedAt, updatedAt } = (yield* projectionOf(
                  mainThreadId,
                )).thread;
                return {
                  title,
                  pinned: pinnedAt != null,
                  archived: archivedAt !== null,
                  updatedAt: DateTime.formatIso(updatedAt),
                };
              }),
            );
          });
          const here = { title: "Here", updatedAt: at(1) };
          const there = { title: "There", pinnedAt: at(2), updatedAt: at(2) };
          assert.deepEqual(yield* merged("merge-both", here, there, true), {
            title: "There",
            pinned: true,
            archived: false,
            updatedAt: at(2),
          });
          assert.deepEqual(
            yield* merged("merge-later", { ...here, updatedAt: at(3) }, there, true),
            {
              title: "Here",
              pinned: true,
              archived: false,
              updatedAt: at(3),
            },
          );
          // Pinned over there first and renamed here later: both stay.
          const only = { pinnedAt: at(2), updatedAt: at(2) };
          assert.deepEqual(yield* merged("merge-one", here, only, true), {
            title: "Here",
            pinned: true,
            archived: false,
            updatedAt: at(2),
          });
          // Without a common state the later one counts as a whole.
          assert.deepEqual(yield* merged("merge-none", here, only, false), {
            title: "Thread from PC A",
            pinned: true,
            archived: false,
            updatedAt: at(2),
          });
        }),
      60_000,
    );

    it.effect(
      "the copy of a conflict has new ids for everything and lives beside the original",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const { pc: b, next } = yield* goOn("conflict-b", "Only PC B heard this.");
          const { pc: a } = yield* makeOwner("conflict-a");
          yield* onPc(
            a,
            Effect.gen(function* () {
              yield* send(mainThreadId, "Only PC A heard this.");
              const original = yield* projectionOf(mainThreadId);
              const files: Array<readonly [string, string]> = [];
              const copied = yield* bringIn(a, next, {
                copy: { title: "Thread (from PC B)" },
                placeFiles: ({ attachments }) => Effect.sync(() => void files.push(...attachments)),
                placeSessions: () => Effect.die("a copy has no session"),
              });
              const copyId = copied.threadId;
              assert.isFalse(copied.same);
              assert.notEqual(copyId, mainThreadId);
              assert.deepEqual(yield* projectionOf(mainThreadId), original);

              const copy = yield* takeOut(a, copyId);
              yield* hasNewIds(next, copy, new Map(files));
              assert.deepEqual(
                files.map(([before]) => before),
                next.attachments,
              );
              assert.include(files[0]![0], source.attachmentId);
              assert.deepEqual(
                copy.attachments,
                files.map(([, after]) => after),
              );
              const { thread, messages, checkpoints } = yield* projectionOf(copyId);
              assert.equal(thread.title, "Thread (from PC B)");
              assert.include(JSON.stringify(messages), "Only PC B heard this.");
              assert.isTrue(checkpoints.every(({ status }) => status === "missing"));
              assert.sameMembers(yield* searchHits("zebrafish"), [mainThreadId, copyId]);

              const inCopy = yield* send(copyId, "Go on in the copy.");
              assert.equal(inCopy.runs.at(-1)!.status, "completed");
              const inOriginal = yield* send(mainThreadId, "Go on in the original.");
              assert.equal(inOriginal.runs.at(-1)!.status, "completed");
              // Brought in once more, it is the same copy, and what was added to it stays.
              const again = yield* bringIn(a, next, { copy: { title: "Thread (from PC B)" } });
              assert.equal(again.threadId, copyId);
              assert.equal(again.rows, 0);
              assert.lengthOf((yield* projectionOf(copyId)).runs, inCopy.runs.length);
            }),
          );
          const [copyPrompt, originalPrompt] = a.claude.prompts.slice(-2);
          hasHistory(copyPrompt!.text);
          assert.include(copyPrompt!.text, "Only PC B heard this.");
          assert.equal(originalPrompt!.text, "Go on in the original.");
          const native = nativeIds(next.package)[0]!;
          assert.equal(originalPrompt!.sessionId, native);
          assert.notEqual(copyPrompt!.sessionId, native);
          assert.isTrue(b.claude.opened.every(({ sessionId }) => sessionId === native));
        }),
      60_000,
    );

    it.effect(
      "a fork shows the source it came from, also when that is here only as a copy",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          // PC B goes on and forks from its own third turn. PC A has a third turn as well.
          const { pc: b } = yield* makeOwner("fork-b");
          const forkId = ThreadId.make("thread-cloud-sync-fork-b");
          const { source, fork } = yield* onPc(
            b,
            Effect.gen(function* () {
              const thread = yield* send(mainThreadId, "Only PC B heard this.");
              yield* forkFrom(forkId, thread.runs.at(-1)!.id);
              return { source: yield* takeOut(b), fork: yield* takeOut(b, forkId) };
            }),
          );
          assert.deepEqual(fork.needs, [mainThreadId]);
          const { pc: a } = yield* makeOwner("fork-a");
          yield* onPc(
            a,
            Effect.gen(function* () {
              // Its source is here, but not the turn it came from.
              assert.equal(yield* untouched(bringIn(a, fork)), "source_missing");
              yield* send(mainThreadId, "Only PC A heard this.");
              const copy = yield* bringIn(a, source, { copy: { title: "From PC B" } });
              assert.notDeepEqual(copy.threadId, mainThreadId);
              // A copy of PC A's own version has another third turn.
              const mine = yield* takeOut(a);
              yield* bringIn(a, mine, { copy: { title: "From PC A" } });
              assert.equal(
                yield* untouched(bringIn(a, fork, { sources: [mine] })),
                "source_missing",
              );
              const placed = yield* bringIn(a, fork, { sources: [source] });
              assert.equal(placed.threadId, forkId);
              assert.isFalse(placed.same);
              const shown = JSON.stringify((yield* projectionOf(forkId)).visibleTurnItems);
              assert.include(shown, "Only PC B heard this.");
              assert.notInclude(shown, "Only PC A heard this.");
              const again = yield* takeOut(a, forkId);
              assert.deepEqual(again.needs, [copy.threadId]);
              const next = yield* send(forkId, "Go on in the fork.");
              assert.equal(next.runs.at(-1)!.status, "completed");
              // The other way round nothing is mixed up either: the fork of a thread both have.
              assert.notEqual(main.fingerprint, source.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a package from a newer database or a newer Void Code is refused, an older one is lifted",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const b = yield* makePc("versions");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              const { schema } = main;
              assert.equal(
                yield* untouched(bringIn(b, { ...main, schema: schema + 1 })),
                "too_new",
              );
              assert.equal(
                yield* untouched(bringIn(b, { ...main, schema: schema - 1 })),
                "too_old",
              );
              const unknown = repack(
                main,
                changeRows(main.package, `${PROJECTION}runs`, (_row, index) => index === 0, {
                  payload: { status: "dreaming" },
                }),
              );
              assert.equal(yield* untouched(bringIn(b, unknown)), "too_new");

              // As if the last two migrations had renamed a column and filled another one.
              const older = new Map(main.package).set(
                THREADS,
                main.package.get(THREADS)!.map(({ title, ...row }) => ({ ...row, name: title })),
              );
              const lifted = yield* bringIn(
                b,
                { ...repack(main, older), schema: schema - 2 },
                {
                  upgrades: new Map([
                    [
                      schema - 1,
                      (table: string, row: Row) => {
                        if (table !== THREADS) return row;
                        const { name, ...rest } = row;
                        return { ...rest, title: name };
                      },
                    ],
                    [schema, (_table: string, row: Row) => row],
                  ]),
                },
              );
              assert.isTrue(lifted.same);
              assert.equal((yield* takeOut(b)).fingerprint, main.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a package that does not hold what it says is refused",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const b = yield* makePc("damaged");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              const messages = `${PROJECTION}messages`;
              const one = main.package.get(messages)!;
              const cases: Record<string, Exported> = {
                "a section is missing": { ...main, texts: main.texts.slice(1) },
                "a row is missing": {
                  ...repack(main, new Map(main.package).set(messages, one.slice(1))),
                  rows: main.rows,
                },
                "a row says something else": {
                  ...repack(
                    main,
                    changeRows(main.package, messages, (_row, index) => index === 0, {
                      payload: { text: "Something else" },
                    }),
                  ),
                  fingerprint: main.fingerprint,
                },
                "a row twice": repack(main, new Map(main.package).set(messages, [...one, one[0]!])),
                "a row of another thread": repack(
                  main,
                  changeRows(main.package, messages, (_row, index) => index === 0, {
                    columns: { thread_id: "thread-of-somebody-else" },
                  }),
                ),
                "an unknown column": repack(
                  main,
                  changeRows(main.package, messages, (_row, index) => index === 0, {
                    columns: { "thread_id) VALUES (1); --": "x" },
                  }),
                ),
                "an unknown table": {
                  ...main,
                  texts: [
                    ...main.texts,
                    { name: "x", rows: 1, text: `["auth_sessions",{"id":"x"}]\n` },
                  ],
                },
                "no JSON": { ...main, texts: [{ name: "x", rows: 1, text: "[" }] },
                "threads that are not named": { ...main, threadIds: main.threadIds.slice(0, -1) },
              };
              for (const [name, exported] of Object.entries(cases)) {
                assert.equal(yield* untouched(bringIn(b, exported)), "damaged", name);
              }
              const nowhere = bringIn(b, main, { projectId: "project-that-is-gone" });
              assert.equal(yield* untouched(nowhere), "project_missing");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a package can only write its own threads, and only what is at rest",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const b = yield* makePc("own-threads");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              const other = ThreadId.make("thread-of-somebody-else");
              yield* run(other, createThread(other), sendMessage(other, "This one stays."));
              yield* effectsDone;
              const table = (name: string) => `${PROJECTION}${name}`;
              const first = (_row: Row, index: number) => index === 0;
              const change = (name: string, fields: Parameters<typeof changeRows>[3]) =>
                repack(main, changeRows(main.package, table(name), first, fields));
              const cases: Record<string, Exported> = {
                // The event that ends an import writes the thread its payload names.
                "a thread under another name": change("threads", { payload: { id: other } }),
                "a run of another thread": change("runs", { payload: { threadId: other } }),
                "a run under another name": change("runs", { payload: { id: "run:other" } }),
                "an agent of another thread": change("provider_threads", {
                  payload: { appThreadId: other },
                }),
                "a transfer to another thread": repack(
                  main,
                  new Map(main.package).set(table("context_transfers"), [
                    {
                      ...Object.fromEntries(
                        TRANSFER_COLUMNS.map((column) => [column, null] as const),
                      ),
                      context_transfer_id: "transfer:x",
                      target_thread_id: mainThreadId,
                      payload_json: JSON.stringify({ id: "transfer:x", targetThreadId: other }),
                    },
                  ]),
                ),
                "a text for a number": change("runs", { columns: { ordinal: "first" } }),
                "a list that is none": change("threads", {
                  columns: { fork_run_ids_json: "{ no list" },
                }),
                "a list of something else": change("threads", {
                  columns: { fork_run_ids_json: "[1]" },
                }),
                // T3 Code goes on with these when it starts.
                "a turn that is running": change("runs", {
                  columns: { status: "running" },
                  payload: { status: "running" },
                }),
                "a question that is open": change("provider_threads", {
                  columns: { status: "active" },
                  payload: { status: "active" },
                }),
              };
              for (const [name, exported] of Object.entries(cases)) {
                assert.equal(yield* untouched(bringIn(b, exported)), "damaged", name);
              }
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "what belongs to the other PC does not come in, even when its package holds it",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const b = yield* makePc("strange");
          const strange = repack(
            main,
            [
              [
                "threads",
                {
                  handoff: { state: "x" },
                  rollbackRequestId: "x",
                  limitRecovery: {
                    runId: "x",
                    resetAt: "2026-01-01T00:00:00.000Z",
                    autoResume: true,
                    snooze: true,
                  },
                  pullRequests: [LINK],
                },
              ],
              ["checkpoints", { status: "ready" }],
              ["provider_threads", { pendingBackgroundTasks: [{ taskId: "x" }] }],
            ].reduce(
              (rows, [name, payload]) =>
                changeRows(rows, `${PROJECTION}${name}`, () => true, { payload: payload as Row }),
              main.package,
            ),
          );
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              yield* bringIn(b, strange);
              const { thread, checkpoints } = yield* projectionOf(mainThreadId);
              assert.isUndefined(thread.handoff);
              assert.isUndefined(thread.rollbackRequestId);
              assert.isUndefined(thread.pullRequests![0]!.watch);
              assert.deepInclude(thread.limitRecovery, { autoResume: false, snooze: false });
              // With "ready", going back would look for a snapshot this PC does not have.
              assert.isNotEmpty(checkpoints);
              assert.isTrue(checkpoints.every(({ status }) => status === "missing"));
              assert.equal((yield* takeOut(b)).fingerprint, main.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a deleted thread comes back into a project that is there",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const { pc, base } = yield* makeOwner("project-gone");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* deleteThread(mainThreadId);
              yield* sql`
                INSERT INTO projection_projects
                  (project_id, title, workspace_root, scripts_json, created_at, updated_at)
                SELECT 'project-new', title, workspace_root || '/new', scripts_json, created_at,
                  updated_at FROM projection_projects
              `;
              yield* sql`
                UPDATE projection_projects SET deleted_at = '2026-03-03T00:00:00.000Z'
                WHERE project_id = ${projectId}
              `;
              const options = { base, restoreDeleted: true };
              assert.equal(yield* untouched(bringIn(pc, main, options)), "project_missing");
              yield* bringIn(pc, main, { ...options, projectId: "project-new" });
              const { thread } = yield* projectionOf(mainThreadId);
              assert.equal(thread.projectId, "project-new");
              assert.equal((yield* shellOf(mainThreadId))!.projectId, "project-new");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a turn a fork here shows is not replaced by the other PC's turn of the same number",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("same-number-b", "Only PC B heard this.");
          const { pc, base } = yield* makeOwner("same-number-a");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const forkId = ThreadId.make("thread-cloud-sync-fork-same");
              const { runs } = yield* send(mainThreadId, "Only PC A heard this.");
              // Both PCs name it the same.
              const theirs = next.package.get(`${PROJECTION}runs`)!;
              assert.isTrue(theirs.some((row) => row.run_id === runs.at(-1)!.id));
              yield* forkFrom(forkId, runs.at(-1)!.id);
              yield* effectsDone;
              const own = yield* takeOut(pc);
              assert.equal(yield* untouched(bringIn(pc, next, { base: own })), "changed");
              // The fork is all that still shows the turn after its thread was deleted.
              yield* deleteThread(mainThreadId);
              const back = bringIn(pc, next, { base, restoreDeleted: true });
              assert.equal(yield* untouched(back), "changed");
              const shown = JSON.stringify((yield* projectionOf(forkId)).visibleTurnItems);
              assert.include(shown, "Only PC A heard this.");
              // The fork's own version of its source beside it, the fork on that one, and then the
              // other PC's version has room.
              const fork = yield* takeOut(pc, forkId);
              yield* bringIn(pc, own, { copy: { title: "From PC A" } });
              yield* bringIn(pc, fork, { base: fork, sources: [own] });
              yield* back;
              const now = JSON.stringify((yield* projectionOf(forkId)).visibleTurnItems);
              assert.include(now, "Only PC A heard this.");
              assert.include(
                JSON.stringify((yield* projectionOf(mainThreadId)).visibleTurnItems),
                "Only PC B heard this.",
              );
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a fork does not take another turn of the same number for the one it came from",
      () =>
        Effect.gen(function* () {
          const { pc: b } = yield* makeOwner("other-turn-b");
          const forkId = ThreadId.make("thread-cloud-sync-fork-other-turn");
          const fork = yield* onPc(
            b,
            Effect.gen(function* () {
              const thread = yield* send(mainThreadId, "Only PC B heard this.");
              yield* forkFrom(forkId, thread.runs.at(-1)!.id);
              return yield* takeOut(b, forkId);
            }),
          );
          const { pc: a } = yield* makeOwner("other-turn-a");
          yield* onPc(
            a,
            Effect.gen(function* () {
              yield* send(mainThreadId, "Only PC A heard this.");
              assert.equal(yield* untouched(bringIn(a, fork)), "source_missing");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "rows T3 Code clears away from a deleted thread meanwhile are not missing after it came back",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const { pc, base } = yield* makeOwner("purge");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              // Deleted, and what it held is still there.
              yield* sql`
                UPDATE orchestration_v2_projection_threads
                SET deleted_at = '2026-03-03T00:00:00.000Z',
                  payload_json = json_set(payload_json, '$.deletedAt', '2026-03-03T00:00:00.000Z')
                WHERE thread_id = ${mainThreadId}
              `;
              const { fromPackage } = foldersOf(pc);
              let cleared = false;
              yield* bringIn(pc, main, {
                base,
                restoreDeleted: true,
                fromPackage: (table, row) => {
                  if (!cleared && table === `${PROJECTION}checkpoints`) {
                    cleared = true;
                    // It clears in batches of its own and leaves no event.
                    const database = new DatabaseSync(pc.config.dbPath);
                    database
                      .prepare(
                        "DELETE FROM orchestration_v2_projection_messages WHERE thread_id = ?",
                      )
                      .run(mainThreadId);
                    database.close();
                  }
                  return fromPackage(table, row);
                },
              });
              assert.isTrue(cleared);
              assert.equal((yield* takeOut(pc)).fingerprint, main.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a thread the user deleted here comes back only when it was picked",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const { pc, base } = yield* makeOwner("deleted");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              yield* deleteThread(mainThreadId);
              assert.isNull(yield* shellOf(mainThreadId));
              const shell = yield* exportThread(mainThreadId, {
                ...foldersOf(pc),
                includeDeleted: true,
              });
              assert.isTrue(shell.deleted);
              assert.equal(yield* untouched(bringIn(pc, main, { base })), "deleted");
              const back = yield* bringIn(pc, main, { base, restoreDeleted: true });
              assert.isTrue(back.same);
              assert.equal((yield* takeOut(pc)).fingerprint, main.fingerprint);
              assert.include(
                JSON.stringify((yield* projectionOf(mainThreadId)).visibleTurnItems),
                "zebrafish",
              );
              // The empty rest from a PC that deleted it takes nothing away.
              const before = yield* allRows;
              const kept = yield* bringIn(pc, shell, { base });
              assert.deepEqual([kept.rows, kept.kept], [0, [mainThreadId]]);
              assert.deepEqual(yield* allRows, before);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a side chat or subagent that is deleted on one PC only is neither emptied nor brought back",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const child = main.threadIds[1]!;
          const emptied = repack(
            main,
            new Map(
              [...main.package].map(([table, rows]) => {
                const thread = TABLES.find(([name]) => name === table)![1];
                return [
                  table,
                  table === THREADS
                    ? rows.map((row) =>
                        row.thread_id === child
                          ? {
                              ...row,
                              deleted_at: "2026-03-03T00:00:00.000Z",
                              payload_json: JSON.stringify({
                                ...json(row.payload_json),
                                deletedAt: "2026-03-03T00:00:00.000Z",
                              }),
                            }
                          : row,
                      )
                    : rows.filter((row) => row[thread] !== child),
                ];
              }),
            ),
          );
          const { pc } = yield* makeOwner("child");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const before = yield* takeOut(pc);
              const kept = yield* bringIn(pc, emptied, { base: before });
              assert.deepEqual([kept.kept, kept.same], [[child], false]);
              assert.equal((yield* takeOut(pc)).fingerprint, main.fingerprint);
            }),
          );
          const other = yield* makePc("child-deleted");
          yield* onPc(
            other,
            Effect.gen(function* () {
              yield* addProject(other);
              yield* bringIn(other, emptied);
              const here = yield* takeOut(other);
              const stays = yield* bringIn(other, main, { base: here });
              assert.deepEqual([stays.deletedHere, stays.same], [[child], false]);
              assert.isNull(yield* shellOf(ThreadId.make(child)));
              const back = yield* bringIn(other, main, { base: here, restoreDeleted: true });
              assert.deepEqual([back.deletedHere, back.same], [[], true]);
              assert.equal((yield* takeOut(other)).fingerprint, main.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a side chat deleted there that stays here keeps the turns it shows",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("side-turn-b", "From PC B.");
          const { pc, base } = yield* makeOwner("side-turn-a");
          let left: Exported | undefined;
          const sideChat = ThreadId.make("thread:cloud-sync-side-turn");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const { runs } = yield* send(mainThreadId, "From PC A.");
              yield* forkFrom(sideChat, runs.at(-1)!.id, true);
              const own = yield* takeOut(pc);
              const row = own.package.get(THREADS)!.find((entry) => entry.thread_id === sideChat)!;
              const deletedAt = "2026-03-03T00:00:00.000Z";
              const there = repack(
                { ...next, threadIds: [...next.threadIds, sideChat] },
                new Map(next.package).set(THREADS, [
                  ...next.package.get(THREADS)!,
                  {
                    ...row,
                    deleted_at: deletedAt,
                    payload_json: JSON.stringify({ ...json(row.payload_json), deletedAt }),
                  },
                ]),
              );
              assert.equal(yield* untouched(bringIn(pc, there, { base: own })), "changed");
              // Its own thread is no source, also when the caller names a copy of an older version.
              const again = yield* bringIn(pc, own, { base: own, sources: [own] });
              assert.deepEqual([again.threadId, again.rows], [mainThreadId, 0]);
              // Once it is deleted here too nothing is in the way.
              yield* deleteThread(sideChat);
              yield* bringIn(pc, there, { base: yield* takeOut(pc) });
              const { runs: now } = yield* projectionOf(mainThreadId);
              assert.equal(now.at(-1)!.userMessageId, messageAt(next, 3));
              // The other turn is gone, and the deleted side chat still names it.
              yield* bringIn(pc, base, { base: yield* takeOut(pc) });
              left = yield* takeOut(pc);
            }),
          );
          const other = yield* makePc("side-turn-other");
          yield* onPc(other, addProject(other).pipe(Effect.andThen(bringIn(other, left!))));
        }),
      60_000,
    );

    it.effect(
      "a thread at work, or a part of another one, is not touched",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const { next } = yield* goOn("busy-b", "From PC B.");
          const { pc, base } = yield* makeOwner("busy-a");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              const setStatus = (status: string) => sql`
                UPDATE orchestration_v2_projection_runs SET status = ${status},
                  payload_json = json_set(payload_json, '$.status', ${status})
                WHERE thread_id = ${mainThreadId} AND ordinal = 2
              `;
              yield* setStatus("running");
              assert.equal(yield* untouched(bringIn(pc, next, { base })), "busy");
              yield* setStatus("completed");
              const child = main.threadIds[1]!;
              const sole = {
                ...repack(
                  main,
                  new Map(
                    [...main.package].map(([table, rows]) => {
                      const thread = TABLES.find(([name]) => name === table)![1];
                      return [table, rows.filter((row) => row[thread] === child)];
                    }),
                  ),
                ),
                threadId: ThreadId.make(child),
                threadIds: [child],
              };
              assert.equal(yield* untouched(bringIn(pc, sole)), "nested");
            }),
          );
          const other = yield* makePc("taken");
          yield* onPc(
            other,
            Effect.gen(function* () {
              yield* addProject(other);
              const foreign = ThreadId.make("thread-with-the-same-message");
              yield* run(foreign, createThread(foreign), sendMessage(foreign, "Hello."));
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
                UPDATE orchestration_v2_projection_messages
                SET message_id = ${String(main.package.get(`${PROJECTION}messages`)![0]!.message_id)}
                WHERE thread_id = ${foreign} AND role = 'user'
              `;
              assert.equal(yield* untouched(bringIn(other, main)), "taken");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "rows keep the order they had, also when a new one belongs between two that are here",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const messages = `${PROJECTION}messages`;
          const items = `${PROJECTION}turn_items`;
          const without = (table: string, index: number) =>
            main.package.get(table)!.filter((_row, at) => at !== index);
          const shorter = repack(
            main,
            new Map(main.package)
              .set(messages, without(messages, 1))
              .set(items, without(items, 0))
              .set(
                "orchestration_v2_turn_item_positions",
                without("orchestration_v2_turn_item_positions", 0),
              ),
          );
          const b = yield* makePc("order");
          yield* onPc(
            b,
            Effect.gen(function* () {
              const source = yield* Source;
              yield* addProject(b);
              const base = yield* bringIn(b, shorter).pipe(Effect.andThen(takeOut(b)));
              yield* bringIn(b, main, { base });
              // T3 Code reads thread by thread.
              for (const id of main.threadIds) {
                const keys = TABLES.flatMap(([table, thread, key]) => {
                  const rows = main.package.get(table)!.filter((row) => row[thread] === id);
                  return rows.length === 0 ? [] : [[table, rows.map((row) => String(row[key]))]];
                });
                assert.deepEqual(yield* storedKeys([ThreadId.make(id)]), Object.fromEntries(keys));
              }
              assert.deepEqual(
                (yield* projectionOf(mainThreadId)).turnItems,
                source.projections[0]!.turnItems,
              );
              assert.sameMembers(yield* searchHits("zebrafish"), [mainThreadId]);
              // Only in another order over there: what is open here has to hear of that as well.
              const own = main.package.get(messages)!;
              const [first, second] = own.flatMap((row, index) =>
                row.thread_id === mainThreadId ? [index] : [],
              );
              const swapped = own.with(first!, own[second!]!).with(second!, own[first!]!);
              const all = yield* takeOut(b);
              const moved = yield* bringIn(
                b,
                repack(main, new Map(main.package).set(messages, swapped)),
                {
                  base: all,
                },
              );
              assert.isAbove(moved.rows, 0);
              assert.isAbove(moved.revision, all.revision);
              const orderOf = (rows: ReadonlyArray<Row>) =>
                rows.flatMap((row) => (row.thread_id === mainThreadId ? [row.message_id] : []));
              assert.deepEqual(
                orderOf((yield* takeOut(b)).package.get(messages)!),
                orderOf(swapped),
              );
              // Rows that are gone over there go here too, and so does their place in the search.
              const now = yield* takeOut(b);
              yield* bringIn(b, repack(main, new Map(main.package).set(messages, [])), {
                base: now,
              });
              assert.deepEqual(yield* searchHits("zebrafish"), []);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "turns a fork here shows do not go with the state of another PC",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const { pc, base } = yield* makeOwner("shown");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const forkId = ThreadId.make("thread-cloud-sync-fork-here");
              yield* forkFrom(forkId, (yield* projectionOf(mainThreadId)).runs.at(-1)!.id);
              const last = main.package
                .get(`${PROJECTION}runs`)!
                .findLastIndex((row) => row.thread_id === mainThreadId);
              const shorter = repack(
                main,
                new Map(main.package).set(
                  `${PROJECTION}runs`,
                  main.package.get(`${PROJECTION}runs`)!.filter((_row, index) => index !== last),
                ),
              );
              assert.equal(yield* untouched(bringIn(pc, shorter, { base })), "changed");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a thread that hit the usage limit is not continued by the other PC, and here only as before",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const now = DateTime.nowUnsafe();
          const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
          const runs = main.package.get(`${PROJECTION}runs`)!;
          const last = runs.find((row) => row.thread_id === mainThreadId && row.ordinal === 2)!;
          const { rootNodeId } = json(last.payload_json);
          const failure = { class: "usage_limit", message: "Limit reached", code: null };
          const limited = changeRows(
            changeRows(main.package, `${PROJECTION}runs`, (row) => row === last, {
              columns: { status: "failed" },
              payload: { status: "failed" },
            }),
            `${PROJECTION}turn_items`,
            (row) => row.type === "assistant_message" && row.run_id === last.run_id,
            {
              columns: { type: "error", status: "failed", node_id: rootNodeId },
              payload: {
                type: "error",
                nodeId: rootNodeId,
                status: "failed",
                failure: { ...failure, retryable: true, resetAt },
              },
            },
          );
          const mark = { runId: last.run_id, resetAt, autoResume: false, snooze: false };
          const there = repack(
            main,
            changeRows(limited, THREADS, (_row, index) => index === 0, {
              payload: { limitRecovery: mark },
            }),
          );
          const b = yield* makePc("limit");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              yield* bringIn(b, there);
              const waiting = ProjectionStore.ProjectionStoreV2.use((store) =>
                store.getLimitRecoveryCandidates({ now, autoResume: true, snooze: true }),
              ).pipe(Effect.map((found) => found.map(({ id }) => id)));
              assert.deepEqual(yield* waiting, []);
              // The user of this PC said it shall go on: the same state from the cloud leaves that.
              yield* changeThread(mainThreadId, { limitRecovery: { autoResume: true } });
              const own = yield* waiting;
              const renamed = repack(
                there,
                changeRows(there.package, THREADS, (_row, index) => index === 0, {
                  payload: { title: "Renamed", updatedAt: "2099-01-01T00:00:00.000Z" },
                }),
              );
              assert.isAbove((yield* bringIn(b, renamed, { base: there })).rows, 0);
              assert.equal((yield* shellOf(mainThreadId))!.title, "Renamed");
              assert.deepEqual(yield* waiting, own);
              const { limitRecovery } = (yield* projectionOf(mainThreadId)).thread;
              assert.isTrue(limitRecovery!.autoResume);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "the first message goes through without the session, also after a restart of the server",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const b = yield* makePc("no-session");
          yield* onPc(b, addProject(b).pipe(Effect.andThen(bringIn(b, main))));
          yield* onPc(
            b,
            Effect.gen(function* () {
              const thread = yield* send(mainThreadId, "First here.");
              assert.equal(thread.runs.at(-1)!.status, "completed");
              assert.equal((yield* send(mainThreadId, "Second.")).runs.at(-1)!.status, "completed");
            }),
            { recoverOnStartup: true },
          );
          assert.lengthOf(b.claude.prompts, 2);
          hasHistory(b.claude.prompts[0]!.text);
          assert.equal(b.claude.prompts[1]!.text, "Second.");
        }),
      60_000,
    );

    it.effect(
      "the next turn has a snapshot also when a turn of the same number was here before",
      () =>
        Effect.gen(function* () {
          const { pc, base } = yield* makeOwner("same-number");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const gone = (yield* send(mainThreadId, "This one goes.")).runs.at(-1)!;
              assert.isNotNull(gone.checkpointId);
              yield* bringIn(pc, base, { base: yield* takeOut(pc) });
              assert.isFalse(
                (yield* projectionOf(mainThreadId)).runs.some(({ id }) => id === gone.id),
              );
              const { runs, checkpoints } = yield* send(mainThreadId, "This one stays.");
              const last = runs.at(-1)!;
              assert.equal(last.id, gone.id);
              assert.isNotNull(last.checkpointId);
              const own = checkpoints.find(({ id }) => id === last.checkpointId)!;
              assert.equal(own.status, "ready");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a snapshot counts only for the turn it was taken of",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("snapshot-b", "From PC B.");
          const { pc } = yield* makeOwner("snapshot-a");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const statusOf = (turn: number) =>
                Effect.map(projectionOf(mainThreadId), ({ runs, checkpoints }) => {
                  const { checkpointId } = runs.find(({ ordinal }) => ordinal === turn)!;
                  return checkpoints.find(({ id }) => id === checkpointId)!;
                });
              yield* send(mainThreadId, "From PC A.");
              const own = yield* statusOf(3);
              assert.equal(own.status, "ready");
              const before = yield* takeOut(pc);
              // Another turn of the same number.
              yield* bringIn(pc, next, { base: before });
              assert.equal((yield* statusOf(3)).status, "missing");
              yield* bringIn(pc, before, { base: next });
              yield* send(mainThreadId, "One more.");
              const four = yield* takeOut(pc);
              const { scopeId, id } = yield* statusOf(3);
              yield* run(mainThreadId, {
                type: "checkpoint.rollback",
                commandId: nextCommandId(),
                threadId: mainThreadId,
                scopeId,
                checkpointId: id,
                restoreFiles: false,
              });
              yield* effectsDone;
              assert.equal((yield* statusOf(4)).status, "stale");
              // Taking the turn back took its snapshot, and the other PC still has the turn.
              yield* bringIn(pc, four, { base: yield* takeOut(pc) });
              assert.equal((yield* statusOf(4)).status, "missing");
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a copy is also made of a thread with a side chat T3 Code has cleared away",
      () =>
        Effect.gen(function* () {
          const { pc, base } = yield* makeOwner("cleared-copy");
          const sideChat = ThreadId.make("thread:cloud-sync-cleared");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const { runs } = yield* projectionOf(mainThreadId);
              yield* forkFrom(sideChat, runs[0]!.id, true);
              // The other PC does not know it, and has to be told.
              const kept = yield* bringIn(pc, base, { base: yield* takeOut(pc) });
              assert.deepEqual([kept.onlyHere, kept.same], [[sideChat], false]);
              yield* deleteThread(sideChat);
              const own = yield* takeOut(pc);
              const attempts = `${PROJECTION}run_attempts`;
              const left = own.package.get(attempts)!.find((row) => row.thread_id === sideChat)!;
              assert.isFalse(
                own.package.get(`${PROJECTION}runs`)!.some((row) => row.run_id === left.run_id),
              );
              const { threadId } = yield* bringIn(pc, own, { copy: { title: "The copy" } });
              const copy = yield* takeOut(pc, threadId);
              assert.deepEqual(
                copy.package.get(attempts)!.filter((row) => row.run_id === left.run_id),
                [],
              );
              assert.equal((yield* takeOut(pc)).fingerprint, own.fingerprint);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "20,000 rows are written in one go without holding up the server",
      () =>
        Effect.gen(function* () {
          const { main } = yield* Cloud;
          const items = `${PROJECTION}turn_items`;
          const positions = "orchestration_v2_turn_item_positions";
          const model = main.package.get(items)!.find((row) => row.type === "assistant_message")!;
          const place = main.package
            .get(positions)!
            .find((row) => row.turn_item_id === model.turn_item_id)!;
          const many = Array.from({ length: 10_000 }, (_, index) => {
            const id = `turn-item:many:${index}`;
            const ordinal = 1_000 + index;
            return {
              item: {
                ...model,
                turn_item_id: id,
                ordinal,
                payload_json: JSON.stringify({
                  ...json(model.payload_json),
                  id,
                  ordinal,
                  text: `Answer ${index} `.repeat(20),
                }),
              },
              place: { ...place, turn_item_id: id, ordinal },
            };
          });
          const large = repack(
            main,
            new Map(main.package)
              .set(items, [...main.package.get(items)!, ...many.map(({ item }) => item)])
              .set(positions, [
                ...main.package.get(positions)!,
                ...many.map((entry) => entry.place),
              ]),
          );
          const { pc, base } = yield* makeOwner("large");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              let longest = 0;
              let last = performance.now();
              const timer = setInterval(() => {
                const now = performance.now();
                longest = Math.max(longest, now - last);
                last = now;
              }, 1);
              const start = performance.now();
              let quietAt = 0;
              const { rows } = yield* bringIn(pc, large, {
                base,
                onStep: (step) =>
                  Effect.sync(() => {
                    if (step === "quiet") quietAt = performance.now();
                  }),
              }).pipe(Effect.ensuring(Effect.sync(() => clearInterval(timer))));
              const end = performance.now();
              yield* Effect.logInfo(
                `import: ${rows} rows, ${Math.round(end - start)} ms, of that ${Math.round(end - quietAt)} ms locked, longest stretch ${Math.round(longest)} ms`,
              );
              assert.equal(rows, 20_000);
              assert.isBelow(longest, 250);
              assert.equal((yield* takeOut(pc)).fingerprint, large.fingerprint);
            }),
          );
        }),
      60_000,
    );
  },
);

// The silent runs belong to the process, where the PCs of the tests above are all at once.
it.layer(layerCloud, { excludeTestServices: true, timeout: "60 seconds" })(
  "the phone after an import of Cloud Sync",
  (it) => {
    it.effect(
      "a write that fails halfway leaves nothing behind",
      () =>
        Effect.gen(function* () {
          // The one below knows this run by its id.
          const own = "run:cloud-sync:halfway";
          const { next: theirs } = yield* goOn("halfway-b", "From PC B.");
          const run = theirs.package.get(`${PROJECTION}runs`)!.find((row) => row.ordinal === 3)!;
          const next = repack(
            theirs,
            replaceIds(theirs.package, new Map([[String(run.run_id), own]])),
          );
          const { pc, base } = yield* makeOwner("halfway-a");
          yield* onPc(
            pc,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`
                CREATE TRIGGER full_disk BEFORE INSERT ON orchestration_v2_turn_item_positions
                BEGIN SELECT RAISE(ABORT, 'full'); END
              `;
              const before = yield* allRows;
              assert.isTrue(Exit.isFailure(yield* Effect.exit(bringIn(pc, next, { base }))));
              assert.deepEqual(yield* allRows, before);
              yield* sql`DROP TRIGGER full_disk`;
              // The very last thing that is written. The run it brought has not come, so one that
              // is made here gets the same id and is news for the phone.
              yield* sql`
                CREATE TRIGGER full_disk BEFORE INSERT ON orchestration_events
                BEGIN SELECT RAISE(ABORT, 'full'); END
              `;
              assert.isTrue(Exit.isFailure(yield* Effect.exit(bringIn(pc, next, { base }))));
              assert.deepEqual(yield* allRows, before);
              assert.isFalse(voidSyncIsMuted(mainThreadId, own));
              yield* sql`DROP TRIGGER full_disk`;
              assert.isTrue((yield* bringIn(pc, next, { base })).same);
              assert.isTrue(voidSyncIsMuted(mainThreadId, own));
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a run from another PC is not told to the phone again, and the next one here is",
      () =>
        Effect.gen(function* () {
          const { next } = yield* goOn("phone-b", "From PC B.");
          const { pc: a, base } = yield* makeOwner("phone-a");
          // The run ended while PC A was on.
          const late = repack(
            next,
            changeRows(next.package, `${PROJECTION}runs`, (row) => row.ordinal === 3, {
              columns: { completed_at: "2099-01-01T00:00:00.000Z" },
              payload: { completedAt: "2099-01-01T00:00:00.000Z" },
            }),
          );
          yield* onPc(
            a,
            Effect.gen(function* () {
              const sent = yield* startRelay;
              yield* bringIn(a, late, { base });
              yield* Effect.sleep("6 seconds");
              yield* Orchestrator.OrchestratorV2.use((orchestrator) =>
                orchestrator.dispatch({
                  type: "thread.metadata.update",
                  commandId: nextCommandId(),
                  threadId: mainThreadId,
                  title: "Renamed here",
                }),
              );
              yield* Effect.sleep("6 seconds");
              assert.deepEqual(sent, []);
              yield* send(mainThreadId, "From PC A.");
              yield* Effect.sleep("100 millis").pipe(
                Effect.repeat({ until: () => sent.includes("main completed"), times: 250 }),
              );
              assert.include(sent, "main completed");
              // Without the run from there the next one here has its number, and it is news as well.
              yield* bringIn(a, base, { base: yield* takeOut(a) });
              yield* Effect.sleep("6 seconds");
              sent.length = 0;
              yield* send(mainThreadId, "Also from PC A.");
              yield* Effect.sleep("100 millis").pipe(
                Effect.repeat({ until: () => sent.includes("main completed"), times: 250 }),
              );
              assert.include(sent, "main completed");
            }),
          );
        }),
      90_000,
    );
  },
);

const maxSequence = Effect.flatMap(
  SqlClient.SqlClient,
  (sql) => sql<{ readonly last: number }>`SELECT MAX(sequence) AS last FROM orchestration_events`,
).pipe(Effect.map(([row]) => row!.last));

const messageAt = (from: Exported, turn: number) =>
  json(
    from.package
      .get(`${PROJECTION}runs`)!
      .find((row) => row.thread_id === mainThreadId && row.ordinal === turn)!.payload_json,
  ).userMessageId;

const forkFrom = (threadId: ThreadId, runId: RunId, sideChat = false) =>
  run(
    threadId,
    {
      type: "thread.fork",
      createdBy: "user",
      creationSource: "web",
      commandId: nextCommandId(),
      sourceThreadId: mainThreadId,
      targetThreadId: threadId,
      sourcePoint: { type: "run", runId },
      title: "A fork",
      sideChat,
    },
    sendMessage(threadId, "In the fork."),
  );

/** No id of the package is left in the copy, and all that name the same thing have the same new one. */
const hasNewIds = Effect.fn("hasNewIds")(function* (
  before: Exported,
  after: Exported,
  files: ReadonlyMap<string, string>,
) {
  const ids = new Map<string, string>(files);
  for (const [table, , key] of TABLES) {
    const old = before.package.get(table)!;
    const copied = after.package.get(table)!;
    assert.lengthOf(copied, old.length, table);
    for (const [index, row] of old.entries()) {
      const id = String(row[key]);
      const next = String(copied[index]![key]);
      assert.notEqual(next, id);
      assert.equal(ids.get(id) ?? next, next);
      ids.set(id, next);
    }
  }
  assert.equal(new Set(ids.values()).size, ids.size);
  const [oldSessions, newSessions] = [before, after].map(({ package: rows }) => nativeIds(rows));
  assert.lengthOf(newSessions!, oldSessions!.length);
  assert.isTrue(newSessions!.every((id) => !oldSessions!.includes(id)));
  // Answers quote ids. Text is never touched.
  const texts = new Set(["text", "title", "output", "input", "result", "prompt", "search_text"]);
  const bare = (value: unknown, key = ""): unknown => {
    if (texts.has(key)) return null;
    if (Array.isArray(value)) return value.map((entry) => bare(entry, key));
    if (!isRecord(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([inner, entry]) => [
        inner,
        bare(
          inner.endsWith("_json") && typeof entry === "string" ? JSON.parse(entry) : entry,
          inner,
        ),
      ]),
    );
  };
  for (const [table, rows] of after.package) {
    const text = JSON.stringify(rows.map((row) => bare(row)));
    for (const id of [...ids.keys(), ...oldSessions!]) {
      assert.notInclude(text, JSON.stringify(id), table);
      assert.notInclude(text, encodeURIComponent(id), table);
    }
  }
  // T3 Code works out the name of a snapshot from the id of its scope.
  for (const [index, row] of after.package.get(`${PROJECTION}checkpoints`)!.entries()) {
    const { ref, scopeId, ordinalWithinScope } = json(row.payload_json);
    assert.equal(
      ref,
      yield* CheckpointService.checkpointRefForScopeOrdinal({
        scopeId: scopeId as never,
        ordinalWithinScope: Number(ordinalWithinScope),
      }),
    );
    assert.notEqual(ref, payloadOf(before.package, "checkpoints", index).ref);
  }
});
