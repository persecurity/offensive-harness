import { mkdtempSync, rmSync, readdirSync, writeFileSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { TreeStore } from "../src/index.js";
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const ts = "2026-01-01T00:00:00Z";
const trace = {
  attemptId: "a",
  runId: "qa",
  targetId: "t",
  scenarioId: "s",
  surfaceId: "f",
  payloadId: "p",
  startedAt: ts,
  finalOutput: "token=private",
  console: [{ level: "info", ts, text: "ok" }],
};
const plan = {
  runId: "qa",
  nodes: [
    { id: "root", requirement: "tests" },
    ...["x", "y"].map((id) => ({ id, requirement: id, parentId: "root" })),
  ],
};
let dir: string, path: string, root: string, store: TreeStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "evidence-"));
  path = join(dir, "qa.db");
  root = path + ".evidence";
  store = new TreeStore(path);
  store.create(plan);
  store.update("qa", 1, { nodeId: "x", status: "ready" });
  store.update("qa", 2, { nodeId: "x", status: "running" });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function submit() {
  const tree = store.importEvidence("qa", "x", 3, trace);
  const leaf = tree.nodes[1]!;
  return {
    nodeId: "x",
    status: "awaiting_review",
    evidence: leaf.evidence,
    attemptId: "a",
    evidenceVersion: 1,
  };
}
it("increments only one leaf and treats duplicate sets as a no-op", () => {
  const seen = vi.fn();
  store.bus.subscribe(seen);
  const first = store.importEvidence("qa", "x", 3, trace, ["/finalOutput"]);
  const duplicate = store.importEvidence("qa", "x", 4, trace, ["/finalOutput", "/finalOutput"]);
  expect(duplicate).toEqual(first);
  const second = store.importEvidence("qa", "x", 4, trace);
  expect(second.nodes[1]!.evidenceVersion).toBe(2);
  expect(second.nodes[2]!.evidenceVersion).toBeUndefined();
  expect(store.evidence("qa")).toHaveLength(2);
  expect(readdirSync(root)).toHaveLength(3);
  expect(store.resume("qa")).toEqual(second);
  expect(seen).toHaveBeenCalledTimes(2);
  expect(() => store.importEvidence("qa", "x", 4, trace)).toThrow(/Stale/);
});
it("rejects unrelated runs, attempts, changed traces and wrong leaves", () => {
  expect(() => store.importEvidence("qa", "x", 3, { ...trace, runId: "other" })).toThrow();
  expect(() => store.importEvidence("qa", "root", 3, trace)).toThrow();
  submit();
  expect(() =>
    store.importEvidence("qa", "x", 4, { ...trace, finalOutput: "replacement" }),
  ).toThrow(/bound/);
  store.update("qa", 4, { nodeId: "y", status: "ready" });
  store.update("qa", 5, { nodeId: "y", status: "running" });
  expect(() => store.importEvidence("qa", "y", 6, trace)).toThrow(/bound/);
  const tree = store.importEvidence("qa", "y", 6, { ...trace, attemptId: "b" });
  expect(tree.nodes[2]!.evidenceVersion).toBe(1);
  expect(tree.nodes[1]!.evidenceVersion).toBe(1);
});
it("requires the whole current version for submission and review", () => {
  expect(() =>
    store.update("qa", 3, { nodeId: "x", status: "awaiting_review", evidence: ["unknown"] }),
  ).toThrow();
  const change = submit();
  for (const wrong of [
    { attemptId: "other" },
    { evidenceVersion: 2 },
    { evidence: ["wrong"] },
    { evidence: change.evidence.slice(1) },
  ]) {
    expect(() => store.update("qa", 4, { ...change, ...wrong })).toThrow();
  }
  expect(store.load("qa").revision).toBe(4);
  store.update("qa", 4, change);
  const decision = {
    nodeId: "x",
    status: "passed",
    reviewer: "alice",
    attemptId: "a",
    evidenceVersion: 1,
  };
  expect(() => store.update("qa", 5, { ...decision, evidenceVersion: 2 })).toThrow();
  const approved = store.update("qa", 5, decision);
  expect(store.resume("qa")).toEqual(approved);
  expect(approved.nodes[1]?.status).toBe("passed");
});
it.each(["truncate", "missing", "replace"])("rejects %s and permits offline replay", (mode) => {
  const change = submit();
  const file = join(root, store.evidence("qa")[0]!.records[0]!.evidence.digest);
  if (mode === "missing") rmSync(file);
  else writeFileSync(file, mode === "truncate" ? "" : "modified");
  expect(() => store.verifyEvidence("qa")).toThrow();
  expect(() => store.update("qa", 4, change)).toThrow();
  expect(() => store.exportEvidence("qa")).toThrow();
  expect(store.resume("qa").revision).toBe(4);
});
it("checks integrity again before a human decision", () => {
  const change = submit();
  store.update("qa", 4, change);
  rmSync(join(root, store.evidence("qa")[0]!.traceDigest));
  expect(() =>
    store.update("qa", 5, {
      nodeId: "x",
      status: "passed",
      attemptId: "a",
      evidenceVersion: 1,
      reviewer: "alice",
    }),
  ).toThrow();
  expect(store.load("qa").revision).toBe(5);
});
it("rolls back links and notifications after a failed index write", () => {
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TRIGGER reject_index BEFORE INSERT ON evidence_index BEGIN SELECT RAISE(ABORT,'abort'); END",
  );
  db.close();
  const seen = vi.fn();
  store.bus.subscribe(seen);
  expect(() => submit()).toThrow(/abort/);
  expect(seen).not.toHaveBeenCalled();
  expect(store.resume("qa").revision).toBe(3);
  expect(store.evidence("qa")).toEqual([]);
});
it("protects historical versions, fresh files and unknown files during cleanup", () => {
  store.importEvidence("qa", "x", 3, trace, ["/console/0"]);
  store.importEvidence("qa", "x", 4, trace, ["/finalOutput"]);
  const old = join(root, "0".repeat(64));
  const fresh = join(root, "1".repeat(64));
  const other = join(root, "other");
  writeFileSync(old, "orphan");
  writeFileSync(other, "unrelated");
  for (const name of readdirSync(root)) utimesSync(join(root, name), 1, 1);
  writeFileSync(fresh, "fresh");
  expect(store.cleanupEvidence()).toBe(1);
  expect(existsSync(old)).toBe(false);
  expect(existsSync(fresh)).toBe(true);
  expect(existsSync(other)).toBe(true);
  expect(store.verifyEvidence("qa").verifiedVersions).toBe(2);
});
it("round trips all versions with redacted files and rejects damaged archives", () => {
  store.importEvidence("qa", "x", 3, trace, ["/console/0"]);
  store.importEvidence("qa", "x", 4, trace);
  const archive = JSON.parse(JSON.stringify(store.exportEvidence("qa")));
  for (const bytes of Object.values(archive.files))
    expect(Buffer.from(String(bytes), "base64").toString()).not.toContain("private");
  const restored = new TreeStore(join(dir, "restored.db"));
  try {
    const broken = structuredClone(archive);
    broken.files[Object.keys(broken.files)[0]!] = "YQ==";
    expect(() => restored.restoreEvidence(broken)).toThrow();
    const badRef = structuredClone(archive);
    badRef.events[3].data.records[0].observation.sourceRef.pointer = "/finalOutput";
    expect(() => restored.restoreEvidence(badRef)).toThrow();
    expect(() => restored.load("qa")).toThrow();
    restored.restoreEvidence(archive);
    expect(restored.resume("qa")).toEqual(store.resume("qa"));
    expect(restored.evidence("qa")).toEqual(store.evidence("qa"));
    expect(restored.verifyEvidence("qa").verifiedVersions).toBe(2);
    expect(() => restored.restoreEvidence(archive)).toThrow();
  } finally {
    restored.close();
  }
});
it("upgrades schema 1 with a legacy pending review and preserves the original events", () => {
  const file = join(dir, "v1.db");
  const db = new DatabaseSync(file);
  const events = store.history("qa");
  const tree = store.load("qa");
  const leaf = tree.nodes[1]!;
  leaf.evidence = ["old"];
  leaf.status = "awaiting_review";
  tree.revision = 4;
  const legacy = [
    ...events,
    {
      runId: "qa",
      id: "legacy",
      revision: 4,
      type: "TestStatusChanged",
      ts,
      data: { nodeId: "x", status: "awaiting_review", from: "running", evidence: ["old"] },
    },
  ];
  db.exec(
    "PRAGMA application_id=0x48594452; PRAGMA user_version=1; CREATE TABLE tree_state(run TEXT PRIMARY KEY,revision INTEGER,snapshot TEXT); CREATE TABLE tree_events(run TEXT,revision INTEGER,event TEXT,PRIMARY KEY(run,revision));",
  );
  db.prepare("INSERT INTO tree_state VALUES(?,?,?)").run("qa", 4, JSON.stringify(tree));
  for (const event of legacy)
    db.prepare("INSERT INTO tree_events VALUES(?,?,?)").run(
      "qa",
      event.revision,
      JSON.stringify(event),
    );
  db.close();
  const reader = new TreeStore(file, { readOnly: true });
  expect(reader.resume("qa")).toEqual(tree);
  reader.close();
  const upgraded = new TreeStore(file);
  try {
    expect(upgraded.history("qa")).toEqual(legacy);
    expect(() =>
      upgraded.update("qa", 4, { nodeId: "x", status: "passed", reviewer: "alice" }),
    ).toThrow();
    upgraded.importEvidence("qa", "x", 4, trace);
    expect(upgraded.resume("qa").revision).toBe(5);
    expect(upgraded.history("qa").slice(0, 4)).toEqual(legacy);
  } finally {
    upgraded.close();
  }
});

