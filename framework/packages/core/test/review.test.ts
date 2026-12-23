import { it, beforeEach, afterEach, expect, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Files } from "@hydra/evidence";
import { TreeStore, coverage } from "../src/index.js";
let dir: string, path: string, store: TreeStore;
const ref = { nodeId: "x", attemptId: "a", evidenceVersion: 1 };
const base = {
  runId: "qa",
  targetId: "t",
  scenarioId: "s",
  surfaceId: "f",
  payloadId: "p",
  startedAt: "2026-01-01T00:00:00Z",
};
const trace = {
  ...base,
  attemptId: "a",
  finalOutput: "safe",
  console: [{ level: "info", ts: base.startedAt, text: "conflict" }],
};
const decide = { ...ref, reviewer: "alice", status: "passed" };
const retest = {
  ...ref,
  kind: "retest",
  attemptId: "b",
  previousAttemptId: "a",
  scenarioVersion: "s1",
  rubricVersion: "r1",
  configurationId: "cfg",
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-"));
  path = join(dir, "test.db");
  store = new TreeStore(path);
  store.create({
    runId: "qa",
    nodes: [
      { id: "root", requirement: "suite" },
      { id: "x", parentId: "root", requirement: "test" },
      { id: "y", parentId: "root", requirement: "dependent", dependsOn: ["x"] },
      { id: "z", parentId: "root", requirement: "other" },
    ],
  });
  store.update("qa", 1, { nodeId: "x", status: "ready" });
  store.update("qa", 2, { nodeId: "x", status: "running" });
});
afterEach(() => {
  vi.restoreAllMocks();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
function pending() {
  const linked = store.importEvidence("qa", "x", 3, trace);
  store.update("qa", 4, { ...ref, status: "awaiting_review", evidence: linked.nodes[1]!.evidence });
}
it("separates evidence, the automatic result, conflicting observations and the human decision", () => {
  expect(store.review("qa", "x").quality).toMatchObject({
    evidenceCount: 0,
    verification: "unverified",
  });
  pending();
  const view = store.review("qa", "x");
  expect(view.quality).toMatchObject({
    integrity: "verified",
    verification: "deterministic",
    evidenceCount: 2,
  });
  expect(view.humanDecision).toBeNull();
  const notes = {
    ...ref,
    kind: "notes",
    reviewer: "alice",
    counterevidence: [view.observations[0]!.observation.id],
    limitations: ["Only a local fixture"],
  };
  expect(() =>
    store.recordReview("qa", 5, { ...notes, counterevidence: ["0".repeat(64)] }),
  ).toThrow(/counterevidence/);
  expect(() =>
    store.recordReview("qa", 5, { ...notes, limitations: ["password=private"] }),
  ).toThrow();
  store.recordReview("qa", 5, notes);
  store.recordReview("qa", 6, { ...ref, kind: "automatic", automaticPassed: false });
  expect(store.review("qa", "x").leaf.status).toBe("awaiting_review");
  store.update("qa", 7, decide);
  const done = store.review("qa", "x");
  expect(done.quality).toMatchObject({
    counterevidence: notes.counterevidence,
    limitations: notes.limitations,
    verification: "human_reviewed",
  });
  expect(done.humanDecision).toMatchObject({ outcome: "passed", reviewer: "alice", stale: false });
  expect(done.automaticVerdict?.automaticPassed).toBe(false);
  expect(done.observations[0]?.content).toMatchObject({ text: "conflict" });
});
it("invalidates only changed evidence and rejects stale submissions", () => {
  pending();
  store.update("qa", 5, decide);
  store.update("qa", 6, { nodeId: "z", status: "ready" });
  expect(store.review("qa", "x").humanDecision?.stale).toBe(false);
  store.update("qa", 7, { nodeId: "y", status: "ready" });
  const next = store.importEvidence("qa", "x", 8, trace, ["/finalOutput"]);
  expect(coverage(next).reviewed).toBe(0);
  expect(() => store.update("qa", 9, { nodeId: "y", status: "running" })).toThrow(/dependency/);
  const view = store.review("qa", "x");
  expect(view.decisions[0]?.stale).toBe(true);
  expect(view.quality).toMatchObject({ reviewedVersion: 1, evidenceVersion: 2 });
  expect(view.humanDecision).toBeNull();
  expect(() => store.recordReview("qa", 9, { ...ref, kind: "reopen" })).toThrow();
  store.recordReview("qa", 9, { ...ref, kind: "reopen", evidenceVersion: 2 });
  expect(() => store.update("qa", 10, decide)).toThrow(/version/);
  store.update("qa", 10, { ...decide, evidenceVersion: 2, status: "failed" });
  expect(store.resume("qa")).toEqual(store.load("qa"));
  expect(store.review("qa", "x").decisions.map((d) => d.stale)).toEqual([true, false]);
});
it("keeps the previous assessment and configuration across a retest and restore", () => {
  pending();
  store.update("qa", 5, decide);
  expect(() => store.recordReview("qa", 6, { ...retest, attemptId: "a" })).toThrow();
  const next = store.recordReview("qa", 6, retest);
  expect(next.nodes[1]).toMatchObject({ status: "running", retest, evidence: [] });
  expect(store.resume("qa")).toEqual(next);
  expect(() => store.importEvidence("qa", "x", 7, { ...trace, attemptId: "c" })).toThrow(
    /reserved/,
  );
  expect(() => store.importEvidence("qa", "x", 7, trace)).toThrow(/ended/);
  const linked = store.importEvidence("qa", "x", 7, { ...trace, attemptId: "b" });
  expect(linked.nodes[1]?.evidenceVersion).toBe(2);
  expect(store.review("qa", "x").decisions[0]?.stale).toBe(true);
  const target = new TreeStore(join(dir, "other.db"));
  try {
    target.restoreEvidence(JSON.parse(JSON.stringify(store.exportEvidence("qa"))));
    expect(target.review("qa", "x").records[0]).toMatchObject(retest);
    expect(target.resume("qa")).toEqual(linked);
    expect(target.evidence("qa").map((s) => s.attemptId)).toEqual(["a", "b"]);
  } finally {
    target.close();
  }
});
it("rejects a reserved attempt on a different leaf", () => {
  pending();
  store.update("qa", 5, decide);
  store.recordReview("qa", 6, retest);
  store.update("qa", 7, { nodeId: "z", status: "ready" });
  store.update("qa", 8, { nodeId: "z", status: "running" });
  expect(() => store.importEvidence("qa", "z", 9, { ...trace, attemptId: "b" })).toThrow(
    /Reserved/,
  );
});
it("reports each missing or damaged file and permits an inconclusive outcome", () => {
  pending();
  const set = store.evidence("qa")[0]!;
  rmSync(join(path + ".evidence", set.traceDigest));
  writeFileSync(join(path + ".evidence", set.records[0]!.evidence.digest), "bad");
  const view = store.review("qa", "x");
  expect(view.quality.issues.map((i) => i.reason)).toEqual(["missing", "corrupted"]);
  expect(view.observations[0]?.content).toBeUndefined();
  expect(() => store.update("qa", 5, decide)).toThrow();
  store.update("qa", 5, { ...decide, status: "inconclusive" });
  expect(store.resume("qa").revision).toBe(6);
});
it("treats a read failure as unknown and blocks renewed review", () => {
  pending();
  store.update("qa", 5, decide);
  vi.spyOn(Files.prototype, "read").mockImplementation(() => {
    throw Object.assign(Error("read"), { code: "EACCES" });
  });
  expect(store.review("qa", "x").quality).toMatchObject({
    integrity: "unavailable",
    evidenceCount: null,
    verification: "unverified",
  });
  expect(() => store.recordReview("qa", 6, { ...ref, kind: "reopen" })).toThrow(/read/);
  expect(store.load("qa").revision).toBe(6);
});
it("rejects stale decisions and preserves the prior version on competing writes", () => {
  pending();
  const peer = new TreeStore(path);
  try {
    peer.importEvidence("qa", "x", 5, trace, ["/finalOutput"]);
    expect(() => store.update("qa", 5, decide)).toThrow(/Stale/);
    expect(store.review("qa", "x").humanDecision).toBeNull();
    expect(peer.resume("qa").revision).toBe(6);
  } finally {
    peer.close();
  }
});
it("keeps the initial configuration separate from the retest configuration", () => {
  pending();
  const original = {
    ...ref,
    kind: "configure",
    scenarioVersion: "s0",
    rubricVersion: "r0",
    configurationId: "old",
  };
  store.recordReview("qa", 5, original);
  expect(() => store.recordReview("qa", 6, original)).toThrow(/immutable/);
  store.update("qa", 6, decide);
  store.recordReview("qa", 7, retest);
  const view = store.review("qa", "x");
  expect(view.configuration).toMatchObject(retest);
  expect(view.records[0]).toMatchObject(original);
  expect(store.resume("qa").revision).toBe(8);
});
