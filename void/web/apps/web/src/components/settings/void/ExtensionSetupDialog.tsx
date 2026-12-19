// Void Code: the setup dialog of an extension, built like the SnapShots setup (ui/wizard and the
// permission checklist's rows). Every check the extension reports is a row; a row that is not in place
// offers the step that fixes it, and "Set up everything" runs them all in order. Each row says in one sentence
// what the step does for you; programs, paths and logs wait behind "Show technical details" (V8).
import { useGT, useLocale } from "gt-react";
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
import { VoidTechDetails } from "../../void/ui/VoidTechDetails";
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
  const tech = extension.checks.flatMap((check) => {
    const step = hostText(check.title, locale);
    const lines = check.tech ? [hostText(check.tech, locale)] : [];
    return [...lines, ...(check.notes ?? [])].map((line) => `${step}: ${line}`);
  });
  const doneCount = extension.checks.filter(
    (check) => check.state === "ok" || check.state === "skipped",
  ).length;
  const title = extension.ready
    ? gt`Everything is in place`
    : busy
      ? gt`Setting up ${{ name: extension.name }}…`
      : gt`What ${{ name: extension.name }} needs`;
  const description = extension.ready
    ? extension.enabled
      ? gt`${{ name: extension.name }} is on.`
      : gt`Turn ${{ name: extension.name }} on to start.`
    : busy
      ? hostText(operation?.message, locale) || gt`Working…`
      : gt`Void Code sets this up for you. Start every step at once, or one by one.`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <WizardPopup showCloseButton={!busy}>
        <WizardHeader
          title={gt`Set up ${{ name: extension.name }}`}
          description={hostText(extension.description, locale)}
        />
        <WizardPanel>
          {/* The smoke test finds this window by the marker, not by a word in it. */}
          <div
            className="space-y-4 text-sm"
            data-void-setup={extension.id}
            data-void-setup-ready={extension.ready ? "" : undefined}
          >
            <div className="space-y-2" aria-live="polite">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="flex items-center gap-2 font-medium">{title}</h3>
                {extension.checks.length > 0 ? (
                  <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                    {gt`${{ done: doneCount }} of ${{ total: extension.checks.length }} ready`}
                  </span>
                ) : null}
              </div>
              {extension.checks.length > 0 ? (
                <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div
                    className="h-full rounded-full bg-void-gold transition-[width] duration-500 ease-out"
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
            {tech.length > 0 || (operation?.log.length ?? 0) > 0 ? (
              <VoidTechDetails>
                {tech.map((line) => (
                  <p key={line}>{line}</p>
                ))}
                {operation && operation.log.length > 0 ? (
                  <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted/40 p-2 whitespace-pre-wrap">
                    {operation.log.join("\n")}
                  </pre>
                ) : null}
              </VoidTechDetails>
            ) : null}
          </div>
        </WizardPanel>
        <WizardFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {extension.enabled || extension.ready ? gt`Close` : gt`Finish later`}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onCheckAgain}>
            {checking ? gt`Checking…` : gt`Check again`}
          </Button>
          {extension.ready ? (
            extension.enabled ? null : (
              <Button disabled={busy} onClick={onTurnOn}>
                {gt`Turn on`}
              </Button>
            )
          ) : (
            <Button
              disabled={busy || !canRunSetup(extension)}
              aria-busy={busy}
              onClick={() => onRunAction("setup")}
            >
              {busy ? gt`Working…` : gt`Set up everything`}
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
              ? "grid size-8 shrink-0 place-items-center rounded-lg bg-void-gold-surface text-void-gold-foreground"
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
              {gt({ context: "setup step that is not required" })`Optional`}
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
          {gt`Working…`}
        </span>
      ) : check.state === "ok" ? (
        <span role="status" className="flex items-center gap-1 text-xs text-success">
          <CircleCheckIcon className="size-4" aria-hidden="true" />
          {gt({ context: "setup step status" })`Ready`}
        </span>
      ) : check.state === "skipped" ? (
        <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
          <CircleDashedIcon className="size-4" aria-hidden="true" />
          {gt({ context: "setup step status" })`Skipped`}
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
            ? gt({ context: "setup step status: needs a look" })`Check`
            : gt({ context: "setup step status" })`Missing`}
        </span>
      )}
    </div>
  );
}
