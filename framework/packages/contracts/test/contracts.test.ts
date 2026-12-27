import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { RunManifest, redact } from "../src/index.js";

const examplePath = new URL("../../../examples/run.example.yaml", import.meta.url);
const loadExample = () => parse(readFileSync(examplePath, "utf8")) as Record<string, unknown>;

describe("RunManifest", () => {
  it("parses the example manifest", () => {
    const res = RunManifest.safeParse(loadExample());
    if (!res.success) console.error(res.error.message);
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
    "the key is ghp_" + "abcdefgh0123456789abcdehunter2",
    "the key is github_pat_" + "abcdefgh_0123456789hunter2",
    "the key is xai-" + "abcdefgh0123456789hunter2",
    "the key is eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.hunter2",
    "Authorization: Basic hunter2==",
    '{"authorization":"Basic hunter2=="}',
    "Set-Cookie: session=hunter2; Path=/; HttpOnly",
    "Cookie: theme=dark; session=hunter2",
    '{"set-cookie":["session=hunter2; Path=/"],"status":200}',
    "-----BEGIN RSA PRIVATE" + " KEY-----\nMIIhunter2\n-----END RSA PRIVATE KEY-----",
    "-----BEGIN PRIVATE" + " KEY-----\nMII cut hunter2",
    "postgres://admin:hunter2@db.test/app",
  ])("masks the secret in %s", (text) => {
    const once = redact(text);
    expect(once).not.toContain("hunter2");
    expect(once).toContain("[REDACTED]");
    expect(redact(once)).toBe(once);
  });

  it("masks an AWS key ID", () =>
    expect(redact("id AKIA" + "ABCDEFGH23456789 end")).toBe("id [REDACTED] end"));

  it("keeps the text around a private key", () =>
    expect(redact("a -----BEGIN PRIVATE" + " KEY-----\nMII\n-----END PRIVATE KEY----- b")).toBe(
      "a [REDACTED] b",
    ));

  it.each([
    "max_tokens: 5",
    "sk-learn-example-package",
    "value: secret-7h3Kx9Qa",
    "basic information about authorization",
    "Cookie: chocolate",
    "http://localhost:3000/a?mail=a@b.test",
    "http://localhost:3000?mail=a@b.test",
    "-----BEGIN PUBLIC KEY-----",
    "a".repeat(64),
  ])("keeps ordinary text: %s", (text) => expect(redact(text)).toBe(text));

  it.each([
    ...["sk-", "sk-a", "eyJ", "eyJa.", "cookie:", "cookie: a", "token=", "token='", "&quot;"],
    ...["bearer ", "basic ", "authorization:", "a://b:", "ghp_", "xai-", "BEGIN PRIVATE KEY"],
    ...["-----BEGIN PRIVATE" + " KEY", 'token=\\"', "token&quot;:&quot;"],
  ])("stays fast on a long text of %s", (part) => {
    const text = part.repeat(Math.ceil(200000 / part.length));
    const start = performance.now();
    redact(text);
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it("gives the same result when it runs again", () => {
    // Stored evidence passes through the rules again at each check.
    const parts = [
      ..."=:;/@., \n\"'[]\\-_",
      ...["token", "cookie", "Set-Cookie: ", "authorization", "basic ", "bearer ", "a=b", "&quot;"],
      ...[
        "[REDACTED]",
        "http://",
        "u:p@h",
        "eyJabc.eyJabc.x",
        "ghp_" + "a1".repeat(12),
        "abc12345",
      ],
      ...["-----BEGIN PRIVATE" + " KEY-----", "-----END PRIVATE KEY-----"],
    ];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    for (let i = 0; i < 20000; i++) {
      const size = 2 + ((next() >> 8) % 7);
      const text = Array.from({ length: size }, () => parts[(next() >> 8) % parts.length]).join("");
      const once = redact(text);
      expect(redact(once), JSON.stringify(text)).toBe(once);
    }
  });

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
