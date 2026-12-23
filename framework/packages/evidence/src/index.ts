import { isDeepStrictEqual } from "node:util";
import { EvidenceSet, type TreeEvent } from "@hydra/contracts";
import { parseEvidence } from "@hydra/parsing";
export { parseEvidence };
export { Files } from "./files.js";
type DB = import("node:sqlite").DatabaseSync;

export function migrate(db: DB) {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (db.prepare("PRAGMA user_version").get()?.user_version === 1) {
      db.exec(`
       CREATE TABLE evidence_index(
         run TEXT NOT NULL, leaf TEXT NOT NULL, version INTEGER NOT NULL,
         attempt TEXT NOT NULL, trace_digest TEXT NOT NULL, revision INTEGER NOT NULL,
         PRIMARY KEY(run,leaf,version), UNIQUE(run,revision),
         FOREIGN KEY(run,revision) REFERENCES tree_events(run,revision)
       ) STRICT;
       CREATE INDEX evidence_attempt ON evidence_index(run,attempt);
       PRAGMA user_version=2;
     `);
    }
    db.exec("COMMIT");
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
}

export function indexEvent(db: DB, event: TreeEvent) {
  if (event.type !== "EvidenceLinked") return;
  const { runId, nodeId, evidenceVersion, attemptId, traceDigest } = event.data;
  const bound = db
    .prepare("SELECT leaf,trace_digest FROM evidence_index WHERE run=? AND attempt=? LIMIT 1")
    .get(runId, attemptId);
  if (bound && (bound.leaf !== nodeId || bound.trace_digest !== traceDigest))
    throw Error("Attempt already bound to another leaf or trace");
  db.prepare("INSERT INTO evidence_index VALUES(?,?,?,?,?,?)").run(
    runId,
    nodeId,
    evidenceVersion,
    attemptId,
    traceDigest,
    event.revision,
  );
}

export function sets(db: DB, run?: string): EvidenceSet[] {
  // A read-only connection does not migrate schema 1, which has no evidence.
  if (db.prepare("PRAGMA user_version").get()?.user_version === 1) return [];
  const sql = `SELECT e.run,e.event,i.attempt,i.trace_digest,i.leaf,i.version
 FROM tree_events e LEFT JOIN evidence_index i USING(run,revision)
 WHERE (json_extract(e.event,'$.type')='EvidenceLinked' OR i.version IS NOT NULL)`;
  const rows =
    run === undefined
      ? db.prepare(sql).all()
      : db.prepare(sql + " AND e.run=? ORDER BY e.revision").all(run);
  return rows.map((row) => {
    const set = EvidenceSet.parse(JSON.parse(String(row.event)).data);
    if (
      set.runId !== row.run ||
      set.attemptId !== row.attempt ||
      set.nodeId !== row.leaf ||
      set.traceDigest !== row.trace_digest ||
      set.evidenceVersion !== row.version
    )
      throw Error("Invalid evidence index");
    return set;
  });
}

export function verify(set: EvidenceSet, read: (hash: string) => Buffer) {
  const source = read(set.traceDigest);
  const pointers = set.records.map((record) => record.observation.sourceRef.pointer);
  const rebuilt = parseEvidence(
    JSON.parse(source.toString("utf8")),
    set.nodeId,
    set.evidenceVersion,
    pointers,
  );
  if (!isDeepStrictEqual(rebuilt.set, set)) throw Error("Evidence metadata or source mismatch");
  for (const [hash, bytes] of rebuilt.files) {
    if (!bytes.equals(read(hash))) throw Error("Evidence content mismatch");
  }
  return rebuilt.files;
}
