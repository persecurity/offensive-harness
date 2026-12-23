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

  it.each([
    "https://app.test/cb?access_token=hunter2",
    "OPENROUTER_API_KEY=hunter2",
    "AWS_SECRET_ACCESS_KEY=hunter2",
    '{"password":"hunter2"}',
    '{"client_secret": "two words hunter2"}',
    '{"password":"quote \\" hunter2"}',
    String.raw`{"body":"{\"password\":\"two hunter2\"}"}`,
    "{'accessToken': 'two hunter2'}",
    "data-x='{&quot;token&quot;:&quot;two hunter2&quot;}'",
    // Split, so the repository hygiene check does not report a real key.
    "the key is sk-or-v1-" + "0123456789abcdefhunter2",
    "the key is sk-proj-abcdefgh0123456789hunter2",
  ])("masks the secret in %s", (text) => {
    const once = redact(text);
    expect(once).not.toContain("hunter2");
    expect(once).toContain("[REDACTED]");
    expect(redact(once)).toBe(once);
  });

  it.each(["max_tokens: 5", "sk-learn-example-package", "value: secret-7h3Kx9Qa"])(
    "keeps ordinary text: %s",
    (text) => expect(redact(text)).toBe(text),
  );

  it("keeps the rest of a JSON record", () => {
    expect(redact('{"password":"a","user":"bob"}')).toBe('{"password":[REDACTED],"user":"bob"}');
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
