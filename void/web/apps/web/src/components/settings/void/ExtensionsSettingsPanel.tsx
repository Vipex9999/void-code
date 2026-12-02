// Void Code: Settings → Extensions. Features that come with Void Code, each with a switch, built like the
// SnapShots page: the switch row says what is missing and opens the setup dialog; once on, more rows follow.
import { useGT, useLocale } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { isElectron } from "~/env";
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
  type ExtensionView,
} from "./extensions.logic";
import { useExtensions, type ExtensionsHandle } from "./useExtensions";

export function ExtensionsSettingsPanel() {
  const gt = useGT();
  const handle = useExtensions(isElectron);
  const [wizardId, setWizardId] = useState<string | null>(null);
  const wizard = handle.extensions?.find((extension) => extension.id === wizardId) ?? null;
  const unavailable = !isElectron
    ? gt(
        "Extensions run in the Void Code desktop app on this computer. Open the app to manage them.",
      )
    : handle.unreachable
      ? gt("Couldn't reach the extension service. Restart Void Code, then try again.")
      : undefined;

  return (
    <SettingsPageContainer>
      <SettingsSection id="extensions" title={gt("Extensions")}>
        {unavailable !== undefined ? (
          <SettingsUnavailableGroup message={unavailable}>
            <SettingsRow
              title={gt("Extensions")}
              description={gt("Features that come with Void Code. Turn them on here.")}
              control={
                isElectron ? (
                  <Button size="xs" variant="outline" onClick={() => void handle.refresh()}>
                    {gt("Try again")}
                  </Button>
                ) : null
              }
            />
          </SettingsUnavailableGroup>
        ) : handle.extensions === null ? (
          <SettingsRow
            title={gt("Extensions")}
            description={gt("Features that come with Void Code. Turn them on here.")}
            status={
              <span className="flex items-center gap-1.5">
                <Spinner size="xs" tone="muted" />
                {gt("Checking extensions…")}
              </span>
            }
          />
        ) : handle.extensions.length === 0 ? (
          <SettingsRow
            title={gt("No extensions")}
            description={gt("This version of Void Code comes without extensions.")}
          />
        ) : (
          handle.extensions.map((extension) => (
            <ExtensionRows
              key={extension.id}
              extension={extension}
              handle={handle}
              wizardOpen={wizardId === extension.id}
              onOpenSetup={() => setWizardId(extension.id)}
            />
          ))
        )}
      </SettingsSection>
      {wizard ? (
        <ExtensionSetupDialogContainer
          extension={wizard}
          handle={handle}
          onClose={() => setWizardId(null)}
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
      return gt("Couldn't load this extension: {error}", { error: status.detail });
    case "working":
      return hostText(status.detail, locale) || gt("Working…");
    case "failed":
      return hostText(status.detail, locale) || gt("Setup failed. Try again.");
    case "setup":
      return gt("Needs setup: {step}. {detail}", {
        step: hostText(status.check.title, locale),
        detail: hostText(status.check.detail, locale),
      }).trim();
    case "warning":
      return gt("{step}: {detail}", {
        step: hostText(status.check.title, locale),
        detail: hostText(status.check.detail, locale),
      });
    case "ready":
      return undefined;
  }
}

function ExtensionRows({
  extension,
  handle,
  wizardOpen,
  onOpenSetup,
}: {
  extension: ExtensionView;
  handle: ExtensionsHandle;
  wizardOpen: boolean;
  onOpenSetup: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const status = extensionStatus(extension);
  const statusLine = useStatusLine(extension);
  const busy = extensionBusy(extension);
  const [switching, setSwitching] = useState(false);
  const needsSetup = status.kind === "setup" || status.kind === "failed";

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
        title: gt("Couldn't switch {name}", { name: extension.name }),
        description: answer.error ?? "",
      });
  };

  return (
    <>
      <SettingsRow
        title={extension.name}
        description={hostText(extension.description, locale)}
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
              <Button size="xs" variant="outline" disabled={switching} onClick={onOpenSetup}>
                {busy ? gt("Show progress") : gt("Set up")}
              </Button>
            ) : null}
            <Switch
              checked={extension.enabled || wizardOpen}
              disabled={switching || busy || extension.loadError !== null}
              aria-label={gt("Turn on {name}", { name: extension.name })}
              onCheckedChange={(checked) => void turn(Boolean(checked))}
            />
          </>
        }
      />
      {extension.enabled ? (
        <>
          {rowActions(extension)
            .filter((action) => action.kind !== "danger")
            .map((action) => (
              <ActionRow key={action.id} extension={extension} action={action} handle={handle} />
            ))}
          <SettingsRow
            title={gt("Setup")}
            description={gt("What {name} needs on this computer.", { name: extension.name })}
            status={
              status.kind === "ready" ? gt("Everything is in place.") : (statusLine ?? undefined)
            }
            control={
              <Button size="xs" variant="outline" disabled={busy} onClick={onOpenSetup}>
                {gt("Details")}
              </Button>
            }
          />
        </>
      ) : null}
      <AboutRow extension={extension} handle={handle} />
    </>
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
    <SettingsRow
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

/** Who made it, under which license, and the one step that takes it out again. */
function AboutRow({ extension, handle }: { extension: ExtensionView; handle: ExtensionsHandle }) {
  const gt = useGT();
  const locale = useLocale();
  const danger = rowActions(extension).filter((action) => action.kind === "danger");
  const facts = [
    extension.version ? gt("Version {version}", { version: extension.version }) : null,
    extension.author ? gt("By {author}", { author: extension.author.name }) : null,
    extension.license ? gt("License: {license}", { license: extension.license.name }) : null,
  ].filter((fact): fact is string => fact !== null);
  const failed =
    extension.operation?.phase === "failed" &&
    danger.some((action) => action.id === extension.operation?.action)
      ? hostText(extension.operation.message, locale)
      : undefined;
  return (
    <SettingsRow
      title={gt("About {name}", { name: extension.name })}
      description={facts.join(" · ")}
      status={failed}
      control={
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
          {extension.homepage ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void ensureLocalApi().shell.openExternal(extension.homepage ?? "")}
            >
              {gt("Source")}
              <ExternalLinkIcon />
            </Button>
          ) : null}
        </>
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
              title: gt("{name} is on", { name: extension.name }),
            });
          }
        });
      }}
      onClose={onClose}
    />
  );
}
