// Void Code: texts in T3 Code's own settings (apply-source.mjs, identity-source.mjs).
import { useGT } from "gt-react";

/** Settings → Projects & Git → Folders & worktrees, the branch prefix: Void Code's default is void/. */
export function VoidBranchPrefixHint() {
  const gt = useGT();
  return gt`For example, void or void/ produces void/add-search. Leave empty for no prefix.`;
}

/** Set up Tailscale HTTPS: T3 Code suggests the same port, and Tailscale gives it to the app that starts last. */
export function VoidTailscalePortHint() {
  const gt = useGT();
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {gt`If another app on this computer already uses this port with Tailscale, choose a different one, such as 8443.`}
    </p>
  );
}
