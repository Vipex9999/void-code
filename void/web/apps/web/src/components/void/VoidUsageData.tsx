// Void Code: T3 Code's sentences about product usage data, made true for Void Code (Z5). Void Code sends none
// unless the user turns it on under Settings → About Void Code; a managed policy that turns it off keeps its own
// sentence in T3 Code's code.
import { useGT } from "gt-react";

import { PRIVACY_POLICY_URL } from "../../legalLinks";
import { UPSTREAM_NAME } from "./voidUpstream";

/** The privacy row on T3 Code's About page. */
export function VoidPrivacySentence() {
  const gt = useGT();
  return gt`How ${{ product: UPSTREAM_NAME }} handles your data. Void Code sends pseudonymous product usage data only if you turn it on under About Void Code.`;
}

/** The line at the bottom of the Welcome page. */
export function VoidUsageDataNotice() {
  const gt = useGT();
  return (
    <span data-void-usage-data-notice>
      {gt`Void Code sends no product usage data unless you turn it on under Settings, About Void Code.`}{" "}
      <a
        className="underline decoration-current/40 underline-offset-2 hover:text-muted-foreground"
        href={PRIVACY_POLICY_URL}
        target="_blank"
        rel="noreferrer noopener"
      >
        {gt`Privacy policy`}
      </a>
    </span>
  );
}
