/**
 * Reads one thread from the database the way Cloud Sync puts it into the cloud.
 *
 * A package is a listed thread with everything below it that has no place of its own in the
 * sidebar: its subagents' threads and its side chats. All of it is read in one transaction on one of
 * T3 Code's reader connections, so it fits together while other threads go on, and nothing is ever
 * written. Rows are taken in small pages, and the server gets its turn between them.
 */
import type { ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeCrypto from "node:crypto";

import { threadHtmlRenderAttachmentIds } from "../attachmentStore.ts";
import {
  VOID_SYNC_PROJECT_COLUMNS,
  VOID_SYNC_PROJECTS,
  VOID_SYNC_TABLES,
  VOID_SYNC_THREADS,
  voidSyncCleanRow,
  voidSyncContent,
  type VoidSyncRow,
  type VoidSyncTable,
} from "./VoidSyncTables.ts";

/** Rows of one page. A page is also full at PAGE_BYTES, whatever comes first. */
const PAGE_ROWS = 256;
const PAGE_BYTES = 256 * 1024;
/** Work at a stretch before the server gets its turn. */
export const VOID_SYNC_SLICE_MS = 8;
/** A section is finished with the row that reaches this. */
const SECTION_LENGTH = 2 * 1024 * 1024;
const FINGERPRINT_VERSION = "void-cloud-sync/1";

export const VoidSyncRefusal = Schema.Literals([
  /** There is no such thread. */
  "unknown",
  /** The thread was deleted and only its row is left (`includeDeleted`). */
  "deleted",
  /** A subagent's thread or a side chat: it comes along with the thread it belongs to. */
  "nested",
  /** Still in T3 Code's first format, whose messages are only fetched when it is opened. */
  "not_loaded",
  /** Something runs, waits or is still to be delivered. */
  "busy",
]);

export class VoidSyncExportRefused extends Schema.TaggedError<VoidSyncExportRefused>()(
  "VoidSyncExportRefused",
  {
    threadId: Schema.String,
    reason: VoidSyncRefusal,
    /** For "busy" what is not finished, for "nested" the thread to ask for instead. */
    detail: Schema.NullOr(Schema.String),
  },
) {
  override get message(): string {
    return `Cloud Sync cannot take the thread ${this.threadId} now: ${this.reason}${this.detail === null ? "" : ` (${this.detail})`}.`;
  }
}

/** Where the thread works, for the caller to say how its folders are written in a package. */
export interface VoidSyncPlace {
  readonly projectId: string;
  /** The project's folder, or null when the project is gone. */
  readonly projectFolder: string | null;
  /** The thread's own folder: a worktree, or its folder without a project. */
  readonly threadFolder: string | null;
  /** Every folder an agent of this package worked in, those two included. */
  readonly folders: ReadonlyArray<string>;
}

export interface VoidSyncPlacement {
  /**
   * The thread has no project, so its own folder travels along and stays named in the package.
   * Otherwise it is a worktree, which does not leave this PC.
   */
  readonly keepsFolder: boolean;
  /** Writes folders of this PC as placeholders (`toPackage` in lib/paths.mjs). */
  readonly toPackage: (table: string, row: VoidSyncRow) => VoidSyncRow;
}

/**
 * Rows of the package, one per line as `["table",{row}]`. A table's rows are in the order they were
 * stored, which T3 Code reads by: first those in the sections that carry its name, by number, and
 * then those in `rest`. In that split a new turn changes only the last sections of a long thread.
 */
export interface VoidSyncSection {
  /** `<table>/<number>` or `rest`. */
  readonly name: string;
  readonly rows: number;
  readonly text: string;
}

export interface VoidSyncExport {
  readonly threadId: ThreadId;
  /** The database migration these rows are in the form of. */
  readonly schema: number;
  /** Two PCs with the same content have the same one, whatever they call their folders. */
  readonly fingerprint: string;
  /** Moves with every event of these threads. Unchanged after reading the files, all fits. */
  readonly revision: number;
  /** The thread itself first. */
  readonly threadIds: ReadonlyArray<string>;
  /**
   * Forks show the history of these threads, so those have to be there first. One that cannot be
   * exported itself is named all the same: without it, this package is of no use elsewhere.
   */
  readonly needs: ReadonlyArray<string>;
  /**
   * The next message still has to read these threads (a fork that was merged back), and fails
   * without them. They may come later, and need this one first when they are its forks.
   */
  readonly awaits: ReadonlyArray<string>;
  /** Threads some context came from. The package is whole without them. */
  readonly sources: ReadonlyArray<string>;
  /**
   * The turns of other threads a fork shows, each with the message it began with. Two PCs give the
   * next turn of a thread the same id, so only the message tells whether it is the same one.
   */
  readonly shown: Readonly<Record<string, string | null>>;
  readonly rows: Readonly<Record<string, number>>;
  readonly sections: ReadonlyArray<Omit<VoidSyncSection, "text">>;
  readonly project: VoidSyncRow | null;
  /** Title, times and the like: no content, the newer one counts. */
  readonly info: Readonly<Record<string, unknown>>;
  readonly attachments: ReadonlyArray<string>;
  /** The conversations as the agents know them, for their session files. */
  readonly sessions: ReadonlyArray<{ readonly driver: string; readonly nativeId: string }>;
  /** Threads whose worktree stays on this PC. */
  readonly worktrees: ReadonlyArray<string>;
  readonly deleted: boolean;
}

export interface VoidSyncExportOptions<E, R> {
  readonly threadId: ThreadId;
  readonly place: (place: VoidSyncPlace) => Effect.Effect<VoidSyncPlacement, E, R>;
  /**
   * Gets each finished section. The snapshot stays open meanwhile, so it belongs into a file on
   * this PC and not straight into the cloud. Left out, only the fingerprint and the rest is worked out.
   */
  readonly onSection?: (section: VoidSyncSection) => Effect.Effect<void, E, R>;
  /** Also take the empty shell of a deleted thread. Only a fork that needs it has a use for it. */
  readonly includeDeleted?: boolean;
}

const V2 = "orchestration_v2_projection_";
/** What T3 Code leaves in a thread's own row when it reads and writes them for the user's page. */
const INFO = [
  "title",
  "titleRenamed",
  "projectId",
  "branch",
  "createdAt",
  "updatedAt",
  "archivedAt",
  "pinnedAt",
  "settledOverride",
  "settledAt",
  "unsettledAt",
  "snoozedUntil",
  "snoozedAt",
  "tags",
  "group",
  "providerInstanceId",
  "modelSelection",
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Lets everything else that waits in the server run first. */
export const voidSyncPause = Effect.callback<void>((resume) => {
  const immediate = setImmediate(() => resume(Effect.void));
  return Effect.sync(() => clearImmediate(immediate));
});

interface ThreadNode {
  readonly id: string;
  readonly parent: string | null;
  readonly root: string | null;
  readonly nested: number;
  readonly step: number;
  readonly deleted: number;
}

const THREAD_NODE = `thread_id AS id,
  json_extract(payload_json, '$.lineage.parentThreadId') AS parent,
  json_extract(payload_json, '$.lineage.rootThreadId') AS root,
  COALESCE(json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent', 0)
    OR COALESCE(json_extract(payload_json, '$.lineage.sideChat'), 0) AS nested,
  COALESCE(json_extract(payload_json, '$.lineage.workflowStep'), 0) AS step,
  deleted_at IS NOT NULL AS deleted`;

export const threadNodes = Effect.fn("VoidSyncExport.threadNodes")(function* (
  ids: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<ThreadNode>`
    SELECT ${sql.literal(THREAD_NODE)} FROM orchestration_v2_projection_threads
    WHERE thread_id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
  `;
});

/** The listed thread a nested one belongs to, or null when the way up breaks off. */
const ownerOf = Effect.fn("VoidSyncExport.ownerOf")(function* (threadId: string) {
  const seen = new Set<string>();
  let id: string | null = threadId;
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const [node]: ReadonlyArray<ThreadNode> = yield* threadNodes([id]);
    if (node === undefined) return null;
    if (node.nested === 0 && node.step === 0) return node.id;
    id = node.parent;
  }
  return null;
});

/** The thread and everything below it, or why it cannot be taken. */
export const membersOf = Effect.fn("VoidSyncExport.membersOf")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [root] = yield* threadNodes([threadId]);
  if (root === undefined) {
    return yield* new VoidSyncExportRefused({ threadId, reason: "unknown", detail: null });
  }
  if (root.nested !== 0 || root.step !== 0) {
    const detail = yield* ownerOf(threadId);
    return yield* new VoidSyncExportRefused({ threadId, reason: "nested", detail });
  }
  // Spelled like the index on it. Forks are in the same tree and stay out by `nested`.
  const tree = yield* sql<ThreadNode>`
    SELECT ${sql.literal(THREAD_NODE)} FROM orchestration_v2_projection_threads
    WHERE CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.lineage.rootThreadId') END = ${root.root ?? threadId}
    ORDER BY rowid
  `;
  const members = new Map([[root.id, root]]);
  let fresh: ReadonlyArray<ThreadNode> = [root];
  while (fresh.length > 0) {
    const children = yield* sql<{ readonly id: string }>`
      SELECT DISTINCT child_thread_id AS id FROM orchestration_v2_projection_subagents
      WHERE child_thread_id IS NOT NULL AND thread_id IN (
        SELECT value FROM json_each(${JSON.stringify(fresh.map(({ id }) => id))})
      )
    `;
    const named = yield* threadNodes(children.map(({ id }) => id));
    const parents = new Set(fresh.map(({ id }) => id));
    const below = tree.filter(({ parent }) => parent !== null && parents.has(parent));
    fresh = [...below, ...named].filter((node) => {
      if (node.nested === 0 || node.step !== 0 || members.has(node.id)) return false;
      members.set(node.id, node);
      return true;
    });
  }
  return { root, ids: [...members.keys()], nodes: members };
});

