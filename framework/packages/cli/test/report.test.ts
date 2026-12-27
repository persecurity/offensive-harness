import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TreeStore } from "@hydra/core";
import { reportCommand, capture, compare, readReport, render, formats } from "../src/report.js";
import { monitor } from "../src/monitor.js";
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
let dir: string, db: string, file: string, store: TreeStore;
const ref = { nodeId: "x", attemptId: "a", evidenceVersion: 1 };
const startedAt = "2026-01-01T00:00:00Z";
const trace = {
  runId: "qa",
  attemptId: "a",
  targetId: "t",
  scenarioId: "s",
  surfaceId: "f",
  payloadId: "privatePayload",
  startedAt,
  finalOutput: "privateReply",
  console: [{ level: "info", ts: startedAt, text: "privateLog" }],
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "review-report-"));
  vi.stubEnv("HYDRA_CONTROL_DIR", dir);
  db = join(dir, "test.db");
  file = join(dir, "snapshot.json");
  store = new TreeStore(db);
  store.create({
    runId: "qa",
    nodes: [{ id: "x", requirement: "Check <script>alert(1)</script>" }],
  });
  store.update("qa", 1, { nodeId: "x", status: "ready" });
  store.update("qa", 2, { nodeId: "x", status: "running" });
  const tree = store.importEvidence("qa", "x", 3, trace);
  store.update("qa", 4, { ...ref, status: "awaiting_review", evidence: tree.nodes[0]!.evidence });
  const obs = store.review("qa", "x").observations[0]!.observation;
  store.recordReview("qa", 5, {
    ...ref,
    kind: "notes",
    reviewer: "alice",
    counterevidence: [obs.id],
    limitations: ["Limited sample"],
  });
  store.update("qa", 6, { ...ref, reviewer: "alice", status: "passed" });
  reportCommand(["create", "qa", "--db", db, "--out", file]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
function change() {
  store.importEvidence("qa", "x", 7, trace, ["/finalOutput"]);
}
it("round-trips the snapshot without raw content and never overwrites it", () => {
  const view = compare(db, readReport(file));
  expect(view.status).toBe("current");
  expect(view.report.leaves[0]).toMatchObject({
    nodeId: "x",
    targetId: "t",
    scenarioId: "s",
    evidenceVersion: 1,
    quality: { verification: "human_reviewed" },
    decisions: [{ outcome: "passed", stale: false }],
  });
  expect(JSON.stringify(view)).not.toMatch(/privateReply|alice|privateLog|privatePayload/);
  expect(() => reportCommand(["create", "qa", "--db", db, "--out", file])).toThrow();
  expect(store.load("qa").revision).toBe(7);
});
it.each(formats)("rechecks before %s export and preserves original references", (format) => {
  const original = readReport(file);
  change();
  const out = join(dir, "view." + format);
  expect(
    reportCommand(["export", file, "--db", db, "--format", format, "--out", out]),
  ).toMatchObject({ status: "stale", changed: ["x"] });
  const text = readFileSync(out, "utf8");
  for (const part of [
    "stale",
    "Limited sample",
    "human_reviewed",
    original.leaves[0]!.quality.counterevidence[0]!,
    original.leaves[0]!.evidence[0]!.id,
  ])
    expect(text).toContain(part);
  if (format === "html") expect(text).not.toContain("<script>");
  expect(compare(db, original).decisionStates).toMatchObject([{ state: "stale" }]);
  const fresh = capture(db, "qa");
  expect(fresh.leaves[0]!.history.map((h) => h.evidenceVersion)).toEqual([1, 2]);
  expect(fresh.leaves[0]).toMatchObject({
    evidenceVersion: 2,
    currentDecision: null,
    decisions: [{ stale: true, evidenceVersion: 1 }],
  });
  expect(compare(db, fresh).status).toBe("current");
});
it("marks a reservation stale even when the version number stays the same", () => {
  store.recordReview("qa", 7, {
    ...ref,
    kind: "retest",
    previousAttemptId: "a",
    attemptId: "b",
    configurationId: "cfg",
    scenarioVersion: "s1",
    rubricVersion: "v1",
  });
  expect(reportCommand(["show", file, "--db", db])).toMatchObject({
    status: "stale",
    changed: ["x"],
  });
  expect(capture(db, "qa").leaves[0]).toMatchObject({
    reservedAttemptId: "b",
    decisions: [{ stale: true }],
  });
});
it("marks missing sources and damaged evidence unknown", () => {
  const missing = join(dir, "missing.db");
  const original = readReport(file);
  expect(compare(missing, original).status).toBe("unknown");
  expect(existsSync(missing)).toBe(false);
  writeFileSync(join(db + ".evidence", original.leaves[0]!.evidence[0]!.traceDigest), "bad");
  const view = compare(db, original);
  expect(view.status).toBe("unknown");
  for (const fmt of formats) expect(render(view, fmt)).toContain("unknown");
});
it("requires a token and same-origin POST to stop, and rechecks every download", async () => {
  const { url, server } = await monitor(["qa", "--db", db, "--report", file]);
  const { origin, hash } = new URL(url);
  const headers = { authorization: "Bearer " + hash.slice(1) };
  try {
    expect((await fetch(origin + "/report")).status).toBe(403);
    expect((await fetch(origin + "/stop", { headers })).status).toBe(404);
    for (const originHeader of ["http://localhost", "null", ""]) {
      const res = await fetch(origin + "/stop", {
        method: "POST",
        headers: { ...headers, origin: originHeader },
      });
      expect(res.status).toBe(403);
    }
    expect(await (await fetch(origin + "/contexts", { headers })).json()).toMatchObject({
      stopped: false,
    });
    expect(await (await fetch(origin + "/report", { headers })).json()).toMatchObject({
      status: "current",
    });
    change();
    for (const fmt of formats)
      expect(await (await fetch(origin + "/export/" + fmt, { headers })).text()).toContain("stale");
    expect(
      (await fetch(origin + "/stop", { method: "POST", headers: { ...headers, origin } })).status,
    ).toBe(200);
    expect(await (await fetch(origin + "/contexts", { headers })).json()).toMatchObject({
      stopped: true,
    });
  } finally {
    server.close();
  }
});

it("marks a legacy leaf with unlinked evidence unknown", () => {
  store.create({ runId: "old", nodes: [{ id: "x", requirement: "Check" }] });
  store.update("old", 1, { nodeId: "x", status: "ready" });
  const tree = store.update("old", 2, { nodeId: "x", status: "running" });
  Object.assign(tree.nodes[0]!, { status: "awaiting_review", evidence: ["old"] });
  tree.revision = 4;
  const event = {
    runId: "old",
    id: "legacy",
    revision: 4,
    type: "TestStatusChanged",
    ts: startedAt,
    data: { nodeId: "x", status: "awaiting_review", from: "running", evidence: ["old"] },
  };
  const raw = new DatabaseSync(db);
  raw.prepare("INSERT INTO tree_events VALUES(?,?,?)").run("old", 4, JSON.stringify(event));
  raw
    .prepare("UPDATE tree_state SET snapshot=?,revision=4 WHERE run=?")
    .run(JSON.stringify(tree), "old");
  raw.close();
  const report = capture(db, "old");
  expect(report.leaves[0]!.quality.integrity).toBe("missing");
  expect(compare(db, report)).toMatchObject({ status: "unknown", changed: [] });
});
it("stops browsers while a report check is still busy", async () => {
  const { url, server } = await monitor(["qa", "--db", db, "--report", file]);
  const { origin, hash } = new URL(url);
  const headers = { authorization: "Bearer " + hash.slice(1), origin };
  const lock = new DatabaseSync(db);
  try {
    lock.exec("BEGIN EXCLUSIVE"); // The check waits for this lock.
    let done = false;
    const report = fetch(origin + "/report", { headers }).then((res) => {
      done = true;
      return res.json();
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stop = await fetch(origin + "/stop", { method: "POST", headers });
    expect(await stop.json()).toEqual({ stopped: true });
    expect(done).toBe(false);
    lock.exec("ROLLBACK");
    expect(await report).toMatchObject({ status: "current" });
  } finally {
    lock.close();
    server.close();
  }
});
