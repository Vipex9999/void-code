/**
 * Writes a package of Cloud Sync into this PC's database.
 *
 * Nothing here is ever lost: when it is not certain that the thread here is the one the package goes
 * on from, nothing is written and the caller may bring the package in as a thread of its own.
 *
 * It happens in five steps, and the one that counts is a single transaction. Before it the thread is
 * as it was, after it the new state is there as a whole:
 *
 *  1. The package is checked, and lifted when it comes from an older database.
 *  2. The caller puts its files in place.
 *  3. The thread is locked, so no message can start a turn, and running sessions of it end.
 *  4. What differs is written, with one `thread.created` that makes every client load it anew.
 *  5. The caller puts the agent's session in place.
 */
import {
  EventId,
  OrchestrationV2AppThreadJson,
  OrchestrationV2CheckpointJson,
  OrchestrationV2CheckpointScopeJson,
  OrchestrationV2ContextHandoffJson,
  OrchestrationV2ContextTransferJson,
  OrchestrationV2ConversationMessageJson,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2StoredEvent,
  OrchestrationV2ExecutionNodeJson,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProviderThreadJson,
  OrchestrationV2ProviderTurnJson,
  OrchestrationV2RunAttemptJson,
  OrchestrationV2RunJson,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2SubagentJson,
  OrchestrationV2TurnItemJson,
  ProviderSessionId,
  ThreadId,
} from "@t3tools/contracts";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import {
  eachPage,
  makeFingerprint,
  membersOf,
  readRevision,
  threadNodes,
  unfinished,
  VOID_SYNC_SLICE_MS,
  voidSyncExport,
  type VoidSyncExport,
  type VoidSyncExportOptions,
  VoidSyncExportRefused,
  voidSyncPause,
} from "./VoidSyncExport.ts";
import { voidSyncMute } from "./VoidSyncMuted.ts";
import { makeVoidSyncRemap, type VoidSyncVersion } from "./VoidSyncRemap.ts";
import {
  VOID_SYNC_CHECKPOINTS,
  VOID_SYNC_MARK,
  VOID_SYNC_PROVIDER_THREADS,
  VOID_SYNC_PULL_REQUEST,
  VOID_SYNC_RUNS,
  VOID_SYNC_TABLES,
  VOID_SYNC_THREADS,
  VOID_SYNC_TRANSFERS,
  VOID_SYNC_TURN_ITEMS,
  VOID_SYNC_UPGRADES,
  voidSyncContent,
  voidSyncGuestRow,
  type VoidSyncRow,
  voidSyncStable,
  type VoidSyncTable,
  type VoidSyncUpgrade,
} from "./VoidSyncTables.ts";

type Json = Record<string, unknown>;
type Stored = ReadonlyArray<OrchestrationV2StoredEvent>;

export const VoidSyncImportRefusal = Schema.Literals([
  /** From a newer Void Code. This one has to be updated first. */
  "too_new",
  /** From an older database whose rows cannot be lifted: the other PC has to save once more. */
  "too_old",
  /** The package does not hold what its header says, or what no thread at rest has. */
  "damaged",
  /** The project it should go into is not here. */
  "project_missing",
  /** A fork whose source, or the turns of it that it shows, is not here. */
  "source_missing",
  /** The user deleted the thread here. */
  "deleted",
  /** Here it is a part of another thread. */
  "nested",
  /** Still in T3 Code's first format, whose messages are only fetched when it is opened. */
  "not_loaded",
  /** Somebody has it open, here or on a phone. */
  "viewed",
  /** Something runs, waits or is still to be delivered. */
  "busy",
  /** The thread here is not the one the package goes on from. */
  "changed",
  /** Something of the package is here already, as a part of another thread. */
  "taken",
]);

export class VoidSyncImportRefused extends Schema.TaggedError<VoidSyncImportRefused>()(
  "VoidSyncImportRefused",
  {
    threadId: Schema.String,
    reason: VoidSyncImportRefusal,
    detail: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return `Cloud Sync cannot bring in the thread ${this.threadId}: ${this.reason}${this.detail === null ? "" : ` (${this.detail})`}.`;
  }
}

/** What the package says about itself, as the export gave it. */
export type VoidSyncHeader = Pick<
  VoidSyncExport,
  | "threadId"
  | "schema"
  | "fingerprint"
  | "threadIds"
  | "needs"
  | "awaits"
  | "shown"
  | "rows"
  | "sessions"
  | "attachments"
  | "deleted"
>;

/** The steps, by what is done when each of them is over. */
export type VoidSyncImportStep = "checked" | "files" | "quiet" | "written" | "sessions";

/** The names the thread goes by here. For a copy they are not the ones in the package. */
export interface VoidSyncPlaced {
  readonly threadId: ThreadId;
  /** For every id of the package's threads the one here. */
  readonly threads: ReadonlyMap<string, string>;
  /** For every file of the package the one here, and nothing when all keep their names. */
  readonly attachments: ReadonlyMap<string, string>;
}

export interface VoidSyncImportOptions<E, R> {
  readonly header: VoidSyncHeader;
  /** The text of every section, in the order the export gave them. */
  readonly sections: Iterable<string>;
  /**
   * The project here a new thread goes into, and one that was deleted along with its project. Any
   * other that is here already stays where it is.
   */
  readonly projectId: string;
  /**
   * Writes the placeholders of a row as folders of this PC (`fromPackage` in lib/paths.mjs).
   * `known` is the row as it is here now.
   */
  readonly fromPackage: (
    table: string,
    row: VoidSyncRow,
    known: VoidSyncRow | undefined,
  ) => VoidSyncRow;
  /** As for an export of the thread here, to tell whether it is still what it was. */
  readonly place: VoidSyncExportOptions<E, R>["place"];
  /** The last version this PC and the cloud had in common, or null when there was none. */
  readonly base: Pick<VoidSyncExport, "fingerprint" | "revision" | "info"> | null;
  /** Bring back a thread that was deleted here: the user picked it. */
  readonly restoreDeleted?: boolean;
  /** Bring it in as a thread of its own with this title. Its session is not for it. */
  readonly copy?: { readonly title: string };
  /**
   * Versions of the source of this fork that are here only as copies.
   *
   * Two PCs give the next turn of a thread the same id, so nothing in the database tells whether a
   * turn of the source is the one the fork came from. The caller has to know it: where the source
   * stayed as it was here and the other version came as a copy, a fork from over there is of that copy.
   */
  readonly sources?: ReadonlyArray<VoidSyncVersion>;
  readonly placeFiles?: (placed: VoidSyncPlaced) => Effect.Effect<void, E, R>;
  /** Not called for a copy. A failure leaves the thread as it is: it goes on from its history. */
  readonly placeSessions?: (placed: VoidSyncPlaced) => Effect.Effect<void, E, R>;
  /** `result` from "written" on: whoever keeps it there knows what is here, whatever comes then. */
  readonly onStep?: (
    step: VoidSyncImportStep,
    result?: VoidSyncImport,
  ) => Effect.Effect<void, E, R>;
  readonly upgrades?: ReadonlyMap<number, VoidSyncUpgrade>;
}

