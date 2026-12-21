// Void Code: `voidcode:` links next to T3 Code's `t3code:` ones (void/identity-source.mjs).
import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { codexAuthHandoffUrl, readCodexAuthHandoff } from "./codexAuthHandoff.ts";
import { promptLinkAppPath } from "./promptLinks.ts";
import { providerAuthReturnLink, providerAuthReturnUrl } from "./providerAuthReturnUrl.ts";
import { buildPairingAppLink, buildVoidPairingAppLink, readPairingAppLink } from "./remote.ts";

describe("Void Code links", () => {
  it("writes a pairing for the phone app and one for Void Code, and reads both", () => {
    const pairingUrl = "http://192.168.1.20:3873/pair#token=ABC234";
    expect(buildPairingAppLink(pairingUrl)).toMatch(/^t3code:\/\/pair\?/);
    expect(buildVoidPairingAppLink(pairingUrl)).toMatch(/^voidcode:\/\/pair\?/);
    for (const link of [buildPairingAppLink(pairingUrl), buildVoidPairingAppLink(pairingUrl)]) {
      expect(readPairingAppLink(link)).toBe(pairingUrl);
    }
    expect(readPairingAppLink(buildVoidPairingAppLink(pairingUrl).replace("void", "avoid"))).toBe(
      null,
    );
  });

  it("opens prompts from both schemes", () => {
    for (const scheme of ["voidcode", "t3code"]) {
      expect(promptLinkAppPath(`${scheme}://new?prompt=hello`)).toBe("/new?prompt=hello");
      expect(promptLinkAppPath(`${scheme}://threads/env/thread`)).toBe("/env/thread");
    }
    expect(promptLinkAppPath("othercode://new?prompt=hello")).toBeNull();
  });

  it("sends the browser back to Void Code after a sign-in, and the app back to its own page", () => {
    const page = "t3code://app/settings/providers?instanceId=codex";
    const link = providerAuthReturnLink(page);
    expect(link).toBe("voidcode://app/settings/providers?instanceId=codex");
    expect(providerAuthReturnUrl(link)).toBe(page);
    expect(providerAuthReturnLink("http://localhost:3873/settings")).toBe(
      "http://localhost:3873/settings",
    );
    expect(providerAuthReturnUrl("voidcode://app.evil.example/settings")).toBeUndefined();
  });

  it("hands a finished ChatGPT sign-in to Void Code, not to the T3 app", () => {
    const authorizationUrl = new URL("https://auth.openai.com/api/accounts/authorize");
    authorizationUrl.search = new URLSearchParams({
      client_id: "dynamic_agent_client",
      response_type: "code",
      redirect_uri: "http://127.0.0.1:54213/auth/callback",
      state: "a".repeat(43),
      code_challenge_method: "S256",
      code_challenge: "b".repeat(43),
    }).toString();
    const input = {
      authorizationUrl: authorizationUrl.toString(),
      returnUrl: "https://app.t3.codes/welcome",
      environmentId: EnvironmentId.make("remote-environment"),
      instanceId: ProviderInstanceId.make("codex"),
      flowId: "flow-one",
    };
    const link = codexAuthHandoffUrl(input);
    expect(link).toMatch(/^voidcode:\/\/auth\/codex\?/);
    expect(readCodexAuthHandoff(link, false)).toEqual(input);
    // A hosted page that only knows T3 Code's scheme still reaches a Void Code that was handed the link.
    expect(readCodexAuthHandoff(link.replace("voidcode:", "t3code:"), false)).toEqual(input);
    expect(readCodexAuthHandoff(link, true)).toBeUndefined();
  });
});