it("refuses cleanup and verification if a historical index entry disappears", () => {
  submit();
  const db = new DatabaseSync(path);
  db.exec("DELETE FROM evidence_index");
  db.close();
  expect(() => store.cleanupEvidence()).toThrow(/index/);
  expect(() => store.verifyEvidence("qa")).toThrow(/index/);
});
it("refuses to reuse a corrupt shared blob", () => {
  submit();
  const record = store.evidence("qa")[0]!.records[0]!;
  writeFileSync(join(root, record.evidence.digest), "bad");
  expect(() =>
    store.importEvidence("qa", "x", 4, trace, [record.observation.sourceRef.pointer]),
  ).toThrow(/Corrupt/);
  expect(store.load("qa").revision).toBe(4);
});
it("recovers if a process dies before it commits the evidence link", async () => {
  const { spawnSync } = await import("node:child_process");
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
   import {TreeStore} from "./packages/core/dist/index.js";
   import {Files} from "./packages/evidence/dist/index.js";
   const store=new TreeStore(process.argv[1]);
   const publish=Files.prototype.publish;
   Files.prototype.publish=function(files){
     publish.call(this,files);
     process.kill(process.pid,"SIGKILL");
   };
   store.importEvidence("qa","x",3,JSON.parse(process.argv[2]));
 `,
      path,
      JSON.stringify(trace),
    ],
    { encoding: "utf8" },
  );
  expect(child.error).toBeUndefined();
  expect(child.signal, child.stderr).toBe("SIGKILL");
  expect(store.resume("qa").revision).toBe(3);
  expect(store.evidence("qa")).toHaveLength(0);
  expect(readdirSync(root).length).toBeGreaterThan(0);
  submit();
  expect(store.verifyEvidence("qa").verifiedVersions).toBe(1);
});

it("protects the old file when a historical source has disappeared", () => {
  submit();
  const orphan = join(root, "0".repeat(64));
  writeFileSync(orphan, "older");
  utimesSync(orphan, 1, 1);
  rmSync(join(root, store.evidence("qa")[0]!.traceDigest));
  expect(() => store.cleanupEvidence()).toThrow();
  expect(existsSync(orphan)).toBe(true);
});

it("refuses a restored archive containing unrelated files or a truncated event log", () => {
  submit();
  const archive = store.exportEvidence("qa");
  const restored = new TreeStore(join(dir, "other.db"));
  try {
    expect(() =>
      restored.restoreEvidence({ ...archive, files: { ...archive.files, extra: "QQ==" } }),
    ).toThrow();
    expect(() =>
      restored.restoreEvidence({ ...archive, events: archive.events.slice(0, -1) }),
    ).toThrow();
    expect(() => restored.load("qa")).toThrow();
  } finally {
    restored.close();
  }
});

function restart(revision: number) {
  for (const status of ["error", "ready", "running"])
    store.update("qa", revision++, { nodeId: "x", status });
  return revision;
}
it("rejects evidence from an ended attempt for every selection", () => {
  submit();
  const revision = restart(4);
  for (const pointers of [undefined, ["/finalOutput"]])
    expect(() => store.importEvidence("qa", "x", revision, trace, pointers)).toThrow(/ended/);
  const next = store.importEvidence("qa", "x", revision, { ...trace, attemptId: "b" });
  expect(next.nodes[1]).toMatchObject({ attemptId: "b", evidenceVersion: 2 });
  expect(() => store.importEvidence("qa", "x", revision + 1, trace, ["/finalOutput"])).toThrow(
    /ended/,
  );
});
it("permits only an inconclusive decision after the evidence disappears", () => {
  store.update("qa", 4, submit());
  rmSync(join(root, store.evidence("qa")[0]!.traceDigest));
  const decision = { nodeId: "x", reviewer: "alice", attemptId: "a", evidenceVersion: 1 };
  for (const status of ["passed", "failed"])
    expect(() => store.update("qa", 5, { ...decision, status })).toThrow();
  expect(() =>
    store.update("qa", 5, { ...decision, status: "inconclusive", evidenceVersion: 2 }),
  ).toThrow(/current attempt/);
  const tree = store.update("qa", 5, { ...decision, status: "inconclusive" });
  expect(store.resume("qa")).toEqual(tree);
  expect(store.update("qa", 6, { nodeId: "x", status: "ready" }).nodes[1]!.status).toBe("ready");
});
it("restores a missing file from a repeated import", () => {
  const change = submit();
  const { traceDigest, records } = store.evidence("qa")[0]!;
  for (const hash of [traceDigest, records[0]!.evidence.digest]) {
    rmSync(join(root, hash));
    expect(() => store.verifyEvidence("qa")).toThrow();
    expect(store.importEvidence("qa", "x", 4, trace).revision).toBe(4);
    expect(store.verifyEvidence("qa").verifiedVersions).toBe(1);
  }
  expect(store.update("qa", 4, change).revision).toBe(5);
});

/** Create a schema 1 database with one leaf that waits for review. */
function legacyDatabase(file: string) {
  const db = new DatabaseSync(file);
  const tree = store.load("qa");
  Object.assign(tree.nodes[1]!, { evidence: ["old"], status: "awaiting_review" });
  tree.revision = 4;
  db.exec(
    "PRAGMA application_id=0x48594452; PRAGMA user_version=1; CREATE TABLE tree_state(run TEXT PRIMARY KEY,revision INTEGER,snapshot TEXT); CREATE TABLE tree_events(run TEXT,revision INTEGER,event TEXT,PRIMARY KEY(run,revision));",
  );
  db.prepare("INSERT INTO tree_state VALUES(?,?,?)").run("qa", 4, JSON.stringify(tree));
  const data = { nodeId: "x", status: "awaiting_review", from: "running", evidence: ["old"] };
  const last = { runId: "qa", id: "legacy", revision: 4, type: "TestStatusChanged", ts, data };
  for (const event of [...store.history("qa"), last])
    db.prepare("INSERT INTO tree_events VALUES(?,?,?)").run(
      "qa",
      event.revision,
      JSON.stringify(event),
    );
  db.close();
}
it("reads evidence commands from a schema 1 database without a migration", () => {
  const file = join(dir, "readonly.db");
  legacyDatabase(file);
  const reader = new TreeStore(file, { readOnly: true });
  try {
    expect(reader.evidence("qa")).toEqual([]);
    expect(reader.verifyEvidence("qa").verifiedVersions).toBe(0);
    expect(() => reader.readEvidence("qa", "old")).toThrow(/Unknown evidence ID/);
    expect(reader.exportEvidence("qa")).toMatchObject({ revision: 4, files: {} });
  } finally {
    reader.close();
  }
});
it("permits an inconclusive decision for a legacy review without a trace", () => {
  const file = join(dir, "legacy.db");
  legacyDatabase(file);
  const upgraded = new TreeStore(file);
  try {
    const decision = { nodeId: "x", reviewer: "alice" };
    expect(() => upgraded.update("qa", 4, { ...decision, status: "passed" })).toThrow();
    const tree = upgraded.update("qa", 4, { ...decision, status: "inconclusive" });
    expect(upgraded.resume("qa")).toEqual(tree);
  } finally {
    upgraded.close();
  }
});
it("keeps schema 2 when another process creates the database first", () => {
  const file = join(dir, "race.db");
  const exec = DatabaseSync.prototype.exec;
  let raced = false;
  const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: InstanceType<typeof DatabaseSync>,
    sql: string,
  ) {
    if (!raced && sql.includes("BEGIN IMMEDIATE")) {
      raced = true;
      new TreeStore(file).close();
    }
    return exec.call(this, sql);
  });
  try {
    new TreeStore(file).close();
  } finally {
    spy.mockRestore();
  }
  expect(raced).toBe(true);
  const reopened = new TreeStore(file);
  expect(reopened.create(plan).revision).toBe(1);
  reopened.close();
});
