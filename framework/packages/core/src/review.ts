import { isDeepStrictEqual } from "node:util";
import {
  EvidenceQuality,
  type TestTree,
  type TreeEvent,
  type ReviewAction,
  type EvidenceSet,
} from "@hydra/contracts";
import { verify } from "@hydra/evidence";

export function reviewedLeaf(tree: TestTree, id: string) {
  const leaf = tree.nodes.find((n) => n.id === id);
  if (!leaf?.status) throw Error("Expected a test leaf");
  return leaf;
}

export function reservedBy(events: TreeEvent[], attemptId: string) {
  return events.find(
    (e) =>
      e.type === "ReviewRecorded" && e.data.kind === "retest" && e.data.attemptId === attemptId,
  );
}

export function recordReview(tree: TestTree, action: ReviewAction, events: TreeEvent[]): TestTree {
  const leaf = reviewedLeaf(tree, action.nodeId);
  if (action.kind === "usage") {
    const source = events
      .slice(0, action.sourceRevision)
      .filter((e) => e.type === "EvidenceLinked" && e.data.nodeId === leaf.id)
      .at(-1);
    if (
      action.sourceRevision > tree.revision ||
      source?.type !== "EvidenceLinked" ||
      source.data.evidenceVersion !== action.evidenceVersion ||
      source.data.attemptId !== action.attemptId ||
      !isDeepStrictEqual(
        source.data.records.map((r) => r.evidence.id).sort(),
        [...action.evidence].sort(),
      )
    )
      throw Error("Unknown model call source");
    return { ...tree, revision: tree.revision + 1 };
  }
  const previous = action.kind === "retest" ? action.previousAttemptId : action.attemptId;
  if (
    !leaf.evidence.length ||
    leaf.attemptId !== previous ||
    leaf.evidenceVersion !== action.evidenceVersion
  )
    throw Error("Expected the current attempt and evidence version");
  const completed = ["passed", "failed", "inconclusive"].includes(leaf.status!);
  const bound = events.find(
    (e) =>
      e.type === "EvidenceLinked" &&
      e.data.nodeId === leaf.id &&
      e.data.evidenceVersion === leaf.evidenceVersion,
  );
  if (bound?.type !== "EvidenceLinked" || bound.data.attemptId !== previous)
    throw Error("Missing evidence link");
  const updated = { ...leaf };
  switch (action.kind) {
    case "configure":
      if (
        events.some(
          (e) =>
            e.type === "ReviewRecorded" &&
            ["configure", "retest"].includes(e.data.kind) &&
            e.data.attemptId === action.attemptId,
        )
      )
        throw Error("Attempt configuration is immutable");
      break;
    case "retest":
      if (!completed) throw Error("Retest requires a completed assessment");
      if (leaf.dependsOn.some((id) => reviewedLeaf(tree, id).status !== "passed"))
        throw Error("Unmet dependency");
      if (
        reservedBy(events, action.attemptId) ||
        events.some((e) => e.type === "EvidenceLinked" && e.data.attemptId === action.attemptId)
      )
        throw Error("Attempt ID already used");
      updated.status = "running";
      updated.evidence = [];
      updated.attemptId = undefined;
      updated.reviewer = undefined;
      updated.retest = action;
      break;
    case "reopen":
      if (!completed && leaf.status !== "running") throw Error("Review is already pending");
      updated.status = "awaiting_review";
      updated.reviewer = undefined;
      break;
    case "notes": {
      if (leaf.status !== "awaiting_review") throw Error("Review is not pending");
      const ids = new Set(bound.data.records.map((r) => r.observation.id));
      if (action.counterevidence.some((id) => !ids.has(id))) throw Error("Unknown counterevidence");
      break;
    }
    case "assessment":
      if (!isDeepStrictEqual([...leaf.evidence].sort(), [...action.evidence].sort()))
        throw Error("Assessment evidence mismatch");
      if (!["running", "awaiting_review"].includes(leaf.status!)) throw Error("Assessment closed");
      break;
    case "automatic":
      if (!["running", "awaiting_review"].includes(leaf.status!)) throw Error("Assessment closed");
      break;
  }
  return {
    ...tree,
    revision: tree.revision + 1,
    nodes: tree.nodes.map((n) => (n === leaf ? updated : n)),
  };
}

