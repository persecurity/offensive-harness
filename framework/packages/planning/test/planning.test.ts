import { it, expect } from "vitest";
import { PlanProposal } from "@hydra/contracts";
import { analyze, propose, inspect } from "../src/index.js";

const first = { id: "a", requirement: "Trim the text.", fixture: "trim-text" };
const second = { id: "b", requirement: "Count the rows.", fixture: "count-rows", dependsOn: ["a"] };
const brief = {
  runId: "qa",
  root: { id: "suite", requirement: "Verify the report." },
  requirements: [second, first],
};

it("proposes stable cases and exposes dependencies independent of input order", () => {
  const proposal = propose(brief);
  expect(propose(brief)).toEqual(proposal);
  expect(inspect(proposal)).toMatchObject({
    dependencies: [
      { id: "b", dependsOn: ["a"] },
      { id: "a", dependsOn: [] },
    ],
    eligibleForReady: ["a"],
    proposal: {
      cases: [
        { nodeId: "b", input: "alpha\nbeta", expected: "2" },
        { nodeId: "a", input: "  sample  ", expected: "sample" },
      ],
    },
  });
});
it("reports every gap and refuses an incomplete proposal", () => {
  const incomplete = {
    ...brief,
    requirements: brief.requirements.map((r) => ({ ...r, fixture: undefined })),
  };
  expect(analyze(incomplete)).toMatchObject({ gaps: ["b", "a"], cases: [] });
  expect(() => propose(incomplete)).toThrow(/b, a/);
  const proposal = propose(brief);
  proposal.cases.pop();
  expect(PlanProposal.safeParse(proposal).success).toBe(false);
});
it.each([["a"], ["b"], ["missing"], ["suite"]])("rejects an invalid dependency on %s", (id) => {
  expect(() =>
    propose({ ...brief, requirements: [{ ...first, dependsOn: [id] }, second] }),
  ).toThrow();
});
it("rechecks the graph after a manual edit", () => {
  const proposal = propose(brief);
  proposal.plan.nodes[2]!.dependsOn = ["b"];
  expect(() => inspect(proposal)).toThrow(/Cycle/);
});
it("rejects duplicate cases, group cases, unknown leaves and absent expectations", () => {
  const p = propose(brief);
  for (const replacement of [
    { nodeId: "a" },
    { nodeId: "suite" },
    { nodeId: "unknown" },
    { expected: undefined },
    { expected: "" },
    { url: "http://localhost" },
  ]) {
    expect(
      PlanProposal.safeParse({ ...p, cases: [{ ...p.cases[0], ...replacement }, p.cases[1]] })
        .success,
    ).toBe(false);
  }
});
it("rejects sensitive text in the brief and in a modified proposal", () => {
  const root = { ...brief.root, requirement: "password=private" };
  expect(() => analyze({ ...brief, root })).toThrow();
  const p = propose(brief);
  p.plan.nodes[0]!.requirement = root.requirement;
  expect(() => inspect(p)).toThrow(/Sensitive/);
});
it("rejects arbitrary input, unknown fixtures and unsupported versions", () => {
  expect(() => propose({ ...brief, requirements: [{ ...first, fixture: "custom" }] })).toThrow();
  const p = propose(brief);
  expect(() => inspect({ ...p, version: 2 })).toThrow();
  p.cases[0]!.input = "other";
  expect(() => inspect(p)).toThrow(/fixture/);
});
