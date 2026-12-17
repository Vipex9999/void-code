import type { OrchestrationV2PlanStep, ScopedThreadRef } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { CheckIcon, CircleDotIcon, CircleIcon, ListTodoIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useQuietThreadProjection } from "../../state/entities";
import { ComposerBanner } from "../chat/ComposerBanner";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  readTaskDockFolded,
  resolveTaskDock,
  taskDockProgress,
  writeTaskDockFolded,
} from "./voidTaskDock";

const STATUS_LABEL = {
  pending: msg({ context: "task step that has not started" })`Pending`,
  running: msg("Running"),
  completed: msg("Completed"),
} satisfies Record<OrchestrationV2PlanStep["status"], string | Msg>;

const FADE_IN =
  "transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none";

/**
 * The agent's task list, tucked above the composer so it stays in view while tools run (the chat keeps one quiet row
 * per update, but those scroll away). Open by default with every step; one click folds it to a single line with the
 * current step, and that choice is remembered. Gold marks only details: the list symbol, the check marks, the active
 * step and the hairline of progress. State is never colour alone: each step has its own symbol and a hidden label.
 */
export function VoidTaskDock({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const m = useMessages();
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const [folded, setFolded] = useState(() => readTaskDockFolded());
  const [dismissed, setDismissed] = useState<string | null>(null);

  const dock = resolveTaskDock(projection);
  if (dock === null || dock.signature === dismissed) return null;

  const count = (
    <ComposerBanner.Count>
      {dock.done}/{dock.total}
    </ComposerBanner.Count>
  );

  // Done: a quiet line, no list. It can be sent away; the next update of the list brings it back.
  if (dock.finished) {
    return (
      <ComposerBanner.Attachment data-void-task-dock="finished" className={FADE_IN}>
        <ComposerBanner.Root role="region" aria-label={gt`Tasks`} density="comfortable">
          <ComposerBanner.Row>
            <ComposerBanner.Icon>
              <CheckIcon className="text-void-gold-foreground" />
            </ComposerBanner.Icon>
            <ComposerBanner.Content>
              <span className="shrink-0 text-muted-foreground">{gt`Tasks`}</span>
              <ComposerBanner.Separator />
              <span className="min-w-0 flex-1 truncate text-muted-foreground/80">
                {gt`All done`}
              </span>
            </ComposerBanner.Content>
            <ComposerBanner.Actions className="gap-0">
              {count}
              <ComposerBanner.Dismiss
                aria-label={gt`Hide the finished task list`}
                title={gt`Hide the finished task list`}
                onClick={() => setDismissed(dock.signature)}
              />
            </ComposerBanner.Actions>
          </ComposerBanner.Row>
        </ComposerBanner.Root>
      </ComposerBanner.Attachment>
    );
  }

  const label = folded
    ? gt`Expand tasks, ${{ done: dock.done }} of ${{ total: dock.total }} completed`
    : gt`Collapse tasks, ${{ done: dock.done }} of ${{ total: dock.total }} completed`;

  return (
    <ComposerBanner.Attachment data-void-task-dock="active" className={FADE_IN}>
      <ComposerBanner.Root role="region" aria-label={gt`Tasks`} density="comfortable">
        <Collapsible
          open={!folded}
          onOpenChange={(open) => {
            setFolded(!open);
            writeTaskDockFolded(!open);
          }}
        >
          <CollapsibleTrigger
            render={<ComposerBanner.Row render={<button type="button" />} />}
            aria-label={label}
            title={label}
            data-void-task-dock-toggle={folded ? "folded" : "open"}
          >
            <ComposerBanner.Icon>
              <ListTodoIcon className="text-void-gold-foreground" />
            </ComposerBanner.Icon>
            <ComposerBanner.Content>
              <span className="shrink-0 font-medium text-foreground/85">{gt`Tasks`}</span>
              {folded && dock.current ? (
                <>
                  <ComposerBanner.Separator />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {dock.current.text}
                  </span>
                </>
              ) : null}
            </ComposerBanner.Content>
            <ComposerBanner.Actions className="gap-0">
              {count}
              <ComposerBanner.ToggleIcon expanded={!folded} />
            </ComposerBanner.Actions>
          </CollapsibleTrigger>
          {/* The hairline of progress; the count above says the same in text. */}
          <div aria-hidden className="mx-3 mb-1 h-px overflow-hidden rounded-full bg-foreground/10">
            <div
              className="h-full rounded-full bg-void-accent-line transition-[width] duration-300 motion-reduce:transition-none"
              style={{ width: `${Math.round(taskDockProgress(dock) * 100)}%` }}
            />
          </div>
          <CollapsiblePanel>
            <ComposerBanner.Scroll className="max-h-[min(13rem,30dvh)]">
              <ul data-void-task-dock-list className="flex flex-col pb-1.5">
                {dock.plan.steps.map((step) => (
                  <li
                    key={step.id}
                    className={cn(
                      "flex min-w-0 items-start gap-2 border-s-2 py-1 ps-2.5 pe-3 text-xs",
                      step.status === "running" ? "border-void-accent-line" : "border-transparent",
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "flex h-4 shrink-0 items-center [&>svg]:size-3.5",
                        step.status === "pending"
                          ? "text-muted-foreground/60"
                          : "text-void-gold-foreground",
                      )}
                    >
                      {step.status === "completed" ? (
                        <CheckIcon />
                      ) : step.status === "running" ? (
                        <CircleDotIcon />
                      ) : (
                        <CircleIcon />
                      )}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 wrap-anywhere",
                        step.status === "running"
                          ? "font-medium text-foreground"
                          : step.status === "completed"
                            ? "text-muted-foreground/70"
                            : "text-muted-foreground",
                      )}
                    >
                      <span className="sr-only">{m(STATUS_LABEL[step.status])}: </span>
                      {step.text}
                    </span>
                    {step.durationMs !== undefined ? (
                      <span className="shrink-0 text-3xs/4 text-muted-foreground/60 tabular-nums">
                        {formatDuration(step.durationMs, m)}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </ComposerBanner.Scroll>
          </CollapsiblePanel>
        </Collapsible>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
