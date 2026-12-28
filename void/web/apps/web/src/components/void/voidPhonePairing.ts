import { type AdvertisedEndpoint, type EnvironmentCloudLinkStateResult } from "@t3tools/contracts";
import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import { isLoopbackHost } from "@t3tools/shared/preview";

import { isManagedTunnelActive, t3ConnectMcpUrl } from "~/cloud/t3ConnectState";

export const CONNECT_ID = "void-t3-connect";

/**
 * The address this computer has on T3 Connect, as one more way for a paired device to reach it, or null while the tunnel
 * is off. The code in it is the same short-lived one-time code as on every other address.
 */
export function connectEndpoint(
  linkState: EnvironmentCloudLinkStateResult | null,
): AdvertisedEndpoint | null {
  if (linkState === null || !isManagedTunnelActive(linkState, undefined)) return null;
  // Its check of the host name, so only a plain https address ends up in a QR code.
  const mcp = t3ConnectMcpUrl({
    thisMachine: true,
    tunnelHostname: linkState.tunnelHostname,
    relayEndpoint: undefined,
  });
  if (mcp === null) return null;
  return createAdvertisedEndpoint({
    id: CONNECT_ID,
    label: "T3 Connect",
    provider: { id: "t3-connect", label: "T3 Connect", kind: "tunnel", isAddon: false },
    httpBaseUrl: mcp,
    reachability: "public",
    // Not through T3 Code's web page: the phone talks to this computer itself.
    hostedHttpsCompatibility: "unknown",
    source: "server",
  });
}

/** Last in the list, so Wi-Fi and Tailscale stay what is offered first. */
export const withConnectEndpoint = (
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  linkState: EnvironmentCloudLinkStateResult | null,
): ReadonlyArray<AdvertisedEndpoint> => {
  const endpoint = connectEndpoint(linkState);
  return endpoint === null ? endpoints : [...endpoints, endpoint];
};

export type PhoneWay = "wifi" | "tailscale" | "connect" | "none";

/** What a link means for a phone, or null for one that says enough itself. */
export function phoneWay(
  option: { readonly id: string; readonly preferenceKey: string } | null,
  url: string,
): PhoneWay | null {
  if (option?.id === CONNECT_ID) return "connect";
  if (option?.preferenceKey.startsWith("tailscale:")) return "tailscale";
  if (option?.preferenceKey === "desktop-core:lan:http") return "wifi";
  return URL.canParse(url) && isLoopbackHost(new URL(url).hostname) ? "none" : null;
}
