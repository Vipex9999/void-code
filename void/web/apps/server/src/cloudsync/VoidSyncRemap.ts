/**
 * New ids for a package that has to stand beside the thread it belongs to: both PCs went on with it,
 * so the one here stays and the other one comes as a thread of its own.
 *
 * Every id is worked out from the version of the package, so the same version gives the same copy
 * when it is written again. T3 Code builds many ids out of others and builds some of them once more
 * later, from the ones in the database. So an id keeps its form, and only the ids in it are new.
 *
 * Only values that are an id as a whole are replaced, and never what somebody wrote or a tool said.
 */
import { CheckpointScopeId, ProviderInstanceId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as NodeCrypto from "node:crypto";

import {
  createDeterministicAttachmentId,
  parseAttachmentFileExtension,
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import { checkpointRefForScopeOrdinal } from "../orchestration-v2/CheckpointService.ts";
import {
  VOID_SYNC_CHECKPOINTS,
  VOID_SYNC_PROVIDER_THREADS,
  VOID_SYNC_TABLES,
  VOID_SYNC_THREADS,
  VOID_SYNC_TRANSFERS,
  type VoidSyncRow,
} from "./VoidSyncTables.ts";

export type VoidSyncRows = ReadonlyMap<string, ReadonlyArray<VoidSyncRow>>;
type Json = Record<string, unknown>;

/** What of a version the new ids of its copy come from. */
export interface VoidSyncVersion {
  readonly fingerprint: string;
  readonly threadIds: ReadonlyArray<string>;
  readonly sessions: ReadonlyArray<{ readonly nativeId: string }>;
}

export interface VoidSyncRemapOptions {
  readonly rows: VoidSyncRows;
  /** Give the package new ids and this title. Left out, only `sources` are followed. */
  readonly copy?: VoidSyncVersion & {
    readonly title: string;
    readonly attachments: ReadonlyArray<string>;
  };
  /**
   * Versions of threads this one was forked from that are here only as copies. The fork shows
   * their history, so it has to name the copies.
   */
  readonly sources?: ReadonlyArray<VoidSyncVersion>;
}

export interface VoidSyncRemap {
  /** Old and new id of everything that has a new one. */
  readonly ids: ReadonlyMap<string, string>;
  /** Of `ids` the files in the attachments folder. */
  readonly attachments: ReadonlyMap<string, string>;
  readonly row: (table: string, row: VoidSyncRow) => VoidSyncRow;
  /** The id a message has in the copy that a turn of a source is shown from, by the turn's old id. */
  readonly messageOf: (runId: string, messageId: string) => string | null;
}

/** What somebody wrote, or what is only shown. */
const TEXT = new Set([
  "text",
  "title",
  "prompt",
  "result",
  "markdown",
  "message",
  "detail",
  "summary",
  "summaryText",
  "explanation",
  "feedback",
  "label",
  "name",
  "url",
  "diffStr",
  "oldStr",
  "newStr",
  "search_text",
  "server",
  "tool",
]);
/** What a tool was given and what it answered. The user's page finds the files of an answer in it. */
const TOOL = new Set(["input", "output"]);
/** Where a thread stands in the sidebar. A copy is for the user to see, so it starts there. */
const PLACE = [
  "archivedAt",
  "settledOverride",
  "settledAt",
  "unsettledAt",
  "snoozedUntil",
  "snoozedAt",
  "pinnedAt",
  "pinOrderKey",
  "activeOrderKey",
  "activeOrderAt",
];

const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const parse = (row: VoidSyncRow): Json => JSON.parse(String(row.payload_json)) as Json;

const hash = (...parts: ReadonlyArray<string>) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const newSession = (seed: string, id: string) => {
  const hex = hash("session", seed, id);
  const variant = "89ab"[Number.parseInt(hex[16]!, 16) % 4];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const decode = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** The new ids of one version. `known` holds every id that may be a part of another one. */
const makeNamer = (seed: string, sessions: ReadonlySet<string>, known: ReadonlySet<string>) => {
  const made = new Map<string, string>();
  const parts = (id: string): string | null => {
    let changed = false;
    const next = id.split(":").map((part) => {
      const inner = decode(part);
      const replaced =
        inner !== id && known.has(inner) ? name(inner) : inner.includes(":") ? parts(inner) : null;
      if (replaced === null) return part;
      changed = true;
      return encodeURIComponent(replaced);
    });
    return changed ? next.join(":") : null;
  };
  const name = (id: string): string => {
    const before = made.get(id);
    if (before !== undefined) return before;
    const own = `cloud-sync:${hash("id", seed, id).slice(0, 32)}`;
    // A task's thread is one by its beginning. Its end is hashed: what an id is made of can be long,
    // and the names of attachments only hold the first part of a thread's.
    const prefix = IdAllocator.isDelegatedTaskThread(id as never)
      ? "thread:delegated-task:"
      : id.startsWith("thread:")
        ? "thread:"
        : undefined;
    const next = sessions.has(id)
      ? newSession(seed, id)
      : prefix !== undefined
        ? `${prefix}${prefix === "thread:" ? own : encodeURIComponent(own)}`
        : (parts(id) ?? `${id.includes(":") ? `${id.split(":", 1)[0]}:` : ""}${own}`);
    made.set(id, next);
    return next;
  };
  return name;
};

/** The points of its sources a package names: their threads and the runs a fork shows. */
const sourceIds = (rows: VoidSyncRows) => {
  const ids = new Map<string, Set<string>>();
  const add = (threadId: unknown, ...named: ReadonlyArray<unknown>) => {
    if (typeof threadId !== "string") return;
    const found = ids.get(threadId) ?? new Set([threadId]);
    for (const id of named) if (typeof id === "string") found.add(id);
    ids.set(threadId, found);
  };
  for (const row of rows.get(VOID_SYNC_THREADS) ?? []) {
    const { forkedFrom } = parse(row);
    if (!isJson(forkedFrom)) continue;
    const shown: unknown =
      typeof row.fork_run_ids_json === "string" ? JSON.parse(row.fork_run_ids_json) : [];
    add(forkedFrom.threadId, forkedFrom.runId, ...(Array.isArray(shown) ? shown : []));
  }
  for (const row of rows.get(VOID_SYNC_TRANSFERS) ?? []) {
    const { sourceThreadId, sourcePoint, basePoint } = parse(row);
    for (const point of [sourcePoint, basePoint]) {
      if (isJson(point)) add(point.threadId ?? sourceThreadId, point.runId);
    }
    add(sourceThreadId);
  }
  return ids;
};

export const makeVoidSyncRemap = Effect.fn("VoidSyncRemap.make")(function* (
  options: VoidSyncRemapOptions,
) {
  const { rows, copy } = options;
  const ids = new Map<string, string>();
  const attachments = new Map<string, string>();
  const refs = new Map<string, string>();
  const namers = new Map<string, (id: string) => string>();

  // A side chat names the thread it is in, which is no source: that one keeps its name.
  const own = new Set((rows.get(VOID_SYNC_THREADS) ?? []).map((row) => row.thread_id));
  for (const version of options.sources ?? []) {
    const sessions = new Set(version.sessions.map(({ nativeId }) => nativeId));
    const name = makeNamer(
      version.fingerprint,
      sessions,
      new Set([...version.threadIds, ...sessions]),
    );
    const theirs = new Set(version.threadIds);
    for (const [threadId, named] of sourceIds(rows)) {
      if (!theirs.has(threadId) || own.has(threadId)) continue;
      for (const id of named) {
        ids.set(id, name(id));
        namers.set(id, name);
      }
    }
  }

  if (copy !== undefined) {
    const sessions = new Set(copy.sessions.map(({ nativeId }) => nativeId));
    const known = new Set([...copy.threadIds, ...sessions]);
    const gone = new Set(
      (rows.get(VOID_SYNC_THREADS) ?? []).flatMap((row) =>
        row.deleted_at === null ? [] : [row.thread_id],
      ),
    );
    for (const { table, thread, key, fields } of VOID_SYNC_TABLES) {
      if (fields === undefined) continue;
      for (const row of rows.get(table) ?? []) {
        known.add(String(row[key[0]!]));
        if (!gone.has(row[thread])) continue;
        // T3 Code clears away the turns of a deleted thread, but not all that names them.
        for (const column of ["run_id", "node_id", "root_node_id"]) {
          if (typeof row[column] === "string") known.add(row[column]);
        }
      }
    }
    for (const row of rows.get(VOID_SYNC_PROVIDER_THREADS) ?? []) {
      const id = row.provider_session_id;
      // An agent that serves all its threads in one session keeps it: it is no part of the thread.
      const shared = IdAllocator.derive.providerSession({
        providerInstanceId: ProviderInstanceId.make(String(row.provider_instance_id)),
      });
      if (typeof id === "string" && id !== shared) known.add(id);
    }
    const name = makeNamer(copy.fingerprint, sessions, known);
    for (const id of known) ids.set(id, name(id));

    const segments = new Map(
      copy.threadIds.map((id) => [toSafeThreadAttachmentSegment(id), ids.get(id)!]),
    );
    for (const id of copy.attachments) {
      const owner =
        segments.get(parseThreadSegmentFromAttachmentId(id)) ?? ids.get(copy.threadIds[0]!)!;
      const extension = parseAttachmentFileExtension(id);
      const next = createDeterministicAttachmentId(owner, id);
      attachments.set(id, `${next}${extension === null ? "" : `-${extension}`}`);
    }
    for (const row of rows.get(VOID_SYNC_CHECKPOINTS) ?? []) {
      // With the old name, going back in the copy would delete the snapshot of the original.
      const ref = yield* checkpointRefForScopeOrdinal({
        scopeId: CheckpointScopeId.make(ids.get(String(row.scope_id)) ?? String(row.scope_id)),
        ordinalWithinScope: Number(row.ordinal_within_scope),
      });
      refs.set(String(row.checkpoint_id), ref);
    }
  }

  const replaceFiles = (value: unknown): unknown => {
    if (typeof value === "string") {
      const file = attachments.get(value);
      if (file !== undefined) return file;
      // Tools answer with JSON inside of a text.
      if (!/^\s*[[{]/.test(value) || !value.includes("-")) return value;
      try {
        const before: unknown = JSON.parse(value);
        const text = JSON.stringify(before);
        const next = JSON.stringify(replaceFiles(before));
        return next === text ? value : next;
      } catch {
        return value;
      }
    }
    if (Array.isArray(value)) return value.map(replaceFiles);
    if (!isJson(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, replaceFiles(inner)]),
    );
  };
  const replace = (value: unknown, key: string): unknown => {
    if (typeof value === "string") {
      return TEXT.has(key) ? value : (ids.get(value) ?? attachments.get(value) ?? value);
    }
    if (Array.isArray(value)) return value.map((entry) => replace(entry, key));
    if (!isJson(value)) return value;
    return Object.fromEntries(
      Object.entries(value).map(([inner, entry]) => [
        inner,
        TOOL.has(inner) ? replaceFiles(entry) : replace(entry, inner),
      ]),
    );
  };

  const row = (table: string, before: VoidSyncRow): VoidSyncRow => {
    if (ids.size === 0) return before;
    const next: Json = {};
    for (const [column, value] of Object.entries(before)) {
      next[column] =
        column.endsWith("_json") && typeof value === "string"
          ? JSON.stringify(replace(JSON.parse(value), ""))
          : replace(value, column);
    }
    if (copy === undefined) return next;
    if (table === VOID_SYNC_CHECKPOINTS) {
      const ref = refs.get(String(before.checkpoint_id));
      next.payload_json = JSON.stringify({ ...parse(next), ref });
    } else if (table === VOID_SYNC_THREADS && before.thread_id === copy.threadIds[0]) {
      const payload = parse(next);
      for (const field of PLACE) if (field in payload) payload[field] = null;
      next.payload_json = JSON.stringify({ ...payload, title: copy.title, titleRenamed: true });
      next.title = copy.title;
      next.archived_at = null;
    }
    return next;
  };

  return {
    ids,
    attachments,
    row,
    messageOf: (runId, messageId) => namers.get(runId)?.(messageId) ?? null,
  } satisfies VoidSyncRemap;
});