export function inspectReview(
  tree: TestTree,
  events: TreeEvent[],
  id: string,
  set: EvidenceSet | undefined,
  read: (hash: string) => Buffer,
) {
  const leaf = reviewedLeaf(tree, id);
  const decisions = events.flatMap((e) =>
    e.type === "TestStatusChanged" && e.data.nodeId === id && e.data.from === "awaiting_review"
      ? [
          {
            id: e.id,
            ts: e.ts,
            revision: e.revision,
            reviewer: e.data.reviewer,
            outcome: e.data.status,
            attemptId: e.data.attemptId,
            evidenceVersion: e.data.evidenceVersion,
            stale:
              e.data.attemptId !== leaf.attemptId ||
              e.data.evidenceVersion !== leaf.evidenceVersion,
          },
        ]
      : [],
  );
  const records = events.flatMap((e) =>
    e.type === "ReviewRecorded" && e.data.nodeId === id
      ? [{ id: e.id, ts: e.ts, revision: e.revision, ...e.data }]
      : [],
  );
  const calls = events.flatMap((e) =>
    e.type === "ReviewRecorded" && (e.data.kind === "assessment" || e.data.kind === "usage")
      ? e.data.calls
      : [],
  );
  function sum(key: "inputTokens" | "outputTokens" | "costUsd") {
    return calls.some((c) => c[key] === null) ? null : calls.reduce((n, c) => n + (c[key] ?? 0), 0);
  }
  const runUsage = {
    calls: calls.length,
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    costUsd: sum("costUsd"),
    latencyMs: calls.reduce((n, c) => n + c.latencyMs, 0),
  };
  const configuration =
    records.find(
      (r) =>
        (r.kind === "configure" || r.kind === "retest") &&
        r.attemptId === (leaf.attemptId ?? leaf.retest?.attemptId),
    ) ?? null;
  const current = records.filter(
    (r) => r.attemptId === leaf.attemptId && r.evidenceVersion === leaf.evidenceVersion,
  );
  const notes = current.filter((r) => r.kind === "notes").at(-1);
  const latest = decisions.at(-1);
  const issues: EvidenceQuality["issues"] = [];
  const bytes = new Map<string, Buffer>();
  const check = (hash: string, key: string) => {
    try {
      bytes.set(hash, read(hash));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const reason = code === "ENOENT" ? "missing" : code ? "unavailable" : "corrupted";
      issues.push({ id: key, reason });
    }
  };
  if (set) {
    check(set.traceDigest, set.traceDigest);
    for (const r of set.records) check(r.evidence.digest, r.evidence.id);
    if (!issues.length) {
      try {
        verify(set, (hash) => bytes.get(hash)!);
      } catch {
        issues.push({ id: set.traceDigest, reason: "corrupted" });
      }
    }
  } else if (leaf.evidence.length) {
    for (const key of leaf.evidence) issues.push({ id: key, reason: "missing" });
  }
  const integrity =
    issues.find((i) => i.reason === "unavailable")?.reason ??
    issues.find((i) => i.reason === "corrupted")?.reason ??
    issues[0]?.reason ??
    (set ? "verified" : "missing");
  const humanDecision =
    latest && !latest.stale && latest.reviewer === leaf.reviewer && leaf.status === latest.outcome
      ? latest
      : null;
  const quality = EvidenceQuality.parse({
    evidenceCount: integrity === "unavailable" ? null : new Set(leaf.evidence).size,
    integrity,
    issues,
    verification:
      integrity !== "verified" ? "unverified" : humanDecision ? "human_reviewed" : "deterministic",
    evidenceVersion: leaf.evidenceVersion,
    reviewedVersion: latest?.evidenceVersion,
    counterevidence: notes?.counterevidence ?? [],
    limitations: notes?.limitations ?? [],
  });
  const observations =
    set?.records.map(({ observation, evidence }) => ({
      observation,
      evidence,
      content:
        integrity === "verified"
          ? JSON.parse(bytes.get(evidence.digest)!.toString("utf8"))
          : undefined,
    })) ?? [];
  return {
    runId: tree.runId,
    revision: tree.revision,
    leaf,
    quality,
    observations,
    runUsage,
    configuration,
    automaticVerdict: current.filter((r) => r.kind === "automatic").at(-1) ?? null,
    assessments: current.filter((r) => r.kind === "assessment"),
    humanDecision,
    decisions,
    records,
  };
}

export function checkReservation(tree: TestTree, events: TreeEvent[], set: EvidenceSet) {
  const owner = reservedBy(events, set.attemptId);
  const leaf = reviewedLeaf(tree, set.nodeId);
  if (leaf.attemptId && leaf.attemptId !== set.attemptId && reservedBy(events, leaf.attemptId))
    throw Error("Expected the current retest attempt");
  if (owner && leaf.retest?.attemptId !== set.attemptId && leaf.attemptId !== set.attemptId)
    throw Error("Reserved attempt belongs to a different or closed retest");
}
