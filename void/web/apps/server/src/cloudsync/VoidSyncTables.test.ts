/**
 * The lists of Cloud Sync against a freshly migrated database and T3 Code's contracts. A table or
 * field nobody decided about fails here, before it is missing in somebody's cloud.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  OrchestrationV2AppThreadJson,
  OrchestrationV2CheckpointJson,
  OrchestrationV2CheckpointScopeJson,
  OrchestrationV2ContextHandoffJson,
  OrchestrationV2ContextTransferJson,
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2ExecutionNodeJson,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProviderFailure,
  OrchestrationV2ProviderThreadJson,
  OrchestrationV2ProviderTurnJson,
  OrchestrationV2RunAttemptJson,
  OrchestrationV2RunJson,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2SubagentJson,
  OrchestrationV2TurnItemJson,
  ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  VOID_SYNC_FAILURE,
  VOID_SYNC_MARK,
  VOID_SYNC_NEVER,
  VOID_SYNC_PROJECT_COLUMNS,
  VOID_SYNC_PROJECTS,
  VOID_SYNC_PULL_REQUEST,
  VOID_SYNC_REBUILT,
  VOID_SYNC_SCHEMA,
  VOID_SYNC_TABLES,
  VOID_SYNC_THREADS,
  VOID_SYNC_UPGRADES,
  voidSyncCleanRow,
  voidSyncContent,
  type VoidSyncRow,
  type VoidSyncRowContext,
} from "./VoidSyncTables.ts";

const V2 = "orchestration_v2_projection_";
const PLACES = [
  ...VOID_SYNC_TABLES.map(({ table }) => table),
  VOID_SYNC_PROJECTS,
  ...VOID_SYNC_REBUILT,
  ...VOID_SYNC_NEVER,
];

const tablesOf = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
  `;
  return rows.map(({ name }) => name);
});
const columnsOf = Effect.fn("columnsOf")(function* (table: string) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly name: string; readonly pk: number }>`
    SELECT name, pk FROM pragma_table_info(${table})
  `;
});
/** Tables that are in no list, or in more than one, and lists that name what is not there. */
const undecided = (tables: ReadonlyArray<string>) => [
  ...tables.filter((table) => PLACES.filter((name) => name === table).length !== 1),
  ...PLACES.filter((name) => !tables.includes(name)),
];

/** Says only what is wrong: some of these lists are long. */
const sameNames = (decided: ReadonlyArray<string>, known: ReadonlyArray<string>, what: string) =>
  assert.deepEqual(
    {
      undecided: known.filter((name) => !decided.includes(name)),
      unknown: decided.filter((name) => !known.includes(name)),
      twice: decided.filter((name, index) => decided.indexOf(name) !== index),
    },
    { undecided: [], unknown: [], twice: [] },
    what,
  );

interface Fields {
  readonly fields: Readonly<Record<string, unknown>>;
}
interface Members {
  readonly members: ReadonlyArray<Fields>;
}
const PAYLOADS: Readonly<Record<string, Fields | Members>> = {
  threads: OrchestrationV2AppThreadJson,
  runs: OrchestrationV2RunJson,
  run_attempts: OrchestrationV2RunAttemptJson,
  nodes: OrchestrationV2ExecutionNodeJson,
  subagents: OrchestrationV2SubagentJson,
  provider_threads: OrchestrationV2ProviderThreadJson,
  provider_turns: OrchestrationV2ProviderTurnJson,
  runtime_requests: OrchestrationV2RuntimeRequestJson,
  messages: OrchestrationV2ConversationMessageJson,
  plans: OrchestrationV2PlanArtifact,
  turn_items: OrchestrationV2TurnItemJson,
  checkpoint_scopes: OrchestrationV2CheckpointScopeJson,
  checkpoints: OrchestrationV2CheckpointJson,
  context_handoffs: OrchestrationV2ContextHandoffJson,
  context_transfers: OrchestrationV2ContextTransferJson,
};
const keysOf = (schema: Fields | Members): ReadonlyArray<string> => [
  ...new Set(
    "members" in schema
      ? schema.members.flatMap((member) => Object.keys(member.fields))
      : Object.keys(schema.fields),
  ),
];

const NONE: VoidSyncRowContext = { keepsFolder: false, limits: new Map() };
const row = (payload: Record<string, unknown>, more: VoidSyncRow = {}): VoidSyncRow => ({
  thread_id: "t1",
  ...more,
  payload_json: JSON.stringify(payload),
});
const clean = (table: string, payload: Record<string, unknown>, context = NONE) =>
  voidSyncCleanRow(table, row(payload), context).payload;

const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));

