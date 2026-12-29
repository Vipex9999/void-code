// Void Code: Settings → System → About Void Code (Z6). "New in Void Code" again, the source and the licences; the licence
// row names the T3 Code it builds on. The version with its update button and the list of open source licences are T3
// Code's own rows, on the same page below. Void Code sends no usage data (Z5), so there is no switch for it.
import { useGT } from "gt-react";
import { ExternalLinkIcon, GiftIcon, InfoIcon, ListChecksIcon, OrbitIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "~/env";
import { useNavigateToMainApp } from "../../sidebar/mainAppLocation";
import { Button } from "../../ui/button";
import { useSidebar } from "../../ui/sidebar";
import { VoidIcon } from "../../void/ui/VoidIcon";
import { VoidSection } from "../../void/ui/VoidSection";
import { firstSteps } from "../../void/useVoidFirstSteps";
import { openVoidWelcome } from "../../void/voidGuideBus";
import { UPSTREAM_NAME } from "../../void/voidUpstream";
import { openWhatsNew } from "../../void/voidWhatsNew";
import { SettingsPageContainer, SettingsRow } from "../settingsLayout";
import { fetchAbout, VOID_REPO_URL, type VoidAbout } from "./voidAbout";

export function VoidAboutPanel() {
  const gt = useGT();
  const navigateToMainApp = useNavigateToMainApp();
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  // null until the local service answers, and when it does not.
  const [about, setAbout] = useState<VoidAbout | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks a local service outside React once
  useEffect(() => {
    if (!isElectron) return;
    let cancelled = false;
    fetchAbout().then(
      (found) => {
        if (!cancelled) setAbout(found);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const product = UPSTREAM_NAME;
  // The list stands in the sidebar, so this leads there.
  const showFirstSteps = () => {
    firstSteps.reopen();
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
    void navigateToMainApp();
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
          title={gt`New in Void Code`}
          description={gt`What changed in this version and the ones before.`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={!isElectron}
              data-void-open-whats-new
              onClick={openWhatsNew}
            >
              <GiftIcon />
              {gt({ context: "button that opens a window" })`Show`}
            </Button>
          }
        />
        <SettingsRow
          id="void-first-steps"
          title={gt`First steps`}
          description={gt`Show the list in the sidebar again. What is done stays ticked.`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={!isElectron}
              data-void-open-first-steps
              onClick={showFirstSteps}
            >
              <ListChecksIcon />
              {gt({ context: "button that opens a window" })`Show`}
            </Button>
          }
        />
        <SettingsRow
          id="void-welcome"
          title={gt`Welcome animation`}
          description={gt`The first thing you see after installing, to watch at any time.`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={!isElectron}
              data-void-open-welcome
              onClick={openVoidWelcome}
            >
              <OrbitIcon />
              {gt({ context: "button that opens a window" })`Show`}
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
