import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { describe, expect, it } from "vite-plus/test";

import {
  endpointDefaultPreferenceKey,
  resolveAdvertisedEndpointPairingUrl,
  selectPairingEndpoint,
} from "../settings/ConnectionsSettings.logic";
import { connectEndpoint, phoneWay, withConnectEndpoint } from "./voidPhonePairing";

const linked: EnvironmentCloudLinkStateResult = {
  linked: true,
  cloudUserId: "user",
  relayUrl: null,
  relayIssuer: null,
  managedTunnelActive: true,
  publishAgentActivity: false,
  tunnelHostname: "pc-1234.example.com",
};
const wifi = createAdvertisedEndpoint({
  id: "desktop-lan:http://192.168.1.5:3773",
  label: "Local network",
  provider: { id: "desktop-core", label: "Desktop", kind: "core", isAddon: false },
  httpBaseUrl: "http://192.168.1.5:3773",
  reachability: "lan",
  source: "desktop-core",
});

describe("the T3 Connect address for a phone", () => {
  it("is this computer itself, with the one-time code behind the #", () => {
    const endpoint = connectEndpoint(linked)!;
    expect(resolveAdvertisedEndpointPairingUrl(endpoint, "CODE")).toBe(
      "https://pc-1234.example.com/pair#token=CODE",
    );
    expect(
      phoneWay({ id: endpoint.id, preferenceKey: endpointDefaultPreferenceKey(endpoint) }, ""),
    ).toBe("connect");
  });

  it("is there only while the tunnel is", () => {
    for (const state of [
      null,
      { ...linked, managedTunnelActive: false },
      { ...linked, linkRevoked: true },
      { ...linked, tunnelHostname: undefined },
      { ...linked, tunnelHostname: "localhost" },
      { ...linked, tunnelHostname: "not a host name" },
      { ...linked, linked: false, managedTunnelActive: undefined },
    ] as const) {
      expect(connectEndpoint(state as EnvironmentCloudLinkStateResult | null)).toBeNull();
      expect(withConnectEndpoint([wifi], state as EnvironmentCloudLinkStateResult | null)).toEqual([
        wifi,
      ]);
    }
  });

  it("never pushes itself before Wi-Fi", () => {
    const offered = withConnectEndpoint([wifi], linked);
    expect(offered.map((endpoint) => endpoint.label)).toEqual(["Local network", "T3 Connect"]);
    expect(selectPairingEndpoint(offered, null)).toBe(wifi);
  });
});

describe("phoneWay", () => {
  it("knows Wi-Fi, Tailscale and an address only this computer can open", () => {
    expect(
      phoneWay(
        { id: wifi.id, preferenceKey: endpointDefaultPreferenceKey(wifi) },
        "http://192.168.1.5:3773/pair",
      ),
    ).toBe("wifi");
    expect(phoneWay({ id: "tailscale-ip:x", preferenceKey: "tailscale:ip:http" }, "")).toBe(
      "tailscale",
    );
    expect(phoneWay(null, "http://127.0.0.1:3773/pair#token=CODE")).toBe("none");
    expect(phoneWay(null, "https://example.com/pair#token=CODE")).toBeNull();
    expect(phoneWay(null, "CODE")).toBeNull();
  });
});
