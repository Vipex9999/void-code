// Void Code: the rules behind Settings → Projects & Git → Folders & worktrees → Project folders (VoidProjectFolders.tsx).
import type { VoidRelocateFoldersResult } from "@t3tools/contracts";

export type VoidFolderKey = "voidProjectsDirectory" | "voidScratchDirectory";

/** A full path: a drive (C:\), a network share (\\server), a root (/) or the home folder (~). */
const fullPath = (value: string) => /^(?:[A-Za-z]:[\\/]|\\\\|\/|~(?:[\\/]|$))/.test(value);

const folderKey = (value: string) =>
  value
    .trim()
    .replace(/[\\/]+$/, "")
    .replaceAll("\\", "/")
    .toLowerCase();

/** Why a folder cannot be saved: not a full path, or the projects folder and the No project folder are one. */
export function voidFolderProblem(
  key: VoidFolderKey,
  value: string,
  current: { readonly voidProjectsDirectory: string; readonly voidScratchDirectory: string },
): "relative" | "same" | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (!fullPath(trimmed)) return "relative";
  const other =
    key === "voidProjectsDirectory" ? current.voidScratchDirectory : current.voidProjectsDirectory;
  if (other.trim() === "") return null;
  const scratch = folderKey(key === "voidScratchDirectory" ? trimmed : other);
  const projects = folderKey(key === "voidProjectsDirectory" ? trimmed : other);
  // The No project folder may lie inside the projects folder, never be it or hold it.
  if (scratch === projects || projects.startsWith(`${scratch}/`)) return "same";
  return null;
}

export function voidFolderSummary(result: VoidRelocateFoldersResult) {
  return {
    planned: result.items.filter((item) => item.status === "planned"),
    moved: result.items.filter((item) => item.status === "moved"),
    skipped: result.items.filter((item) => item.status === "skipped"),
  };
}
