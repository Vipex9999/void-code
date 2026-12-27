// The mark at a tab of something the user has switched on: a golden dot, or a warning sign when it does not work. The
// sign has its own form, as gold and orange dots look too much alike.
import { CircleAlertIcon } from "lucide-react";

export function VoidWarningMark({ label }: { readonly label: string }) {
  return (
    <CircleAlertIcon
      role="img"
      aria-label={label}
      aria-hidden={false}
      className="size-3.5 shrink-0 text-warning-foreground"
    />
  );
}

export function VoidOnMark({ label }: { readonly label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      className="size-1.5 shrink-0 rounded-full bg-void-gold-foreground"
    />
  );
}
