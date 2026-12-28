import { createFileRoute } from "@tanstack/react-router";

import { ExtensionSettingsPage } from "../components/settings/void/ExtensionSettingsPage";

function CloudSyncSettingsPage() {
  return <ExtensionSettingsPage id="cloud-sync" />;
}

// Void Code: Settings → Connections → Cloud Sync.
export const Route = createFileRoute("/_chat/settings/cloud-sync")({
  component: CloudSyncSettingsPage,
});
