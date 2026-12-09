// Void Code: hears the Token Optimizer bar's ask for fresh usage limits and passes it to T3 Code's own limit
// refresh (see voidLimitsRefresh.ts). Draws nothing.
import type { ProviderInstanceId } from "@t3tools/contracts";
import { useEffect, useEffectEvent } from "react";

import { isElectron } from "~/env";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  limitsRefreshInstance,
  makeLimitsRefreshGate,
  VOID_REFRESH_LIMITS_EVENT,
} from "./voidLimitsRefresh";

// One gate for the window's lifetime, so a re-render does not reset it.
const gate = makeLimitsRefreshGate();

export function VoidLimitsRefresh() {
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    label: "Refresh usage limits",
    reportFailure: false,
    reportDefect: false,
  });

  const onAsk = useEffectEvent((event: Event) => {
    const instance = limitsRefreshInstance(event);
    const environmentId = readPrimaryEnvironmentId();
    if (instance === null || environmentId === null || !gate(instance, Date.now())) return;
    void refreshProviders({
      environmentId,
      input: { instanceId: instance as ProviderInstanceId, limitsOnly: true, fresh: true },
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the bar, a script outside React
  useEffect(() => {
    if (!isElectron) return;
    const listener = (event: Event) => onAsk(event);
    window.addEventListener(VOID_REFRESH_LIMITS_EVENT, listener);
    return () => window.removeEventListener(VOID_REFRESH_LIMITS_EVENT, listener);
  }, []);

  return null;
}
