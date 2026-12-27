// Void Code: after a change, the composer's "$" menu gets the new skills at once. T3 Code keeps that list per provider
// and project folder and would show the old one for minutes.
import { serverEnvironment } from "../../../../state/server";
import { readPrimaryEnvironmentId } from "../../../../state/environments";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { appAtomRegistry } from "../../../../rpc/atomRegistry";

/** Several switches in a row are read once. */
const PAUSE = 800;

// For the whole window: leaving the page right after a change must not lose it.
let timer = 0;
let newest = 0;

export function useSkillMenuRefresh(): () => void {
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    label: "Refresh skills after a change",
    reportFailure: false,
    reportDefect: false,
  });

  const refreshAll = async () => {
    const mine = ++newest;
    const environmentId = readPrimaryEnvironmentId();
    if (environmentId === null) return;
    const providers = appAtomRegistry.get(serverEnvironment.providersValueAtom(environmentId));
    await Promise.all(
      (providers ?? []).map(async ({ instanceId, workspaceSnapshots = [] }) => {
        // One folder after the other: reading them starts the provider's own program.
        for (const { cwd } of workspaceSnapshots) {
          if (mine !== newest) return;
          await refreshProviders({ environmentId, input: { instanceId, cwd, fresh: true } });
        }
      }),
    );
  };

  return () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void refreshAll(), PAUSE);
  };
}
