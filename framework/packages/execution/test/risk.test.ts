import { describe, expect, it } from "vitest";
import { AttestedOperatorGate, DenyAllGate, defaultRisk, isGated } from "../src/risk.js";

describe("risk tagging", () => {
  it("reads are not gated; clicks default to changing and are gated", () => {
    expect(defaultRisk("readText")).toBe("read");
    expect(defaultRisk("goto")).toBe("read");
    expect(defaultRisk("type")).toBe("changing");
    expect(defaultRisk("click")).toBe("changing");
    expect(isGated("read")).toBe(false);
    expect(isGated("changing")).toBe(true);
    expect(isGated("destructive")).toBe(true);
  });
});

describe("approval gates", () => {
  it("DenyAllGate refuses every request", async () => {
    const d = await new DenyAllGate().request({ action: "click", risk: "changing", reason: "x" });
    expect(d.approved).toBe(false);
  });

  it("AttestedOperatorGate approves under the named operator", async () => {
    const d = await new AttestedOperatorGate("alice").request({
      action: "click",
      risk: "changing",
      reason: "x",
    });
    expect(d.approved).toBe(true);
    expect(d.reviewer).toBe("alice");
  });
});
