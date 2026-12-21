// Void Code: Settings → Void Code → About Void Code (Z6). Which version this is, "New in Void Code" again, the source
// and the licences; the licence row names the T3 Code it builds on. Void Code sends no usage data (Z5), so there is no
// switch for it.
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ExternalLinkIcon, GiftIcon, InfoIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "~/env";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { VoidIcon } from "../../void/ui/VoidIcon";
import { VoidSection } from "../../void/ui/VoidSection";
import { UPSTREAM_NAME } from "../../void/voidUpstream";
import { openWhatsNew } from "../../void/voidWhatsNew";
import { SettingsPageContainer, SettingsRow } from "../settingsLayout";
import { fetchAbout, VOID_REPO_URL, type VoidAbout } from "./voidAbout";

export function VoidAboutPanel() {
  const gt = useGT();
  // undefined while asking, null when the extension service did not answer.
  const [about, setAbout] = useState<VoidAbout | null | undefined>(isElectron ? undefined : null);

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
            ) : (
              gt`Updates come from Void Code's releases on GitHub.`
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
          description={
            about?.upstream
              ? gt`Void Code builds on ${{ product }} ${{ version: about.upstream }} by T3 Tools Inc., under the MIT License.`
              : gt`Void Code builds on ${{ product }} by T3 Tools Inc., under the MIT License.`
          }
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
          description={gt`Void Code ships its own copy of this Claude Code plugin by Alex Greenshpun, modified for Void Code, under the PolyForm Noncommercial License 1.0.0. Clawd's pictures in the bar come from it.`}
        />
      </VoidSection>
    </SettingsPageContainer>
  );
}
