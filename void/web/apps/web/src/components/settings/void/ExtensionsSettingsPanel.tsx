// Void Code: Settings → Extensions. Features that come with Void Code, each with a switch, built like the
// SnapShots page: the switch row says what is missing and opens the setup dialog; once on, more rows follow.
// An extension with a panel of its own (feature.json "panel") shows that panel in its details instead of the
// option and step rows, and its own setup instead of the setup dialog.
import { useGT, useLocale } from "gt-react";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { type ComponentType, type ReactNode, useState } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { ensureLocalApi } from "../../../localApi";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
  SettingsUnavailableGroup,
} from "../settingsLayout";
import { ExtensionSetupDialog } from "./ExtensionSetupDialog";
import {
  extensionBusy,
  extensionStatus,
  hostText,
  rowActions,
  type ExtensionAction,
  type ExtensionOption,
  type ExtensionView,
} from "./extensions.logic";
import { TelegramSettingsPanel } from "./TelegramSettingsPanel";
import { TelegramSetupWizard } from "./TelegramSetupWizard";
import { useExtensions, type ExtensionsHandle } from "./useExtensions";

interface ExtensionPanel {
  readonly Settings: ComponentType<{
    extension: ExtensionView;
    handle: ExtensionsHandle;
    onOpenSetup: (kind?: string) => void;
  }>;
  readonly Setup: ComponentType<{
    extension: ExtensionView;
    handle: ExtensionsHandle;
    kind: string;
    onClose: (customize?: boolean) => void;
  }>;
}

// The panels this window knows, by the name in feature.json. Static imports only: the window is one bundle.
const PANELS: Readonly<Record<string, ExtensionPanel>> = {
  telegram: { Settings: TelegramSettingsPanel, Setup: TelegramSetupWizard },
};

/** Own keys only, so a name like "constructor" never picks up something of Object. */
function panelOf(extension: ExtensionView): ExtensionPanel | null {
  const name = extension.panel;
  return name && Object.hasOwn(PANELS, name) ? (PANELS[name] ?? null) : null;
}

