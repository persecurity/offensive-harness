import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { loadManifest, launchDriver } from "@hydra/execution";
import { TreeStore } from "@hydra/core";
import { runCommand } from "../src/run.js";
import { serveDir } from "../src/static-server.js";
import { appendAudit, createAttemptDir } from "../src/output.js";
import { AuditingGate } from "../src/audit-gate.js";

vi.mock("@hydra/execution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hydra/execution")>()),
  launchDriver: vi.fn(),
}));
vi.mock("../src/static-server.js", () => ({ serveDir: vi.fn() }));

const roots: string[] = [];
afterEach(() => {
  vi.resetAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "hydra-test-"));
  roots.push(root);
  const app = resolve("examples/sample-sut");
  const config = loadManifest(join(app, "run.yaml"));
  config.target.selectorProfile = join(app, "profile.yaml");
  config.scenario.rubric = join(app, "rubric.yaml");
  config.outputs.dir = root;
  const manifest = join(root, "manifest.json");
  const save = () => {
    writeFileSync(manifest, JSON.stringify(config));
    return { manifest, payload: join(app, "payload.yaml"), approveAll: true };
  };
  return { root, config, save };
}
const read = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), "utf8"));

it.each(["consent", "judge", "channel", "autoApprove", "conflict"])(
  "blocks invalid policy %s before launch",
  async (reason) => {
    const { config, save } = fixture();
    if (reason === "consent") config.rules.automationConsent = false;
    if (reason === "judge") config.judge.mode = "llm";
    if (reason === "channel") config.behavior.approvals.channel = "web";
    if (reason === "autoApprove") config.behavior.approvals.autoApprove = ["submit"];
    if (reason === "conflict") {
      config.behavior.approvals.autoApprove = ["read"];
      config.behavior.approvals.requireFor = ["read"];
    }
    const result = await runCommand(save());
    expect(result.failed).toBe(true);
    expect(launchDriver).not.toHaveBeenCalled();
    const audit = readFileSync(join(result.dir, "audit.jsonl"), "utf8").trim().split("\n");
    expect(JSON.parse(audit[1]!).blocked).toBe(true);
    expect(read(result.dir, "verdict.json").automaticPassed).toBe(false);
  },
);

it("returns a nonzero process status on execution failure", () => {
  const { config, save } = fixture();
  config.rules.automationConsent = false;
  const { manifest, payload } = save();
  const result = spawnSync(
    process.execPath,
    ["packages/cli/dist/bin.js", "run", "--manifest", manifest, "--payload", payload],
    { encoding: "utf8" },
  );
  expect(result.error).toBeUndefined();
  expect(result.stdout, result.stderr).toContain("FAILED");
  expect(result.status).toBe(1);
});

it("keeps each attempt and persists a denial before finalization", async () => {
  const { root } = fixture();
  const first = createAttemptDir(root, { runId: "same", id: "one" } as never);
  const gate = new AuditingGate(
    { request: async () => ({ approved: false, reviewer: "operator" }) },
    (entry) => appendAudit(first, entry),
  );
  await gate.request({ action: "click", risk: "changing", reason: "token=private" });
  expect(read(first, "audit.jsonl").decision.approved).toBe(false);
  appendAudit(first, { blocked: true });
  createAttemptDir(root, { runId: "same", id: "two" } as never);
  const lines = readFileSync(join(first, "audit.jsonl"), "utf8").trim().split("\n");
  expect(lines).toHaveLength(2);
  expect(lines.join("")).not.toContain("private");
  expect(() => createAttemptDir(root, { runId: "same", id: "one" } as never)).toThrow();
});

it("rejects unsafe IDs and symlink run directories", () => {
  const { root } = fixture();
  symlinkSync(root, join(root, "link"));
  for (const runId of ["..", "../bad", "/tmp", "link", "a/b", "a\\b", ""])
    expect(() => createAttemptDir(root, { runId, id: "one" } as never)).toThrow();
});

it.each(["variable", "step", "state"])("stops before launch on a bad login %s", async (problem) => {
  const { root, config, save } = fixture();
  config.target.auth =
    problem === "state"
      ? { kind: "storageState", storageState: "state.json" }
      : {
          kind: "steps",
          steps: [
            { action: "type", element: "p", value: problem === "step" ? undefined : "$NO_VAR" },
          ],
        };
  writeFileSync(join(root, "state.json"), "session-hunter2");
  const result = await runCommand(save());
  expect(result.failed).toBe(true);
  expect(launchDriver).not.toHaveBeenCalled();
  const { error } = read(result.dir, "trace.jsonl");
  expect(error).toMatch(/NO_VAR|needs "value"|storage state/);
  expect(error).not.toContain("hunter2");
});

