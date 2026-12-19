// Void Code: T3 Code's sentences about product usage data, made true for Void Code (Z5): it sends none. The privacy
// link leads to Void Code's own privacy policy (an anchor in legalLinks.ts).
import { useGT } from "gt-react";

import { PRIVACY_POLICY_URL } from "../../legalLinks";

/** The privacy row on the About page. */
export function VoidPrivacySentence() {
  const gt = useGT();
  return gt`What Void Code sends where. It sends no product usage data.`;
}

/** The line at the bottom of the Welcome page. */
export function VoidUsageDataNotice() {
  const gt = useGT();
  return (
    <span data-void-usage-data-notice>
      {gt`Void Code sends no product usage data.`}{" "}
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
