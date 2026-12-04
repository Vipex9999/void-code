// Void Code: the approval card for Computer Use. All apps (and extra rights) of one request on one card, each with
// the app's own icon, its tier as a badge and a warning where it is risky, and two plain buttons.
import { useGT } from "gt-react";
import { AppWindowIcon, ClipboardIcon, KeyboardIcon, TriangleAlertIcon } from "lucide-react";
import { memo, use, useState } from "react";

import { type PendingApproval } from "../../session-logic";
import { Button } from "../ui/button";
import { TimelineRowCtx } from "./timelineRowContext";
import {
  type VoidComputerApp,
  type VoidComputerCard,
  type VoidComputerExtra,
  type VoidComputerTier,
  voidComputerIconUrl,
} from "./voidComputerCard";

function AppIcon({ icon }: { icon: string | null }) {
  const [broken, setBroken] = useState(false);
  if (icon && !broken) {
    return (
      <img
        src={voidComputerIconUrl(icon)}
        alt=""
        aria-hidden
        draggable={false}
        className="size-7 shrink-0 object-contain"
        onError={() => setBroken(true)}
      />
    );
  }
  return <FallbackIcon Icon={AppWindowIcon} />;
}

function FallbackIcon({ Icon }: { Icon: typeof AppWindowIcon }) {
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
      <Icon aria-hidden className="size-4" />
    </span>
  );
}

function TierBadge({ tier }: { tier: VoidComputerTier }) {
  const gt = useGT();
  const label =
    tier === "full" ? gt("Full control") : tier === "click" ? gt("Click only") : gt("View only");
  return (
    <span
      className={
        tier === "full"
          ? "shrink-0 rounded-md bg-warning/15 px-1.5 py-0.5 font-semibold text-2xs text-warning-foreground"
          : "shrink-0 rounded-md bg-info/15 px-1.5 py-0.5 font-semibold text-2xs text-info-foreground"
      }
    >
      {label}
    </span>
  );
}

function AppRow({ app }: { app: VoidComputerApp }) {
  const gt = useGT();
  return (
    <div className="px-3 py-2.5">
      <div className="flex items-center gap-3">
        <AppIcon icon={app.icon} />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
          {app.app}
        </span>
        <TierBadge tier={app.tier} />
      </div>
      {app.risk ? (
        <div className="mt-2 flex gap-2 text-destructive text-xs">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
          <div className="min-w-0 space-y-1">
            <div>
              {app.risk === "web"
                ? gt(
                    "Websites can try to slip Void Code false instructions. It never enters passwords, never pays and does not change account settings.",
                  )
                : gt("Can open, change or delete any file and run apps and scripts.")}
            </div>
            {app.path && app.risk === "runs-anything" ? (
              <div className="select-text font-mono text-2xs text-muted-foreground wrap-anywhere">
                {app.path.toLowerCase()}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ExtraRow({ extra }: { extra: VoidComputerExtra }) {
  const gt = useGT();
  const name =
    extra === "clipboardRead"
      ? gt("Read clipboard")
      : extra === "clipboardWrite"
        ? gt("Write clipboard")
        : gt("Win key, Alt+Tab, Alt+F4");
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <FallbackIcon Icon={extra === "systemKeys" ? KeyboardIcon : ClipboardIcon} />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">{name}</span>
    </div>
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

  const count = card.apps.length + card.extras.length;
  const onlyExtra = card.apps.length === 0 && card.extras.length === 1 ? card.extras[0] : null;
  const title =
    card.apps.length === 1
      ? gt("Void Code wants to use {app} on your computer", { app: card.apps[0]?.app ?? "" })
      : card.apps.length > 1
        ? gt("Void Code wants to use these apps on your computer")
        : onlyExtra === "clipboardRead"
          ? gt("Void Code wants to read your clipboard")
          : onlyExtra === "clipboardWrite"
            ? gt("Void Code wants to write to your clipboard")
            : onlyExtra === "systemKeys"
              ? gt("Void Code wants to press system key combos")
              : gt("Void Code wants these rights on your computer");
  const tiers = new Set(card.apps.map((app) => app.tier));
  const explanations = [
    tiers.has("full")
      ? gt(
          "Full control: Void Code can use the app with the mouse and keyboard, including changing or deleting what is in it, without asking again.",
        )
      : null,
    tiers.has("click")
      ? gt(
          "Click only: Void Code can see the app, scroll and left-click. Typing, keys, right clicks and dragging stay blocked.",
        )
      : null,
    tiers.has("read")
      ? gt("View only: Void Code can see the app in screenshots, but not click or type in it.")
      : null,
  ].filter((line): line is string => line !== null);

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
        <div className="divide-y divide-border">
          {card.apps.map((app) => (
            <AppRow key={`app:${app.app}`} app={app} />
          ))}
          {card.extras.map((extra) => (
            <ExtraRow key={`extra:${extra}`} extra={extra} />
          ))}
        </div>
        <div className="space-y-1.5 border-border border-t px-3 py-2.5 text-muted-foreground text-xs leading-relaxed">
          {explanations.map((line) => (
            <div key={line}>{line}</div>
          ))}
          <div>
            {gt(
              "This approval lasts until the end of this thread. Your other windows are hidden and come back when Void Code is done. Esc stops it at any time.",
            )}
          </div>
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
              {count > 1 ? gt("Allow all for this thread") : gt("Allow for this thread")}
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
