// Void Code: Settings → Void Code → Extensions, the overview (V5, I3). One row per extension in T3 Code's card style:
// its symbol (grey while off, gold while on), name, one sentence on what it is for, the switch and ›. A tap on the
// row opens the extension's own page (ExtensionSettingsPage, V7). A state shows only when something is missing.
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { isElectron } from "~/env";
import { Button, InlineButton } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { VoidIcon } from "../../void/ui/VoidIcon";
import { VoidSection } from "../../void/ui/VoidSection";
import { VoidStatus } from "../../void/ui/VoidStatus";
import { SettingsPageContainer, SettingsRow, SettingsUnavailableGroup } from "../settingsLayout";
import {
  extensionIcon,
  ExtensionSwitch,
  useExtensionSetup,
  useExtensionsUnavailable,
  useStatusLine,
} from "./extensionParts";
import { extensionPagePath, hostText, overviewNeed, type ExtensionView } from "./extensions.logic";
import { useExtensions, type ExtensionsHandle } from "./useExtensions";

export function ExtensionsSettingsPanel() {
  const gt = useGT();
  const handle = useExtensions(isElectron);
  const setup = useExtensionSetup(handle);
  const unavailable = useExtensionsUnavailable(handle);

  return (
    <SettingsPageContainer>
      <VoidSection
        id="extensions"
        title={gt`Extensions`}
        description={gt`Features that come with Void Code. Tap a row to open its settings.`}
      >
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
            <OverviewRow
              key={extension.id}
              extension={extension}
              handle={handle}
              wizardOpen={setup.wizardId === extension.id}
              onOpenSetup={() => setup.openSetup(extension.id)}
            />
          ))
        )}
      </VoidSection>
      {setup.dialog}
    </SettingsPageContainer>
  );
}

function OverviewRow({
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
  const navigate = useNavigate();
  const statusLine = useStatusLine(extension);
  const need = overviewNeed(extension);
  const page = extensionPagePath(extension.id);
  const open = () => {
    if (page) void navigate({ to: page });
    else onOpenSetup();
  };
  // The whole row opens the page; its own buttons and the switch keep their click.
  const onRowClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest("button,a,[role=switch]")) return;
    open();
  };

  return (
    <SettingsRow
      className="cursor-pointer"
      data-void-extension-row={extension.id}
      onClick={onRowClick}
      title={
        <button
          type="button"
          className="-mx-1 flex items-center gap-2 rounded-md px-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-void-extension={extension.id}
          onClick={open}
        >
          <VoidIcon icon={extensionIcon(extension)} on={extension.enabled} />
          {extension.name}
        </button>
      }
      description={hostText(extension.summary ?? extension.description, locale)}
      status={
        need === null ? undefined : need.kind === "setup" ? (
          <VoidStatus tone="needs-you">
            {gt`Still to set up: ${{ step: hostText(need.check.title, locale) }}`}
            {" · "}
            <InlineButton data-void-open-setup={extension.id} onClick={onOpenSetup}>
              {gt`Set up`}
            </InlineButton>
          </VoidStatus>
        ) : need.kind === "working" ? (
          <span className="flex items-center gap-1.5">
            <Spinner size="xs" tone="muted" />
            {statusLine}
          </span>
        ) : (
          <VoidStatus tone={need.kind === "warning" ? "quiet" : "needs-you"}>
            {statusLine}
          </VoidStatus>
        )
      }
      control={
        <>
          <ExtensionSwitch
            extension={extension}
            handle={handle}
            wizardOpen={wizardOpen}
            onOpenSetup={onOpenSetup}
          />
          {page ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Open ${{ name: extension.name }}`}
              onClick={open}
            >
              <ChevronRightIcon />
            </Button>
          ) : null}
        </>
      }
    />
  );
}
