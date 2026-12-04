// Void Code: the setup dialog of an extension, built like the SnapShots setup (ui/wizard and the
// permission checklist's rows). Every check the extension reports is a row; a row that is not in place
// offers the step that fixes it, and "Set up everything" runs them all in order.
import { T, useGT, useLocale } from "gt-react";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CodeIcon,
  CpuIcon,
  PlugIcon,
  PuzzleIcon,
  StethoscopeIcon,
} from "lucide-react";
import type { ComponentType } from "react";

import { Button } from "../../ui/button";
import { Dialog, DialogDescription } from "../../ui/dialog";
import { Spinner } from "../../ui/spinner";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "../../ui/wizard";
import {
  canRunSetup,
  checkAction,
  extensionBusy,
  hostText,
  type ExtensionCheck,
  type ExtensionView,
} from "./extensions.logic";

const CHECK_ICONS: Readonly<Record<string, ComponentType<{ className?: string }>>> = {
  python: CodeIcon,
  cpu: CpuIcon,
  plugin: PlugIcon,
  check: StethoscopeIcon,
};

export function ExtensionSetupDialog({
  extension,
  checking,
  onRunAction,
  onCheckAgain,
  onTurnOn,
  onClose,
}: {
  extension: ExtensionView;
  checking: boolean;
  onRunAction: (action: string) => void;
  onCheckAgain: () => void;
  onTurnOn: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const busy = extensionBusy(extension) || checking;
  const operation = extension.operation;
  const failed = operation?.phase === "failed" ? hostText(operation.message, locale) : null;
  const notes = extension.checks.flatMap((check) =>
    (check.notes ?? []).map((note) => `${hostText(check.title, locale)}: ${note}`),
  );
  const doneCount = extension.checks.filter(
    (check) => check.state === "ok" || check.state === "skipped",
  ).length;
  const title = extension.ready
    ? gt("Everything is in place")
    : busy
      ? gt("Setting up {name}…", { name: extension.name })
      : gt("What {name} needs", { name: extension.name });
  const description = extension.ready
    ? extension.enabled
      ? gt("{name} is on.", { name: extension.name })
      : gt("Turn {name} on to start.", { name: extension.name })
    : busy
      ? hostText(operation?.message, locale) || gt("Working…")
      : gt("Void Code sets this up for you. Start every step at once, or one by one.");

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <WizardPopup showCloseButton={!busy}>
        <WizardHeader
          title={gt("Set up {name}", { name: extension.name })}
          description={hostText(extension.description, locale)}
        />
        <WizardPanel>
          <div className="space-y-4 text-sm">
            <div className="space-y-2" aria-live="polite">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="flex items-center gap-2 font-medium">{title}</h3>
                {extension.checks.length > 0 ? (
                  <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                    {gt("{done} of {total} ready", {
                      done: doneCount,
                      total: extension.checks.length,
                    })}
                  </span>
                ) : null}
              </div>
              {extension.checks.length > 0 ? (
                <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div
                    className="h-full rounded-full bg-[#ffc85a] transition-[width] duration-500 ease-out"
                    style={{ width: `${Math.round((doneCount / extension.checks.length) * 100)}%` }}
                  />
                </div>
              ) : null}
              <DialogDescription>{description}</DialogDescription>
            </div>
            <div className="space-y-2">
              {extension.checks.map((check) => (
                <CheckRow
                  key={check.id}
                  extension={extension}
                  check={check}
                  busy={busy}
                  onRunAction={onRunAction}
                />
              ))}
            </div>
            {failed ? (
              <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
                {failed}
              </p>
            ) : null}
            {notes.length > 0 || (operation?.log.length ?? 0) > 0 ? (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">
                  <T>Advanced</T>
                </summary>
                <div className="mt-3 space-y-3">
                  {notes.map((note) => (
                    <p key={note} className="break-words">
                      {note}
                    </p>
                  ))}
                  {operation && operation.log.length > 0 ? (
                    <pre className="max-h-48 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-2xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {operation.log.join("\n")}
                    </pre>
                  ) : null}
                </div>
              </details>
            ) : null}
          </div>
        </WizardPanel>
        <WizardFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {extension.enabled || extension.ready ? gt("Close") : gt("Finish later")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onCheckAgain}>
            {checking ? gt("Checking…") : gt("Check again")}
          </Button>
          {extension.ready ? (
            extension.enabled ? null : (
              <Button disabled={busy} onClick={onTurnOn}>
                {gt("Turn on")}
              </Button>
            )
          ) : (
            <Button
              disabled={busy || !canRunSetup(extension)}
              aria-busy={busy}
              onClick={() => onRunAction("setup")}
            >
              {busy ? gt("Working…") : gt("Set up everything")}
            </Button>
          )}
        </WizardFooter>
      </WizardPopup>
    </Dialog>
  );
}

