import { describe, expect, it } from "vite-plus/test";

import { voidConnectCommand } from "./voidConnectCommand";

describe("voidConnectCommand", () => {
  it("names the command that is installed where the server runs", () => {
    expect(voidConnectCommand({ triage: false })).toBe("void connect link");
    expect(voidConnectCommand({ triage: true })).toBe("t3 connect link");
    // An older T3 Code, and a server that has not answered yet.
    expect(voidConnectCommand({})).toBe("t3 connect link");
    expect(voidConnectCommand(undefined)).toBe("t3 connect link");
  });
});
