import { useGT } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "../../../lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../ui/collapsible";

/** "Show technical details": paths, commands and services stay out of the main text until someone asks (V8). */
export function VoidTechDetails({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={className} data-void-tech-details="">
      <CollapsibleTrigger className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
        {open ? gt`Hide technical details` : gt`Show technical details`}
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="mt-1.5 space-y-1 font-mono text-2xs leading-relaxed break-all text-muted-foreground">
          {children}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