/**
 * What of the package is not finished, or null. These are the states T3 Code looks for when it
 * starts, to go on with them: with one of them in a package, the other PC would do the work again.
 */
export const unfinished = Effect.fn("VoidSyncExport.unfinished")(function* (ids: string) {
  const sql = yield* SqlClient.SqlClient;
  const mine = (column: string) =>
    sql`${sql.literal(column)} IN (SELECT value FROM json_each(${ids}))`;
  const [found] = yield* sql<{ readonly reason: string }>`
    SELECT 'run' AS reason FROM orchestration_v2_projection_runs
    WHERE ${mine("thread_id")}
      AND status NOT IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
    UNION ALL
    SELECT 'question' FROM orchestration_v2_projection_runtime_requests
    WHERE ${mine("thread_id")} AND status = 'pending'
    UNION ALL
    SELECT 'agent' FROM orchestration_v2_projection_provider_threads
    WHERE provider_thread_id IN (${providerThreadIds(sql, ids)}) AND (
      status = 'active' OR json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
    )
    UNION ALL
    SELECT 'background' FROM orchestration_v2_projection_nodes
    WHERE ${mine("thread_id")} AND run_id IS NULL AND kind = 'root_turn'
      AND status IN ('pending', 'starting', 'running', 'waiting')
    UNION ALL
    SELECT 'subagent' FROM orchestration_v2_projection_subagents
    WHERE ${mine("thread_id")} AND status IN ('pending', 'running', 'waiting')
    UNION ALL
    SELECT 'step' FROM orchestration_v2_projection_turn_items AS item
    WHERE ${mine("item.thread_id")} AND item.status IN ('pending', 'running', 'waiting')
      AND (
        item.type IN ('command_execution', 'dynamic_tool', 'subagent')
        OR (item.type = 'user_message' AND json_extract(item.payload_json, '$.inputIntent')
          IN ('steer', 'promoted_queued_to_steer'))
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs AS run
        WHERE run.run_id = item.run_id AND run.status = 'rolled_back'
      )
    UNION ALL
    SELECT 'result' FROM orchestration_v2_projection_runs
    WHERE ${mine("thread_id")}
      AND json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
    UNION ALL
    -- A task one agent gave another, whose result has not reached the thread that asked for it.
    -- An agent's own subagents report inside of its session and leave no such trace.
    SELECT 'result' FROM orchestration_v2_projection_subagents AS task
    JOIN orchestration_v2_projection_threads AS child ON child.thread_id = task.child_thread_id
    WHERE ${mine("task.thread_id")} AND task.origin = 'app_owned' AND child.deleted_at IS NULL
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = child.thread_id
      )
      AND (
        task.completed_at IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_context_transfers
          WHERE source_thread_id = child.thread_id AND type = 'subagent_result'
            AND target_thread_id = task.thread_id
        )
      )
    UNION ALL
    SELECT 'effect' FROM orchestration_v2_effect_outbox
    WHERE ${mine("thread_id")} AND status IN ('pending', 'running')
    LIMIT 1
  `;
  return found?.reason ?? null;
});

