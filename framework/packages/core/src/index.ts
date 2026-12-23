import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { TestChange, TestTree, TreeEvent } from "@hydra/contracts";
import { createTree, changeStatus, coverage } from "@hydra/test-tree";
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

  constructor(path: string, options: { readOnly?: boolean } = {}) {
    this.db = new DatabaseSync(path, { readOnly: options.readOnly ?? false });
    try {
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;");
      const version = this.db.prepare("PRAGMA user_version").get()?.user_version;
      if (version !== 0 && version !== 1) throw Error("Unsupported tree database version");
      const app = this.db.prepare("PRAGMA application_id").get()?.application_id;
      if (version === 1 && app !== APPLICATION_ID) throw Error("Not a HYDRA database");
      if (version === 0) {
        if (
          options.readOnly ||
          app !== 0 ||
          this.db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()
        )
          throw Error("Expected an empty database or a HYDRA database");
        this.db.exec(`
       BEGIN IMMEDIATE;
       CREATE TABLE IF NOT EXISTS tree_state (
          run TEXT PRIMARY KEY, revision INTEGER NOT NULL, snapshot TEXT NOT NULL
       ) STRICT;
       CREATE TABLE IF NOT EXISTS tree_events (
          run TEXT NOT NULL REFERENCES tree_state(run), revision INTEGER NOT NULL,
          event TEXT NOT NULL, PRIMARY KEY(run,revision)
       ) STRICT;
       PRAGMA application_id=${APPLICATION_ID};
       PRAGMA user_version=1;
       COMMIT;
     `);
      }
    } catch (err) {
      this.db.close();
      throw err;
    }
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

  resume(runId: string) {
    this.db.exec("BEGIN");
    try {
      const checkpoint = this.load(runId);
      const [initial, ...changes] = this.history(runId);
      if (initial?.type !== "TreeCreated" || initial.revision !== 1 || initial.runId !== runId)
        throw Error("Missing initial event");
      let replay = createTree(initial.data);
      for (const event of changes) {
        if (
          event.type !== "TestStatusChanged" ||
          event.runId !== runId ||
          event.revision !== replay.revision + 1
        )
          throw Error("Invalid event sequence");
        const { from, ...change } = event.data;
        if (replay.nodes.find((n) => n.id === change.nodeId)?.status !== from)
          throw Error("Invalid event source");
        replay = changeStatus(replay, change);
      }
      if (!isDeepStrictEqual(JSON.parse(JSON.stringify(replay)), checkpoint))
        throw Error("Checkpoint differs from history");
      this.db.exec("COMMIT");
      return checkpoint;
    } finally {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
    }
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

  private commit(tree: TestTree, detail: Pick<TreeEvent, "type" | "data">) {
    const { runId, revision } = tree;
    const event = TreeEvent.parse({
      ...detail,
      id: randomUUID(),
      runId,
      revision,
      ts: new Date().toISOString(),
    });
    const snapshot = JSON.stringify(tree);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (revision === 1) {
        this.db.prepare("INSERT INTO tree_state VALUES(?,?,?)").run(runId, revision, snapshot);
      } else {
        const result = this.db
          .prepare("UPDATE tree_state SET snapshot=?,revision=? WHERE run=? AND revision=?")
          .run(snapshot, revision, runId, revision - 1);
        if (result.changes !== 1) throw Error("Stale revision");
      }
      this.db
        .prepare("INSERT INTO tree_events VALUES(?,?,?)")
        .run(runId, revision, JSON.stringify(event));
      this.db.exec("COMMIT");
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
    this.bus.publish(event);
    return tree;
  }
}
