import neo4j, { type Driver, type ManagedTransaction } from "neo4j-driver";
import { isDeepStrictEqual } from "node:util";
import { IndexedReview } from "@hydra/contracts";
import { localEndpoint, type Projection } from "./project.js";

async function batches(tx: ManagedTransaction, query: string, scope: string, rows: unknown[]) {
  for (let i = 0; i < rows.length; i += 250) {
    const batch = rows.slice(i, i + 250);
    const result = await tx.run("UNWIND $rows AS row " + query + " RETURN count(*) AS total", {
      scope,
      rows: batch,
    });
    if (result.records[0]?.get("total") !== batch.length) throw Error("Incomplete graph import");
  }
}

export class GraphIndex {
  private driver: Driver;
  constructor(uri: string, user: string, password: string) {
    if (!user.trim() || !password) throw Error("Missing NEO4J_USER or NEO4J_PASSWORD");
    this.driver = neo4j.driver(
      localEndpoint(uri, ["bolt:", "bolt+s:"]),
      neo4j.auth.basic(user, password),
      { disableLosslessIntegers: true, connectionTimeout: 5000, maxTransactionRetryTime: 5000 },
    );
  }
  close() {
    return this.driver.close();
  }
  private async session<T>(write: boolean, fn: (tx: ManagedTransaction) => Promise<T>) {
    const session = this.driver.session({ database: "neo4j" });
    try {
      return await (write ? session.executeWrite(fn) : session.executeRead(fn));
    } finally {
      await session.close();
    }
  }
  private async check(tx: ManagedTransaction, p: Projection) {
    const result = await tx.run(
      `MATCH (m:HydraP5Index {scope:$scope})
     RETURN m.fingerprint AS fp,
       COUNT { (:HydraVersion {scope:$scope})-[:CONTAINS]->(:HydraObservation {scope:$scope}) } AS documents,
       COUNT { (:HydraReview {scope:$scope})-[:REVIEWS]->(:HydraVersion {scope:$scope}) } AS reviews,
       COUNT { (:HydraAttempt {scope:$scope})-[:RETEST_OF]->(:HydraAttempt {scope:$scope}) } AS retests`,
      { scope: p.scope },
    );
    if (!result.records.length) return "missing";
    const record = result.records[0]!;
    return result.records.length === 1 &&
      record.get("fp") === p.fingerprint &&
      record.get("documents") === p.documents.length &&
      record.get("reviews") === p.reviews.length &&
      record.get("retests") === p.retests.length
      ? "current"
      : "stale";
  }
  status(p: Projection) {
    return this.session(false, (tx) => this.check(tx, p));
  }

  async rebuild(p: Projection) {
    const { scope, fingerprint } = p;
    if (!/^hydra_p5_[a-f0-9]{64}$/.test(scope)) throw Error("Invalid index scope");
    await this.session(true, async (tx) => {
      await tx.run(
        "CREATE CONSTRAINT hydra_p5_scope IF NOT EXISTS FOR (m:HydraP5Index) REQUIRE m.scope IS UNIQUE",
      );
    });
    await this.session(true, async (tx) => {
      await tx.run(
        "MERGE (m:HydraP5Index {scope:$scope}) SET m.fingerprint=$fingerprint,m.revision=$revision,m.runId=$runId",
        { scope, fingerprint, revision: p.revision, runId: p.runId },
      );
      await tx.run(
        "MATCH (:HydraP5Index {scope:$scope})-[r:HAS_LEAF]->(:HydraP5 {scope:$scope}) DELETE r",
        { scope },
      );
      await tx.run("MATCH (:HydraP5 {scope:$scope})-[r]->(:HydraP5 {scope:$scope}) DELETE r", {
        scope,
      });
      await tx.run("MATCH (n:HydraP5 {scope:$scope}) DELETE n", { scope });
      await batches(
        tx,
        `
       MATCH (m:HydraP5Index {scope:$scope})
       MERGE (l:HydraP5:HydraLeaf {scope:$scope,nodeId:row.nodeId})
       MERGE (m)-[:HAS_LEAF]->(l)
       MERGE (a:HydraP5:HydraAttempt {scope:$scope,attemptId:row.attemptId})
       MERGE (l)-[:HAS_ATTEMPT]->(a)
       MERGE (v:HydraP5:HydraVersion {scope:$scope,nodeId:row.nodeId,version:row.evidenceVersion})
       SET v.current=row.current
       MERGE (a)-[:HAS_VERSION]->(v)
       MERGE (o:HydraP5:HydraObservation {scope:$scope,id:row.observationId})
       SET o.pointer=row.pointer,o.traceDigest=row.traceDigest
       MERGE (v)-[:CONTAINS]->(o)
       MERGE (e:HydraP5:HydraEvidence {scope:$scope,id:row.evidenceId})
       MERGE (o)-[:SUPPORTS]->(e)`,
        scope,
        p.documents,
      );
      await batches(
        tx,
        `
       MATCH (l:HydraLeaf:HydraP5 {scope:$scope,nodeId:row.nodeId})-[:HAS_ATTEMPT]->(prev:HydraAttempt {attemptId:row.previousAttemptId})
       MERGE (a:HydraP5:HydraAttempt {scope:$scope,attemptId:row.attemptId})
       MERGE (l)-[:HAS_ATTEMPT]->(a)
       MERGE (a)-[:RETEST_OF]->(prev)`,
        scope,
        p.retests,
      );
      await batches(
        tx,
        `
       MATCH (a:HydraP5:HydraAttempt {scope:$scope,attemptId:row.attemptId})-[:HAS_VERSION]->(v:HydraVersion {scope:$scope,nodeId:row.nodeId,version:row.evidenceVersion})
       CREATE (r:HydraP5:HydraReview {scope:$scope,id:row.decisionId,ts:row.ts,revision:row.revision,outcome:row.outcome,stale:row.stale})
       CREATE (r)-[:REVIEWS]->(v)
       CREATE (r)-[:FOR_ATTEMPT]->(a)`,
        scope,
        p.reviews,
      );
    });
  }

  reviews(p: Projection, nodeId?: string) {
    return this.session(false, async (tx) => {
      if ((await this.check(tx, p)) !== "current") throw Error("Neo4j index missing or stale");
      const result = await tx.run(
        `
       MATCH (r:HydraP5:HydraReview {scope:$scope})-[:REVIEWS]->(v:HydraVersion {scope:$scope})
       MATCH (r)-[:FOR_ATTEMPT]->(a:HydraAttempt {scope:$scope})-[:HAS_VERSION]->(v)
       WHERE $leaf IS NULL OR v.nodeId=$leaf
       RETURN v.nodeId AS nodeId,a.attemptId AS attemptId,v.version AS evidenceVersion,r.id AS decisionId,
         r.revision AS revision,r.ts AS ts,r.outcome AS outcome,r.stale AS stale ORDER BY revision`,
        { scope: p.scope, leaf: nodeId ?? null },
      );
      const rows = result.records.map((r) =>
        IndexedReview.parse({ ...r.toObject(), runId: p.runId }),
      );
      if (
        !isDeepStrictEqual(
          rows,
          p.reviews.filter((r) => !nodeId || r.nodeId === nodeId),
        )
      )
        throw Error("Graph differs from source");
      return rows;
    });
  }
}
