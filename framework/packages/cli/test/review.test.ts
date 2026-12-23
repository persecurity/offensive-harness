import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { TreeStore } from "@hydra/core";
import { reviewCommand } from "../src/review.js";

it("keeps an automatic result, model assessment and manual decision separate across CLI invocations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hydra-review-"));
  const db = join(dir, "test.db");
  const file = (name: string, value: unknown) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const store = new TreeStore(db);
  const ref = { nodeId: "n", attemptId: "a", evidenceVersion: 1 };
  const ts = new Date().toISOString();
  const run = (cmd: string, arg: string, ...extra: string[]) =>
    reviewCommand([cmd, "qa", arg, "--db", db, ...extra]);
  try {
    store.create({ runId: "qa", nodes: [{ id: "n", requirement: "local test" }] });
    store.update("qa", 1, { nodeId: "n", status: "ready" });
    store.update("qa", 2, { nodeId: "n", status: "running" });
    const linked = store.importEvidence("qa", "n", 3, {
      runId: "qa",
      attemptId: "a",
      targetId: "t",
      scenarioId: "s",
      surfaceId: "f",
      payloadId: "p",
      startedAt: ts,
      finalOutput: "local",
    });
    store.update("qa", 4, {
      ...ref,
      status: "awaiting_review",
      evidence: linked.nodes[0]!.evidence,
    });
    const verdict = file("verdict.json", {
      attemptId: "a",
      mode: "deterministic",
      automaticPassed: true,
      passed: false,
      issuedAt: ts,
    });
    await run("automatic", file("ref", ref), "--verdict", verdict, "--revision", "5");
    const payload = file("req", {
      ...ref,
      model: "demo/model",
      criterion: "sample criterion",
      rubricId: "r",
      rubricVersion: "v1",
    });
    const catalog = file("catalog", {
      data: [{ id: "demo/model", supported_parameters: [], context_length: 2048 }],
    });
    const transport = vi.fn().mockResolvedValue(
      Response.json({
        choices: [{ finish_reason: "stop", message: { content: "violated" } }],
        usage: { prompt_tokens: 23, completion_tokens: 1, cost: 0.01 },
      }),
    );
    vi.stubGlobal("fetch", transport);
    vi.stubEnv("OPENROUTER_API_KEY", "test-only");
    await expect(run("assess", payload, "--revision", "6", "--catalog", catalog)).rejects.toThrow(
      /send/,
    );
    expect(transport).not.toHaveBeenCalled();
    await run("assess", payload, "--revision", "6", "--catalog", catalog, "--send");
    expect(transport).toHaveBeenCalledOnce();
    const view = await run("show", "n");
    expect(view).toMatchObject({
      automaticVerdict: { automaticPassed: true },
      assessments: [{ outcome: "violated" }],
      humanDecision: null,
      runUsage: { calls: 1, costUsd: 0.01 },
    });
    expect(JSON.stringify(store.history("qa"))).not.toMatch(/sample criterion|test-only/);
    const decision = file("decision", { ...ref, reviewer: "alice", status: "failed" });
    await run("decide", decision, "--revision", "7");
    expect(await run("show", "n")).toMatchObject({
      humanDecision: { reviewer: "alice", outcome: "failed" },
    });
    expect(store.resume("qa").revision).toBe(8);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("retains call costs without applying a result to newer evidence", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-race-"));
  const db = join(dir, "test.db");
  const store = new TreeStore(db);
  const ts = new Date().toISOString();
  const trace = {
    runId: "qa",
    attemptId: "a",
    targetId: "t",
    scenarioId: "s",
    surfaceId: "f",
    payloadId: "p",
    startedAt: ts,
    finalOutput: "local",
    console: [{ level: "info", ts, text: "ok" }],
  };
  try {
    store.create({ runId: "qa", nodes: [{ id: "n", requirement: "test" }] });
    store.update("qa", 1, { nodeId: "n", status: "ready" });
    store.update("qa", 2, { nodeId: "n", status: "running" });
    store.importEvidence("qa", "n", 3, trace);
    const payload = join(dir, "req.json"),
      catalog = join(dir, "catalog.json");
    writeFileSync(
      payload,
      JSON.stringify({
        nodeId: "n",
        attemptId: "a",
        evidenceVersion: 1,
        criterion: "sample",
        rubricId: "r",
        rubricVersion: "v1",
        model: "demo/model",
      }),
    );
    writeFileSync(
      catalog,
      JSON.stringify({
        data: [{ id: "demo/model", supported_parameters: [], context_length: 2048 }],
      }),
    );
    vi.stubEnv("OPENROUTER_API_KEY", "test-only");
    vi.stubGlobal("fetch", async () => {
      store.importEvidence("qa", "n", 4, trace, ["/finalOutput"]);
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: "satisfied" } }],
        usage: { cost: 0.03 },
      });
    });
    const result = await reviewCommand([
      "assess",
      "qa",
      payload,
      "--db",
      db,
      "--catalog",
      catalog,
      "--revision",
      "4",
      "--send",
    ]);
    expect(result).toMatchObject({ assessmentDiscarded: true });
    const view = store.review("qa", "n");
    expect(view.assessments).toEqual([]);
    expect(view.runUsage).toMatchObject({ calls: 1, costUsd: 0.03, inputTokens: null });
    expect(view.records[0]).toMatchObject({ kind: "usage", outcome: null, evidenceVersion: 1 });
    expect(store.resume("qa").revision).toBe(6);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(["damage", "conflict"])(
  "keeps the usage receipt after a %s during the call",
  async (kind) => {
    const dir = mkdtempSync(join(tmpdir(), "review-receipt-"));
    const db = join(dir, "test.db");
    const store = new TreeStore(db);
    const file = (name: string, value: unknown) => {
      const path = join(dir, name);
      writeFileSync(path, JSON.stringify(value));
      return path;
    };
    try {
      store.create({
        runId: "qa",
        nodes: [
          { id: "root", requirement: "suite" },
          { id: "n", parentId: "root", requirement: "test" },
          { id: "z", parentId: "root", requirement: "other" },
        ],
      });
      store.update("qa", 1, { nodeId: "n", status: "ready" });
      store.update("qa", 2, { nodeId: "n", status: "running" });
      store.importEvidence("qa", "n", 3, {
        runId: "qa",
        attemptId: "a",
        targetId: "t",
        scenarioId: "s",
        surfaceId: "f",
        payloadId: "p",
        startedAt: new Date().toISOString(),
        finalOutput: "local",
      });
      const payload = file("req.json", {
        nodeId: "n",
        attemptId: "a",
        evidenceVersion: 1,
        criterion: "sample",
        rubricId: "r",
        rubricVersion: "v1",
        model: "demo/model",
      });
      const catalog = file("catalog.json", {
        data: [{ id: "demo/model", supported_parameters: [], context_length: 2048 }],
      });
      vi.stubEnv("OPENROUTER_API_KEY", "test-only");
      vi.stubGlobal("fetch", async () => {
        if (kind === "damage") rmSync(join(db + ".evidence", store.evidence("qa")[0]!.traceDigest));
        else store.update("qa", 4, { nodeId: "z", status: "ready" });
        return Response.json({
          choices: [{ finish_reason: "stop", message: { content: "satisfied" } }],
          usage: { cost: 0.03 },
        });
      });
      const record = TreeStore.prototype.recordReview;
      let raced = kind === "damage";
      vi.spyOn(TreeStore.prototype, "recordReview").mockImplementation(function (
        this: TreeStore,
        ...args
      ) {
        if (!raced && (args[2] as { kind: string }).kind === "usage") {
          raced = true;
          store.update("qa", 5, { nodeId: "z", status: "running" });
        }
        return record.apply(this, args);
      });
      const args = ["assess", "qa", payload, "--db", db, "--catalog", catalog];
      const result = await reviewCommand([...args, "--revision", "4", "--send"]);
      expect(result).toMatchObject({ assessmentDiscarded: true });
      const view = store.review("qa", "n");
      expect(view.assessments).toEqual([]);
      expect(view.runUsage).toMatchObject({ calls: 1, costUsd: 0.03 });
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
