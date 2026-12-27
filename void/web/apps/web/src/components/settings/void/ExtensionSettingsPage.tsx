// Void Code: the settings page of one feature: Computer Use, Telegram Remote, Token Optimizer. Always there. While the extension is off it shows what it is for, the switch and the setup; once on,
// its settings follow (Telegram Remote brings its own panel).
import { useGT, useLocale } from "gt-react";

import { isElectron } from "~/env";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { VoidIcon } from "../../void/ui/VoidIcon";
import { VoidSection } from "../../void/ui/VoidSection";
import { SettingsPageContainer, SettingsRow, SettingsUnavailableGroup } from "../settingsLayout";
import {
  AboutRow,
  ActionRow,
  extensionIcon,
  ExtensionSwitch,
  InnerRow,
  OptionRow,
  panelOf,
  useExtensionSetup,
  useExtensionsUnavailable,
  useStatusLine,
} from "./extensionParts";
import {
  extensionBusy,
  extensionStatus,
  hostText,
  rowActions,
  type ExtensionPageId,
  type ExtensionView,
} from "./extensions.logic";
import { useExtensions, type ExtensionsHandle } from "./useExtensions";

// The name the page has before the host answers; the host's own name wins once it is there.
const PAGE_NAMES: Readonly<Record<ExtensionPageId, string>> = {
  "computer-use": "Computer Use",
  telegram: "Telegram Remote",
  "token-optimizer": "Token Optimizer",
};

export function ExtensionSettingsPage({ id }: { readonly id: ExtensionPageId }) {
  const gt = useGT();
  const handle = useExtensions(isElectron);
  const setup = useExtensionSetup(handle);
  const unavailable = useExtensionsUnavailable(handle);
  const extension = handle.extensions?.find((candidate) => candidate.id === id) ?? null;
  const name = extension?.name ?? PAGE_NAMES[id];

  return (
    <SettingsPageContainer>
      <VoidSection
        // The search finds the page under the same id.
        id={id}
        title={name}
        icon={
          extension ? (
            <VoidIcon icon={extensionIcon(extension)} on={extension.enabled} />
          ) : undefined
        }
      >
        {unavailable !== undefined ? (
          <SettingsUnavailableGroup message={unavailable}>
            <SettingsRow
              title={name}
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
            title={name}
            status={
              <span className="flex items-center gap-1.5">
                <Spinner size="xs" tone="muted" />
                {gt`Checking extensions…`}
              </span>
            }
          />
        ) : extension === null ? (
          <SettingsRow
            title={name}
            description={gt`This version of Void Code comes without ${{ name }}.`}
          />
        ) : (
          <ExtensionRows
            extension={extension}
            handle={handle}
            wizardOpen={setup.wizardId === extension.id}
            onOpenSetup={(kind) => setup.openSetup(extension.id, kind)}
          />
        )}
      </VoidSection>
      {setup.dialog}
    </SettingsPageContainer>
  );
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
  onOpenSetup: (kind?: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const status = extensionStatus(extension);
  const statusLine = useStatusLine(extension);
  const busy = extensionBusy(extension);
  const panel = extension.loadError ? null : panelOf(extension);
  const needsSetup = status.kind === "setup" || status.kind === "failed";

  return (
    <SettingsRow
      data-void-extension-page={extension.id}
      title={hostText(extension.summary ?? extension.description, locale)}
      description={extension.summary ? hostText(extension.description, locale) : undefined}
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
            <Button
              size="xs"
              variant="outline"
              data-void-open-setup={extension.id}
              onClick={() => onOpenSetup()}
            >
              {busy ? gt`Show progress` : gt`Set up`}
            </Button>
          ) : null}
          <ExtensionSwitch
            extension={extension}
            handle={handle}
            wizardOpen={wizardOpen}
            onOpenSetup={() => onOpenSetup()}
          />
        </>
      }
    >
      <div className="mt-3 mb-2 divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-background/40">
        {extension.enabled ? (
          panel ? (
            <panel.Settings extension={extension} handle={handle} onOpenSetup={onOpenSetup} />
          ) : (
            <>
              {(extension.options ?? []).map((option) => (
                <OptionRow key={option.id} extension={extension} option={option} handle={handle} />
              ))}
              {rowActions(extension)
                .filter((action) => action.kind !== "danger")
                .map((action) => (
                  <ActionRow
                    key={action.id}
                    extension={extension}
                    action={action}
                    handle={handle}
                  />
                ))}
            </>
          )
        ) : null}
        <InnerRow
          title={gt`Setup`}
          description={
            // What is missing stands once, in the row above.
            status.kind === "ready"
              ? gt`Everything is in place.`
              : gt`What ${{ name: extension.name }} needs on this computer.`
          }
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              data-void-open-setup-details={extension.id}
              onClick={() => onOpenSetup()}
            >
              {gt`Details`}
            </Button>
          }
        />
        <AboutRow extension={extension} handle={handle} />
      </div>
    </SettingsRow>
  );
}
