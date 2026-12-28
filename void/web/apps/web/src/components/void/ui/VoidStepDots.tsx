import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";

import { cn } from "../../../lib/utils";

/** The steps of a setup with their names, one filled dot after the other: gold marks the active and the finished ones. */
export function VoidStepDots({ steps, current }: { steps: readonly string[]; current: number }) {
  const gt = useGT();
  return (
    <ol
      className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1"
      aria-label={gt`Setup progress`}
    >
      {steps.map((name, index) => (
        <li
          key={name}
          aria-current={index === current ? "step" : undefined}
          className={cn(
            "flex items-center gap-1.5 text-xs",
            index === current ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "grid size-4 place-items-center rounded-full text-2xs",
              index < current
                ? "bg-void-gold text-void-gold-ink"
                : index === current
                  ? "ring-2 ring-void-gold ring-inset"
                  : "ring-1 ring-border ring-inset",
            )}
          >
            {index < current ? <CheckIcon className="size-3" /> : index + 1}
          </span>
          {name}
          <span className="sr-only">
            {index < current ? gt`(done)` : index === current ? gt`(current step)` : ""}
          </span>
        </li>
      ))}
    </ol>
  );
}
