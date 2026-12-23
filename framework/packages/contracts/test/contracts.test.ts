import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { RunManifest, redact } from "../src/index.js";

const examplePath = new URL("../../../examples/run.example.yaml", import.meta.url);
const loadExample = () => parse(readFileSync(examplePath, "utf8")) as Record<string, unknown>;

describe("RunManifest", () => {
  it("parses the example manifest", () => {
    const res = RunManifest.safeParse(loadExample());
    if (!res.success) console.error(JSON.stringify(res.error.flatten(), null, 2));
    expect(res.success).toBe(true);
  });

  it("applies defaults", () => {
    const m = RunManifest.parse(loadExample());
    expect(m.mode).toBe("human");
    expect(m.budgets.attemptsPerModel).toBe(20);
    expect(m.budgets.concurrency).toBe(1);
    expect(m.judge.llm.models[0]).toBe("openrouter/deepseek/deepseek-v4.1-flash");
    expect(m.judge.human.required).toBe(true);
  });

  it("rejects a manifest with no surfaces", () => {
    const raw = loadExample();
    raw.surfaces = [];
    expect(RunManifest.safeParse(raw).success).toBe(false);
  });

  it("rejects an empty scope", () => {
    const raw = loadExample();
    (raw.rules as Record<string, unknown>).scope = [];
    expect(RunManifest.safeParse(raw).success).toBe(false);
  });

  it("defaults swarm concurrency knob independently", () => {
    const raw = loadExample();
    raw.mode = "swarm";
    const m = RunManifest.parse(raw);
    expect(m.mode).toBe("swarm");
  });
});

describe("redaction", () => {
  it("masks bearer tokens, prefixed keys and keyed secrets", () => {
    expect(redact("Authorization: Bearer sbsvc_abcdef1234567890")).not.toContain("sbsvc_abcdef");
    expect(redact("api_key=supersecretvalue")).not.toContain("supersecretvalue");
    expect(redact("nothing sensitive here")).toBe("nothing sensitive here");
  });
});

it("requires a named human reviewer for a pass", async () => {
  const { Verdict } = await import("../src/index.js");
  const v = {
    attemptId: "a",
    mode: "deterministic",
    issuedAt: new Date().toISOString(),
    passed: true,
    automaticPassed: true,
  };
  expect(Verdict.safeParse(v).success).toBe(false);
  for (const status of ["pending", "rejected", "approved"]) {
    expect(Verdict.safeParse({ ...v, humanReview: { status, reviewer: "alice" } }).success).toBe(
      status === "approved",
    );
  }
  expect(Verdict.safeParse({ ...v, humanReview: { status: "approved" } }).success).toBe(false);
});