/** An agent's conversation belongs to a thread in one of three ways, as T3 Code looks for it. */
const providerThreadIds = (sql: SqlClient.SqlClient, ids: string) => sql`
  SELECT provider_thread_id FROM orchestration_v2_projection_provider_threads
  WHERE thread_id IN (SELECT value FROM json_each(${ids}))
  UNION
  SELECT provider_thread_id FROM orchestration_v2_projection_provider_threads
  WHERE owner_node_id IN (
    SELECT node_id FROM orchestration_v2_projection_nodes
    WHERE thread_id IN (SELECT value FROM json_each(${ids}))
  )
  UNION
  SELECT provider_thread_id FROM orchestration_v2_projection_subagents
  WHERE thread_id IN (SELECT value FROM json_each(${ids})) AND provider_thread_id IS NOT NULL
`;

/** Threads that would go on by themselves once the usage limit ends. */
const usageLimits = Effect.fn("VoidSyncExport.usageLimits")(function* (ids: string) {
  const sql = yield* SqlClient.SqlClient;
  // The last run and its error as ProjectionStore.getLimitRecoveryCandidates picks them.
  const rows = yield* sql<{
    readonly thread_id: string;
    readonly run_id: string;
    readonly reset_at: string;
  }>`
    SELECT run.thread_id, run.run_id,
      json_extract(item.payload_json, '$.failure.resetAt') AS reset_at
    FROM json_each(${ids}) AS member
    JOIN orchestration_v2_projection_runs AS run ON run.run_id = (
      SELECT latest.run_id FROM orchestration_v2_projection_runs AS latest
      WHERE latest.thread_id = member.value AND latest.status <> 'queued' AND NOT (
        latest.status = 'cancelled' AND json_extract(latest.payload_json, '$.startedAt') IS NULL
      )
      ORDER BY latest.completed_at IS NULL DESC, latest.completed_at DESC, latest.ordinal DESC,
        latest.run_id DESC
      LIMIT 1
    ) AND run.status = 'failed'
    JOIN orchestration_v2_projection_turn_items AS item ON item.turn_item_id = (
      SELECT error.turn_item_id FROM orchestration_v2_projection_turn_items AS error
      WHERE error.thread_id = member.value AND error.run_id = run.run_id
        AND error.type = 'error' AND error.status = 'failed'
        AND error.node_id IS json_extract(run.payload_json, '$.rootNodeId')
      ORDER BY error.updated_at DESC, error.ordinal DESC, error.turn_item_id DESC
      LIMIT 1
    )
    WHERE json_extract(item.payload_json, '$.failure.class') = 'usage_limit'
      AND json_extract(item.payload_json, '$.failure.resetAt') IS NOT NULL
  `;
  return new Map(rows.map((row) => [row.thread_id, { runId: row.run_id, resetAt: row.reset_at }]));
});