function CheckRow({
  extension,
  check,
  busy,
  onRunAction,
}: {
  extension: ExtensionView;
  check: ExtensionCheck;
  busy: boolean;
  onRunAction: (action: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const Icon = CHECK_ICONS[check.icon ?? ""] ?? PuzzleIcon;
  const action = checkAction(extension, check);
  const running =
    extension.operation?.phase === "running" &&
    check.action != null &&
    extension.operation.step === check.action;
  const detail = hostText(check.detail, locale);
  return (
    <div
      className={
        check.state === "ok"
          ? "flex items-center gap-3 rounded-lg border border-success/25 bg-success/[0.03] px-3 py-2 transition-colors"
          : "flex items-center gap-3 rounded-lg border px-3 py-2 transition-colors"
      }
    >
      <span
        className={
          check.state === "ok"
            ? "grid size-8 shrink-0 place-items-center rounded-lg bg-success/12 text-success"
            : check.required && (check.state === "missing" || check.state === "error")
              ? "grid size-8 shrink-0 place-items-center rounded-lg bg-[#ffc85a]/15 text-[#b8860b] dark:text-[#ffc85a]"
              : "grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"
        }
      >
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {hostText(check.title, locale)}
          {check.required ? null : (
            <span className="ms-1.5 text-xs font-normal text-muted-foreground">
              {gt("Optional", { $context: "setup step that is not required" })}
            </span>
          )}
        </p>
        {check.description ? (
          <p className="text-xs text-muted-foreground">{hostText(check.description, locale)}</p>
        ) : null}
        {detail ? (
          <p
            className={
              check.state === "error" || (check.state === "missing" && check.required)
                ? "text-xs text-warning-foreground [overflow-wrap:anywhere]"
                : "text-xs text-muted-foreground [overflow-wrap:anywhere]"
            }
          >
            {detail}
          </p>
        ) : null}
      </div>
      {running ? (
        <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
          <Spinner size="sm" />
          {gt("Working…")}
        </span>
      ) : check.state === "ok" ? (
        <span role="status" className="flex items-center gap-1 text-xs text-success">
          <CircleCheckIcon className="size-4" aria-hidden="true" />
          {gt("Ready", { $context: "setup step status" })}
        </span>
      ) : check.state === "skipped" ? (
        <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
          <CircleDashedIcon className="size-4" aria-hidden="true" />
          {gt("Skipped", { $context: "setup step status" })}
        </span>
      ) : action ? (
        <Button
          size="xs"
          variant={action.kind === "primary" ? "outline" : "ghost"}
          disabled={busy}
          onClick={() => onRunAction(action.id)}
        >
          {hostText(action.label, locale)}
        </Button>
      ) : (
        <span role="status" className="flex items-center gap-1 text-xs text-warning-foreground">
          <CircleAlertIcon className="size-4" aria-hidden="true" />
          {check.state === "warning"
            ? gt("Check", { $context: "setup step status: needs a look" })
            : gt("Missing", { $context: "setup step status" })}
        </span>
      )}
    </div>
  );
}
