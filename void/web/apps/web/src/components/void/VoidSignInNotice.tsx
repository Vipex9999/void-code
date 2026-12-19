import {
  AuthProvidersManageScope,
  type EnvironmentId,
  isManagedDriverAllowed,
  type ServerProvider,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { LogInIcon } from "lucide-react";

import { welcomeGuidesInstance } from "../../onboarding/welcomePage.logic";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { ComposerBanner } from "../chat/ComposerBanner";
import {
  dismissProviderStatusBannerForSession,
  getProviderStatusDismissalKey,
  shouldShowProviderStatusBanner,
  useProviderStatusBannerDismissed,
  welcomeSetupFor,
} from "../chat/ProviderStatusBanner";
import { Button } from "../ui/button";
import { VoidNotice } from "./ui/VoidNotice";

/**
 * "… is not signed in" (V13): the notice that needs the user sits in the stack above the composer, on top of the task
 * list, instead of over the first message. Shown and dismissed by T3 Code's own rules (ProviderStatusBanner): the same
 * key, and a dismissal lasts the session. Only the set-up case moves here; other provider states keep their banner.
 */
export function VoidSignInNotice({
  environmentId,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly status: ServerProvider | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  // T3 Code's Welcome page refuses "Set up" without this scope, so the notice only offers it with it.
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const dismissalKey = getProviderStatusDismissalKey(environmentId, status);
  const dismissed = useProviderStatusBannerDismissed(dismissalKey);

  if (!status || !canManageProviders || !shouldShowProviderStatusBanner(status, dismissed)) {
    return null;
  }
  const setup = welcomeSetupFor(status);
  if (setup === null) return null;

  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  const computer =
    environments.find((environment) => environment.environmentId === environmentId)?.label ??
    gt`this computer`;
  // As in the banner: the Welcome page sets up its first-class rows; another instance opens its provider settings.
  const openSetup = () => {
    const policy = appAtomRegistry.get(
      serverEnvironment.configValueAtom(environmentId),
    )?.managedPolicy;
    const allowed = (
      appAtomRegistry.get(serverEnvironment.providersValueAtom(environmentId)) ?? []
    ).filter((provider) => isManagedDriverAllowed(policy, provider.driver));
    const instanceId = status.instanceId;
    if (welcomeGuidesInstance(allowed, instanceId)) {
      void navigate({
        to: "/welcome",
        search: { setup: instanceId },
        hash: `agents:${environmentId}`,
      });
    } else {
      void navigate({ to: "/settings/providers", search: { environmentId, instanceId } });
    }
  };

  return (
    <VoidNotice
      tone="needs-you"
      icon={<LogInIcon />}
      label={gt`Sign-in notice`}
      action={
        <ComposerBanner.Actions className="gap-1">
          <Button size="xs" onClick={openSetup}>
            {gt`Set up ${{ provider: providerName }}`}
          </Button>
          <ComposerBanner.Dismiss
            aria-label={gt`Dismiss ${{ provider: providerName }} setup`}
            onClick={() => dismissProviderStatusBannerForSession(dismissalKey)}
          />
        </ComposerBanner.Actions>
      }
    >
      <span data-void-sign-in-notice={setup}>
        <span className="font-medium">
          {setup === "install"
            ? gt`${{ provider: providerName }} is not set up on ${{ computer }}`
            : gt`${{ provider: providerName }} is not signed in on ${{ computer }}`}
        </span>
        <span className="text-muted-foreground">
          {" · "}
          {setup === "install"
            ? gt`Install it and sign in. It takes about a minute.`
            : gt`Sign in to use it here.`}
        </span>
      </span>
    </VoidNotice>
  );
}