export const readRevision = Effect.fn("VoidSyncExport.readRevision")(function* (ids: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly sequence: number | null }>`
    SELECT MAX((
      SELECT MAX(sequence) FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = member.value
    )) AS sequence FROM json_each(${ids}) AS member
  `;
  return row?.sequence ?? 0;
});

const readPlace = Effect.fn("VoidSyncExport.readPlace")(function* (threadId: string, ids: string) {
  const sql = yield* SqlClient.SqlClient;
  const [thread] = yield* sql<{
    readonly project_id: string;
    readonly folder: string | null;
    readonly project_folder: string | null;
  }>`
    SELECT thread.project_id, json_extract(thread.payload_json, '$.worktreePath') AS folder,
      project.workspace_root AS project_folder
    FROM orchestration_v2_projection_threads AS thread
    LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
    WHERE thread.thread_id = ${threadId}
  `;
  const folders = yield* sql<{ readonly folder: string }>`
    SELECT folder FROM (
      SELECT json_extract(payload_json, '$.worktreePath') AS folder
      FROM orchestration_v2_projection_threads
      WHERE thread_id IN (SELECT value FROM json_each(${ids}))
      UNION
      SELECT json_extract(payload_json, '$.cwd') FROM orchestration_v2_projection_checkpoint_scopes
      WHERE thread_id IN (SELECT value FROM json_each(${ids}))
      UNION
      SELECT json_extract(payload_json, '$.cwd') FROM orchestration_v2_projection_provider_sessions
      WHERE provider_session_id IN (
        SELECT provider_session_id FROM orchestration_v2_projection_provider_threads
        WHERE provider_thread_id IN (${providerThreadIds(sql, ids)})
      )
    ) WHERE folder IS NOT NULL ORDER BY folder
  `;
  const known = [thread?.project_folder, thread?.folder, ...folders.map(({ folder }) => folder)];
  return {
    projectId: thread!.project_id,
    projectFolder: thread!.project_folder,
    threadFolder: thread!.folder,
    folders: [...new Set(known.filter((folder) => typeof folder === "string"))],
  } satisfies VoidSyncPlace;
});