export interface VoidSyncImport {
  readonly threadId: ThreadId;
  /** Rows that were new or different. With none the thread is untouched. */
  readonly rows: number;
  /** What an export of the thread would carry now, unless something happened to it since. */
  readonly revision: number;
  /** Subagents' threads and side chats that stay as they are here: in the package they are deleted. */
  readonly kept: ReadonlyArray<string>;
  /** The same the other way round: the user deleted them here. */
  readonly deletedHere: ReadonlyArray<string>;
  /** Those the package knows nothing of. The other PC has to hear of them. */
  readonly onlyHere: ReadonlyArray<string>;
  /** Threads the next message has to read that are not here yet. */
  readonly awaits: ReadonlyArray<string>;
  /** Whether the content is now that of the package. If not, an export tells what it is. */
  readonly same: boolean;
}

const PAYLOADS: Readonly<Record<string, Schema.Decoder<unknown>>> = {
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
/** Whether this T3 Code can read a payload of the table. */
const readable = new Map(
  Object.entries(PAYLOADS).map(([name, schema]) => [
    `orchestration_v2_projection_${name}`,
    Schema.decodeUnknownOption(schema),
  ]),
);
const isExportRefused = Schema.is(VoidSyncExportRefused);
const decodeThread = Schema.decodeUnknownEffect(OrchestrationV2AppThreadJson);

/** Turns the last of which T3 Code publishes. It is one of the last few by number. */
const MUTED_RUNS = 5;
const DETACH_TIMEOUT = "30 seconds";
/** Rows stored with one statement: many are faster, and all others wait while one runs. */
const BATCH_ROWS = 64;
const BATCH_LENGTH = 256 * 1024;
/** Sessions can still write what they leave behind after they were ended. */
const ATTEMPTS = 5;

const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const parse = (row: VoidSyncRow): Json => JSON.parse(String(row.payload_json)) as Json;
const say = (value: unknown) => JSON.stringify(voidSyncStable(value) ?? null);
const same = (one: unknown, other: unknown) => one === other || say(one) === say(other);

/** Goes through many rows and lets the server have its turn in between. */
const makeSlices = () => {
  let start = performance.now();
  return Effect.suspend(() => {
    if (performance.now() - start < VOID_SYNC_SLICE_MS) return Effect.void;
    return Effect.tap(voidSyncPause, () =>
      Effect.sync(() => {
        start = performance.now();
      }),
    );
  });
};

/** Which row of a thread's sidebar entry goes with which: they only make sense together. */
const TOGETHER = [
  ["title", "titleRenamed"],
  ["archivedAt"],
  ["pinnedAt", "pinOrderKey"],
  ["settledOverride", "settledAt", "unsettledAt"],
  ["snoozedUntil", "snoozedAt"],
  ["tags"],
  ["group"],
  ["branch"],
  ["activeOrderKey", "activeOrderAt"],
  ["runtimeMode"],
  ["interactionMode"],
  ["toolOverrides"],
  ["issues"],
  ["linkedPullRequest", "pullRequests", "branchPullRequest"],
  ["autoSettleDisabledAt"],
  ["lastTitleRegeneration"],
  ["lastSnoozeWakeAt"],
];

const takeFields = (next: Json, from: Json, fields: ReadonlyArray<string>) => {
  for (const field of fields) {
    if (Object.hasOwn(from, field)) next[field] = from[field];
    else delete next[field];
  }
};

/** Title, pin and the like are no content: what was changed since stays, else the newer one counts. */
const mergeThread = (next: Json, known: Json, info: Readonly<Json> | undefined): Json => {
  const time = (thread: Json) => Date.parse(String(thread.updatedAt)) || 0;
  const newerHere = time(known) > time(next);
  const merged = { ...next };
  for (const fields of TOGETHER) {
    const told = fields.filter((field) => info !== undefined && field in info);
    const changedHere = told.some((field) => !same(known[field], info![field]));
    const changedThere = told.some((field) => !same(next[field], info![field]));
    const here = told.length > 0 && changedHere !== changedThere ? changedHere : newerHere;
    if (here) takeFields(merged, known, fields);
  }
  // A worktree has its own branch checked out, and it is only here.
  if (known.worktreePath != null) takeFields(merged, known, ["branch"]);
  if (newerHere) merged.updatedAt = known.updatedAt;
  takeFields(merged, known, ["projectId"]);
  if (merged.limitRecovery === undefined || same(limitRun(known), limitRun(next))) {
    // Whether this PC goes on by itself after the limit is what the user said here.
    takeFields(merged, known, ["limitRecovery"]);
  }
  if (Array.isArray(merged.pullRequests) && Array.isArray(known.pullRequests)) {
    const watched = known.pullRequests.filter(isJson);
    merged.pullRequests = merged.pullRequests.map((link: unknown) => {
      if (!isJson(link)) return link;
      const own = watched.find((other) =>
        ["host", "repository", "number"].every((part) => same(other[part], link[part])),
      );
      if (own === undefined) return link;
      const kept = { ...link };
      takeFields(kept, own, VOID_SYNC_PULL_REQUEST.local);
      return kept;
    });
  }
  return merged;
};
const limitRun = (thread: Json) =>
  isJson(thread.limitRecovery) ? thread.limitRecovery.runId : undefined;

/** The columns of a thread that repeat its payload. T3 Code writes the rest anew with the event. */
const threadColumns = (payload: Json): VoidSyncRow => ({
  project_id: payload.projectId,
  title: payload.title,
  runtime_mode: payload.runtimeMode,
  interaction_mode: payload.interactionMode,
  updated_at: payload.updatedAt,
  archived_at: payload.archivedAt ?? null,
});

interface Merging {
  readonly threadId: string;
  readonly projectId: string;
  /** The project it was in is gone, and what it had there with it. */
  readonly moves: boolean;
  /** The last common state of the thread itself. Nothing is known of those below it. */
  readonly info: Readonly<Json> | undefined;
  readonly now: string;
  /** Turns the package holds as taken back. */
  readonly takenBack: ReadonlySet<string>;
  /** When the last turn ended that comes with the package, by thread. */
  readonly ended: ReadonlyMap<string, string>;
}

const later = (one: unknown, other: string | undefined) =>
  other !== undefined && !(typeof one === "string" && Date.parse(one) >= Date.parse(other))
    ? other
    : one;

/**
 * Whether the snapshot this PC has under this name is the one of the turn the row is about. It is
 * not when the turn was another one of the same number, and it is gone when that one was taken back.
 */
const hasSnapshot = (row: VoidSyncRow, known: VoidSyncRow, takenBack: ReadonlySet<string>) =>
  (known.status !== "stale" || takenBack.has(String(row.run_id))) &&
  (row.run_id === null || known.run_id === null || row.captured_at === known.captured_at);

/** A row of the package with what belongs to this PC. `known` is the row as it is here. */
const mergeRow = (
  { table, fields }: VoidSyncTable,
  row: VoidSyncRow,
  known: VoidSyncRow | undefined,
  { threadId, projectId, moves, info, now, takenBack, ended }: Merging,
): VoidSyncRow => {
  if (fields === undefined) return row;
  if (known === undefined && table !== VOID_SYNC_THREADS) return row;
  const payload = parse(row);
  if (known === undefined || (moves && table === VOID_SYNC_THREADS)) {
    // Without a time all that ever ended in it would light up as news, and the clock of the other
    // PC may be ahead of this one.
    const lastVisitedAt = later(now, ended.get(String(row.thread_id)));
    const next = { ...payload, projectId, lastVisitedAt };
    return { ...row, ...threadColumns(next), payload_json: JSON.stringify(next) };
  }
  const own = parse(known);
  let next = { ...payload };
  takeFields(next, own, fields.local);
  let columns: VoidSyncRow = {};
  if (table === VOID_SYNC_THREADS) {
    next = mergeThread(next, own, row.thread_id === threadId ? info : undefined);
    // What ended on the other PC was seen there: no dot, no sound and no notification for it here.
    next.lastVisitedAt = later(own.lastVisitedAt, ended.get(String(row.thread_id)));
    columns = {
      ...threadColumns(next),
      fork_run_ids_json: row.fork_run_ids_json ?? known.fork_run_ids_json,
    };
  } else if (table === VOID_SYNC_CHECKPOINTS) {
    if (!hasSnapshot(row, known, takenBack)) next.status = "missing";
    columns = { status: next.status };
  } else if (table === VOID_SYNC_TURN_ITEMS && isJson(next.failure) && isJson(own.failure)) {
    const { verificationUrl } = own.failure;
    if (verificationUrl !== undefined) next.failure = { ...next.failure, verificationUrl };
  }
  return { ...row, ...columns, payload_json: JSON.stringify(next) };
};

const unmarked = (payload: Json): Json => {
  const ref = payload.nativeThreadRef;
  if (!isJson(ref) || ref.fingerprint !== VOID_SYNC_MARK) return payload;
  const { fingerprint: _mark, ...rest } = ref;
  return { ...payload, nativeThreadRef: rest };
};

/** Says of a conversation that its session may be elsewhere. */
const mark = (row: VoidSyncRow): VoidSyncRow => {
  const payload = parse(row);
  if (!isJson(payload.nativeThreadRef)) return row;
  const nativeThreadRef = { ...payload.nativeThreadRef, fingerprint: VOID_SYNC_MARK };
  return { ...row, payload_json: JSON.stringify({ ...payload, nativeThreadRef }) };
};

const equalRows = (columns: ReadonlyArray<string>, one: VoidSyncRow, other: VoidSyncRow) =>
  columns.every((column) => {
    const left = one[column] ?? null;
    const right = other[column] ?? null;
    if (left === right) return true;
    if (!column.endsWith("_json") || typeof left !== "string" || typeof right !== "string") {
      return false;
    }
    const [before, after] = [JSON.parse(left), JSON.parse(right)] as [unknown, unknown];
    return isJson(before) && isJson(after)
      ? say(unmarked(before)) === say(unmarked(after))
      : say(before) === say(after);
  });

const TABLES = new Map(VOID_SYNC_TABLES.map((entry) => [entry.table, entry]));
/** The field of a payload that names the thread the row belongs to, where there is one. */
const OWNER = new Map([
  [VOID_SYNC_THREADS, "id"],
  [VOID_SYNC_PROVIDER_THREADS, "appThreadId"],
  [VOID_SYNC_TRANSFERS, "targetThreadId"],
]);
/** T3 Code writes by the ids in a payload, so they have to be the ones the row was checked by. */
const namesItself = ({ table, thread, key, fields }: VoidSyncTable, row: VoidSyncRow) => {
  if (fields === undefined) return true;
  const payload = parse(row);
  const owner = OWNER.get(table) ?? "threadId";
  const named = fields.counts.includes(owner) || fields.travels.includes(owner);
  return (
    payload.id === row[key[0]!] && (!named || (payload[owner] ?? null) === (row[thread] ?? null))
  );
};
/** The list of turns a fork shows, or null when it is none. T3 Code reads those of all forks at once. */
const shownRuns = (row: VoidSyncRow): ReadonlyArray<string> | null => {
  if (row.fork_run_ids_json == null) return [];
  const shown: unknown = JSON.parse(String(row.fork_run_ids_json));
  return Array.isArray(shown) && shown.every((id) => typeof id === "string") ? shown : null;
};
const keyOf = ({ key }: VoidSyncTable, row: VoidSyncRow) =>
  key.length === 1 ? String(row[key[0]!]) : JSON.stringify(key.map((column) => row[column]));

type Rows = Map<string, Map<string, VoidSyncRow>>;

/** Step 1: the rows of the package in the form of this database, with the ids they get here. */
const readPackage = Effect.fn("VoidSyncImport.readPackage")(function* <E, R>(
  options: VoidSyncImportOptions<E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { header } = options;
  const refuse = (reason: typeof VoidSyncImportRefusal.Type, detail: string | null = null) =>
    new VoidSyncImportRefused({ threadId: header.threadId, reason, detail });
  const slice = makeSlices();

  const [migration] = yield* sql<{ readonly id: number }>`
    SELECT MAX(migration_id) AS id FROM effect_sql_migrations
  `;
  const schema = migration!.id;
  if (header.schema > schema) return yield* refuse("too_new", String(header.schema));
  const upgrades: Array<VoidSyncUpgrade> = [];
  for (let next = header.schema + 1; next <= schema; next += 1) {
    const upgrade = (options.upgrades ?? VOID_SYNC_UPGRADES).get(next);
    if (upgrade === undefined) return yield* refuse("too_old", String(header.schema));
    upgrades.push(upgrade);
  }

  const numbers = new Map<string, ReadonlySet<string>>();
  for (const { table } of VOID_SYNC_TABLES) {
    const found = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info(${table}) WHERE type = 'INTEGER'
    `;
    numbers.set(table, new Set(found.map(({ name }) => name)));
  }

  const members = new Set(header.threadIds);
  if (header.threadIds[0] !== header.threadId || members.size !== header.threadIds.length) {
    return yield* refuse("damaged", "threads");
  }
  const parsed: Rows = new Map(VOID_SYNC_TABLES.map(({ table }) => [table, new Map()]));
  const content: Array<readonly [owner: string, table: string, content: string]> = [];
  for (const text of options.sections) {
    for (const line of text.split("\n")) {
      if (line === "") continue;
      yield* slice;
      const read = yield* Effect.try({
        try: () => {
          const [table, stored] = JSON.parse(line) as [string, VoidSyncRow];
          const entry = TABLES.get(table);
          if (entry === undefined || !isJson(stored)) return null;
          const row = upgrades.reduce((before, upgrade) => upgrade(table, before), stored);
          if (upgrades.length === 0 || row === stored) {
            // Exactly the columns of this list, and no value SQLite would not have given.
            const columns = Object.keys(row);
            if (
              columns.length !== entry.columns.length ||
              !entry.columns.every((column) => Object.hasOwn(row, column))
            ) {
              return null;
            }
          }
          const integers = numbers.get(table)!;
          for (const column of entry.columns) {
            const value = row[column] ?? null;
            if (value === null) continue;
            if (integers.has(column) ? !Number.isSafeInteger(value) : typeof value !== "string") {
              return null;
            }
          }
          const payload = entry.fields === undefined ? undefined : parse(stored);
          if (entry.fields !== undefined && !isJson(payload)) return null;
          if (!namesItself(entry, row) || shownRuns(row) === null) return null;
          return {
            entry,
            row: voidSyncGuestRow(table, row),
            content: voidSyncContent(table, payload),
          };
        },
        catch: () => refuse("damaged", "row"),
      });
      if (read === null) return yield* refuse("damaged", "row");
      const { entry, row } = read;
      const owner = String(row[entry.thread]);
      // An agent's conversation can also belong to a thread by the one who asked for it.
      if (!members.has(owner) && entry.table !== VOID_SYNC_PROVIDER_THREADS) {
        return yield* refuse("damaged", entry.table);
      }
      const rows = parsed.get(entry.table)!;
      const key = keyOf(entry, row);
      if (rows.has(key)) return yield* refuse("damaged", entry.table);
      rows.set(key, row);
      if (read.content !== null) content.push([owner, entry.table, read.content]);
    }
  }
  const threads = parsed.get(VOID_SYNC_THREADS)!;
  for (const { table } of VOID_SYNC_TABLES) {
    // Missing rows would look like rows that are gone, and be removed here.
    if (parsed.get(table)!.size !== (header.rows[table] ?? 0))
      return yield* refuse("damaged", table);
  }
  if (threads.size !== members.size) return yield* refuse("damaged", VOID_SYNC_THREADS);
  const gone = new Set(
    [...threads.values()].flatMap((row) =>
      row.deleted_at === null ? [] : [String(row.thread_id)],
    ),
  );
  const fingerprint = makeFingerprint();
  for (const [owner, table, text] of content) {
    if (gone.has(owner) && (table === VOID_SYNC_THREADS || owner !== header.threadId)) continue;
    fingerprint.add(text);
  }
  if (fingerprint.done() !== header.fingerprint) return yield* refuse("damaged", "fingerprint");

  const remap = yield* makeVoidSyncRemap({
    rows: new Map([...parsed].map(([table, rows]) => [table, [...rows.values()]])),
    ...(options.copy === undefined
      ? {}
      : { copy: { ...header, threadIds: [...header.threadIds], title: options.copy.title } }),
    ...(options.sources === undefined ? {} : { sources: options.sources }),
  });
  const renamed = remap.ids.size > 0;
  const rows: Rows = renamed ? new Map() : parsed;
  if (renamed) {
    for (const entry of VOID_SYNC_TABLES) {
      const next = new Map<string, VoidSyncRow>();
      for (const before of parsed.get(entry.table)!.values()) {
        yield* slice;
        const row = remap.row(entry.table, before);
        next.set(keyOf(entry, row), row);
      }
      rows.set(entry.table, next);
    }
  }
  const nameHere = (id: string) => (options.copy === undefined ? id : (remap.ids.get(id) ?? id));
  const placed: VoidSyncPlaced = {
    threadId: ThreadId.make(nameHere(header.threadId)),
    threads: new Map(header.threadIds.map((id) => [id, nameHere(id)])),
    attachments: remap.attachments,
  };
  return {
    rows,
    placed,
    threadIds: header.threadIds.map(nameHere),
    needs: header.needs.map((id) => remap.ids.get(id) ?? id),
    awaits: header.awaits.map((id) => remap.ids.get(id) ?? id),
    // Another copy of the same thread can have another turn of that number.
    shown: new Map(
      Object.entries(header.shown).map(([id, message]) =>
        remap.ids.has(id)
          ? [remap.ids.get(id)!, message === null ? null : remap.messageOf(id, message)]
          : [id, message],
      ),
    ),
    gone: new Set([...gone].map(nameHere)),
    renamed,
  };
});
type Incoming = Effect.Success<ReturnType<typeof readPackage>>;

interface TableChange {
  readonly entry: VoidSyncTable;
  /** Rows that are only here. */
  readonly surplus: ReadonlyArray<string>;
  readonly write: ReadonlyArray<{
    readonly key: string;
    /** Left out for a row that is as it should be and only has to be stored after a new one. */
    readonly row: VoidSyncRow | undefined;
    readonly move: boolean;
  }>;
}

/** What of the package differs from the thread as it is here. Both in the order they are stored. */
const compare = Effect.fn("VoidSyncImport.compare")(function* (
  incoming: Incoming,
  skipped: ReadonlySet<string>,
  fromPackage: VoidSyncImportOptions<never, never>["fromPackage"],
  merging: Merging,
) {
  const sql = yield* SqlClient.SqlClient;
  const slice = makeSlices();
  const live = incoming.threadIds.filter((id) => !skipped.has(id));
  const ids = JSON.stringify(live);
  const [main] = incoming.threadIds;
  const changes: Array<TableChange> = [];
  const touched = new Set<string>();
  const replaced: Array<string> = [];
  const sizes = new Map<string, number>();
  const refuse = (reason: typeof VoidSyncImportRefusal.Type, detail: string) =>
    new VoidSyncImportRefused({ threadId: main!, reason, detail });

  for (const entry of VOID_SYNC_TABLES) {
    const { table, thread, columns } = entry;
    const theirs = incoming.rows.get(table)!;
    const ownerOf = (row: VoidSyncRow) => String(row[thread]);
    const touch = (row: VoidSyncRow) => {
      const owner = ownerOf(row);
      touched.add(live.includes(owner) ? owner : main!);
    };
    const surplus: Array<string> = [];
    const here = new Map<string, number>();
    const next = new Map<string, VoidSyncRow>();
    let position = 0;
    const take = Effect.fnUntraced(function* (row: VoidSyncRow, known: VoidSyncRow | undefined) {
      const key = keyOf(entry, row);
      const { merged, equal, fits } = yield* Effect.try({
        try: () => {
          const merged = mergeRow(entry, fromPackage(table, row, known), known, merging);
          if (known !== undefined && equalRows(columns, merged, known)) {
            return { merged, equal: true, fits: true };
          }
          const decode = readable.get(table);
          return {
            merged,
            equal: false,
            fits: decode === undefined || Option.isSome(decode(parse(merged))),
          };
        },
        catch: (cause) => refuse("damaged", cause instanceof Error ? cause.message : String(cause)),
      });
      if (equal) return;
      if (!fits) {
        // The database is of the same kind, but the other Void Code wrote something new in it.
        return yield* refuse("too_new", table);
      }
      touch(row);
      if (table === VOID_SYNC_RUNS && known !== undefined) {
        // Both PCs name the next turn of a thread the same, and began it with a message of their own.
        if (parse(known).userMessageId !== parse(merged).userMessageId) replaced.push(key);
      }
      next.set(key, table === VOID_SYNC_PROVIDER_THREADS ? mark(merged) : merged);
    });
    yield* eachPage(entry, ids, (page) =>
      Effect.gen(function* () {
        for (const known of page) {
          yield* slice;
          const key = keyOf(entry, known);
          const row = theirs.get(key);
          if (row !== undefined) {
            here.set(key, position++);
            if (!skipped.has(ownerOf(row))) yield* take(row, known);
          } else if (live.includes(ownerOf(known)) || known[thread] === null) {
            surplus.push(key);
            touch(known);
          }
        }
      }),
    );
    const added: Array<string> = [];
    for (const [key, row] of theirs) {
      if (here.has(key) || skipped.has(ownerOf(row))) continue;
      yield* slice;
      added.push(key);
      yield* take(row, undefined);
    }
    if (added.length > 0 && entry.key.length === 1) {
      const taken = yield* sql`
        SELECT 1 FROM ${sql(table)}
        WHERE ${sql(entry.key[0]!)} IN (SELECT value FROM json_each(${JSON.stringify(added)}))
        LIMIT 1
      `;
      if (taken.length > 0) return yield* refuse("taken", table);
    }

    // T3 Code reads in the order rows were stored, thread by thread. One that comes before rows
    // that are here takes its place by storing those again after it.
    const write: Array<TableChange["write"][number]> = [];
    const last = new Map<string, number>();
    for (const [key, row] of theirs) {
      const owner = ownerOf(row);
      if (skipped.has(owner)) continue;
      const at = here.get(key);
      const move = at !== undefined && at < (last.get(owner) ?? -1);
      // Stored anew it comes after all that are here, so the next ones have to follow it.
      last.set(owner, move || at === undefined ? Number.POSITIVE_INFINITY : at);
      if (move) touch(row);
      const changed = next.get(key);
      if (move || changed !== undefined) write.push({ key, row: changed, move });
    }
    if (surplus.length > 0 || write.length > 0) changes.push({ entry, surplus, write });
    if (table === VOID_SYNC_RUNS) replaced.push(...surplus);
    if (table !== VOID_SYNC_PROVIDER_THREADS) {
      const owned = [...theirs.values()].filter((row) => live.includes(ownerOf(row)));
      sizes.set(table, owned.length);
    }
  }
  return { changes, touched, replaced, sizes, ids };
});

const writeChanges = Effect.fn("VoidSyncImport.writeChanges")(function* (
  changes: ReadonlyArray<TableChange>,
) {
  const sql = yield* SqlClient.SqlClient;
  const slice = makeSlices();
  for (const { entry, surplus } of changes) {
    for (const key of surplus) {
      yield* slice;
      yield* sql`DELETE FROM ${sql(entry.table)} WHERE ${isKey(sql, entry, key)}`;
    }
  }
  for (const { entry, write } of changes) {
    const { table, key: keys, columns } = entry;
    const upsert = sql.literal(
      `ON CONFLICT (${keys.join(", ")}) DO UPDATE SET ${columns
        .filter((column) => !keys.includes(column))
        .map((column) => `${column} = excluded.${column}`)
        .join(", ")}`,
    );
    const names = sql.literal(columns.join(", "));
    let batch: Array<Record<string, unknown>> = [];
    let size = 0;
    const store = Effect.suspend(() => {
      const taken = batch;
      if (!Arr.isArrayNonEmpty(taken)) return Effect.void;
      batch = [];
      size = 0;
      return Effect.andThen(sql`INSERT INTO ${sql(table)} ${sql.insert(taken)} ${upsert}`, slice);
    });
    for (const { key, row, move } of write) {
      let stored = row;
      if (move) {
        const where = isKey(sql, entry, key);
        if (stored === undefined) {
          [stored] = yield* sql<VoidSyncRow>`SELECT ${names} FROM ${sql(table)} WHERE ${where}`;
        }
        yield* sql`DELETE FROM ${sql(table)} WHERE ${where}`;
      }
      batch.push(Object.fromEntries(columns.map((column) => [column, stored![column] ?? null])));
      size += String(stored!.payload_json).length;
      if (batch.length >= BATCH_ROWS || size >= BATCH_LENGTH) yield* store;
    }
    yield* store;
  }
});
const isKey = (sql: SqlClient.SqlClient, { key }: VoidSyncTable, value: string) => {
  const values = key.length === 1 ? [value] : (JSON.parse(value) as ReadonlyArray<string>);
  return sql.and(key.map((column, index) => sql`${sql(column)} = ${values[index]!}`));
};

/**
 * T3 Code does what a turn leaves to do once per turn, by its id. The next turn here gets the id of
 * one that is gone, and without this it would have no snapshot and not go on after a restart.
 */
const forgetEffects = Effect.fn("VoidSyncImport.forgetEffects")(function* (
  runIds: ReadonlyArray<string>,
) {
  if (runIds.length === 0) return;
  const sql = yield* SqlClient.SqlClient;
  const effects = ["checkpoint.capture", "restart-continuation"].flatMap((name) =>
    runIds.map((id) => `effect:${name}:${id}`),
  );
  yield* sql`
    DELETE FROM orchestration_v2_effect_outbox
    WHERE status NOT IN ('pending', 'running')
      AND effect_id IN (SELECT value FROM json_each(${JSON.stringify(effects)}))
  `;
  const commands = runIds.map((id) => `command:effect:checkpoint.capture:${id}`);
  yield* sql`
    DELETE FROM orchestration_command_receipts
    WHERE command_id IN (SELECT value FROM json_each(${JSON.stringify(commands)}))
  `;
});

/** Whether the threads have all rows of the package now, those that were not written included. */
const isWhole = Effect.fn("VoidSyncImport.isWhole")(function* (
  sizes: ReadonlyMap<string, number>,
  ids: string,
) {
  const sql = yield* SqlClient.SqlClient;
  for (const [table, size] of sizes) {
    const { thread } = TABLES.get(table)!;
    const [found] = yield* sql<{ readonly n: number }>`
      SELECT COUNT(*) AS n FROM ${sql(table)}
      WHERE ${sql(thread)} IN (SELECT value FROM json_each(${ids}))
    `;
    if (found!.n !== size) return false;
  }
  return true;
});

/** Whether every thread this one shows the history of is here, with the turns it shows. */
const missingSource = Effect.fn("VoidSyncImport.missingSource")(function* (incoming: Incoming) {
  const sql = yield* SqlClient.SqlClient;
  const here = new Set((yield* threadNodes(incoming.needs)).map(({ id }) => id));
  const thread = incoming.needs.find((id) => !here.has(id));
  if (thread !== undefined) return thread;
  const own = incoming.rows.get(VOID_SYNC_RUNS)!;
  for (const row of incoming.rows.get(VOID_SYNC_THREADS)!.values()) {
    // Nobody sees what a deleted side chat showed, and its thread may have gone on without it.
    if (row.deleted_at !== null) continue;
    const foreign = (shownRuns(row) ?? []).filter((id) => !own.has(id));
    if (foreign.length === 0) continue;
    const found = yield* sql<{ readonly id: string; readonly message: string | null }>`
      SELECT run_id AS id, json_extract(payload_json, '$.userMessageId') AS message
      FROM ${sql(VOID_SYNC_RUNS)}
      WHERE run_id IN (SELECT value FROM json_each(${JSON.stringify(foreign)}))
    `;
    const messages = new Map(found.map(({ id, message }) => [id, message]));
    const missing = foreign.find((id) => {
      const message = messages.get(id);
      // Another turn of the same number is as good as none: the fork would show what it never saw.
      return message === undefined || (incoming.shown.get(id) ?? message) !== message;
    });
    if (missing !== undefined) return missing;
  }
  return null;
});

/** Forks elsewhere that show one of the turns that would go or become another one. */
const shownElsewhere = Effect.fn("VoidSyncImport.shownElsewhere")(function* (
  runIds: ReadonlyArray<string>,
  /** Those that become what the package holds, as JSON. */
  live: string,
) {
  if (runIds.length === 0) return false;
  const sql = yield* SqlClient.SqlClient;
  const found = yield* sql`
    SELECT 1 FROM ${sql(VOID_SYNC_THREADS)} AS fork, json_each(fork.fork_run_ids_json) AS shown
    WHERE fork.fork_run_ids_json IS NOT NULL AND fork.deleted_at IS NULL
      AND fork.thread_id NOT IN (SELECT value FROM json_each(${live}))
      AND shown.value IN (SELECT value FROM json_each(${JSON.stringify(runIds)}))
    LIMIT 1
  `;
  return found.length > 0;
});

/** The threads of the package as they are here: none of them, or the main one and all below it. */
const threadsHere = Effect.fn("VoidSyncImport.threadsHere")(function* (incoming: Incoming) {
  const { threadId } = incoming.placed;
  const refuse = (reason: typeof VoidSyncImportRefusal.Type, detail: string | null = null) =>
    new VoidSyncImportRefused({ threadId, reason, detail });
  const named = yield* threadNodes(incoming.threadIds);
  if (!named.some(({ id }) => id === threadId)) {
    // Without the main one, a thread below it can only belong to something else.
    return named.length === 0 ? null : yield* refuse("taken", named[0]!.id);
  }
  const found = yield* membersOf(threadId).pipe(
    Effect.catchTags({ VoidSyncExportRefused: ({ detail }) => refuse("nested", detail) }),
  );
  const stray = named.find(({ id }) => !found.nodes.has(id));
  if (stray !== undefined) return yield* refuse("taken", stray.id);
  return found;
});
type Here = Effect.Success<ReturnType<typeof threadsHere>>;

/** Ends the agents' sessions of these threads. They still know the thread as it was. */
export const endSessions = Effect.fn("VoidSyncImport.endSessions")(function* (ids: string) {
  const sql = yield* SqlClient.SqlClient;
  const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const bindings = yield* readBindings(sql, ids);
  for (const { session, thread } of bindings) {
    // Not ended by an interruption of the wait: the lock of the thread must not hang on it.
    const ended = yield* manager
      .detach({
        providerSessionId: ProviderSessionId.make(session),
        threadId: ThreadId.make(thread),
        detail: "A newer state of the thread comes from another PC.",
      })
      .pipe(
        Effect.as(true),
        Effect.timeoutOption(DETACH_TIMEOUT),
        Effect.map(Option.isSome),
        Effect.orElseSucceed(() => false),
      );
    if (!ended) return false;
  }
  return true;
});
const readBindings = (sql: SqlClient.SqlClient, ids: string) => sql<{
  readonly session: string;
  readonly thread: string;
}>`
  SELECT provider_session_id AS session, thread_id AS thread
  FROM orchestration_v2_projection_provider_session_bindings
  WHERE thread_id IN (SELECT value FROM json_each(${ids}))
`;

/**
 * Brings one package in. It fails with VoidSyncImportRefused, and then nothing was written, or with
 * what a step of the caller fails with. After "written" the new state stays, whatever comes then.
 */
export const voidSyncImport = Effect.fn("VoidSyncImport.import")(function* <E = never, R = never>(
  options: VoidSyncImportOptions<E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSink.EventSinkV2;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const viewers = yield* ThreadViewers.ThreadViewers;
  const step = options.onStep ?? (() => Effect.void);

  const incoming = yield* readPackage(options);
  const { placed, threadIds } = incoming;
  const { threadId } = placed;
  const refuse = (reason: typeof VoidSyncImportRefusal.Type, detail: string | null = null) =>
    new VoidSyncImportRefused({ threadId, reason, detail });
  const awaits = Effect.map(threadNodes(incoming.awaits), (found) =>
    incoming.awaits.filter((id) => !found.some((node) => node.id === id)),
  );
  const untouched = Effect.fnUntraced(function* (
    kept: ReadonlyArray<string>,
    deletedHere: ReadonlyArray<string> = [],
  ) {
    return {
      threadId,
      rows: 0,
      revision: yield* readRevision(JSON.stringify(threadIds)),
      kept,
      deletedHere,
      onlyHere: [],
      awaits: yield* awaits,
      same: false,
    } satisfies VoidSyncImport;
  });

  const before = yield* threadsHere(incoming);
  if (before !== null) {
    // The same version was brought in before, and the user may have gone on in its copy since.
    if (options.copy !== undefined) {
      return yield* untouched([], before.root.deleted === 0 ? [] : [threadId]);
    }
    // The rest of a deleted thread is only for forks that have nothing else: T3 Code throws away
    // what a deleted thread held when no fork here shows it.
    if (options.header.deleted && (before.root.deleted === 0 || options.restoreDeleted !== true)) {
      return yield* untouched([threadId]);
    }
  }
  /** The project the thread is in here, and whether it is still there. */
  const home = Effect.gen(function* () {
    const [found] = yield* sql<{ readonly id: string; readonly there: number }>`
      SELECT project_id AS id, EXISTS (
        SELECT 1 FROM projection_projects AS project
        WHERE project.project_id = thread.project_id AND project.deleted_at IS NULL
      ) AS there
      FROM ${sql(VOID_SYNC_THREADS)} AS thread WHERE thread_id = ${threadId}
    `;
    return found;
  });
  const isHomeless = (here: Here, found: Effect.Success<typeof home>) =>
    here !== null && here.root.deleted !== 0 && found?.there === 0;
  if (before === null || (options.restoreDeleted === true && isHomeless(before, yield* home))) {
    const project = yield* sql`
      SELECT 1 FROM projection_projects
      WHERE project_id = ${options.projectId} AND deleted_at IS NULL
    `;
    if (project.length === 0) return yield* refuse("project_missing");
  }
  const source = yield* missingSource(incoming);
  if (source !== null) return yield* refuse("source_missing", source);
  yield* step("checked");
  yield* options.placeFiles?.(placed) ?? Effect.void;
  yield* step("files");

  const lockedIds = [...new Set([...threadIds, ...(before?.ids ?? [])])];
  /** Whether the thread here may be replaced, and up to which of its events that is certain. */
  const check = Effect.fn("VoidSyncImport.check")(function* (here: Here) {
    const revision = yield* readRevision(JSON.stringify(lockedIds));
    const viewed = lockedIds.find((id) => viewers.isViewed(id));
    if (viewed !== undefined) return yield* refuse("viewed", viewed);
    if (here === null) return revision;
    const open = yield* unfinished(JSON.stringify(here.ids));
    if (open !== null) return yield* refuse("busy", open);
    if (here.root.deleted !== 0) {
      if (options.restoreDeleted !== true) return yield* refuse("deleted");
      return revision;
    }
    const { base } = options;
    if (base !== null && (yield* readRevision(JSON.stringify(here.ids))) === base.revision) {
      return revision;
    }
    const now = yield* voidSyncExport({ threadId, place: options.place }).pipe(
      Effect.catchIf(isExportRefused, ({ reason, detail }) =>
        refuse(reason === "busy" || reason === "not_loaded" ? reason : "changed", detail),
      ),
    );
    // Also what the package holds itself: then the last try ended before its last step.
    if (now.fingerprint !== base?.fingerprint && now.fingerprint !== options.header.fingerprint) {
      return yield* refuse("changed");
    }
    return revision;
  });

  const write = Effect.fn("VoidSyncImport.write")(function* (here: Here, revision: number) {
    const ids = JSON.stringify(lockedIds);
    const open = yield* unfinished(ids);
    if (open !== null) return yield* refuse("busy", open);
    const isGone = (id: string) => here?.nodes.get(id)?.deleted;
    const kept = threadIds.filter((id) => incoming.gone.has(id) && isGone(id) === 0);
    const deletedHere = threadIds.filter(
      (id) => !incoming.gone.has(id) && isGone(id) === 1 && options.restoreDeleted !== true,
    );
    const onlyHere = (here?.ids ?? []).filter((id) => !threadIds.includes(id) && isGone(id) === 0);
    const now = yield* DateTime.now;
    const found = yield* home;
    // In a project that is gone nobody would find it again.
    const moves = isHomeless(here, found);
    const runsHere = new Map(
      (yield* sql<{ readonly run: string; readonly ended: string | null }>`
        SELECT run_id AS run, completed_at AS ended FROM ${sql(VOID_SYNC_RUNS)}
        WHERE thread_id IN (SELECT value FROM json_each(${ids}))
      `).map(({ run, ended }) => [run, ended]),
    );
    const ended = new Map<string, string>();
    for (const { thread_id, run_id, completed_at } of incoming.rows.get(VOID_SYNC_RUNS)!.values()) {
      if (typeof completed_at !== "string" || runsHere.get(String(run_id)) === completed_at)
        continue;
      const id = String(thread_id);
      ended.set(id, String(later(ended.get(id), completed_at)));
    }
    const {
      changes,
      touched,
      replaced,
      sizes,
      ids: live,
    } = yield* compare(incoming, new Set([...kept, ...deletedHere]), options.fromPackage, {
      threadId,
      projectId: moves ? options.projectId : (found?.id ?? options.projectId),
      moves,
      info: options.base?.info,
      now: DateTime.formatIso(now),
      takenBack: new Set(
        [...incoming.rows.get(VOID_SYNC_RUNS)!.values()].flatMap((row) =>
          row.status === "rolled_back" ? [String(row.run_id)] : [],
        ),
      ),
      ended,
    });
    // A side chat that is only deleted there stays here, and shows them like a fork.
    if (yield* shownElsewhere(replaced, live)) return yield* refuse("changed", "fork");
    const result = {
      threadId,
      rows: changes.reduce(
        (sum, { surplus, write: rows }) => sum + surplus.length + rows.length,
        0,
      ),
      revision,
      kept,
      deletedHere,
      onlyHere,
      awaits: yield* awaits,
      same: !incoming.renamed && [...kept, ...deletedHere, ...onlyHere].length === 0,
    } satisfies VoidSyncImport;
    if (result.rows === 0) return result;

    const written = changes.find(({ entry }) => entry.table === VOID_SYNC_THREADS)?.write ?? [];
    const events: Array<OrchestrationV2DomainEvent> = [];
    for (const { session, thread } of yield* readBindings(sql, ids)) {
      events.push({
        id: EventId.make(`void-cloud-sync:${crypto.randomUUID()}`),
        type: "provider-session.detached",
        threadId: ThreadId.make(thread),
        occurredAt: now,
        payload: { providerSessionId: ProviderSessionId.make(session), detachedAt: now },
      });
    }
    // Every client that has an older state of the thread loads it anew from this event on.
    for (const id of threadIds) {
      if (!touched.has(id)) continue;
      const row = written.find(({ key }) => key === id)?.row;
      const [stored] =
        row !== undefined
          ? [row]
          : yield* sql<VoidSyncRow>`
              SELECT payload_json FROM ${sql(VOID_SYNC_THREADS)} WHERE thread_id = ${id}
            `;
      const payload = yield* decodeThread(parse(stored!)).pipe(
        Effect.mapError(() => refuse("too_new", VOID_SYNC_THREADS)),
      );
      events.push({
        id: EventId.make(`void-cloud-sync:${crypto.randomUUID()}`),
        type: "thread.created",
        threadId: payload.id,
        providerInstanceId: payload.providerInstanceId,
        occurredAt: now,
        payload,
      });
    }

    const runs = Map.groupBy(incoming.rows.get(VOID_SYNC_RUNS)!.values(), (row) =>
      String(row.thread_id),
    );
    // The phone was told about them on the other PC.
    const mute = () =>
      [...touched].map((id) =>
        voidSyncMute(
          id,
          (runs.get(id) ?? [])
            .toSorted((one, other) => Number(other.ordinal) - Number(one.ordinal))
            .slice(0, MUTED_RUNS)
            .map((row) => String(row.run_id)),
        ),
      );
    let unmute: ReturnType<typeof mute> = [];
    /** Set when what was written has to go again: only a failure takes it back. */
    let undone: VoidSyncImportRefused | "again" | undefined;
    const undo = (why: NonNullable<typeof undone>) =>
      Effect.suspend(() => {
        undone = why;
        return Effect.die(new Error("What Cloud Sync wrote is taken back."));
      });
    const stored = yield* sink
      .write({
        onlyIf: Effect.gen(function* () {
          // Since the rows were compared nothing may have happened to the thread, by an agent's
          // session that was ending or by somebody who opened it.
          if ((yield* readRevision(ids)) !== revision) return false;
          if (lockedIds.some((id) => viewers.isViewed(id))) return false;
          if ((yield* missingSource(incoming)) !== null) return false;
          yield* writeChanges(changes);
          yield* forgetEffects(replaced);
          // T3 Code clears away what deleted threads held, row by row and without an event.
          if (!(yield* isWhole(sizes, live))) return yield* undo("again");
          // Many rows take a while, and who opened the thread meanwhile was shown the old state.
          if (lockedIds.some((id) => viewers.isViewed(id))) return yield* undo("again");
          // With work in it T3 Code would go on with that here when it starts the next time.
          const left = yield* unfinished(ids);
          if (left !== null) {
            return yield* undo(refuse(kept.length === 0 ? "damaged" : "busy", left));
          }
          // Before the events are out, and only when they will be.
          unmute = mute();
          return true;
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
        events,
      })
      .pipe(
        Effect.onError(() => Effect.sync(() => unmute.forEach((unmuted) => unmuted()))),
        Effect.catchCause(
          (cause): Effect.Effect<Stored, EventSink.EventSinkV2Error | VoidSyncImportRefused> => {
            if (undone === undefined) return Effect.failCause(cause);
            return undone === "again" ? Effect.succeed([]) : Effect.fail(undone);
          },
        ),
      );
    if (stored.length === 0) return null;
    return { ...result, revision: Math.max(...stored.map(({ sequence }) => sequence)) };
  });

  const replace = Effect.fn("VoidSyncImport.replace")(function* () {
    for (let attempt = 1; ; attempt += 1) {
      const here = yield* threadsHere(incoming);
      if (here?.ids.some((id) => !lockedIds.includes(id)) === true) {
        return yield* refuse("changed");
      }
      // Again after everything that happened since: a session that ended may have left something.
      const revision = yield* check(here);
      if (attempt === 1) {
        if (here !== null && !(yield* endSessions(JSON.stringify(here.ids)))) {
          return yield* refuse("busy", "agent");
        }
        yield* step("quiet");
      }
      const viewed = lockedIds.find((id) => viewers.isViewed(id));
      if (viewed !== undefined) return yield* refuse("viewed", viewed);
      const result = yield* write(here, revision);
      if (result !== null) return result;
      if (attempt === ATTEMPTS) return yield* refuse("changed");
      yield* Effect.sleep("50 millis");
    }
  });

  const whole = Effect.gen(function* () {
    const result = yield* replace();
    yield* step("written", result);
    if (options.copy === undefined) yield* options.placeSessions?.(placed) ?? Effect.void;
    yield* step("sessions", result);
    return result;
  });
  // T3 Code takes the locks from a thread down to those below it, and before them the one that
  // keeps the source of a fork from being deleted meanwhile.
  return yield* executor.withDeletionLock(
    lockedIds.reduceRight((inner, id) => executor.withLock(ThreadId.make(id), inner), whole),
  );
});
