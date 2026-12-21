// Void Code: a text of T3 Code's own settings that names Void Code's branch prefix (apply-source.mjs).
import { useGT } from "gt-react";

/** Settings → Worktrees, the branch prefix: Void Code's default is void/. */
export function VoidBranchPrefixHint() {
  const gt = useGT();
  return gt`For example, void or void/ produces void/add-search. Leave empty for no prefix.`;
}
