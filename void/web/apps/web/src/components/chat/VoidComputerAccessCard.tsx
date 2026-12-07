// Void Code: the approval card for Computer Use. All apps (and extra rights) of one request on one card, each with
// the app's own icon, its tier as a badge, a warning where it is risky and a tick to leave it out. The same card
// answers an MCP elicitation that T3 Code shows (Claude, Codex) or a card the Computer Use service keeps for a
// provider that does not pass those on (Antigravity, the Gemini CLI; see VoidComputerWindowCards).
import { useGT } from "gt-react";
import { AppWindowIcon, ClipboardIcon, KeyboardIcon, TriangleAlertIcon } from "lucide-react";
import { memo, type ReactNode, use, useState } from "react";

import { type PendingApproval } from "../../session-logic";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { TimelineRowCtx } from "./timelineRowContext";
import {
  type VoidComputerApp,
  type VoidComputerCard,
  type VoidComputerExtra,
  type VoidComputerTier,
  sendVoidComputerSelection,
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
    tier === "full" ? gt`Full control` : tier === "click" ? gt`Click only` : gt`View only`;
  return (
    <span
      className={
        tier === "full"
          ? "shrink-0 rounded-md bg-void-gold-surface px-1.5 py-0.5 font-semibold text-2xs text-void-gold-foreground"
          : "shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-semibold text-2xs text-muted-foreground"
      }
    >
      {label}
    </span>
  );
}

/** One line of the card; with more than one line, a tick in front lets the user leave it out. */
function Row({
  tick,
  children,
  below,
}: {
  tick: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void } | null;
  children: ReactNode;
  below?: ReactNode;
}) {
  const head = <div className="flex min-w-0 flex-1 items-center gap-3">{children}</div>;
  return (
    <div className="px-3 py-2.5">
      {tick ? (
        <label className="flex cursor-pointer items-center gap-3 has-disabled:cursor-not-allowed">
          <Checkbox
            checked={tick.checked}
            disabled={tick.disabled}
            onCheckedChange={(checked) => tick.onChange(checked === true)}
          />
          {head}
        </label>
      ) : (
        head
      )}
      {below ? <div className={tick ? "mt-2 ps-7" : "mt-2"}>{below}</div> : null}
    </div>
  );
}

