import { TestPlan, TestChange, redact, type TestTree, type TestStatus } from "@hydra/contracts";

const moves: Record<TestStatus, readonly TestStatus[]> = {
  planned: ["ready", "blocked", "skipped"],
  ready: ["running", "blocked", "skipped"],
  running: ["awaiting_review", "error", "inconclusive", "blocked"],
  blocked: ["ready", "skipped"],
  awaiting_review: ["passed", "failed", "inconclusive"],
  error: ["ready", "skipped"],
  inconclusive: ["ready", "skipped"],
  passed: [],
  failed: [],
  skipped: [],
};

function checkGraph(edges: Map<string, string[]>) {
  const count = new Map<string, number>();
  const reverse = new Map<string, string[]>();
  const queue: string[] = [];
  for (const [id, refs] of edges) {
    if (new Set(refs).size !== refs.length) throw Error("Duplicate reference");
    count.set(id, refs.length);
    if (!refs.length) queue.push(id);
    for (const ref of refs) {
      if (!edges.has(ref)) throw Error("Unknown reference");
      if (!reverse.has(ref)) reverse.set(ref, []);
      reverse.get(ref)!.push(id);
    }
  }
  for (const id of queue) {
    for (const child of reverse.get(id) ?? []) {
      const remaining = count.get(child)! - 1;
      count.set(child, remaining);
      if (!remaining) queue.push(child);
    }
  }
  if (queue.length !== edges.size) throw Error("Cycle in test plan");
}

export function createTree(input: unknown): TestTree {
  const { runId, nodes } = TestPlan.parse(input);
  const parents = new Map(nodes.map((n) => [n.id, n.parentId ? [n.parentId] : []]));
  if (parents.size !== nodes.length) throw Error("Duplicate node");
  if (nodes.filter((n) => !n.parentId).length !== 1) throw Error("Expected one root");
  checkGraph(parents);
  const groups = new Set(nodes.map((n) => n.parentId));
  const dependencies = new Map<string, string[]>();
  for (const n of nodes) {
    if (groups.has(n.id)) {
      if (n.dependsOn.length) throw Error("Groups cannot have dependencies");
    } else dependencies.set(n.id, n.dependsOn);
  }
  checkGraph(dependencies);
  return {
    runId,
    revision: 1,
    nodes: nodes.map((n) => ({
      ...n,
      requirement: redact(n.requirement),
      evidence: [],
      status: groups.has(n.id) ? undefined : "planned",
    })),
  };
}

export function changeStatus(tree: TestTree, input: unknown): TestTree {
  const change = TestChange.parse(input);
  const { nodeId, status, reviewer } = change;
  const index = new Map(tree.nodes.map((n) => [n.id, n]));
  const node = index.get(nodeId);
  if (!node?.status) throw Error("Expected a test leaf");
  if (!moves[node.status].includes(status)) throw Error("Invalid status transition");
  if (
    (status === "ready" || status === "running") &&
    node.dependsOn.some((id) => index.get(id)?.status !== "passed")
  )
    throw Error("Unmet dependency");
  const review = node.status === "awaiting_review";
  if (review !== Boolean(reviewer)) throw Error("Only review decisions require a reviewer");
  if (status === "awaiting_review" && !change.evidence.length) throw Error("Missing evidence");
  if (status !== "awaiting_review" && change.evidence.length)
    throw Error("Attach evidence at review submission");
  const updated = {
    ...node,
    status,
    reviewer,
    retest: undefined,
    attemptId: review || status === "awaiting_review" ? node.attemptId : undefined,
    evidence: review ? node.evidence : [...new Set(change.evidence)],
  };
  return {
    ...tree,
    revision: tree.revision + 1,
    nodes: tree.nodes.map((n) => (n === node ? updated : n)),
  };
}

export function coverage(tree: TestTree) {
  const leaves = tree.nodes.filter((n) => n.status);
  const reviewed = leaves.filter((n) => n.status === "passed" || n.status === "failed").length;
  return {
    total: leaves.length,
    reviewed,
    interruptedCandidates: leaves.filter((n) => n.status === "running").map((n) => n.id),
  };
}

export function linkEvidence(
  tree: TestTree,
  set: import("@hydra/contracts").EvidenceSet,
): TestTree {
  const leaf = tree.nodes.find((n) => n.id === set.nodeId);
  const changed =
    leaf?.attemptId === set.attemptId &&
    !!leaf.evidenceVersion &&
    ["passed", "failed", "inconclusive", "awaiting_review"].includes(leaf.status ?? "");
  if (leaf?.retest && leaf.retest.attemptId !== set.attemptId)
    throw Error("Expected reserved retest attempt");
  if (
    tree.runId !== set.runId ||
    !leaf ||
    (!changed &&
      leaf.status !== "running" &&
      !(leaf.status === "awaiting_review" && !leaf.evidenceVersion))
  )
    throw Error("Expected a running leaf or legacy pending review");
  if (set.evidenceVersion !== (leaf.evidenceVersion ?? 0) + 1)
    throw Error("Invalid evidence version");
  const evidence = set.records.map((record) => record.evidence.id);
  const updated = {
    ...leaf,
    ...(changed ? { status: "running" as const, reviewer: undefined } : {}),
    retest: undefined,
    evidence,
    attemptId: set.attemptId,
    evidenceVersion: set.evidenceVersion,
  };
  return {
    ...tree,
    revision: tree.revision + 1,
    nodes: tree.nodes.map((n) => (n === leaf ? updated : n)),
  };
}
