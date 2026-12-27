import { it, expect, beforeEach, afterEach, vi } from "vitest";
import { join } from "node:path";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { TreeStore } from "@hydra/core";
import { project, GraphIndex, TypesenseIndex, summary } from "@hydra/memory";
import { memoryCommand } from "../src/memory.js";

let dir: string, store: TreeStore, db: string;
const ref = { nodeId: "x", attemptId: "a", evidenceVersion: 1 };
const startedAt = "2026-01-01T00:00:00Z";
const trace = {
  runId: "qa",
  targetId: "t",
  scenarioId: "s",
  surfaceId: "f",
  payloadId: "p",
  startedAt,
  finalOutput: "internal message",
  console: [{ level: "info", ts: startedAt, text: "private fragment" }],
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "memory-"));
  db = join(dir, "test.db");
  store = new TreeStore(db);
  store.create({ runId: "qa", nodes: [{ id: "x", requirement: "Mask private data" }] });
  store.update("qa", 1, { nodeId: "x", status: "ready" });
  store.update("qa", 2, { nodeId: "x", status: "running" });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});
function decide(revision = 3, attemptId = "a", evidenceVersion = 1) {
  const tree = store.importEvidence("qa", "x", revision, { ...trace, attemptId });
  const link = { nodeId: "x", attemptId, evidenceVersion };
  store.update("qa", revision + 1, {
    ...link,
    status: "awaiting_review",
    evidence: tree.nodes[0]!.evidence,
  });
  store.update("qa", revision + 2, {
    ...link,
    status: evidenceVersion === 1 ? "passed" : "failed",
    reviewer: "alice",
  });
}
function reserve() {
  store.recordReview("qa", 6, {
    ...ref,
    kind: "retest",
    attemptId: "b",
    previousAttemptId: "a",
    scenarioVersion: "s1",
    rubricVersion: "r1",
    configurationId: "cfg",
  });
}
function snapshot(id = "demo") {
  return project(id, store.indexSource("qa"));
}
function command(...args: string[]) {
  return memoryCommand([...args, "--project", "demo", "--db", db]);
}
it("preserves source references and original decisions across restore and retest", async () => {
  decide();
  const first = snapshot();
  expect(first.documents).toHaveLength(2);
  expect(JSON.stringify(first)).not.toMatch(/internal message|private fragment|alice/);
  expect(first.scope).not.toBe(snapshot("other").scope);
  reserve();
  expect(snapshot().documents.every((d) => !d.current)).toBe(true);
  decide(7, "b", 2);
  const p = snapshot();
  expect(p.reviews).toMatchObject([
    { ...ref, stale: true, outcome: "passed" },
    { attemptId: "b", evidenceVersion: 2, stale: false, outcome: "failed" },
  ]);
  expect(p.documents.slice(0, 2)).toEqual(first.documents.map((d) => ({ ...d, current: false })));
  const restored = new TreeStore(join(dir, "restored.db"));
  try {
    restored.restoreEvidence(store.exportEvidence("qa"));
    expect(project("demo", restored.indexSource("qa"))).toEqual(p);
  } finally {
    restored.close();
  }
  expect(await command("preview", "qa")).toEqual(summary(p));
});
it("rejects incomplete snapshots and invalid CLI arguments without creating a database", async () => {
  decide();
  expect(() => project("demo", { ...store.indexSource("qa"), verifiedVersions: 0 })).toThrow(
    /Incomplete/,
  );
  await expect(command("preview", "qa", "--history")).rejects.toThrow();
  const missing = join(dir, "missing.db");
  await expect(
    memoryCommand(["preview", "qa", "--db", missing, "--project", "demo"]),
  ).rejects.toThrow();
  expect(existsSync(missing)).toBe(false);
});
it("rejects remote services and embedded credentials", () => {
  expect(() => new GraphIndex("bolt://example.org", "user", "key")).toThrow();
  expect(() => new TypesenseIndex("http://user:password@localhost", "key")).toThrow();
});
it("discards only the staging collection after a row fails with HTTP 200", async () => {
  decide();
  const calls: string[] = [];
  const text = new TypesenseIndex("http://localhost", "key", async (url, init) => {
    calls.push(init!.method + " " + url);
    if (init!.method === "GET") return new Response(null, { status: 404 });
    return new Response(
      url.toString().includes("/import?")
        ? '{"success":true}\n{"success":false}\n{"success":true}'
        : "{}",
    );
  });
  await expect(text.rebuild(snapshot())).rejects.toThrow(/Incomplete/);
  expect(calls.map((c) => c.split(" ")[0])).toEqual(["GET", "POST", "POST", "DELETE"]);
  expect(calls[3]).toContain("/collections/" + snapshot().scope + "_");
});
it("removes old leftover collections after a rebuild and keeps the rest", async () => {
  decide();
  const p = snapshot();
  const suffix = (c: string) => "_" + c.repeat(32);
  const previous = p.scope + suffix("a");
  const old = p.scope + suffix("b");
  const young = p.scope + suffix("c");
  const other = snapshot("other").scope + suffix("d");
  for (const listing of [200, 503]) {
    const deleted: string[] = [];
    let created = "";
    const text = new TypesenseIndex("http://localhost", "key", async (input, init) => {
      const url = String(input);
      const body = String(init!.body ?? "");
      if (init!.method === "DELETE") deleted.push(url.split("/").at(-1)!);
      if (url.endsWith("/collections")) created = JSON.parse(body).name;
      if (url.includes("/import?"))
        return new Response(
          body
            .split("\n")
            .map(() => '{"success":true}')
            .join("\n"),
        );
      if (url.includes("/collections?"))
        return Response.json(
          [
            { name: created, created_at: 10000 },
            { name: previous, created_at: 9999 },
            { name: old, created_at: 1000 },
            { name: young, created_at: 9000 },
            { name: other, created_at: 1000 },
            { name: "unrelated", created_at: 1000 },
          ],
          { status: listing },
        );
      if (url.includes("/aliases/")) return Response.json({ collection_name: previous });
      if (url.endsWith("/manifest")) return Response.json({ fingerprint: p.fingerprint });
      return Response.json({ num_documents: p.documents.length + 1 });
    });
    await text.rebuild(p);
    expect(deleted).toEqual(listing === 200 ? [previous, old] : []);
  }
});
it("reports the cause of a service failure without the credentials", async () => {
  decide();
  vi.stubEnv("TYPESENSE_URL", "http://127.0.0.1:1");
  vi.stubEnv("TYPESENSE_API_KEY", "private-value");
  try {
    await expect(command("status", "qa", "--target", "typesense")).rejects.toThrow(
      /"typesense":"error".*fetch failed \(\w/,
    );
    vi.stubGlobal("fetch", async () => {
      throw Error("Rejected private-value");
    });
    await expect(command("rebuild", "qa", "--target", "typesense")).rejects.toThrow(
      /Rejected \[REDACTED\]/,
    );
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
it.runIf(process.env.HYDRA_TEST_INDEXES === "1")(
  "finds each part of a hyphenated ID and a slashed word",
  async () => {
    const nodeId = "login-form";
    store.create({
      runId: "words",
      nodes: [{ id: nodeId, requirement: "Block read/write access" }],
    });
    store.update("words", 1, { nodeId, status: "ready" });
    store.update("words", 2, { nodeId, status: "running" });
    store.importEvidence("words", nodeId, 3, { ...trace, runId: "words", attemptId: "w" }, [
      "/finalOutput",
    ]);
    await command("rebuild", "words", "--target", "typesense");
    for (const query of ["login-form", "login", "form", "read/write", "read", "write"])
      expect(await command("search", "words", query), query).toMatchObject({ found: 1 });
    expect(await command("search", "words", "zzzz")).toMatchObject({ found: 0 });
  },
  90000,
);
it.runIf(process.env.HYDRA_TEST_INDEXES === "1")(
  "rebuilds isolated local indexes and rolls back an incomplete graph",
  async () => {
    const graph = new GraphIndex(process.env.NEO4J_URI!, "neo4j", process.env.NEO4J_PASSWORD!);
    const text = new TypesenseIndex(process.env.TYPESENSE_URL!, process.env.TYPESENSE_API_KEY!);
    try {
      const empty = snapshot();
      expect(await command("status", "qa")).toMatchObject({
        states: { typesense: "missing", neo4j: "missing" },
      });
      await text.rebuild(empty);
      expect((await text.search(empty, "*")).found).toBe(0);
      decide();
      const first = snapshot();
      await graph.rebuild(first);
      await text.rebuild(first);
      const other = snapshot("other");
      await graph.rebuild(other);
      await text.rebuild(other);
      reserve();
      decide(7, "b", 2);
      const p = snapshot();
      await expect(graph.reviews(p)).rejects.toThrow(/stale/);
      await expect(text.search(p, "*")).rejects.toThrow(/stale/);
      for (let i = 0; i < 2; i++) {
        expect(await command("rebuild", "qa")).toMatchObject({
          states: { typesense: "current", neo4j: "current" },
        });
        expect(await command("reviews", "qa", "x")).toEqual(p.reviews);
        expect(await command("search", "qa", "Mask")).toMatchObject({ found: 2 });
        expect(await command("search", "qa", "*", "--history")).toEqual({
          page: 1,
          found: 4,
          documents: expect.arrayContaining(p.documents),
        });
      }
      await expect(
        graph.rebuild({
          ...p,
          fingerprint: "bad",
          reviews: [{ ...p.reviews[0]!, attemptId: "missing" }],
        }),
      ).rejects.toThrow(/Incomplete/);
      expect(await graph.reviews(p)).toEqual(p.reviews);
      expect(await graph.reviews(other)).toEqual(first.reviews);
      expect((await text.search(other, "*")).found).toBe(2);
    } finally {
      await graph.close();
    }
  },
  90000,
);
it("keeps both versions of one observation on the same attempt", () => {
  decide();
  store.importEvidence("qa", "x", 6, { ...trace, attemptId: "a" }, ["/finalOutput"]);
  const p = snapshot();
  const copies = p.documents.filter((d) => d.pointer === "/finalOutput");
  expect(copies).toHaveLength(2);
  expect(copies[0]!.observationId).toBe(copies[1]!.observationId);
  expect(copies[0]!.id).not.toBe(copies[1]!.id);
  expect(copies.map((d) => d.current)).toEqual([false, true]);
  expect(p.reviews[0]).toMatchObject({ ...ref, stale: true });
});
it("counts unbound decisions and rejects conflicting links", () => {
  decide();
  const source = store.indexSource("qa");
  const event = source.events.at(-1)!;
  if (event.type !== "TestStatusChanged") throw Error("Expected decision");
  event.data.attemptId = "wrong";
  expect(() => project("demo", source)).toThrow(/Unbound/);
  delete event.data.attemptId;
  delete event.data.evidenceVersion;
  expect(project("demo", source)).toMatchObject({ reviews: [], unlinked: 1 });
});