it.layer(layerDatabase)("the lists of Cloud Sync", (it) => {
  it.effect("hold every table of the database exactly once", () =>
    Effect.gen(function* () {
      const tables = yield* tablesOf;
      assert.isAbove(tables.length, 70);
      assert.deepEqual(undecided(tables), []);
      // The other lists are about threads too, so a table with a thread in it proves nothing.
      assert.deepEqual(undecided([...tables, "thread_notes"]), ["thread_notes"]);
      assert.deepEqual(undecided(tables.filter((name) => name !== VOID_SYNC_THREADS)), [
        VOID_SYNC_THREADS,
      ]);
    }),
  );

  it.effect("name every column of a table that travels, its key and the thread it belongs to", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const { table, columns, key, thread, fields } of VOID_SYNC_TABLES) {
        const stored = yield* columnsOf(table);
        sameNames(
          columns,
          stored.map(({ name }) => name),
          table,
        );
        assert.sameMembers(
          stored.filter(({ pk }) => pk > 0).map(({ name }) => name),
          [...key],
          table,
        );
        assert.include(columns, thread, table);
        assert.equal(fields !== undefined, columns.includes("payload_json"), table);
        // The order of the rows is their rowid. A table without one would need another.
        yield* sql`SELECT rowid FROM ${sql(table)} LIMIT 1`;
      }
      sameNames(
        [...VOID_SYNC_PROJECT_COLUMNS.travels, ...VOID_SYNC_PROJECT_COLUMNS.local],
        (yield* columnsOf(VOID_SYNC_PROJECTS)).map(({ name }) => name),
        VOID_SYNC_PROJECTS,
      );
    }),
  );

  it.effect("belong to the newest migration, or say what each later one does to older rows", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const later = yield* sql<{ readonly id: number }>`
        SELECT migration_id AS id FROM effect_sql_migrations WHERE migration_id >= ${VOID_SYNC_SCHEMA}
        ORDER BY migration_id
      `;
      assert.deepEqual(
        later.map(({ id }) => id),
        [VOID_SYNC_SCHEMA, ...VOID_SYNC_UPGRADES.keys()],
      );
    }),
  );

  it.effect("start with the thread, which the search index asks for", () =>
    Effect.sync(() => assert.equal(VOID_SYNC_TABLES[0]!.table, VOID_SYNC_THREADS)),
  );
});

describe("the fields of a row", () => {
  it("stand in exactly one list each, as the contracts name them", () => {
    const described: Array<string> = [];
    for (const { table, fields } of VOID_SYNC_TABLES) {
      if (fields === undefined) continue;
      const name = table.slice(V2.length);
      described.push(name);
      const decided = [...fields.counts, ...fields.travels, ...fields.local];
      sameNames(decided, keysOf(PAYLOADS[name]!), name);
    }
    assert.sameMembers(described, Object.keys(PAYLOADS));
    sameNames(
      [...VOID_SYNC_PULL_REQUEST.travels, ...VOID_SYNC_PULL_REQUEST.local],
      Object.keys(ThreadPullRequestLink.fields),
      "pullRequests",
    );
    sameNames(
      [...VOID_SYNC_FAILURE.travels, ...VOID_SYNC_FAILURE.local],
      Object.keys(OrchestrationV2ProviderFailure.fields),
      "failure",
    );
  });

  it("make a new version when they count and none when they do not", () => {
    for (const { table, fields } of VOID_SYNC_TABLES) {
      if (fields === undefined) {
        assert.isNull(voidSyncContent(table, { text: "x" }));
        continue;
      }
      const all = [...fields.counts, ...fields.travels, ...fields.local];
      const before = Object.fromEntries(all.map((field) => [field, "before"]));
      const content = voidSyncContent(table, before);
      assert.equal(content === null, fields.counts.length === 0, table);
      for (const field of all) {
        const same = voidSyncContent(table, { ...before, [field]: "after" }) === content;
        assert.equal(same, !fields.counts.includes(field), `${table} ${field}`);
      }
    }
  });

  it("say the same whatever order they are in and whether nothing is written or left out", () => {
    const items = `${V2}turn_items`;
    const content = voidSyncContent(items, { id: "i1", input: { a: 1, b: [{ c: 2, d: 3 }] } });
    assert.isNotNull(content);
    assert.equal(
      voidSyncContent(items, {
        title: null,
        input: { b: [{ d: 3, c: 2 }], a: 1, z: null },
        id: "i1",
      }),
      content,
    );
    // The order of a list is content, and so is which field a value is in.
    assert.notEqual(
      voidSyncContent(items, { id: "i1", input: { a: 1, b: [{ c: 3, d: 2 }] } }),
      content,
    );
    assert.notEqual(
      voidSyncContent(items, { id: "i1", output: { a: 1, b: [{ c: 2, d: 3 }] } }),
      content,
    );
    // Rows of two tables never pass for each other.
    assert.notEqual(
      voidSyncContent(`${V2}messages`, { id: "x", threadId: "t1" }),
      voidSyncContent(`${V2}turn_items`, { id: "x", threadId: "t1" }),
    );
  });
});

