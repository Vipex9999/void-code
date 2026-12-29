// Void Code: what the Welcome page says on a first start (void/welcome-source.mjs puts these into T3 Code's page): who
// greets, what an agent is and that it needs an account; and whose app the one for the phone is.
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { isElectron } from "~/env";
import { useClientSettings } from "../../hooks/useSettings";
import { UPSTREAM_NAME } from "./voidUpstream";

/**
 * The greeting for this computer. The second sentence says what to do first, or that it is done. On a first start it
 * stands alone: the welcome page before has greeted already (VoidWelcomeIntro.tsx).
 */
export function VoidWelcomeHeadline({
  readyCount,
  action,
}: {
  readonly readyCount: number;
  /** At the end of the headline, such as "Set up all". */
  readonly action: ReactNode;
}) {
  const gt = useGT();
  const firstStart = useClientSettings((settings) => settings.onboardingCompletedAt) === null;
  const greeted = isElectron && firstStart;
  return (
    <div data-void-welcome={readyCount > 0 ? "ready" : "connect"}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {greeted ? null : <>{gt`Welcome to Void Code.`} </>}
          <span className={greeted ? undefined : "text-muted-foreground"}>
            {readyCount > 0
              ? readyCount === 1
                ? gt`${{ count: readyCount }} agent ready.`
                : gt`${{ count: readyCount }} agents ready.`
              : gt`Connect an agent first.`}
          </span>
        </h1>
        {action}
      </div>
      <p className="mt-3 max-w-xl text-sm leading-relaxed text-pretty text-muted-foreground">
        {gt`Agents such as Claude Code or Codex write code for you and get things done on your PC. One is enough to start. You need an account with its provider.`}
      </p>
    </div>
  );
}

/** The row "Phone": the app on the phone is T3 Code's own, and it finds this computer through T3 Connect. */
export function VoidPhoneTitle() {
  const gt = useGT();
  return (
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-medium text-foreground">{gt`Threads on your phone`}</span>
      <span className="block text-xs text-muted-foreground">
        {gt`With the ${{ app: UPSTREAM_NAME }} app. You need a T3 Connect account for it.`}
      </span>
    </span>
  );
}

/** What the QR code is called for screen readers. */
export function useVoidPhoneAppTitle(): string {
  const gt = useGT();
  return gt`${{ app: UPSTREAM_NAME }} app for iPhone and Android`;
}

/** Beside "Start": what comes next. Only on a first start, since the list comes only then. */
export function VoidWelcomeNext() {
  const gt = useGT();
  const firstStart = useClientSettings((settings) => settings.onboardingCompletedAt) === null;
  if (!isElectron || !firstStart) return <span />;
  return (
    <span className="text-sm text-muted-foreground/60">
      {gt`Everything else is in the list “First steps” afterwards.`}
    </span>
  );
}
