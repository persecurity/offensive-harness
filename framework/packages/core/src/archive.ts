import { isDeepStrictEqual } from "node:util";
import {
  TreeEvent,
  type TestTree,
  type TestChange,
  type EvidenceSet,
  PublicId,
} from "@hydra/contracts";
import { createTree, changeStatus, linkEvidence } from "@hydra/test-tree";
import { recordReview, checkReservation } from "./review.js";
import { verify } from "@hydra/evidence";

export function checkReview(tree: TestTree, change: TestChange) {
  const node = tree.nodes.find((n) => n.id === change.nodeId);
  if (change.status !== "awaiting_review" && node?.status !== "awaiting_review") {
    if (change.attemptId !== undefined || change.evidenceVersion !== undefined)
      throw Error("Unexpected review fields");
    return;
  }
  // A legacy review without a trace can only end as inconclusive.
  if (
    change.status === "inconclusive" &&
    node &&
    !node.attemptId &&
    change.attemptId === undefined &&
    change.evidenceVersion === undefined
  )
    return;
  if (
    !node?.attemptId ||
    change.attemptId !== node.attemptId ||
    change.evidenceVersion !== node.evidenceVersion
  )
    throw Error("Expected the current attempt and evidence version");
  if (
    change.status === "awaiting_review" &&
    !isDeepStrictEqual([...change.evidence].sort(), [...node.evidence].sort())
  )
    throw Error("Expected the complete linked evidence set");
  return node;
}

export function replay(runId: string, events: TreeEvent[]) {
  const [initial, ...changes] = events;
  if (
    initial?.type !== "TreeCreated" ||
    initial.revision !== 1 ||
    initial.runId !== runId ||
    initial.data.runId !== runId
  )
    throw Error("Missing initial event");
  let tree = createTree(initial.data);
  const past = [initial] as TreeEvent[];
  for (const event of changes) {
    if (event.runId !== runId || event.revision !== tree.revision + 1)
      throw Error("Invalid event sequence");
    if (event.type === "ReviewRecorded") {
      tree = recordReview(tree, event.data, past);
      past.push(event);
      continue;
    }
    if (event.type === "EvidenceLinked") checkReservation(tree, past, event.data);
    past.push(event);
    if (event.type === "EvidenceLinked") {
      tree = linkEvidence(tree, event.data);
      continue;
    }
    if (event.type !== "TestStatusChanged") throw Error("Unexpected event");
    const { from, ...change } = event.data;
    const node = tree.nodes.find((n) => n.id === change.nodeId);
    if (node?.status !== from) throw Error("Invalid event source");
    if (node.evidenceVersion || change.evidenceVersion || change.attemptId)
      checkReview(tree, change);
    tree = changeStatus(tree, change);
  }
  return tree;
}

export interface Archive {
  format: 1;
  runId: string;
  revision: number;
  events: TreeEvent[];
  files: Record<string, string>;
}

export function pack(runId: string, events: TreeEvent[], read: (hash: string) => Buffer): Archive {
  const files: Record<string, string> = {};
  for (const event of events) {
    PublicId.parse(event.id);
    if (event.agentId !== undefined) PublicId.parse(event.agentId);
    if (event.type === "TreeCreated") {
      const clean = createTree(event.data);
      if (clean.nodes.some((node, i) => node.requirement !== event.data.nodes[i]?.requirement))
        throw Error("Unsafe plan text");
    }
    if (event.type !== "EvidenceLinked") continue;
    for (const [hash, buffer] of verify(event.data, read)) files[hash] = buffer.toString("base64");
  }
  return { format: 1, runId, revision: events.length, events, files };
}

export function unpack(input: unknown) {
  const archive = input as Archive;
  if (archive?.format !== 1 || !Array.isArray(archive.events) || !archive.files)
    throw Error("Invalid archive");
  const runId = PublicId.parse(archive.runId);
  const events = archive.events.map((e) => TreeEvent.parse(e));
  const tree = replay(runId, events);
  const files = new Map<string, Buffer>();
  const clean = pack(runId, events, (hash) => {
    const value = archive.files[hash];
    if (typeof value !== "string") throw Error("Missing archived artifact");
    const bytes = Buffer.from(value, "base64");
    files.set(hash, bytes);
    return bytes;
  });
  if (!isDeepStrictEqual(archive, clean)) throw Error("Invalid archive contents");
  return { tree, events, files };
}

export function sameSelection(a: EvidenceSet, b: EvidenceSet) {
  return isDeepStrictEqual({ ...a, evidenceVersion: b.evidenceVersion }, b);
}
