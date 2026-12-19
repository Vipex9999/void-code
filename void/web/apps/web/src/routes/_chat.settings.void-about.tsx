import { createFileRoute } from "@tanstack/react-router";

import { VoidAboutPanel } from "../components/settings/void/VoidAboutPanel";

// Void Code: Settings → Void Code → About Void Code.
export const Route = createFileRoute("/_chat/settings/void-about")({
  component: VoidAboutPanel,
});
