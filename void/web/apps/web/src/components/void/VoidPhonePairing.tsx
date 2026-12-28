// Void Code: which of this computer's addresses a phone can use, in the panel with the QR code (pairing in
// void/phone-source.mjs). T3 Code offers Wi-Fi and Tailscale; the address on T3 Connect is ours.
import type { AdvertisedEndpoint } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { usePrimaryCloudLinkState } from "~/cloud/cloudLinkState";

import { phoneWay, withConnectEndpoint } from "./voidPhonePairing";

/** The addresses to offer. Another computer's page never shows this computer's address. */
export function usePhoneEndpoints(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  thisComputer: boolean,
): ReadonlyArray<AdvertisedEndpoint> {
  const linkState = usePrimaryCloudLinkState().data;
  return thisComputer ? withConnectEndpoint(endpoints, linkState) : endpoints;
}

/** Under the addresses: where the chosen one works. */
export function VoidPhoneWayHint(props: {
  readonly option: { readonly id: string; readonly preferenceKey: string } | null;
  readonly url: string;
}) {
  const gt = useGT();
  const way = phoneWay(props.option, props.url);
  if (way === null) return null;
  const text = {
    wifi: gt`Works at home, while the phone is in the same Wi-Fi as this computer.`,
    tailscale: gt`Works at home and on the go, as long as Tailscale is on on both devices.`,
    connect: gt`To try out: meant for on the go, without Tailscale and without signing in on the phone. It has not been tested yet. If it fails, use Tailscale.`,
    none: gt`Only this computer can open this link. For a phone, turn on network access or Tailscale first.`,
  }[way];
  return (
    <p className="text-2xs text-muted-foreground" data-void-phone-way={way}>
      {text}
    </p>
  );
}