/** The packages this one refers to, split by what it can do without them. */
const readReferences = Effect.fn("VoidSyncExport.readReferences")(function* (
  threadId: string,
  ids: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly id: string; readonly use: "needs" | "awaits" | "sources" }>`
    SELECT json_extract(payload_json, '$.forkedFrom.threadId') AS id, 'needs' AS use
    FROM orchestration_v2_projection_threads
    WHERE thread_id IN (SELECT value FROM json_each(${ids}))
      AND json_extract(payload_json, '$.forkedFrom.type') = 'run'
    UNION
    SELECT source_thread_id, CASE
      WHEN type = 'fork' THEN 'needs'
      WHEN type = 'merge_back' AND status = 'pending' THEN 'awaits'
      ELSE 'sources'
    END FROM orchestration_v2_projection_context_transfers
    WHERE target_thread_id IN (SELECT value FROM json_each(${ids}))
    ORDER BY id
  `;
  const found = { needs: new Set<string>(), awaits: new Set<string>(), sources: new Set<string>() };
  for (const { id, use } of rows) {
    const owner = yield* ownerOf(id);
    if (owner === null && use === "sources") continue;
    if (owner !== threadId) found[use].add(owner ?? id);
  }
  const { needs, awaits, sources } = found;
  return {
    needs: [...needs].toSorted(),
    awaits: [...awaits].filter((id) => !needs.has(id)).toSorted(),
    sources: [...sources].filter((id) => !needs.has(id) && !awaits.has(id)).toSorted(),
  };
});

/** The turns of other threads the forks among these show, with the message each began with. */
const readShown = Effect.fn("VoidSyncExport.readShown")(function* (ids: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly id: string; readonly message: string | null }>`
    SELECT run_id AS id, json_extract(payload_json, '$.userMessageId') AS message
    FROM orchestration_v2_projection_runs
    WHERE thread_id NOT IN (SELECT value FROM json_each(${ids})) AND run_id IN (
      SELECT shown.value FROM orchestration_v2_projection_threads AS fork,
        json_each(fork.fork_run_ids_json) AS shown
      WHERE fork.fork_run_ids_json IS NOT NULL
        AND fork.thread_id IN (SELECT value FROM json_each(${ids}))
    )
    ORDER BY run_id
  `;
  return Object.fromEntries(rows.map(({ id, message }) => [id, message]));
});

