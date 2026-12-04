// Void Code: the approval card for Computer Use. One app (or one extra right) per card, with the app's own icon,
// its tier as a badge, a warning for apps that can run anything, and two plain buttons.
import { useGT } from "gt-react";
import { AppWindowIcon, ClipboardIcon, KeyboardIcon, TriangleAlertIcon } from "lucide-react";
import { memo, use, useState } from "react";

import { type PendingApproval } from "../../session-logic";
import { Button } from "../ui/button";
import { TimelineRowCtx } from "./timelineRowContext";
import { type VoidComputerCard, voidComputerIconUrl } from "./voidComputerCard";

function AppIcon({ card }: { card: VoidComputerCard }) {
  const [broken, setBroken] = useState(false);
  const fallback =
    card.kind === "systemKeys" ? KeyboardIcon : card.kind === "app" ? AppWindowIcon : ClipboardIcon;
  const Fallback = fallback;
  if (card.icon && !broken) {
    return (
      <img
        src={voidComputerIconUrl(card.icon)}
        alt=""
        aria-hidden
        draggable={false}
        className="size-7 shrink-0 object-contain"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
      <Fallback aria-hidden className="size-4" />
    </span>
  );
}

export const VoidComputerAccessCard = memo(function VoidComputerAccessCard({
  approval,
  card,
}: {
  approval: PendingApproval;
  card: VoidComputerCard;
}) {
  const gt = useGT();
  const { respondingRequestIds, canOperateThread, onRespondToApproval } = use(TimelineRowCtx);
  const live = approval.responseCapability === "live";
  const busy = respondingRequestIds.includes(approval.requestId);
  const disabled = !live || busy || !canOperateThread || !onRespondToApproval;
  const answer = (decision: "accept" | "decline") => {
    if (!disabled) void onRespondToApproval?.(approval.requestId, decision);
  };

  const app = card.app ?? "";
  const title =
    card.kind === "clipboardRead"
      ? gt("Void Code wants to read your clipboard")
      : card.kind === "clipboardWrite"
        ? gt("Void Code wants to write to your clipboard")
        : card.kind === "systemKeys"
          ? gt("Void Code wants to press system key combos")
          : gt("Void Code wants to use {app} on your computer", { app });
  const name =
    card.kind === "clipboardRead"
      ? gt("Read clipboard")
      : card.kind === "clipboardWrite"
        ? gt("Write clipboard")
        : card.kind === "systemKeys"
          ? gt("Win key, Alt+Tab, Alt+F4")
          : app;
  const badge =
    card.tier === "full"
      ? gt("Full control")
      : card.tier === "click"
        ? gt("Click only")
        : card.tier === "read"
          ? gt("View only")
          : null;
  const explanation =
    card.tier === "full"
      ? gt(
          "Full control: Void Code can use this app with the mouse and keyboard, including changing or deleting what is in it, without asking again.",
        )
      : card.tier === "click"
        ? gt(
            "Click only: Void Code can see this app, scroll and left-click. Typing, keys, right clicks and dragging stay blocked.",
          )
        : card.tier === "read"
          ? gt("View only: Void Code can see this app in screenshots, but not click or type in it.")
          : null;

  return (
    <div
      role="group"
      aria-label={title}
      data-v2-item-type="approval_request"
      className="my-2 w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xs"
    >
      <div className="space-y-0.5 px-4 pt-3 pb-2.5">
        <div className="font-medium text-foreground text-sm">{title}</div>
        {card.reason ? (
          <div className="select-text text-muted-foreground text-sm wrap-anywhere">
            {card.reason}
          </div>
        ) : null}
      </div>
      <div className="mx-3 overflow-hidden rounded-lg border border-border bg-background/60">
        <div className="flex items-center gap-3 px-3 py-2.5">
          <AppIcon card={card} />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
            {name}
          </span>
          {badge ? (
            <span
              className={
                card.tier === "full"
                  ? "shrink-0 rounded-md bg-[#ffc85a]/15 px-1.5 py-0.5 font-semibold text-[#b8860b] text-[11px] dark:text-[#ffc85a]"
                  : "shrink-0 rounded-md bg-sky-500/15 px-1.5 py-0.5 font-semibold text-sky-700 text-[11px] dark:text-sky-300"
              }
            >
              {badge}
            </span>
          ) : null}
        </div>
        {card.risk ? (
          <div className="flex gap-2 px-3 pb-2.5 text-destructive text-xs">
            <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            <div className="min-w-0 space-y-1">
              <div>{gt("Can open, change or delete any file and run apps and scripts.")}</div>
              {card.path ? (
                <div className="select-text font-mono text-[11px] text-muted-foreground wrap-anywhere">
                  {card.path.toLowerCase()}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
        <div className="border-border border-t px-3 py-2.5 text-muted-foreground text-xs leading-relaxed">
          {explanation ? <>{explanation} </> : null}
          {gt(
            "This approval lasts until the end of this thread. Your other windows are hidden and come back when Void Code is done. Esc stops it at any time.",
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 px-3 py-3">
        {live ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={() => answer("decline")}
            >
              {gt("Decline")}
            </Button>
            <Button size="sm" disabled={disabled} onClick={() => answer("accept")}>
              {gt("Allow for this thread")}
            </Button>
          </>
        ) : (
          <span className="text-warning text-xs">
            {gt("Provider process is gone. Interrupt or restart the run to respond.")}
          </span>
        )}
      </div>
    </div>
  );
});
