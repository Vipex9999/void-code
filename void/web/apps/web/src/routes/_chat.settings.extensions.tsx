import { createFileRoute } from "@tanstack/react-router";

import { ExtensionsSettingsPanel } from "../components/settings/void/ExtensionsSettingsPanel";

// Void Code: Settings → Extensions.
export const Route = createFileRoute("/_chat/settings/extensions")({
  component: ExtensionsSettingsPanel,
});
