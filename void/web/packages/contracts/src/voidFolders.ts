// Void Code: moving projects and No project threads out of the data folder (Settings → Projects & Git → Folders & worktrees → Project
// folders). A dry run lists what would move; a real run moves it and says what happened to each folder.
import * as Schema from "effect/Schema";

export const VoidRelocateFoldersInput = Schema.Struct({
  dryRun: Schema.Boolean,
});
export type VoidRelocateFoldersInput = typeof VoidRelocateFoldersInput.Type;

export const VoidRelocateFoldersItem = Schema.Struct({
  kind: Schema.Literals(["project", "thread"]),
  title: Schema.String,
  from: Schema.String,
  /** Empty when the move failed before a destination was chosen. */
  to: Schema.String,
  status: Schema.Literals(["planned", "moved", "skipped"]),
  /** busy: a thread is still working; in-use: a program holds the folder open; failed: see detail. */
  reason: Schema.optionalKey(Schema.Literals(["busy", "in-use", "failed"])),
  detail: Schema.optionalKey(Schema.String),
});
export type VoidRelocateFoldersItem = typeof VoidRelocateFoldersItem.Type;

export const VoidRelocateFoldersResult = Schema.Struct({
  projectsRoot: Schema.String,
  scratchRoot: Schema.String,
  customProjects: Schema.Boolean,
  customScratch: Schema.Boolean,
  items: Schema.Array(VoidRelocateFoldersItem),
});
export type VoidRelocateFoldersResult = typeof VoidRelocateFoldersResult.Type;
