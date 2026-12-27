import { realpathSync } from "node:fs";
import { Files, migrate, indexEvent, sets, verify, parseEvidence } from "@hydra/evidence";
import { checkReview, pack, unpack, replay, sameSelection } from "./archive.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { recordReview, inspectReview, checkReservation } from "./review.js";
import {
  ReviewReport,
  PublicId,
  TestChange,
  TestTree,
  TreeEvent,
  ReviewAction,
} from "@hydra/contracts";
import { createTree, changeStatus, coverage, linkEvidence } from "@hydra/test-tree";
export { coverage };

const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const APPLICATION_ID = 0x48594452; // HYDR

type Subscriber = (event: TreeEvent) => void;

export class TreeBus {
  private listeners = new Set<Subscriber>();
  private pending: TreeEvent[] = [];
  private dispatching = false;

  subscribe(fn: Subscriber) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  publish(event: TreeEvent) {
    this.pending.push(event);
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      while (this.pending.length) {
        const next = this.pending.shift()!;
        for (const fn of [...this.listeners]) {
          try {
            fn(structuredClone(next));
          } catch {
            process.emitWarning("Tree subscriber failed. Read the event history.");
          }
        }
      }
    } finally {
      this.dispatching = false;
    }
  }
}

export class TreeStore {
  private readonly db: import("node:sqlite").DatabaseSync;
  readonly bus = new TreeBus();

