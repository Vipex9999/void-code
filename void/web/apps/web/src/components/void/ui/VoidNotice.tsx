import type { ReactNode } from "react";

import { cn } from "../../../lib/utils";
import { ComposerBanner } from "../../chat/ComposerBanner";
import { VOID_MOTION, voidNoticeVariant, type VoidTone } from "./voidUi";

/**
 * A notice line. Above the composer it joins T3 Code's banner stack (the stack keeps the order and the space the chat
 * reserves); in settings it is a plain line in the page. Only a notice that needs the user takes the warning look.
 */
export function VoidNotice({
  icon,
  tone = "quiet",
  action,
  placement = "composer",
  label,
  children,
}: {
  readonly icon?: ReactNode;
  readonly tone?: VoidTone;
  readonly action?: ReactNode;
  readonly placement?: "composer" | "settings";
  readonly label?: string;
  readonly children: ReactNode;
}) {
  if (placement === "settings") {
    return (
      <div
        role={tone === "needs-you" ? "status" : undefined}
        data-void-notice={tone}
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs sm:px-4",
          tone === "needs-you" ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {icon ? <span className="flex shrink-0 items-center [&_svg]:size-4">{icon}</span> : null}
        <span className="min-w-0 flex-1">{children}</span>
        {action ? <span className="flex shrink-0 items-center">{action}</span> : null}
      </div>
    );
  }
  return (
    <ComposerBanner.Attachment data-void-notice={tone} className={VOID_MOTION}>
      <ComposerBanner.Root
        role={tone === "needs-you" ? "status" : "region"}
        aria-label={label}
        variant={voidNoticeVariant(tone)}
        density="comfortable"
      >
        <ComposerBanner.Row>
          {icon ? <ComposerBanner.Icon>{icon}</ComposerBanner.Icon> : null}
          <ComposerBanner.Content>
            <span className="min-w-0">{children}</span>
          </ComposerBanner.Content>
          {action}
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