export function ExtensionsSettingsPanel() {
  const gt = useGT();
  const handle = useExtensions(isElectron);
  const [setup, setSetup] = useState<{ readonly id: string; readonly kind: string } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const wizardId = setup?.id ?? null;
  const wizard = handle.extensions?.find((extension) => extension.id === wizardId) ?? null;
  // An extension that failed to load gets the plain dialog, which says so.
  const wizardPanel = wizard && !wizard.loadError ? panelOf(wizard) : null;
  const setOpen = (id: string, open: boolean) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  const unavailable = !isElectron
    ? gt`Extensions run in the Void Code desktop app on this computer. Open the app to manage them.`
    : handle.unreachable
      ? gt`Couldn't reach the extension service. Restart Void Code, then try again.`
      : undefined;

  return (
    <SettingsPageContainer>
      <SettingsSection id="extensions" title={gt`Extensions`}>
        {unavailable !== undefined ? (
          <SettingsUnavailableGroup message={unavailable}>
            <SettingsRow
              title={gt`Extensions`}
              description={gt`Features that come with Void Code. Turn them on here.`}
              control={
                isElectron ? (
                  <Button size="xs" variant="outline" onClick={() => void handle.refresh()}>
                    {gt`Try again`}
                  </Button>
                ) : null
              }
            />
          </SettingsUnavailableGroup>
        ) : handle.extensions === null ? (
          <SettingsRow
            title={gt`Extensions`}
            description={gt`Features that come with Void Code. Turn them on here.`}
            status={
              <span className="flex items-center gap-1.5">
                <Spinner size="xs" tone="muted" />
                {gt`Checking extensions…`}
              </span>
            }
          />
        ) : handle.extensions.length === 0 ? (
          <SettingsRow
            title={gt`No extensions`}
            description={gt`This version of Void Code comes without extensions.`}
          />
        ) : (
          handle.extensions.map((extension) => (
            <ExtensionRows
              key={extension.id}
              extension={extension}
              handle={handle}
              wizardOpen={wizardId === extension.id}
              open={expanded.has(extension.id)}
              onOpenChange={(open) => setOpen(extension.id, open)}
              onOpenSetup={(kind = "setup") => setSetup({ id: extension.id, kind })}
            />
          ))
        )}
      </SettingsSection>
      {wizard && wizardPanel && setup ? (
        <wizardPanel.Setup
          extension={wizard}
          handle={handle}
          kind={setup.kind}
          onClose={(customize) => {
            setSetup(null);
            if (customize) setOpen(wizard.id, true);
          }}
        />
      ) : wizard ? (
        <ExtensionSetupDialogContainer
          extension={wizard}
          handle={handle}
          onClose={() => setSetup(null)}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

function useStatusLine(extension: ExtensionView): string | undefined {
  const gt = useGT();
  const locale = useLocale();
  const status = extensionStatus(extension);
  switch (status.kind) {
    case "unavailable":
      return gt`Couldn't load this extension: ${{ error: status.detail }}`;
    case "working":
      return hostText(status.detail, locale) || gt`Working…`;
    case "failed":
      return hostText(status.detail, locale) || gt`Setup failed. Try again.`;
    case "setup":
      return gt`Needs setup: ${{ step: hostText(status.check.title, locale) }}. ${{ detail: hostText(status.check.detail, locale) }}`.trim();
    case "warning":
      return gt`${{ step: hostText(status.check.title, locale) }}: ${{ detail: hostText(status.check.detail, locale) }}`;
    case "ready":
      return undefined;
  }
}

/**
 * One extension: a slim row with its name and switch. A click on the name opens what else there is to it
 * (description, settings, steps, setup, version and source), so the page stays one switch per extension.
 */
function ExtensionRows({
  extension,
  handle,
  wizardOpen,
  open,
  onOpenChange,
  onOpenSetup,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  wizardOpen: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenSetup: (kind?: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const status = extensionStatus(extension);
  const statusLine = useStatusLine(extension);
  const busy = extensionBusy(extension);
  const [switching, setSwitching] = useState(false);
  const panel = extension.loadError ? null : panelOf(extension);
  const needsSetup = status.kind === "setup" || status.kind === "failed";
  const detailsId = `extension-${extension.id}-details`;

  const turn = async (on: boolean) => {
    if (on && !extension.ready) {
      onOpenSetup();
      return;
    }
    setSwitching(true);
    const answer = await handle.setEnabled(extension.id, on).finally(() => setSwitching(false));
    if (answer.error === "setup-required") onOpenSetup();
    else if (!answer.ok)
      toastManager.add({
        type: "error",
        title: gt`Couldn't switch ${{ name: extension.name }}`,
        description: answer.error ?? "",
      });
  };

  return (
    <SettingsRow
      title={
        <button
          type="button"
          className="-mx-1 flex items-center gap-1.5 rounded-md px-1 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-expanded={open}
          aria-controls={detailsId}
          data-void-extension={extension.id}
          onClick={() => onOpenChange(!open)}
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
              open && "rotate-90",
            )}
          />
          {extension.name}
        </button>
      }
      status={
        busy ? (
          <span className="flex items-center gap-1.5">
            <Spinner size="xs" tone="muted" />
            {statusLine}
          </span>
        ) : (
          statusLine
        )
      }
      control={
        <>
          {needsSetup && !extension.loadError ? (
            <Button size="xs" variant="outline" disabled={switching} onClick={() => onOpenSetup()}>
              {busy ? gt`Show progress` : gt`Set up`}
            </Button>
          ) : null}
          <Switch
            checked={extension.enabled || wizardOpen}
            disabled={switching || busy || extension.loadError !== null}
            aria-label={gt`Turn on ${{ name: extension.name }}`}
            onCheckedChange={(checked) => void turn(Boolean(checked))}
          />
        </>
      }
    >
      {open ? (
        <div
          id={detailsId}
          className="mt-3 mb-2 divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-background/40"
        >
          <p className="px-3 py-2.5 text-pretty text-muted-foreground text-xs leading-normal">
            {hostText(extension.description, locale)}
          </p>
          {panel ? (
            <panel.Settings extension={extension} handle={handle} onOpenSetup={onOpenSetup} />
          ) : (
            <>
              {(extension.options ?? []).map((option) => (
                <OptionRow key={option.id} extension={extension} option={option} handle={handle} />
              ))}
              {extension.enabled
                ? rowActions(extension)
                    .filter((action) => action.kind !== "danger")
                    .map((action) => (
                      <ActionRow
                        key={action.id}
                        extension={extension}
                        action={action}
                        handle={handle}
                      />
                    ))
                : null}
            </>
          )}
          <InnerRow
            title={gt`Setup`}
            description={
              status.kind === "ready"
                ? gt`Everything is in place.`
                : (statusLine ?? gt`What ${{ name: extension.name }} needs on this computer.`)
            }
            control={
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                data-void-open-setup={extension.id}
                onClick={() => onOpenSetup()}
              >
                {gt`Details`}
              </Button>
            }
          />
          <AboutRow extension={extension} handle={handle} />
        </div>
      ) : null}
    </SettingsRow>
  );
}

/** A row inside an extension's details. */
function InnerRow({
  title,
  description,
  control,
}: {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-3 py-2.5">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="font-medium text-foreground text-xs">{title}</div>
        {description ? (
          <div className="text-pretty text-muted-foreground text-xs leading-normal">
            {description}
          </div>
        ) : null}
      </div>
      {control ? <div className="flex shrink-0 items-center gap-2">{control}</div> : null}
    </div>
  );
}

function OptionRow({
  extension,
  option,
  handle,
}: {
  extension: ExtensionView;
  option: ExtensionOption;
  handle: ExtensionsHandle;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [saving, setSaving] = useState(false);
  return (
    <InnerRow
      title={hostText(option.label, locale)}
      description={option.description ? hostText(option.description, locale) : undefined}
      control={
        <Switch
          checked={option.value}
          disabled={saving}
          aria-label={hostText(option.label, locale)}
          onCheckedChange={(checked) => {
            setSaving(true);
            void handle
              .setOption(extension.id, option.id, Boolean(checked))
              .then((answer) => {
                if (!answer.ok)
                  toastManager.add({
                    type: "error",
                    title: gt`Couldn't change ${{ setting: hostText(option.label, locale) }}`,
                    description: answer.error ?? "",
                  });
              })
              .finally(() => setSaving(false));
          }}
        />
      }
    />
  );
}

function ActionRow({
  extension,
  action,
  handle,
}: {
  extension: ExtensionView;
  action: ExtensionAction;
  handle: ExtensionsHandle;
}) {
  const locale = useLocale();
  const running =
    extension.operation?.phase === "running" && extension.operation.action === action.id;
  return (
    <InnerRow
      title={hostText(action.title ?? action.label, locale)}
      description={action.description ? hostText(action.description, locale) : undefined}
      control={
        <Button
          size="xs"
          variant="outline"
          disabled={extensionBusy(extension)}
          onClick={() => void runRowAction(extension, action, handle, locale)}
        >
          {running ? <Spinner size="xs" /> : null}
          {hostText(action.label, locale)}
        </Button>
      }
    />
  );
}

async function runRowAction(
  extension: ExtensionView,
  action: ExtensionAction,
  handle: ExtensionsHandle,
  locale: string,
) {
  if (action.confirm) {
    const confirmed = await ensureLocalApi().dialogs.confirm(hostText(action.confirm, locale), {
      variant: action.kind === "danger" ? "destructive" : "default",
    });
    if (!confirmed) return;
  }
  await handle.runAction(extension.id, action.id);
}

/**
 * Version, and for extensions by someone else who made it, under which license and where it comes from.
 * Built-in ones are part of Void Code, so there is no separate source. Plus the step that takes it out again.
 */
function AboutRow({ extension, handle }: { extension: ExtensionView; handle: ExtensionsHandle }) {
  const gt = useGT();
  const locale = useLocale();
  const danger = rowActions(extension).filter((action) => action.kind === "danger");
  const builtIn = extension.builtIn === true;
  const facts = [
    extension.version ? gt`Version ${{ version: extension.version }}` : null,
    builtIn ? gt`Part of Void Code` : null,
    !builtIn && extension.author ? gt`By ${{ author: extension.author.name }}` : null,
    !builtIn && extension.license ? gt`License: ${{ license: extension.license.name }}` : null,
  ].filter((fact): fact is string => fact !== null);
  const failed =
    extension.operation?.phase === "failed" &&
    danger.some((action) => action.id === extension.operation?.action)
      ? hostText(extension.operation.message, locale)
      : undefined;
  return (
    <InnerRow
      title={gt`About ${{ name: extension.name }}`}
      description={
        <>
          {facts.join(" · ")}
          {failed ? <span className="block text-destructive">{failed}</span> : null}
        </>
      }
      control={
        danger.length || (!builtIn && extension.homepage) ? (
          <>
            {danger.map((action) => (
              <Button
                key={action.id}
                size="xs"
                variant="ghost-destructive"
                disabled={extensionBusy(extension)}
                onClick={() => void runRowAction(extension, action, handle, locale)}
              >
                {hostText(action.label, locale)}
              </Button>
            ))}
            {!builtIn && extension.homepage ? (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => void ensureLocalApi().shell.openExternal(extension.homepage ?? "")}
              >
                {gt`Source`}
                <ExternalLinkIcon />
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

function ExtensionSetupDialogContainer({
  extension,
  handle,
  onClose,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  onClose: () => void;
}) {
  const gt = useGT();
  const [checking, setChecking] = useState(false);
  return (
    <ExtensionSetupDialog
      extension={extension}
      checking={checking}
      onRunAction={(action) => void handle.runAction(extension.id, action)}
      onCheckAgain={() => {
        setChecking(true);
        void handle.check(extension.id).finally(() => setChecking(false));
      }}
      onTurnOn={() => {
        void handle.setEnabled(extension.id, true).then((answer) => {
          if (answer.ok) {
            onClose();
            toastManager.add({
              type: "success",
              title: gt`${{ name: extension.name }} is on`,
            });
          }
        });
      }}
      onClose={onClose}
    />
  );
}
