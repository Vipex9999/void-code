import { AuthStandardClientScopes } from "@t3tools/contracts";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";

import { render } from "../../../test/render";
import { PairingClientsList } from "../settings/AuthorizedClientsSettings";
import { withConnectEndpoint } from "./voidPhonePairing";

const core = { id: "desktop-core", label: "Desktop", kind: "core", isAddon: false } as const;
const endpoints = withConnectEndpoint(
  [
    createAdvertisedEndpoint({
      id: "desktop-lan:http://192.168.1.5:3773",
      label: "Local network",
      provider: core,
      httpBaseUrl: "http://192.168.1.5:3773",
      reachability: "lan",
      source: "desktop-core",
    }),
    createAdvertisedEndpoint({
      id: "tailscale-ip:http://100.64.0.5:3773",
      label: "Tailscale",
      provider: { id: "tailscale", label: "Tailscale", kind: "private-network", isAddon: true },
      httpBaseUrl: "http://100.64.0.5:3773",
      reachability: "private-network",
      source: "desktop-addon",
    }),
  ],
  {
    linked: true,
    cloudUserId: "user",
    relayUrl: null,
    relayIssuer: null,
    managedTunnelActive: true,
    publishAgentActivity: false,
    tunnelHostname: "pc-1234.example.com",
  },
);
const pairingLink = {
  id: "link-1",
  scopes: [...AuthStandardClientScopes],
  subject: "subject",
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2999-01-01T00:00:00.000Z",
};

it("offers Wi-Fi first, and T3 Connect as something to try", async () => {
  await page.viewport(900, 420);
  await using screen = await render(
    <div className="bg-background p-6 text-foreground">
      <PairingClientsList
        servedByEnvironment
        endpointUrl="http://192.168.1.5:3773"
        endpoints={endpoints}
        defaultEndpointKey={null}
        isLoading={false}
        pairingLinks={[pairingLink]}
        createdPairingCredentials={new Map([[pairingLink.id, "PAIRCODE"]])}
        sharedPairingLinkId={pairingLink.id}
        clientSessions={[]}
        revokingPairingLinkId={null}
        revokingClientSessionId={null}
        onRevokePairingLink={() => {}}
        onRevokeClientSession={() => {}}
        canRevoke
      />
    </div>,
  );
  await expect.element(screen.getByRole("radio", { name: /Local network/ })).toBeChecked();
  await expect.element(screen.getByText(/same Wi-Fi/)).toBeVisible();
  await screen.getByRole("radio", { name: /Tailscale/ }).click();
  await expect.element(screen.getByText(/Tailscale is on on both devices/)).toBeVisible();
  await screen.getByRole("radio", { name: /T3 Connect.*To try out/ }).click();
  await expect.element(screen.getByText(/It has not been tested yet/)).toBeVisible();
  await expect
    .element(screen.getByText("https://pc-1234.example.com/pair#token=PAIRCODE"))
    .toBeVisible();
  await page.screenshot({ path: "__screenshots__/void-phone-pairing.png" });
});