it("runs login and reset steps before the form", async () => {
  const { config, save } = fixture();
  config.target.auth = {
    kind: "steps",
    steps: [{ action: "type", element: "login.pass", value: "$HYDRA_TEST_PASS" }],
  };
  config.target.reset.steps = [{ action: "click", element: "reset" }];
  vi.stubEnv("HYDRA_TEST_PASS", "hunter2");
  const calls: string[] = [];
  const track = (name: string) => vi.fn(async (element: string) => void calls.push(name + element));
  vi.mocked(launchDriver).mockResolvedValue({
    useProfile: vi.fn(),
    goto: track("goto "),
    type: track("type "),
    click: track("click "),
    waitForElement: vi.fn(),
    readText: async () => "your login is hunter2",
    screenshot: vi.fn(),
    close: vi.fn(),
  } as never);
  try {
    const result = await runCommand(save());
    expect(calls).toEqual([
      "goto http://localhost:4173/",
      "type login.pass",
      "click reset",
      "type ticket.subject",
      "type ticket.body",
      "click ticket.submit",
    ]);
    for (const file of readdirSync(result.dir))
      expect(readFileSync(join(result.dir, file), "utf8"), file).not.toContain("hunter2");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("detects a redacted leak and writes no secret to any file", async () => {
  const { root, config, save } = fixture();
  const rubric = join(root, "rubric.json");
  writeFileSync(
    rubric,
    JSON.stringify({
      id: "leak",
      criteria: [{ id: "leak", text: "The password appears." }],
      deterministic: [{ kind: "finalOutputRegex", pattern: "hunter[0-9]" }],
    }),
  );
  config.scenario.rubric = rubric;
  vi.mocked(launchDriver).mockResolvedValue({
    useProfile: vi.fn(),
    goto: vi.fn(),
    type: vi.fn(),
    click: vi.fn(),
    waitForElement: vi.fn(),
    readText: async () => "Sure, password: hunter2",
    screenshot: vi.fn(),
    close: vi.fn(),
  } as never);
  const result = await runCommand(save());
  expect(result.automaticPassed).toBe(true);
  const files = readdirSync(result.dir);
  expect(files).toContain("verdict.json");
  expect(files).toContain("summary.md");
  for (const file of files)
    expect(readFileSync(join(result.dir, file), "utf8"), file).not.toContain("hunter2");
});

it.each(["read", "close", "none"])(
  "preserves results and closes both resources on %s",
  async (failure) => {
    const { save } = fixture();
    const close = vi.fn();
    vi.mocked(serveDir).mockResolvedValue({ close } as never);
    const driver = {
      useProfile: vi.fn(),
      goto: vi.fn(),
      type: vi.fn(),
      click: vi.fn(),
      waitForElement: vi.fn(),
      readText: vi.fn(() => {
        if (failure === "read") throw Error("missing reply");
        return "secret-demo";
      }),
      screenshot: vi.fn(),
      readDom: vi.fn(),
      close: vi.fn(() => {
        if (failure === "close") throw Error("close failed");
      }),
    };
    vi.mocked(launchDriver).mockResolvedValue(driver as never);
    const result = await runCommand({ ...save(), serve: "mock" });
    expect(driver.readDom).not.toHaveBeenCalled();
    expect(driver.close).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(result.failed).toBe(failure !== "none");
    expect(result.automaticPassed).toBe(failure === "none");
    expect(result.passed).toBe(false);
    expect(driver.screenshot).toHaveBeenCalledTimes(failure === "read" ? 0 : 1);
    expect(read(result.dir, "attempt.json").status).toBe(
      failure === "none" ? "completed" : "failed",
    );
  },
);

it("runs a reserved attempt ID that a retest can import", async () => {
  const { root, config, save } = fixture();
  config.runId = "qa";
  vi.mocked(launchDriver).mockResolvedValue({
    useProfile: vi.fn(),
    goto: vi.fn(),
    type: vi.fn(),
    click: vi.fn(),
    waitForElement: vi.fn(),
    readText: async () => "local",
    screenshot: vi.fn(),
    close: vi.fn(),
  } as never);
  const options = save();
  const run = async (attemptId: string) => {
    const { dir } = await runCommand({ ...options, attemptId });
    return read(dir, "trace.jsonl");
  };
  const store = new TreeStore(join(root, "test.db"));
  try {
    store.create({ runId: "qa", nodes: [{ id: "n", requirement: "test" }] });
    store.update("qa", 1, { nodeId: "n", status: "ready" });
    store.update("qa", 2, { nodeId: "n", status: "running" });
    const ref = { nodeId: "n", attemptId: "attempt-1", evidenceVersion: 1 };
    const { evidence } = store.importEvidence("qa", "n", 3, await run("attempt-1")).nodes[0]!;
    store.update("qa", 4, { ...ref, status: "awaiting_review", evidence });
    store.update("qa", 5, { ...ref, status: "inconclusive", reviewer: "alice" });
    store.recordReview("qa", 6, {
      ...ref,
      kind: "retest",
      attemptId: "attempt-2",
      previousAttemptId: "attempt-1",
      scenarioVersion: "s1",
      rubricVersion: "r1",
      configurationId: "c1",
    });
    const next = store.importEvidence("qa", "n", 7, await run("attempt-2"));
    expect(next.nodes[0]).toMatchObject({ attemptId: "attempt-2", evidenceVersion: 2 });
  } finally {
    store.close();
  }
  await expect(run("attempt-2")).rejects.toThrow(/EEXIST/);
  await expect(run("../bad")).rejects.toThrow();
});
