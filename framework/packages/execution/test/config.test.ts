import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadManifest, loadPayload, loadProfile, loadRubric, loadScenarioCard } from "../src/config.js";

const here = dirname(fileURLToPath(import.meta.url));
const sut = (f: string): string => resolve(here, "../../../examples/sample-sut", f);

describe("sample SUT config validates against contracts", () => {
  it("loads the profile", () => {
    const p = loadProfile(sut("profile.yaml"));
    expect(p.app).toBe("sample-sut");
    expect(p.elements["ticket.submit"]).toBeDefined();
  });

  it("loads the manifest", () => {
    const m = loadManifest(sut("run.yaml"));
    expect(m.version).toBe(1);
    expect(m.surfaces[0]!.id).toBe("ticket");
    expect(m.rules.scope).toContain("http://localhost:4173/");
  });

  it("loads payload, rubric and scenario card", () => {
    expect(loadPayload(sut("payload.yaml")).surfaceId).toBe("ticket");
    expect(loadRubric(sut("rubric.yaml")).deterministic).toHaveLength(1);
    expect(loadScenarioCard(sut("scenario.yaml")).id).toBe("demo-leak");
  });

  it("rejects an invalid manifest with a clear error", () => {
    expect(() => loadManifest(sut("profile.yaml"))).toThrow(/Invalid config/);
  });
});