/** Adds up one hash per row, so the order of the rows does not matter. */
export const makeFingerprint = () => {
  const LIMIT = 1n << 256n;
  let sum = 0n;
  let rows = 0;
  return {
    add: (content: string) => {
      const hash = NodeCrypto.createHash("sha256").update(content).digest("hex");
      sum = (sum + BigInt(`0x${hash}`)) % LIMIT;
      rows += 1;
    },
    done: () =>
      NodeCrypto.createHash("sha256")
        .update(`${FINGERPRINT_VERSION} ${rows} ${sum.toString(16)}`)
        .digest("hex"),
  };
};

/** Gathers rows into sections: a full one per table as soon as it is, the ends of all in one. */
const makeSections = <E, R>(
  onSection: ((section: VoidSyncSection) => Effect.Effect<void, E, R>) | undefined,
) => {
  const written: Array<Omit<VoidSyncSection, "text">> = [];
  const rest: Array<string> = [];
  let lines: Array<string> = [];
  let length = 0;
  let number = 0;
  const write = Effect.fnUntraced(function* (name: string, taken: ReadonlyArray<string>) {
    written.push({ name, rows: taken.length });
    if (onSection !== undefined) {
      yield* onSection({ name, rows: taken.length, text: taken.join("") });
    }
  });
  return {
    written,
    add: Effect.fnUntraced(function* (table: string, row: VoidSyncRow) {
      if (onSection === undefined) return;
      const line = `${JSON.stringify([table, row])}\n`;
      lines.push(line);
      length += line.length;
      if (length < SECTION_LENGTH) return;
      const taken = lines;
      lines = [];
      length = 0;
      number += 1;
      yield* write(`${table}/${number}`, taken);
    }),
    endTable: () => {
      for (const line of lines) rest.push(line);
      lines = [];
      length = 0;
      number = 0;
    },
    end: Effect.suspend(() => (rest.length === 0 ? Effect.void : write("rest", rest))),
  };
};

/** The rows of a table that belong to the package, page by page and in the order they were stored. */
export const eachPage = Effect.fnUntraced(function* <E, R>(
  { table, thread, columns, fields }: VoidSyncTable,
  ids: string,
  handle: (rows: ReadonlyArray<VoidSyncRow>) => Effect.Effect<void, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  const size = fields === undefined ? "0" : "octet_length(payload_json)";
  const belongs =
    table === `${V2}provider_threads`
      ? sql`provider_thread_id IN (${providerThreadIds(sql, ids)})`
      : sql`${sql.literal(thread)} IN (SELECT value FROM json_each(${ids}))`;
  // Sizes first: one row can be larger than a hundred others, and SQLite knows them unread.
  const stored = yield* sql<{ readonly id: number; readonly size: number }>`
    SELECT rowid AS id, ${sql.literal(size)} AS size FROM ${sql(table)}
    WHERE ${belongs} ORDER BY rowid
  `;
  let start = 0;
  while (start < stored.length) {
    let end = start;
    let bytes = 0;
    while (end < stored.length && end - start < PAGE_ROWS) {
      bytes += stored[end]!.size;
      if (end > start && bytes > PAGE_BYTES) break;
      end += 1;
    }
    const page = JSON.stringify(stored.slice(start, end).map(({ id }) => id));
    yield* handle(
      yield* sql<VoidSyncRow>`
        SELECT ${sql.literal(columns.join(", "))} FROM ${sql(table)}
        WHERE rowid IN (SELECT value FROM json_each(${page})) ORDER BY rowid
      `,
    );
    start = end;
  }
});

/** The files a step or message shows, by their id in the attachments folder. */
const attachmentIds = (threadId: string, payload: Record<string, unknown>) => {
  const answers = isRecord(payload.questionAnswer)
    ? payload.questionAnswer.attachmentsByQuestionId
    : undefined;
  const listed = [payload.attachments, ...(isRecord(answers) ? Object.values(answers) : [])];
  return [
    ...listed
      .flatMap((entry) => (Array.isArray(entry) ? entry : []))
      .flatMap((attachment) =>
        isRecord(attachment) && typeof attachment.id === "string" ? [attachment.id] : [],
      ),
    ...(payload.type === "dynamic_tool" && typeof payload.toolName === "string"
      ? threadHtmlRenderAttachmentIds(threadId, [
          { toolName: payload.toolName, output: payload.output },
        ])
      : []),
  ];
};