function AppWarning({ app }: { app: VoidComputerApp }) {
  const gt = useGT();
  if (!app.risk) return null;
  return (
    <div className="flex gap-2 text-destructive text-xs">
      <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
      <div className="min-w-0 space-y-1">
        <div>
          {app.risk === "web"
            ? gt`Websites can try to slip Void Code false instructions. It never enters passwords, never pays and does not change account settings.`
            : gt`Can open, change or delete any file and run apps and scripts.`}
        </div>
        {app.path && app.risk === "runs-anything" ? (
          <div className="select-text font-mono text-2xs text-muted-foreground wrap-anywhere">
            {app.path.toLowerCase()}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ExtraName({ extra }: { extra: VoidComputerExtra }) {
  const gt = useGT();
  return (
    <>
      <FallbackIcon Icon={extra === "systemKeys" ? KeyboardIcon : ClipboardIcon} />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
        {extra === "clipboardRead"
          ? gt`Read clipboard`
          : extra === "clipboardWrite"
            ? gt`Write clipboard`
            : gt`Win key, Alt+Tab, Alt+F4`}
      </span>
    </>
  );
}

/** The card itself; the caller decides where the answer goes. `onAccept` says whether the answer arrived. */
export const VoidComputerCardView = memo(function VoidComputerCardView({
  card,
  live,
  disabled: blocked,
  onDecline,
  onAccept,
}: {
  card: VoidComputerCard;
  live: boolean;
  disabled: boolean;
  onDecline: () => void;
  onAccept: (apps: string[], extras: VoidComputerExtra[]) => Promise<boolean>;
}) {
  const gt = useGT();
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const disabled = blocked || sending;

  const keys = [
    ...card.apps.map((app) => `app:${app.app}`),
    ...card.extras.map((extra) => `extra:${extra}`),
  ];
  const count = keys.length;
  const chosen = keys.filter((key) => !leftOut.has(key)).length;
  const tick = (key: string) =>
    count > 1
      ? {
          checked: !leftOut.has(key),
          disabled,
          onChange: (checked: boolean) =>
            setLeftOut((current) => {
              const next = new Set(current);
              if (checked) next.delete(key);
              else next.add(key);
              return next;
            }),
        }
      : null;

  const decline = () => {
    if (!disabled) onDecline();
  };
  const accept = async () => {
    if (disabled || chosen === 0) return;
    setSending(true);
    setFailed(false);
    const apps = card.apps.filter((app) => !leftOut.has(`app:${app.app}`)).map((app) => app.app);
    const extras = card.extras.filter((extra) => !leftOut.has(`extra:${extra}`));
    const delivered = await onAccept(apps, extras);
    setSending(false);
    if (!delivered) setFailed(true);
  };

  const onlyExtra = card.apps.length === 0 && card.extras.length === 1 ? card.extras[0] : null;
  const title =
    card.apps.length === 1
      ? gt`Void Code wants to use ${{ app: card.apps[0]?.app ?? "" }} on your computer`
      : card.apps.length > 1
        ? gt`Void Code wants to use these apps on your computer`
        : onlyExtra === "clipboardRead"
          ? gt`Void Code wants to read your clipboard`
          : onlyExtra === "clipboardWrite"
            ? gt`Void Code wants to write to your clipboard`
            : onlyExtra === "systemKeys"
              ? gt`Void Code wants to press system key combos`
              : gt`Void Code wants these rights on your computer`;
  const tiers = new Set(card.apps.map((app) => app.tier));
  const explanations = [
    tiers.has("full")
      ? gt`Full control: Void Code can use the app with the mouse and keyboard, including changing or deleting what is in it, without asking again.`
      : null,
    tiers.has("click")
      ? gt`Click only: Void Code can see the app, scroll and left-click. Typing, keys, right clicks and dragging stay blocked.`
      : null,
    tiers.has("read")
      ? gt`View only: Void Code can see the app in screenshots, but not click or type in it.`
      : null,
  ].filter((line): line is string => line !== null);
  const allowLabel =
    count === 1
      ? gt`Allow for this thread`
      : chosen === count
        ? gt`Allow all for this thread`
        : gt`Allow ${{ count: chosen }} for this thread`;

  return (
    <div
      role="group"
      aria-label={title}
      data-v2-item-type="approval_request"
      className="my-2 w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xs"
    >
      <div className="space-y-0.5 px-4 pt-3 pb-2.5">
        <div className="flex items-center gap-1.5 pb-1 font-semibold text-2xs text-void-gold-foreground uppercase tracking-wide">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-void-gold" />
          {gt`Computer Use`}
        </div>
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
            <Row
              key={`app:${app.app}`}
              tick={tick(`app:${app.app}`)}
              below={app.risk ? <AppWarning app={app} /> : null}
            >
              <AppIcon icon={app.icon} />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
                {app.app}
              </span>
              <TierBadge tier={app.tier} />
            </Row>
          ))}
          {card.extras.map((extra) => (
            <Row key={`extra:${extra}`} tick={tick(`extra:${extra}`)}>
              <ExtraName extra={extra} />
            </Row>
          ))}
        </div>
        <div className="space-y-1.5 border-border border-t px-3 py-2.5 text-muted-foreground text-xs leading-relaxed">
          {explanations.map((line) => (
            <div key={line}>{line}</div>
          ))}
          <div>
            {gt`This approval lasts until the end of this thread. Your other windows are hidden and come back when Void Code is done. Esc stops it at any time.`}
          </div>
        </div>
      </div>
      {failed ? (
        <div className="px-4 pt-3 text-destructive text-xs">
          {gt`Computer Use did not answer, so nothing was allowed. Try again.`}
        </div>
      ) : null}
      <div className="flex items-center justify-between gap-2 px-3 py-3">
        {live ? (
          <>
            <Button size="sm" variant="outline" disabled={disabled} onClick={decline}>
              {gt`Decline`}
            </Button>
            <Button
              size="sm"
              variant="void-gold"
              disabled={disabled || chosen === 0}
              onClick={() => void accept()}
            >
              {allowLabel}
            </Button>
          </>
        ) : (
          <span className="text-warning text-xs">
            {gt`Provider process is gone. Interrupt or restart the run to respond.`}
          </span>
        )}
      </div>
    </div>
  );
});

/** An approval request that T3 Code shows in the thread: the ticks go to the service, then the card says yes. */
export const VoidComputerAccessCard = memo(function VoidComputerAccessCard({
  approval,
  card,
}: {
  approval: PendingApproval;
  card: VoidComputerCard;
}) {
  const { respondingRequestIds, canOperateThread, onRespondToApproval } = use(TimelineRowCtx);
  const live = approval.responseCapability === "live";
  const disabled =
    !live ||
    respondingRequestIds.includes(approval.requestId) ||
    !canOperateThread ||
    !onRespondToApproval;
  return (
    <VoidComputerCardView
      card={card}
      live={live}
      disabled={disabled}
      onDecline={() => void onRespondToApproval?.(approval.requestId, "decline")}
      onAccept={async (apps, extras) => {
        // The ticks go to the Computer Use service first; only then does the card say yes.
        const delivered = await sendVoidComputerSelection(card.id, apps, extras);
        if (delivered) void onRespondToApproval?.(approval.requestId, "accept");
        return delivered;
      }}
    />
  );
});