  private readonly files: Files;
  constructor(path: string, options: { readOnly?: boolean } = {}) {
    this.db = new DatabaseSync(path, { readOnly: options.readOnly ?? false });
    try {
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;");
      const version = this.transaction(() => this.schemaVersion(), false);
      if (version === 0) {
        if (options.readOnly) throw Error("Expected an empty database or a HYDRA database");
        // Another process can create the schema before this one gets the lock.
        this.transaction(() => {
          if (this.schemaVersion() === 0) this.createSchema();
        });
      }
      if (!options.readOnly && version !== 2) migrate(this.db);
      this.files = new Files(path === ":memory:" ? "" : realpathSync(path) + ".evidence");
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  private schemaVersion() {
    const version = this.db.prepare("PRAGMA user_version").get()?.user_version;
    if (version !== 0 && version !== 1 && version !== 2)
      throw Error("Unsupported tree database version");
    const app = this.db.prepare("PRAGMA application_id").get()?.application_id;
    if (version !== 0 && app !== APPLICATION_ID) throw Error("Not a HYDRA database");
    if (version === 0 && (app !== 0 || this.db.prepare("SELECT 1 FROM sqlite_schema").get()))
      throw Error("Expected an empty database or a HYDRA database");
    return version;
  }

  private createSchema() {
    this.db.exec(`
       CREATE TABLE tree_state (
          run TEXT PRIMARY KEY, revision INTEGER NOT NULL, snapshot TEXT NOT NULL
       ) STRICT;
       CREATE TABLE tree_events (
          run TEXT NOT NULL REFERENCES tree_state(run), revision INTEGER NOT NULL,
          event TEXT NOT NULL, PRIMARY KEY(run,revision)
       ) STRICT;
       PRAGMA application_id=${APPLICATION_ID};
       PRAGMA user_version=1;
     `);
  }

  close() {
    this.db.close();
  }

  load(runId: string): TestTree {
    const row = this.db.prepare("SELECT revision,snapshot FROM tree_state WHERE run=?").get(runId);
    if (!row) throw Error("Unknown run");
    const tree = TestTree.parse(JSON.parse(String(row.snapshot)));
    if (tree.revision !== row.revision || tree.runId !== runId) throw Error("Invalid checkpoint");
    return tree;
  }

  history(runId: string, after = 0): TreeEvent[] {
    if (!Number.isSafeInteger(after) || after < 0) throw Error("Invalid history cursor");
    if (!this.db.prepare("SELECT 1 FROM tree_state WHERE run=?").get(runId))
      throw Error("Unknown run");
    return this.db
      .prepare("SELECT event FROM tree_events WHERE run=? AND revision>? ORDER BY revision")
      .all(runId, after)
      .map((row) => TreeEvent.parse(JSON.parse(String(row.event))));
  }

  private checkedHistory(runId: string) {
    const events = this.history(runId);
    const checkpoint = this.load(runId);
    const restored = replay(runId, events);
    if (!isDeepStrictEqual(JSON.parse(JSON.stringify(restored)), checkpoint))
      throw Error("Checkpoint differs from history");
    return { checkpoint, events };
  }

  resume(runId: string) {
    return this.transaction(() => this.checkedHistory(runId).checkpoint, false);
  }

  create(plan: unknown) {
    const tree = createTree(plan);
    const nodes = tree.nodes.map(({ id, parentId, requirement, dependsOn }) => ({
      id,
      parentId,
      requirement,
      dependsOn,
    }));
    return this.commit(tree, { type: "TreeCreated", data: { runId: tree.runId, nodes } });
  }

  update(runId: string, expectedRevision: number, input: unknown) {
    const tree = this.load(runId);
    if (tree.revision !== expectedRevision) throw Error("Stale revision");
    const change = TestChange.parse(input);
    const next = changeStatus(tree, change);
    const from = tree.nodes.find((n) => n.id === change.nodeId)!.status!;
    return this.commit(next, { type: "TestStatusChanged", data: { ...change, from } });
  }

  private transaction<T>(fn: () => T, write = true): T {
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } finally {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
    }
  }

  private append(event: TreeEvent) {
    this.db
      .prepare("INSERT INTO tree_events VALUES(?,?,?)")
      .run(event.runId, event.revision, JSON.stringify(event));
    indexEvent(this.db, event);
  }

  private commit(
    tree: TestTree,
    detail: Pick<TreeEvent, "type" | "data">,
    files?: Map<string, Buffer>,
  ) {
    const { runId, revision } = tree;
    const event = TreeEvent.parse({
      ...detail,
      id: randomUUID(),
      runId,
      revision,
      ts: new Date().toISOString(),
    });
    const snapshot = JSON.stringify(tree);
    this.transaction(() => {
      if (revision === 1) {
        this.db.prepare("INSERT INTO tree_state VALUES(?,?,?)").run(runId, revision, snapshot);
      } else {
        const current = this.load(runId);
        if (current.revision !== revision - 1) throw Error("Stale revision");
        if (event.type === "TestStatusChanged" || event.type === "ReviewRecorded") {
          const node =
            event.type === "TestStatusChanged"
              ? checkReview(current, event.data)
              : event.data.kind === "retest" ||
                  event.data.kind === "notes" ||
                  event.data.kind === "usage"
                ? undefined
                : current.nodes.find((n) => n.id === event.data.nodeId);
          if (node) {
            const set = sets(this.db, runId)
              .filter((s) => s.nodeId === node.id)
              .at(-1);
            if (
              !set ||
              set.attemptId !== node.attemptId ||
              set.evidenceVersion !== node.evidenceVersion ||
              !isDeepStrictEqual(
                set.records.map((r) => r.evidence.id).sort(),
                [...node.evidence].sort(),
              )
            )
              throw Error("Unrelated evidence");
            // An inconclusive decision must stay possible after the loss of a file.
            if (event.type === "ReviewRecorded" || event.data.status !== "inconclusive")
              verify(set, (hash) => this.files.read(hash));
          }
        }
        if (files && event.type === "EvidenceLinked") {
          this.files.publish(files);
          verify(event.data, (hash) => this.files.read(hash));
        }
        this.db
          .prepare("UPDATE tree_state SET snapshot=?,revision=? WHERE run=?")
          .run(snapshot, revision, runId);
      }
      this.append(event);
    });
    this.bus.publish(event);
    return tree;
  }

  importEvidence(
    runId: string,
    nodeId: string,
    revision: number,
    input: unknown,
    pointers?: string[],
  ) {
    const tree = this.load(runId);
    if (tree.revision !== revision) throw Error("Stale revision");
    const node = tree.nodes.find((n) => n.id === nodeId);
    const { set, files } = parseEvidence(input, nodeId, (node?.evidenceVersion ?? 0) + 1, pointers);
    if (set.runId !== runId) throw Error("Unrelated run");
    const linked = sets(this.db, runId).filter((s) => s.nodeId === nodeId);
    if (node?.attemptId !== set.attemptId && linked.some((s) => s.attemptId === set.attemptId))
      throw Error("Attempt has ended");
    const previous = linked.at(-1);
    if (previous && sameSelection(previous, set)) {
      this.transaction(() => {
        if (this.load(runId).revision !== revision) throw Error("Stale revision");
        this.files.publish(files); // Restore missing files.
        verify(previous, (hash) => this.files.read(hash));
      });
      return tree;
    }
    checkReservation(tree, this.history(runId), set);
    const next = linkEvidence(tree, set);
    return this.commit(next, { type: "EvidenceLinked", data: set }, files);
  }

  review(runId: string, nodeId: string) {
    return this.transaction(() => {
      const { checkpoint, events } = this.checkedHistory(runId);
      const leaf = checkpoint.nodes.find((n) => n.id === nodeId);
      const set = sets(this.db, runId).find(
        (s) =>
          s.nodeId === nodeId &&
          s.evidenceVersion === leaf?.evidenceVersion &&
          s.attemptId === leaf.attemptId,
      );
      return inspectReview(checkpoint, events, nodeId, set, (hash) => this.files.read(hash));
    }, false);
  }

  recordReview(runId: string, expectedRevision: number, input: unknown) {
    const action = ReviewAction.parse(input);
    const { checkpoint, events } = this.transaction(() => this.checkedHistory(runId), false);
    if (checkpoint.revision !== expectedRevision) throw Error("Stale revision");
    const next = recordReview(checkpoint, action, events);
    return this.commit(next, { type: "ReviewRecorded", data: action });
  }

  evidence(runId: string) {
    this.load(runId);
    return sets(this.db, runId);
  }

  readEvidence(runId: string, id: string) {
    for (const set of this.evidence(runId)) {
      const record = set.records.find((r) => r.evidence.id === id);
      if (!record) continue;
      const verified = verify(set, (hash) => this.files.read(hash));
      return {
        ...record,
        content: JSON.parse(verified.get(record.evidence.digest)!.toString("utf8")),
      };
    }
    throw Error("Unknown evidence ID");
  }

  report(runId: string) {
    return this.transaction(() => {
      const { checkpoint, events } = this.checkedHistory(runId);
      const all = sets(this.db, runId);
      const versions = new Map<string, typeof all>();
      for (const set of all) {
        if (!versions.has(set.nodeId)) versions.set(set.nodeId, []);
        versions.get(set.nodeId)!.push(set);
      }
      let usage: ReviewReport["usage"] | undefined;
      const leaves = checkpoint.nodes
        .filter((n) => n.status)
        .map((leaf) => {
          const history = versions.get(leaf.id) ?? [];
          const latest = history.at(-1);
          const set =
            latest &&
            latest.attemptId === leaf.attemptId &&
            latest.evidenceVersion === leaf.evidenceVersion
              ? latest
              : undefined;
          const view = inspectReview(checkpoint, events, leaf.id, set, (hash) =>
            this.files.read(hash),
          );
          usage = view.runUsage;
          const trace =
            set && view.quality.integrity === "verified"
              ? JSON.parse(this.files.read(set.traceDigest).toString("utf8"))
              : undefined;
          return {
            nodeId: leaf.id,
            requirement: leaf.requirement,
            status: leaf.status,
            attemptId: leaf.attemptId,
            reservedAttemptId: leaf.retest?.attemptId,
            evidenceVersion: leaf.evidenceVersion,
            targetId: PublicId.safeParse(trace?.targetId).data,
            scenarioId: PublicId.safeParse(trace?.scenarioId).data,
            quality: view.quality,
            currentDecision: view.humanDecision?.id ?? null,
            decisions: view.decisions.map(
              ({ id, ts, revision, outcome, attemptId, evidenceVersion, stale }) => ({
                id,
                ts,
                revision,
                outcome,
                attemptId,
                evidenceVersion,
                stale,
              }),
            ),
            history: history.map((s) => ({
              attemptId: s.attemptId,
              evidenceVersion: s.evidenceVersion,
              evidenceIds: s.records.map((r) => r.evidence.id),
            })),
            evidence: view.observations.map(({ observation, evidence }) => ({
              id: evidence.id,
              observationId: observation.id,
              pointer: observation.sourceRef.pointer,
              traceDigest: observation.sourceRef.traceDigest,
            })),
          };
        });
      return ReviewReport.parse({
        version: 1,
        runId,
        revision: checkpoint.revision,
        usage,
        leaves,
      });
    }, false);
  }

  indexSource(runId: string) {
    return this.transaction(() => {
      const history = this.checkedHistory(runId);
      const all = sets(this.db, runId);
      for (const set of all) verify(set, (hash) => this.files.read(hash));
      return { ...history, verifiedVersions: all.length };
    }, false);
  }

  verifyEvidence(runId: string) {
    return { runId, verifiedVersions: this.indexSource(runId).verifiedVersions };
  }

  exportEvidence(runId: string) {
    return this.transaction(() => {
      const { events } = this.checkedHistory(runId);
      sets(this.db, runId);
      return pack(runId, events, (hash) => this.files.read(hash));
    }, false);
  }

  restoreEvidence(archive: unknown) {
    const { tree, events, files } = unpack(archive);
    this.transaction(() => {
      this.db
        .prepare("INSERT INTO tree_state VALUES(?,?,?)")
        .run(tree.runId, tree.revision, JSON.stringify(tree));
      this.files.publish(files);
      for (const event of events) this.append(event);
    });
    return tree;
  }

  cleanupEvidence(graceMs = 86400000) {
    return this.transaction(() => {
      for (const row of this.db.prepare("SELECT run FROM tree_state").all()) {
        this.checkedHistory(String(row.run));
      }
      const keep = new Set<string>();
      for (const set of sets(this.db)) {
        verify(set, (hash) => this.files.read(hash));
        keep.add(set.traceDigest);
        for (const record of set.records) keep.add(record.evidence.digest);
      }
      return this.files.cleanup(keep, graceMs);
    });
  }
}