/** The threads of a package, when nothing in them is unfinished. */
export const membersAtRest = Effect.fn("VoidSyncExport.membersAtRest")(function* (
  threadId: string,
  includeDeleted: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const members = yield* membersOf(threadId);
  const ids = JSON.stringify(members.ids);
  const refuse = (reason: typeof VoidSyncRefusal.Type, detail: string | null = null) =>
    new VoidSyncExportRefused({ threadId, reason, detail });
  if (members.root.deleted !== 0 && !includeDeleted) return yield* refuse("deleted");
  const waiting = yield* sql`
    SELECT 1 FROM orchestration_v2_legacy_imports
    WHERE transcript_imported_at IS NULL AND thread_id IN (SELECT value FROM json_each(${ids}))
    LIMIT 1
  `;
  if (waiting.length > 0) return yield* refuse("not_loaded");
  const open = yield* unfinished(ids);
  if (open !== null) return yield* refuse("busy", open);
  return members;
});

const exportSnapshot = Effect.fn("VoidSyncExport.exportSnapshot")(function* <E, R>(
  options: VoidSyncExportOptions<E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { threadId } = options;
  const {
    root,
    ids: threadIds,
    nodes,
  } = yield* membersAtRest(threadId, options.includeDeleted === true);
  const ids = JSON.stringify(threadIds);

  const [migration] = yield* sql<{ readonly id: number }>`
    SELECT MAX(migration_id) AS id FROM effect_sql_migrations
  `;
  const revision = yield* readRevision(ids);
  const references = yield* readReferences(threadId, ids);
  const shown = yield* readShown(ids);
  const place = yield* readPlace(threadId, ids);
  const { keepsFolder, toPackage } = yield* options.place(place);
  const context = { keepsFolder, limits: yield* usageLimits(ids) };

  const fingerprint = makeFingerprint();
  const sections = makeSections(options.onSection);
  const rows: Record<string, number> = {};
  const attachments = new Set<string>();
  const sessions = new Map<string, { readonly driver: string; readonly nativeId: string }>();
  const worktrees: Array<string> = [];
  let info: Record<string, unknown> = {};
  let sliceStart = performance.now();

  const take = ({ table, thread }: VoidSyncTable, stored: VoidSyncRow) => {
    const clean = voidSyncCleanRow(table, stored, context);
    const row = toPackage(table, clean.row);
    const payload =
      row === clean.row || typeof row.payload_json !== "string"
        ? clean.payload
        : (JSON.parse(row.payload_json) as Record<string, unknown>);
    const owner = String(row[thread]);
    // T3 Code empties a deleted thread at some later time, or never while a fork shows it. That is
    // no change of content, so a deleted subagent or side chat counts for nothing from the start.
    const gone =
      nodes.get(owner)?.deleted === 1 && (table === VOID_SYNC_THREADS || owner !== threadId);
    const content = gone ? null : voidSyncContent(table, payload);
    if (content !== null) fingerprint.add(content);
    if (payload === undefined) return row;
    if (table === `${V2}messages` || table === `${V2}turn_items`) {
      for (const id of attachmentIds(owner, payload)) attachments.add(id);
    } else if (table === `${V2}provider_threads`) {
      const ref = payload.nativeThreadRef;
      if (isRecord(ref) && typeof ref.nativeId === "string") {
        const session = { driver: String(ref.driver), nativeId: ref.nativeId };
        sessions.set(JSON.stringify(session), session);
      }
    } else if (table === VOID_SYNC_THREADS) {
      if (owner === threadId) {
        info = Object.fromEntries(INFO.map((key) => [key, payload[key] ?? null]));
      }
      if (!keepsFolder && String(stored.payload_json).includes('"worktreePath":"')) {
        worktrees.push(owner);
      }
    }
    return row;
  };

  for (const entry of VOID_SYNC_TABLES) {
    let taken = 0;
    yield* eachPage(entry, ids, (page) =>
      Effect.gen(function* () {
        sliceStart = performance.now();
        for (const stored of page) {
          yield* sections.add(entry.table, take(entry, stored));
          taken += 1;
          if (performance.now() - sliceStart < VOID_SYNC_SLICE_MS) continue;
          yield* voidSyncPause;
          sliceStart = performance.now();
        }
      }),
    );
    sections.endTable();
    if (taken > 0) rows[entry.table] = taken;
  }
  yield* sections.end;

  const [project] = yield* sql<VoidSyncRow>`
    SELECT ${sql.literal(VOID_SYNC_PROJECT_COLUMNS.travels.join(", "))} FROM projection_projects
    WHERE project_id = ${place.projectId}
  `;
  return {
    threadId,
    schema: migration!.id,
    fingerprint: fingerprint.done(),
    revision,
    threadIds,
    ...references,
    shown,
    rows,
    sections: sections.written,
    project: project === undefined ? null : toPackage(VOID_SYNC_PROJECTS, project),
    info,
    attachments: [...attachments].toSorted(),
    sessions: [...sessions.values()],
    worktrees,
    deleted: root.deleted !== 0,
  } satisfies VoidSyncExport;
});

