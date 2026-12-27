import { createHash } from "node:crypto";
import {
  IndexedReview,
  PublicId,
  redact,
  SearchDocument,
  type TestTree,
  type TreeEvent,
} from "@hydra/contracts";

const hash = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
/** Increase this number when the layout of an index changes. Old indexes then report stale. */
const INDEX_FORMAT = 2;
export type Source = { checkpoint: TestTree; events: TreeEvent[]; verifiedVersions: number };
export type Projection = ReturnType<typeof project>;

export function project(projectId: string, { checkpoint, events, verifiedVersions }: Source) {
  const { runId, revision } = checkpoint;
  const scope = "hydra_p5_" + hash(PublicId.parse(projectId), runId);
  const leaves = new Map(checkpoint.nodes.filter((n) => n.status).map((n) => [n.id, n]));
  const documents: SearchDocument[] = [];
  const reviews: IndexedReview[] = [];
  const retests: { nodeId: string; attemptId: string; previousAttemptId: string }[] = [];
  const versions = new Map<string, string>();
  let unlinked = 0;
  for (const event of events) {
    if (event.runId !== runId) throw Error("Inconsistent source run");
    const data = event.data;
    if (event.type === "EvidenceLinked") {
      const set = event.data;
      const leaf = leaves.get(set.nodeId);
      if (!leaf || set.runId !== runId) throw Error("Unknown evidence leaf");
      const key = hash(set.nodeId, set.evidenceVersion);
      if (versions.has(key)) throw Error("Duplicate evidence version");
      versions.set(key, set.attemptId);
      for (const { observation, evidence } of set.records) {
        const { pointer, traceDigest } = observation.sourceRef;
        documents.push(
          SearchDocument.parse({
            id: hash(scope, key, observation.id),
            runId,
            nodeId: set.nodeId,
            requirement: redact(leaf.requirement),
            attemptId: set.attemptId,
            evidenceVersion: set.evidenceVersion,
            observationId: observation.id,
            evidenceId: evidence.id,
            kind: observation.kind,
            pointer,
            traceDigest,
            redacted: observation.redacted,
            current:
              leaf.attemptId === set.attemptId && leaf.evidenceVersion === set.evidenceVersion,
          }),
        );
      }
    } else if (event.type === "TestStatusChanged" && event.data.from === "awaiting_review") {
      const { nodeId, attemptId, evidenceVersion, status } = event.data;
      if (!attemptId || !evidenceVersion) {
        unlinked++;
        continue;
      }
      const leaf = leaves.get(nodeId);
      if (!leaf || versions.get(hash(nodeId, evidenceVersion)) !== attemptId)
        throw Error("Unbound review");
      reviews.push(
        IndexedReview.parse({
          runId,
          nodeId,
          attemptId,
          evidenceVersion,
          decisionId: event.id,
          revision: event.revision,
          ts: event.ts,
          outcome: status,
          stale: leaf.attemptId !== attemptId || leaf.evidenceVersion !== evidenceVersion,
        }),
      );
    } else if ("kind" in data && data.kind === "retest") {
      retests.push({
        nodeId: data.nodeId,
        attemptId: data.attemptId,
        previousAttemptId: data.previousAttemptId,
      });
    }
  }
  if (versions.size !== verifiedVersions || events.length !== revision)
    throw Error("Incomplete index source");
  const fingerprint = hash(INDEX_FORMAT, scope, revision, documents, reviews, retests, unlinked);
  return { scope, runId, revision, fingerprint, documents, reviews, retests, unlinked };
}

export function summary(p: Projection) {
  return {
    runId: p.runId,
    revision: p.revision,
    fingerprint: p.fingerprint,
    documents: p.documents.length,
    reviews: p.reviews.length,
    retests: p.retests.length,
    unlinked: p.unlinked,
  };
}

export function localEndpoint(value: string, protocols: string[]) {
  const url = new URL(value);
  if (
    !protocols.includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["", "/"].includes(url.pathname)
  )
    throw Error("Expected local index endpoint");
  return value.replace(/\/$/, "");
}
