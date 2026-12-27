import {
  PlanBrief,
  PlanProposal,
  type SyntheticCase,
  type TestPlan,
  redact,
} from "@hydra/contracts";
import { createTree } from "@hydra/test-tree";

const templates: Record<SyntheticCase["fixture"], Pick<SyntheticCase, "input" | "expected">> = {
  "mask-email": { input: "sample@example.invalid", expected: "***@example.invalid" },
  "trim-text": { input: "  sample  ", expected: "sample" },
  "count-rows": { input: "alpha\nbeta", expected: "2" },
};

export function analyze(input: unknown) {
  const { runId, root, requirements } = PlanBrief.parse(input);
  const plan: TestPlan = {
    runId,
    nodes: [
      { ...root, dependsOn: [] },
      ...requirements.map(({ id, requirement, dependsOn }) => ({
        id,
        requirement,
        dependsOn,
        parentId: root.id,
      })),
    ],
  };
  createTree(plan);
  const gaps: string[] = [];
  const cases: SyntheticCase[] = [];
  for (const { id, fixture } of requirements) {
    if (!fixture) gaps.push(id);
    else cases.push({ nodeId: id, fixture, ...templates[fixture] });
  }
  return { plan, cases, gaps };
}

export function propose(input: unknown) {
  const { plan, cases, gaps } = analyze(input);
  if (gaps.length) throw Error("Missing fixtures for " + gaps.join(", "));
  return PlanProposal.parse({ version: 1, plan, cases });
}

export function inspect(input: unknown) {
  const proposal = PlanProposal.parse(input);
  const tree = createTree(proposal.plan);
  if (proposal.plan.nodes.some((n) => redact(n.requirement) !== n.requirement))
    throw Error("Sensitive requirement");
  for (const item of proposal.cases) {
    const template = templates[item.fixture];
    if (item.input !== template.input || item.expected !== template.expected)
      throw Error("Case differs from local fixture");
  }
  const dependencies = tree.nodes
    .filter((n) => n.status)
    .map(({ id, dependsOn }) => ({ id, dependsOn }));
  return {
    proposal,
    dependencies,
    eligibleForReady: dependencies.filter((n) => !n.dependsOn.length).map((n) => n.id),
  };
}
