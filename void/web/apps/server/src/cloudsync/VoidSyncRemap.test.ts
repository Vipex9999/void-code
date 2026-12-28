/** The new ids of a copy, worked out from invented rows. That T3 Code goes on with them is in VoidSyncImport.test.ts. */
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { makeVoidSyncRemap, type VoidSyncRows } from "./VoidSyncRemap.ts";
import type { VoidSyncRow } from "./VoidSyncTables.ts";

const V2 = "orchestration_v2_projection_";
const THREAD = "thread:t1";
const TASK = "thread:delegated-task:command%3Ac1";
const RUN = `run:${encodeURIComponent(THREAD)}:ordinal:1`;
const SESSION = "0b8f1f0e-5d0c-4f0e-9a55-3d7d1f6f3c11";
const row = (columns: VoidSyncRow, payload: Record<string, unknown>): VoidSyncRow => ({
  ...columns,
  payload_json: JSON.stringify(payload),
});
const providerThread = (instance: string, session: string, nativeId: string) =>
  row(
    {
      provider_thread_id: `provider-thread:${nativeId}`,
      provider_instance_id: instance,
      provider_session_id: session,
    },
    { providerSessionId: session, nativeThreadRef: { nativeId } },
  );
const shared = IdAllocator.derive.providerSession({
  providerInstanceId: ProviderInstanceId.make("codex"),
});
const own = `provider-session:${encodeURIComponent(THREAD)}`;
const rows: VoidSyncRows = new Map([
  [
    `${V2}threads`,
    [
      row({ thread_id: THREAD }, { id: THREAD, title: "A", pinnedAt: "2026-01-01" }),
      row({ thread_id: TASK }, { id: TASK, title: "B", pinnedAt: "2026-01-01" }),
    ],
  ],
  [`${V2}runs`, [row({ run_id: RUN, thread_id: THREAD }, { id: RUN, threadId: THREAD })]],
  [
    `${V2}messages`,
    [
      row(
        { message_id: "message:1", thread_id: THREAD },
        { id: "message:1", runId: RUN, text: RUN, attachments: [{ id: "picture-1" }] },
      ),
    ],
  ],
  [
    `${V2}provider_threads`,
    [providerThread("codex", shared, "native-1"), providerThread("claudeAgent", own, SESSION)],
  ],
]);
const version = {
  fingerprint: "f1",
  threadIds: [THREAD, TASK],
  sessions: [{ nativeId: SESSION }, { nativeId: "native-1" }],
};
const copy = { ...version, title: "A (other PC)", attachments: ["picture-1"] };
const payload = (found: VoidSyncRow) =>
  JSON.parse(String(found.payload_json)) as Record<string, any>;

it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layer))("new ids for a copy", (it) => {
  it.effect("are the same for the same version, and others for another one", () =>
    Effect.gen(function* () {
      const { ids } = yield* makeVoidSyncRemap({ rows, copy });
      assert.deepEqual((yield* makeVoidSyncRemap({ rows, copy })).ids, ids);
      const next = yield* makeVoidSyncRemap({ rows, copy: { ...copy, fingerprint: "f2" } });
      assert.sameMembers([...next.ids.keys()], [...ids.keys()]);
      for (const [id, name] of next.ids) assert.notEqual(name, ids.get(id));
    }),
  );

  it.effect("keep their form, so T3 Code reads them as what they are", () =>
    Effect.gen(function* () {
      const { ids } = yield* makeVoidSyncRemap({ rows, copy });
      const thread = ids.get(THREAD)!;
      assert.isTrue(thread.startsWith("thread:"));
      assert.isFalse(IdAllocator.isDelegatedTaskThread(thread as never));
      assert.isTrue(IdAllocator.isDelegatedTaskThread(ids.get(TASK) as never));
      // Worked out once more from the thread, a run has the same id again.
      assert.equal(ids.get(RUN), `run:${encodeURIComponent(thread)}:ordinal:1`);
      assert.match(ids.get(SESSION)!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-/);
    }),
  );

  it.effect("leave the session all of Codex' threads share, and what somebody wrote", () =>
    Effect.gen(function* () {
      const remap = yield* makeVoidSyncRemap({ rows, copy });
      const all = (table: string) =>
        rows.get(`${V2}${table}`)!.map((entry) => remap.row(`${V2}${table}`, entry));
      const [codex, claude] = all("provider_threads");
      assert.isFalse(remap.ids.has(shared));
      assert.equal(codex!.provider_session_id, shared);
      assert.equal(payload(codex!).providerSessionId, shared);
      assert.notEqual(payload(codex!).nativeThreadRef.nativeId, "native-1");
      assert.equal(claude!.provider_session_id, remap.ids.get(own));
      assert.equal(payload(claude!).nativeThreadRef.nativeId, remap.ids.get(SESSION));

      const [message] = all("messages");
      assert.equal(payload(message!).text, RUN);
      assert.equal(payload(message!).runId, remap.ids.get(RUN));
      assert.equal(payload(message!).attachments[0].id, remap.attachments.get("picture-1"));

      // Only the thread itself is new to the user and gets the other title.
      const [thread, task] = all("threads").map(payload);
      assert.deepInclude(thread, { title: "A (other PC)", pinnedAt: null });
      assert.deepInclude(task, { title: "B", pinnedAt: "2026-01-01" });
    }),
  );

  it.effect("are given to a fork only where it names a source that is here as a copy", () =>
    Effect.gen(function* () {
      const { ids } = yield* makeVoidSyncRemap({ rows, copy });
      const table = `${V2}threads`;
      const fork = row(
        { thread_id: "thread:f", fork_run_ids_json: JSON.stringify([RUN]) },
        { id: "thread:f", forkedFrom: { type: "run", threadId: THREAD, runId: RUN } },
      );
      const forked: VoidSyncRows = new Map([[table, [fork]]]);
      const none = yield* makeVoidSyncRemap({ rows: forked });
      assert.strictEqual(none.row(table, fork), fork);
      const other = { ...version, threadIds: ["thread:other"] };
      assert.strictEqual(
        (yield* makeVoidSyncRemap({ rows: forked, sources: [other] })).row(table, fork),
        fork,
      );
      const next = (yield* makeVoidSyncRemap({ rows: forked, sources: [version] })).row(
        table,
        fork,
      );
      assert.equal(next.thread_id, "thread:f");
      assert.deepEqual(JSON.parse(String(next.fork_run_ids_json)), [ids.get(RUN)]);
      assert.deepEqual(payload(next).forkedFrom, {
        type: "run",
        threadId: ids.get(THREAD),
        runId: ids.get(RUN),
      });
    }),
  );
});
