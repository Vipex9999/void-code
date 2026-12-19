// Void Code: Settings → Void Code → About Void Code (Z6). Which version this is and which T3 Code it is based on,
// "New in Void Code" again, the licences, the source and the one setting Void Code adds about data: whether T3 Code's
// pseudonymous product usage data may be sent (Z5, off unless turned on here, takes effect at the next start).
// T3 Code's own About page stays as it is.
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, GiftIcon, InfoIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "~/env";
import { managedTelemetryOffMessage, usePrimaryManagedPolicy } from "../../../state/managedPolicy";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { Switch } from "../../ui/switch";
import { toastManager } from "../../ui/toast";
import { VoidIcon } from "../../void/ui/VoidIcon";
import { VoidSection } from "../../void/ui/VoidSection";
import { UPSTREAM_NAME } from "../../void/voidUpstream";
import { openWhatsNew } from "../../void/voidWhatsNew";
import { SettingsPageContainer, SettingsRow } from "../settingsLayout";
import { fetchAbout, saveTelemetry, VOID_REPO_URL, type VoidAbout } from "./voidAbout";

export function VoidAboutPanel() {
  const gt = useGT();
  const messages = useMessages();
  const policyOff = managedTelemetryOffMessage(usePrimaryManagedPolicy(), messages);
  // undefined while asking, null when the extension service did not answer.
  const [about, setAbout] = useState<VoidAbout | null | undefined>(isElectron ? undefined : null);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks a local service outside React once
  useEffect(() => {
    if (!isElectron) return;
    let cancelled = false;
    fetchAbout().then(
      (found) => {
        if (!cancelled) setAbout(found);
      },
      () => {
        if (!cancelled) setAbout(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const product = UPSTREAM_NAME;
  const switchTelemetry = (on: boolean) => {
    if (!about) return;
    setSaving(true);
    void saveTelemetry(on)
      .catch(() => false)
      .then((saved) => {
        if (saved) setAbout({ ...about, telemetry: on });
        else
          toastManager.add({
            type: "error",
            title: gt`Couldn't save the setting`,
            description: gt`Restart Void Code, then try again.`,
          });
      })
      .finally(() => setSaving(false));
  };

  return (
    <SettingsPageContainer>
      <VoidSection
        id="void-about"
        title={gt`About Void Code`}
        icon={<VoidIcon icon={InfoIcon} on />}
      >
        <SettingsRow
          id="void-version"
          data-void-about-version={about?.version ?? ""}
          title={about?.version ? gt`Void Code ${{ version: about.version }}` : gt`Void Code`}
          description={
            about === undefined ? (
              <span className="flex items-center gap-1.5">
                <Spinner size="xs" tone="muted" />
                {gt`Checking version…`}
              </span>
            ) : about?.upstream ? (
              gt`Based on ${{ product }} ${{ version: about.upstream }}`
            ) : (
              gt`Based on ${{ product }}`
            )
          }
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={!isElectron}
              data-void-open-whats-new
              onClick={openWhatsNew}
            >
              <GiftIcon />
              {gt`New in Void Code`}
            </Button>
          }
        />
        <SettingsRow
          id="void-usage-data"
          data-void-usage-data={about?.telemetry ? "on" : "off"}
          title={gt`Send usage data to ${{ product }}`}
          description={
            policyOff ??
            gt`Pseudonymous product usage data that helps ${{ product }} improve the app. Off unless you turn it on. Takes effect after the next start of Void Code.`
          }
          control={
            <Switch
              checked={policyOff === undefined && about?.telemetry === true}
              disabled={!about || saving || policyOff !== undefined}
              aria-label={gt`Send usage data to ${{ product }}`}
              onCheckedChange={(checked) => switchTelemetry(Boolean(checked))}
            />
          }
        />
        <SettingsRow
          id="void-source"
          title={gt`Source code`}
          description={gt`Void Code's code on GitHub. Suggestions are welcome as issues.`}
          control={
            <Button
              render={<a href={VOID_REPO_URL} target="_blank" rel="noreferrer noopener" />}
              size="sm"
              variant="outline"
            >
              {gt`Open on GitHub`}
              <ExternalLinkIcon />
            </Button>
          }
        />
      </VoidSection>

      <VoidSection id="void-licenses" title={gt`Licenses`}>
        <SettingsRow
          id="void-license-own"
          title={gt`Void Code`}
          description={gt`Void Code's own code is under the Void Code License. The app may be used for free.`}
        />
        <SettingsRow
          id="void-license-upstream"
          title={product}
          description={gt`Void Code is based on ${{ product }} by T3 Tools Inc., under the MIT License.`}
          control={
            <Button
              render={<Link to="/settings/open-source-licenses" />}
              size="sm"
              variant="outline"
            >
              {gt`Open source licenses`}
            </Button>
          }
        />
        <SettingsRow
          id="void-license-token-optimizer"
          title={gt`Token Optimizer and Clawd`}
          description={gt`By Alex Greenshpun, modified for Void Code, under the PolyForm Noncommercial License 1.0.0.`}
        />
      </VoidSection>
    </SettingsPageContainer>
  );
}
