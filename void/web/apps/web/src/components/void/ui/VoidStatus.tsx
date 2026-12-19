import type { ReactNode } from "react";

import { cn } from "../../../lib/utils";
import { voidStatusDotClass, voidStatusTextClass, type VoidTone } from "./voidUi";

/** A state as a dot and a few quiet words; "needs-you" when the user has to act. */
export function VoidStatus({
  tone = "quiet",
  children,
  className,
}: {
  readonly tone?: VoidTone;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <span
      data-void-status={tone}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-xs",
        voidStatusTextClass(tone),
        className,
      )}
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", voidStatusDotClass(tone))}
      />
      <span className="min-w-0">{children}</span>
    </span>
  );
}