describe("a row that leaves this PC", () => {
  it("loses every field that belongs to this PC, and nothing else", () => {
    const neutral: Readonly<Record<string, unknown>> = {
      worktreePath: null,
      lastVisitedAt: null,
      pendingBackgroundTasks: [],
      status: "missing",
    };
    for (const { table, fields } of VOID_SYNC_TABLES) {
      if (fields === undefined) continue;
      // The one field that changes without belonging to this PC has its own test below.
      const kept = [...fields.counts, ...fields.travels].filter((name) => name !== "limitRecovery");
      const payload = Object.fromEntries([...kept, ...fields.local].map((name) => [name, "here"]));
      assert.deepEqual(
        clean(table, payload),
        Object.fromEntries([
          ...kept.map((name) => [name, "here"]),
          ...fields.local.flatMap((name) => (name in neutral ? [[name, neutral[name]]] : [])),
        ]),
        table,
      );
    }
  });

  it("stays the very same row when there is nothing to take out", () => {
    const same = row({ id: "m1", threadId: "t1", text: 'as "written"' });
    assert.strictEqual(voidSyncCleanRow(`${V2}messages`, same, NONE).row, same);
    const position = { thread_id: "t1", turn_item_id: "i1", ordinal: 4 };
    assert.deepEqual(voidSyncCleanRow("orchestration_v2_turn_item_positions", position, NONE), {
      row: position,
      payload: undefined,
    });
  });

  it("has no snapshot to go back to, in its column as well", () => {
    const stored = row({ id: "c1", status: "ready" }, { status: "ready", ref: "r" });
    const { row: cleaned } = voidSyncCleanRow(`${V2}checkpoints`, stored, NONE);
    assert.deepEqual(cleaned, {
      ...stored,
      ...row({ id: "c1", status: "missing" }),
      status: "missing",
    });
  });

  it("takes along no trace of having been brought in", () => {
    const thread = (nativeThreadRef: unknown) =>
      clean(`${V2}provider_threads`, { id: "p1", nativeThreadRef })?.nativeThreadRef;
    const ref = { driver: "claudeAgent", nativeId: "s1", strength: "strong" };
    assert.deepEqual(thread({ ...ref, fingerprint: VOID_SYNC_MARK }), ref);
    // One T3 Code wrote itself is not ours to take out.
    assert.deepEqual(thread({ ...ref, fingerprint: "f1" }), { ...ref, fingerprint: "f1" });
    assert.isNull(thread(null));
  });

  it("does not watch a pull request there as well", () => {
    const watched = { number: 7, snapshot: null, watch: { until: "merged" }, endedWatch: {} };
    const cleaned = clean(VOID_SYNC_THREADS, { id: "t1", pullRequests: [watched, "odd"] });
    assert.deepEqual(cleaned?.pullRequests, [{ number: 7, snapshot: null }, "odd"]);
  });

  it("keeps the link that confirms the user's account to itself", () => {
    const items = `${V2}turn_items`;
    const failure = { class: "permission_error", message: "Verify", code: "VALIDATION_REQUIRED" };
    const verificationUrl = "https://accounts.google.com/signin/continue?token=t";
    const failed = { id: "i1", type: "error", failure: { ...failure, verificationUrl } };
    assert.deepEqual(clean(items, failed), { ...failed, failure });
    // The failure of a link request is a text.
    const refused = row({ id: "i2", type: "link_request", failure: "offline" });
    assert.strictEqual(voidSyncCleanRow(items, refused, NONE).row, refused);
  });

  it("names its folder only when that travels along", () => {
    const thread = { id: "t1", worktreePath: "/home/a/thread" };
    assert.isNull(clean(VOID_SYNC_THREADS, thread)?.worktreePath);
    assert.equal(
      clean(VOID_SYNC_THREADS, thread, { ...NONE, keepsFolder: true })?.worktreePath,
      "/home/a/thread",
    );
    assert.isNull(
      clean(VOID_SYNC_THREADS, { id: "t1" }, { ...NONE, keepsFolder: true })?.worktreePath,
    );
  });

  it("is told not to go on by itself exactly when it hangs on the usage limit", () => {
    const own = { runId: "r0", resetAt: "2026-01-01T00:00:00.000Z", autoResume: true };
    const limit = { runId: "r1", resetAt: "2026-01-02T00:00:00.000Z" };
    const context = { ...NONE, limits: new Map([["t1", limit]]) };
    for (const thread of [{ id: "t1" }, { id: "t1", limitRecovery: own }]) {
      assert.deepEqual(clean(VOID_SYNC_THREADS, thread, context)?.limitRecovery, {
        ...limit,
        autoResume: false,
        snooze: false,
      });
      assert.notProperty(clean(VOID_SYNC_THREADS, thread)!, "limitRecovery");
    }
  });

  it("is refused when it is no row of T3 Code", () => {
    assert.throws(
      () => voidSyncCleanRow(VOID_SYNC_THREADS, { payload_json: "[]" }, NONE),
      /threads/,
    );
  });
});
