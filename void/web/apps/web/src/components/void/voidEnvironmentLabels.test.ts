import { describe, expect, it } from "vite-plus/test";

import { voidEnvironmentLabels } from "./voidEnvironmentLabels";

describe("voidEnvironmentLabels", () => {
  it("gives no label while only one computer is known", () => {
    expect(voidEnvironmentLabels([{ environmentId: "local", label: "VipexPC" }]).size).toBe(0);
    expect(voidEnvironmentLabels([]).size).toBe(0);
  });

  it("names every computer once there are several", () => {
    const labels = voidEnvironmentLabels([
      { environmentId: "local", label: "VipexPC" },
      { environmentId: "remote", label: "Server" },
    ]);
    expect(labels.get("local")).toBe("VipexPC");
    expect(labels.get("remote")).toBe("Server");
  });

  it("counts an environment listed twice once", () => {
    const labels = voidEnvironmentLabels([
      { environmentId: "local", label: "VipexPC" },
      { environmentId: "local", label: "VipexPC" },
    ]);
    expect(labels.size).toBe(0);
  });
});