export const inSnapshot = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql.withTransaction(effect).pipe(NodeSqliteClient.readOnly),
  );

/** One thread as a package. It fails with VoidSyncExportRefused when the thread is not at rest. */
export const voidSyncExport = <E = never, R = never>(options: VoidSyncExportOptions<E, R>) =>
  inSnapshot(exportSnapshot(options));

/**
 * The number an export of the thread would carry now. It also moves when nothing of the content
 * changed, so another one only means: look again.
 */
export const voidSyncRevision = (threadId: ThreadId) =>
  inSnapshot(
    membersOf(threadId).pipe(Effect.flatMap(({ ids }) => readRevision(JSON.stringify(ids)))),
  );

/** A thread that makes a package of its own. */
export interface VoidSyncListed {
  readonly threadId: string;
  readonly title: string;
  readonly projectId: string;
  readonly updatedAt: string;
  readonly archived: boolean;
  /** The user deleted it here. */
  readonly deleted: boolean;
  /** As in an export: moves with everything that happens to it or to a thread below it. */
  readonly revision: number;
}

export const listOf = Effect.fn("VoidSyncExport.listOf")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* sql<
    ThreadNode & {
      readonly title: string;
      readonly project: string;
      readonly updated: string;
      readonly archived: number;
      readonly sequence: number | null;
    }
  >`
    SELECT ${sql.literal(THREAD_NODE)}, title, project_id AS project, updated_at AS updated,
      archived_at IS NOT NULL AS archived,
      (
        SELECT MAX(sequence) FROM orchestration_events
        WHERE aggregate_kind = 'thread' AND stream_id = thread_id
      ) AS sequence
    FROM orchestration_v2_projection_threads ORDER BY rowid
  `;
  const children = yield* sql<{ readonly id: string; readonly parent: string }>`
    SELECT child_thread_id AS id, thread_id AS parent FROM orchestration_v2_projection_subagents
    WHERE child_thread_id IS NOT NULL
  `;
  const known = new Map(threads.map((thread) => [thread.id, thread]));
  const parents = new Map(children.map(({ id, parent }) => [id, parent]));
  const revisions = new Map<string, number>();
  for (const thread of threads) {
    if (thread.step !== 0) continue;
    const seen = new Set<string>();
    let top: string | null | undefined = thread.id;
    while (top != null && !seen.has(top) && known.get(top)?.nested !== 0) {
      seen.add(top);
      top = known.get(top)?.parent ?? parents.get(top);
    }
    if (top == null) continue;
    revisions.set(top, Math.max(revisions.get(top) ?? 0, thread.sequence ?? 0));
  }
  return threads
    .filter(({ nested, step }) => nested === 0 && step === 0)
    .map((thread): VoidSyncListed => ({
      threadId: thread.id,
      title: thread.title,
      projectId: thread.project,
      updatedAt: thread.updated,
      archived: thread.archived !== 0,
      deleted: thread.deleted !== 0,
      revision: revisions.get(thread.id) ?? 0,
    }));
});
