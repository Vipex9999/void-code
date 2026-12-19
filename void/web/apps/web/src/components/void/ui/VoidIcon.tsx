import type { LucideIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { voidIconClass } from "./voidUi";

/** A Lucide symbol as a line, no box, no emoji: grey while off, gold while on. */
export function VoidIcon({
  icon: Icon,
  on = false,
  className,
}: {
  readonly icon: LucideIcon;
  readonly on?: boolean;
  readonly className?: string;
}) {
  return (
    <Icon
      aria-hidden
      data-void-icon={on ? "on" : "off"}
      className={cn("size-4 shrink-0", voidIconClass(on), className)}
    />
  );
}
