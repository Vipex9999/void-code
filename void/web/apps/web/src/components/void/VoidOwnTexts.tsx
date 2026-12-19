// Void Code: texts of T3 Code's own settings that name Void Code's command and branch prefix (apply-source.mjs).
import { msg, useGT } from "gt-react";

/** Settings → About, the command row: the CLI answers to `void` too (void.cmd beside t3.cmd). */
export const VOID_CLI_SENTENCE = msg("Run Void Code's CLI as `void` from any terminal.");

/** Settings → Worktrees, the branch prefix: Void Code's default is void/. */
export function VoidBranchPrefixHint() {
  const gt = useGT();
  return gt`For example, void or void/ produces void/add-search. Leave empty for no prefix.`;
}
